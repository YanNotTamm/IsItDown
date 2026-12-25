import { describe, expect, it, vi } from "vitest";
import type { Env, TargetConfig } from "../src/config";
import { runMonitorCycle } from "../src/index";

interface StateRow {
  target_id: string;
  status: "UP" | "DOWN";
  fail: number;
  ok: number;
  since: number | null;
  last_checked: number;
  last_error: string | null;
  latency_ms: number | null;
}

interface IncidentRow {
  id: number;
  target_id: string;
  started_at: number;
  ended_at: number | null;
  error: string | null;
}

interface OutboxRow {
  id: number;
  message: string;
  created_at: number;
}

function createMockD1(options: { failLoad?: boolean } = {}) {
  const states = new Map<string, StateRow>();
  const checks: Array<{ target_id: string; ts: number; ok: number; latency_ms: number }> = [];
  const hourly = new Map<string, { total: number; up: number; latency_sum: number }>();
  const incidents: IncidentRow[] = [];
  const outbox: OutboxRow[] = [];
  let nextIncidentId = 1;
  let nextOutboxId = 1;
  let batchCalls = 0;

  function makeStatement(sql: string, params: unknown[] = []) {
    const normalized = sql.replace(/\s+/g, " ").trim();
    return {
      bind(...args: unknown[]) {
        return makeStatement(sql, args);
      },
      async all<T>() {
        if (normalized.includes("FROM target_state")) {
          if (options.failLoad) {
            throw new Error("D1 read failure");
          }
          return { results: Array.from(states.values()) as unknown as T[] };
        }
        if (normalized.includes("FROM outbox")) {
          const sorted = [...outbox].sort((a, b) => a.id - b.id);
          return { results: sorted as unknown as T[] };
        }
        return { results: [] as T[] };
      },
      async run() {
        if (normalized.startsWith("INSERT INTO target_state")) {
          for (let i = 0; i < params.length; i += 8) {
            const row: StateRow = {
              target_id: params[i] as string,
              status: params[i + 1] as "UP" | "DOWN",
              fail: params[i + 2] as number,
              ok: params[i + 3] as number,
              since: params[i + 4] as number | null,
              last_checked: params[i + 5] as number,
              last_error: params[i + 6] as string | null,
              latency_ms: params[i + 7] as number | null,
            };
            states.set(row.target_id, row);
          }
        } else if (normalized.startsWith("INSERT INTO checks")) {
          for (let i = 0; i < params.length; i += 4) {
            checks.push({
              target_id: params[i] as string,
              ts: params[i + 1] as number,
              ok: params[i + 2] as number,
              latency_ms: params[i + 3] as number,
            });
          }
        } else if (normalized.startsWith("INSERT INTO hourly")) {
          for (let i = 0; i < params.length; i += 5) {
            const key = `${params[i]}:${params[i + 1]}`;
            const cur = hourly.get(key) ?? { total: 0, up: 0, latency_sum: 0 };
            hourly.set(key, {
              total: cur.total + (params[i + 2] as number),
              up: cur.up + (params[i + 3] as number),
              latency_sum: cur.latency_sum + (params[i + 4] as number),
            });
          }
        } else if (normalized.startsWith("INSERT INTO incidents")) {
          for (let i = 0; i < params.length; i += 3) {
            incidents.push({
              id: nextIncidentId++,
              target_id: params[i] as string,
              started_at: params[i + 1] as number,
              ended_at: null,
              error: params[i + 2] as string,
            });
          }
        } else if (normalized.startsWith("UPDATE incidents SET ended_at = ? WHERE target_id IN")) {
          const endedAt = params[0] as number;
          const ids = new Set(params.slice(1) as string[]);
          for (const inc of incidents) {
            if (ids.has(inc.target_id) && inc.ended_at === null) {
              inc.ended_at = endedAt;
            }
          }
        } else if (normalized.startsWith("UPDATE incidents SET ended_at = ? WHERE target_id = ?")) {
          const endedAt = params[0] as number;
          const targetId = params[1] as string;
          for (const inc of incidents) {
            if (inc.target_id === targetId && inc.ended_at === null) {
              inc.ended_at = endedAt;
            }
          }
        } else if (normalized.startsWith("DELETE FROM target_state WHERE target_id IN")) {
          for (const id of params as string[]) {
            states.delete(id);
          }
        } else if (normalized.startsWith("INSERT INTO outbox")) {
          for (let i = 0; i < params.length; i += 2) {
            outbox.push({
              id: nextOutboxId++,
              message: params[i] as string,
              created_at: params[i + 1] as number,
            });
          }
        } else if (normalized.startsWith("DELETE FROM outbox WHERE id = ?")) {
          const id = params[0] as number;
          const idx = outbox.findIndex((o) => o.id === id);
          if (idx >= 0) outbox.splice(idx, 1);
        }
        return { success: true };
      },
    };
  }

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      batchCalls++;
      const results = [];
      for (const s of stmts) {
        results.push(await s.run());
      }
      return results;
    },
  } as unknown as D1Database;

  return {
    db,
    states,
    checks,
    hourly,
    incidents,
    outbox,
    getBatchCalls: () => batchCalls,
  };
}

