import { describe, expect, it, vi } from "vitest";
import { handleApiRequest } from "../src/api";
import type { Env, TargetConfig } from "../src/config";

const TARGETS: TargetConfig[] = [
  { id: "vps-1", name: "VPS 1", url: "https://vps1.example.com/health", enabled: true },
];

function createReadMockD1() {
  const db = {
    prepare(sql: string) {
      const norm = sql.replace(/\s+/g, " ").trim();
      const stmt = {
        bind() {
          return stmt;
        },
        async all<T>() {
          if (norm.includes("FROM target_state")) {
            return {
              results: [
                {
                  target_id: "vps-1",
                  status: "UP",
                  fail: 0,
                  ok: 0,
                  since: null,
                  last_checked: 1000,
                  last_error: null,
                  latency_ms: 42,
                },
              ] as unknown as T[],
            };
          }
          if (norm.includes("FROM hourly")) {
            return {
              results: [{ target_id: "vps-1", total: 10, up: 9 }] as unknown as T[],
            };
          }
          if (norm.includes("FROM checks")) {
            return {
              results: [{ ts: 1000, ok: 1, latency_ms: 42 }] as unknown as T[],
            };
          }
          if (norm.includes("FROM incidents")) {
            return {
              results: [
                {
                  id: 1,
                  target_id: "vps-1",
                  started_at: 500,
                  ended_at: 700,
                  error: "HTTP 503",
                },
              ] as unknown as T[],
            };
          }
          return { results: [] as T[] };
        },
      };
      return stmt;
    },
  } as unknown as D1Database;
  return db;
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: createReadMockD1(),
    ASSETS: { fetch: async () => new Response("ok") } as unknown as Fetcher,
    TG_BOT_TOKEN: "tok",
    TG_CHAT_ID: "chat",
    ...overrides,
  };
}

describe("handleApiRequest", () => {
  it("returns status with Cache-Control: no-store and uptime from hourly", async () => {
    const res = await handleApiRequest(
      new Request("https://monitor.example.com/api/status"),
      makeEnv(),
      { targets: TARGETS, now: () => 2000 },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as {
      targets: Array<{ id: string; status: string; uptime24h: number }>;
    };
    expect(body.targets[0].id).toBe("vps-1");
    expect(body.targets[0].status).toBe("UP");
    expect(body.targets[0].uptime24h).toBe(90);
  });

  it("validates target parameter on GET /api/history", async () => {
    const bad = await handleApiRequest(
      new Request("https://monitor.example.com/api/history?target=unknown"),
      makeEnv(),
      { targets: TARGETS },
    );
    expect(bad.status).toBe(400);
    expect(bad.headers.get("Cache-Control")).toBe("no-store");

    const ok = await handleApiRequest(
      new Request("https://monitor.example.com/api/history?target=vps-1"),
      makeEnv(),
      { targets: TARGETS, now: () => 2000 },
    );
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { points: Array<{ latencyMs: number }> };
    expect(body.points[0].latencyMs).toBe(42);
  });

  it("rejects POST endpoints without matching Origin header", async () => {
    const missingOrigin = await handleApiRequest(
      new Request("https://monitor.example.com/api/check", { method: "POST" }),
      makeEnv(),
      { targets: TARGETS },
    );
    expect(missingOrigin.status).toBe(403);

    const wrongOrigin = await handleApiRequest(
      new Request("https://monitor.example.com/api/test-alert", {
        method: "POST",
        headers: { Origin: "https://evil.example.com" },
      }),
      makeEnv(),
      { targets: TARGETS },
    );
    expect(wrongOrigin.status).toBe(403);
  });

  it("runs POST /api/check and POST /api/test-alert with matching Origin", async () => {
    const fetchFn = vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes("api.telegram.org")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response("ok", { status: 200 });
    });

    const checkRes = await handleApiRequest(
      new Request("https://monitor.example.com/api/check", {
        method: "POST",
        headers: { Origin: "https://monitor.example.com" },
      }),
      makeEnv(),
      { targets: TARGETS, fetchFn, now: () => 1000 },
    );
    expect(checkRes.status).toBe(200);
    const checkBody = (await checkRes.json()) as { results: Array<{ ok: boolean }> };
    expect(checkBody.results[0].ok).toBe(true);

    const alertRes = await handleApiRequest(
      new Request("https://monitor.example.com/api/test-alert", {
        method: "POST",
        headers: { Origin: "https://monitor.example.com" },
      }),
      makeEnv(),
      { targets: TARGETS, fetchFn, now: () => 1000 },
    );
    expect(alertRes.status).toBe(200);
    expect(alertRes.headers.get("Cache-Control")).toBe("no-store");
  });
});