const TARGETS: TargetConfig[] = [
  { id: "t1", name: "Server 1", url: "https://s1.example.com/health", enabled: true },
];

function makeEnv(db: D1Database): Env {
  return {
    DB: db,
    ASSETS: { fetch: async () => new Response("ok") } as unknown as Fetcher,
    TG_BOT_TOKEN: "bot-token",
    TG_CHAT_ID: "chat-id",
    HEARTBEAT_URL: "https://hc.example.com/ping",
  };
}

describe("runMonitorCycle", () => {
  it("delivers delayed outbox alerts in order once Telegram recovers (kriteria 5)", async () => {
    const mock = createMockD1();
    const env = makeEnv(mock.db);

    let serverOk = false;
    let telegramOk = false;
    const sentMessages: string[] = [];
    let heartbeatPings = 0;
    let clock = Date.UTC(2026, 0, 10, 10, 0, 0);

    const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("api.telegram.org")) {
        if (!telegramOk) {
          return new Response("bad gateway", { status: 502 });
        }
        const body = JSON.parse(String(init?.body)) as { text: string };
        sentMessages.push(body.text);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes("hc.example.com")) {
        heartbeatPings++;
        return new Response("OK", { status: 200 });
      }
      return serverOk
        ? new Response("ok", { status: 200 })
        : new Response("down", { status: 503 });
    });

    // Cycle 1: fail #1 -> still UP, no outbox, heartbeat sent
    const c1 = await runMonitorCycle(env, { targets: TARGETS, fetchFn, now: () => clock });
    expect(c1.outboxPending).toBe(0);
    expect(heartbeatPings).toBe(1);

    // Cycle 2: fail #2 -> DOWN alert queued, Telegram fails -> outbox stays, NO heartbeat
    clock += 120_000;
    const c2 = await runMonitorCycle(env, { targets: TARGETS, fetchFn, now: () => clock });
    expect(c2.outboxPending).toBe(1);
    expect(c2.heartbeatSent).toBe(false);
    expect(heartbeatPings).toBe(1);
    expect(mock.outbox).toHaveLength(1);

    // Cycle 3: server recovers (#1)
    serverOk = true;
    clock += 120_000;
    const c3 = await runMonitorCycle(env, { targets: TARGETS, fetchFn, now: () => clock });
    expect(c3.outboxPending).toBe(1);
    expect(heartbeatPings).toBe(1);

    // Cycle 4: server recovers (#2) -> PULIH queued behind DOWN, Telegram now OK -> both delivered in order!
    telegramOk = true;
    clock += 120_000;
    const c4 = await runMonitorCycle(env, { targets: TARGETS, fetchFn, now: () => clock });
    expect(c4.outboxSent).toBe(2);
    expect(c4.outboxPending).toBe(0);
    expect(c4.heartbeatSent).toBe(true);
    expect(heartbeatPings).toBe(2);
    expect(mock.outbox).toHaveLength(0);
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[0]).toContain("DOWN");
    expect(sentMessages[1]).toContain("PULIH");
  });

  it("aborts cycle without writing DB or sending alerts if loadTargetStates fails", async () => {
    const mock = createMockD1({ failLoad: true });
    const env = makeEnv(mock.db);
    const fetchFn = vi.fn<typeof fetch>();

    await expect(
      runMonitorCycle(env, { targets: TARGETS, fetchFn, now: () => 1000 }),
    ).rejects.toThrow("D1 read failure");

    expect(fetchFn).not.toHaveBeenCalled();
    expect(mock.getBatchCalls()).toBe(0);
  });

  it("closes open incidents without alert and removes state for disabled/removed targets", async () => {
    const mock = createMockD1();
    const env = makeEnv(mock.db);
    mock.states.set("old", {
      target_id: "old",
      status: "DOWN",
      fail: 5,
      ok: 0,
      since: 1000,
      last_checked: 2000,
      last_error: "Timeout",
      latency_ms: 10000,
    });
    mock.incidents.push({
      id: 1,
      target_id: "old",
      started_at: 1000,
      ended_at: null,
      error: "Timeout",
    });

    const fetchFn = vi.fn<typeof fetch>(async () => new Response("ok", { status: 200 }));
    const report = await runMonitorCycle(env, {
      targets: TARGETS,
      fetchFn,
      now: () => 5000,
    });

    expect(mock.states.has("old")).toBe(false);
    expect(mock.incidents[0].ended_at).toBe(5000);
    expect(mock.outbox).toHaveLength(0);
    expect(report.outboxSent).toBe(0);
    expect(report.heartbeatSent).toBe(true);
  });
});
