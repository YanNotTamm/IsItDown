import type { CheckResult } from "./checker";
import { TARGETS, type Env, type TargetConfig } from "./config";
import type { TargetState, TargetStatus } from "./evaluate";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const CHECKS_RETENTION_MS = 7 * DAY_MS;
const HOURLY_RETENTION_MS = 30 * DAY_MS;
const INCIDENTS_RETENTION_MS = 90 * DAY_MS;
const MAX_PARAMS_PER_QUERY = 90;

export interface NewIncident {
  targetId: string;
  startedAt: number;
  error: string;
}

export interface ClosedIncident {
  targetId: string;
  endedAt: number;
}

export interface NewOutboxMessage {
  message: string;
  createdAt: number;
}

export interface OutboxItem {
  id: number;
  message: string;
  createdAt: number;
}

export interface CommitCycleParams {
  nextStates: TargetState[];
  checks: CheckResult[];
  newIncidents: NewIncident[];
  closedIncidents: ClosedIncident[];
  staleTargetIds: string[];
  outboxMessages: NewOutboxMessage[];
  nowMs: number;
}

export interface TargetStatusView {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  status: TargetStatus | "UNKNOWN";
  fail: number;
  ok: number;
  since: number | null;
  lastChecked: number | null;
  lastError: string | null;
  latencyMs: number | null;
  uptime24h: number | null;
  uptime7d: number | null;
}

export interface HistoryPoint {
  ts: number;
  ok: boolean;
  latencyMs: number;
}

export interface IncidentRow {
  id: number;
  targetId: string;
  startedAt: number;
  endedAt: number | null;
  error: string | null;
}

interface RawTargetStateRow {
  target_id: string;
  status: TargetStatus;
  fail: number;
  ok: number;
  since: number | null;
  last_checked: number;
  last_error: string | null;
  latency_ms: number | null;
}

interface RawHourlyAggRow {
  target_id: string;
  total: number | null;
  up: number | null;
}

interface RawTargetRow {
  id: string;
  name: string;
  url: string;
  expected_status: number | null;
  keyword: string | null;
  enabled: number;
}

export async function loadTargets(db: D1Database): Promise<TargetConfig[]> {
  try {
    const { results } = await db
      .prepare(
        `SELECT id, name, url, expected_status, keyword, enabled
         FROM targets
         ORDER BY created_at ASC, id ASC`,
      )
      .all<RawTargetRow>();

    const rows = results ?? [];
    if (rows.length === 0) {
      return TARGETS;
    }

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      url: r.url,
      expectedStatus: r.expected_status ?? undefined,
      keyword: r.keyword ?? undefined,
      enabled: r.enabled === 1,
    }));
  } catch {
    // Fallback if targets table has not been migrated yet.
    return TARGETS;
  }
}

export async function saveTarget(
  db: D1Database,
  target: TargetConfig,
  nowMs: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO targets (id, name, url, expected_status, keyword, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         url = excluded.url,
         expected_status = excluded.expected_status,
         keyword = excluded.keyword,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
    )
    .bind(
      target.id,
      target.name,
      target.url,
      target.expectedStatus ?? null,
      target.keyword ?? null,
      target.enabled ? 1 : 0,
      nowMs,
      nowMs,
    )
    .run();
}

export async function removeTarget(
  db: D1Database,
  targetId: string,
  nowMs: number,
): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM targets WHERE id = ?`).bind(targetId),
    db
      .prepare(
        `UPDATE incidents
         SET ended_at = ?
         WHERE target_id = ? AND ended_at IS NULL`,
      )
      .bind(nowMs, targetId),
    db.prepare(`DELETE FROM target_state WHERE target_id = ?`).bind(targetId),
  ]);
}

export interface TelegramRecipient {
  chatId: string;
  accountName: string;
}

export interface TelegramConfig {
  botToken: string;
  chatId: string;
  accountName?: string;
  recipients: TelegramRecipient[];
  lang: string;
  source: "db" | "env" | "none";
}

function parseRecipients(rawJson: string | undefined): TelegramRecipient[] {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const list: TelegramRecipient[] = [];
    for (const item of parsed) {
      const chatId = typeof item?.chatId === "string" ? item.chatId.trim() : "";
      const accountName =
        typeof item?.accountName === "string" && item.accountName.trim()
          ? item.accountName.trim()
          : chatId;
      if (!chatId || seen.has(chatId)) continue;
      seen.add(chatId);
      list.push({ chatId, accountName });
    }
    return list;
  } catch {
    return [];
  }
}

export async function getTelegramConfig(
  db: D1Database,
  env: Env,
): Promise<TelegramConfig> {
  let dbToken = "";
  let dbLang = "id";
  let recipients: TelegramRecipient[] = [];

  try {
    const { results } = await db
      .prepare(
        `SELECT key, value FROM settings WHERE key IN ('tg_bot_token', 'tg_chat_id', 'tg_account_name', 'tg_recipients', 'tg_lang')`,
      )
      .all<{ key: string; value: string }>();

    const map = new Map((results ?? []).map((r) => [r.key, r.value]));
    dbToken = map.get("tg_bot_token")?.trim() ?? "";
    dbLang = map.get("tg_lang")?.trim() || "id";
    recipients = parseRecipients(map.get("tg_recipients"));

    // Backward compat: migrate legacy single tg_chat_id row
    if (recipients.length === 0) {
      const legacyChatId = map.get("tg_chat_id")?.trim() ?? "";
      const legacyName = map.get("tg_account_name")?.trim() || legacyChatId;
      if (legacyChatId) {
        recipients = [{ chatId: legacyChatId, accountName: legacyName }];
      }
    }
  } catch {
    // Fallback to env secrets if settings table has not been migrated yet.
  }

  const effectiveToken = dbToken || env.TG_BOT_TOKEN || "";

  if (recipients.length === 0 && env.TG_CHAT_ID) {
    recipients = [{ chatId: env.TG_CHAT_ID, accountName: `Chat ${env.TG_CHAT_ID}` }];
  }

  if (effectiveToken && recipients.length > 0) {
    return {
      botToken: effectiveToken,
      chatId: recipients[0].chatId,
      accountName: recipients[0].accountName,
      recipients,
      lang: dbLang,
      source: dbToken ? "db" : "env",
    };
  }

  return {
    botToken: effectiveToken,
    chatId: "",
    recipients,
    lang: dbLang,
    source: "none",
  };
}

export async function saveTelegramLang(
  db: D1Database,
  lang: string,
  nowMs: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('tg_lang', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(lang.trim().slice(0, 10) || "id", nowMs)
    .run();
}

export async function addTelegramRecipient(
  db: D1Database,
  botToken: string,
  recipient: TelegramRecipient,
  existing: TelegramRecipient[],
  nowMs: number,
): Promise<TelegramRecipient[]> {
  const next = existing.filter((r) => r.chatId !== recipient.chatId);
  next.push({
    chatId: recipient.chatId.trim(),
    accountName: recipient.accountName.trim() || recipient.chatId.trim(),
  });

  await db.batch([
    db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('tg_bot_token', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(botToken, nowMs),
    db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('tg_recipients', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(JSON.stringify(next), nowMs),
  ]);

  return next;
}

export async function removeTelegramRecipient(
  db: D1Database,
  chatId: string,
  existing: TelegramRecipient[],
  nowMs: number,
): Promise<TelegramRecipient[]> {
  const next = existing.filter((r) => r.chatId !== chatId);
  await db.batch([
    db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('tg_recipients', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(JSON.stringify(next), nowMs),
    db.prepare(`DELETE FROM settings WHERE key IN ('tg_chat_id', 'tg_account_name') AND ? = ''`).bind(
      next.length > 0 ? "keep" : "",
    ),
  ]);
  return next;
}

function chunkRows<T>(rows: T[], paramsPerRow: number): T[][] {
  const maxRows = Math.max(1, Math.floor(MAX_PARAMS_PER_QUERY / paramsPerRow));
  const chunks: T[][] = [];
  for (let i = 0; i < rows.length; i += maxRows) {
    chunks.push(rows.slice(i, i + maxRows));
  }
  return chunks;
}

function floorHour(ts: number): number {
  return Math.floor(ts / HOUR_MS) * HOUR_MS;
}

export async function loadTargetStates(db: D1Database): Promise<TargetState[]> {
  const { results } = await db
    .prepare(
      `SELECT target_id, status, fail, ok, since, last_checked, last_error, latency_ms
       FROM target_state`,
    )
    .all<RawTargetStateRow>();

  return (results ?? []).map((row) => ({
    targetId: row.target_id,
    status: row.status,
    fail: row.fail,
    ok: row.ok,
    since: row.since,
    lastChecked: row.last_checked,
    lastError: row.last_error,
    latencyMs: row.latency_ms,
  }));
}

export async function commitCycle(
  db: D1Database,
  params: CommitCycleParams,
): Promise<void> {
  const statements: D1PreparedStatement[] = [];

  // 1. Multi-row upsert target_state
  for (const chunk of chunkRows(params.nextStates, 8)) {
    const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
    const values: unknown[] = [];
    for (const s of chunk) {
      values.push(
        s.targetId,
        s.status,
        s.fail,
        s.ok,
        s.since,
        s.lastChecked,
        s.lastError,
        s.latencyMs,
      );
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO target_state (target_id, status, fail, ok, since, last_checked, last_error, latency_ms)
           VALUES ${placeholders}
           ON CONFLICT(target_id) DO UPDATE SET
             status = excluded.status,
             fail = excluded.fail,
             ok = excluded.ok,
             since = excluded.since,
             last_checked = excluded.last_checked,
             last_error = excluded.last_error,
             latency_ms = excluded.latency_ms`,
        )
        .bind(...values),
    );
  }

  // 2. Multi-row insert checks
  for (const chunk of chunkRows(params.checks, 4)) {
    const placeholders = chunk.map(() => "(?, ?, ?, ?)").join(", ");
    const values: unknown[] = [];
    for (const c of chunk) {
      values.push(c.targetId, c.checkedAt, c.ok ? 1 : 0, c.latencyMs);
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO checks (target_id, ts, ok, latency_ms)
           VALUES ${placeholders}`,
        )
        .bind(...values),
    );
  }

  // 3. Multi-row upsert hourly
  for (const chunk of chunkRows(params.checks, 5)) {
    const placeholders = chunk.map(() => "(?, ?, ?, ?, ?)").join(", ");
    const values: unknown[] = [];
    for (const c of chunk) {
      values.push(c.targetId, floorHour(c.checkedAt), 1, c.ok ? 1 : 0, c.latencyMs);
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO hourly (target_id, hour, total, up, latency_sum)
           VALUES ${placeholders}
           ON CONFLICT(target_id, hour) DO UPDATE SET
             total = hourly.total + excluded.total,
             up = hourly.up + excluded.up,
             latency_sum = hourly.latency_sum + excluded.latency_sum`,
        )
        .bind(...values),
    );
  }

  // 4. Close recovered incidents
  for (const closed of params.closedIncidents) {
    statements.push(
      db
        .prepare(
          `UPDATE incidents
           SET ended_at = ?
           WHERE target_id = ? AND ended_at IS NULL`,
        )
        .bind(closed.endedAt, closed.targetId),
    );
  }

  // 5. Close open incidents & delete state for stale/disabled targets (no alert)
  if (params.staleTargetIds.length > 0) {
    const stalePlaceholders = params.staleTargetIds.map(() => "?").join(", ");
    statements.push(
      db
        .prepare(
          `UPDATE incidents
           SET ended_at = ?
           WHERE target_id IN (${stalePlaceholders}) AND ended_at IS NULL`,
        )
        .bind(params.nowMs, ...params.staleTargetIds),
    );
    statements.push(
      db
        .prepare(
          `DELETE FROM target_state
           WHERE target_id IN (${stalePlaceholders})`,
        )
        .bind(...params.staleTargetIds),
    );
  }

  // 6. Multi-row insert new incidents
  for (const chunk of chunkRows(params.newIncidents, 3)) {
    const placeholders = chunk.map(() => "(?, ?, ?)").join(", ");
    const values: unknown[] = [];
    for (const inc of chunk) {
      values.push(inc.targetId, inc.startedAt, inc.error);
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO incidents (target_id, started_at, error)
           VALUES ${placeholders}`,
        )
        .bind(...values),
    );
  }

  // 7. Multi-row insert outbox messages
  for (const chunk of chunkRows(params.outboxMessages, 2)) {
    const placeholders = chunk.map(() => "(?, ?)").join(", ");
    const values: unknown[] = [];
    for (const msg of chunk) {
      values.push(msg.message, msg.createdAt);
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO outbox (message, created_at)
           VALUES ${placeholders}`,
        )
        .bind(...values),
    );
  }

  if (statements.length === 0) {
    return;
  }

  await db.batch(statements);
}

export async function getPendingOutbox(db: D1Database): Promise<OutboxItem[]> {
  const { results } = await db
    .prepare(
      `SELECT id, message, created_at
       FROM outbox
       ORDER BY id ASC`,
    )
    .all<{ id: number; message: string; created_at: number }>();

  return (results ?? []).map((row) => ({
    id: row.id,
    message: row.message,
    createdAt: row.created_at,
  }));
}

export async function deleteOutboxItem(db: D1Database, id: number): Promise<void> {
  await db.prepare(`DELETE FROM outbox WHERE id = ?`).bind(id).run();
}

export async function cleanupOldData(db: D1Database, nowMs: number): Promise<void> {
  const checksCutoff = nowMs - CHECKS_RETENTION_MS;
  const hourlyCutoff = floorHour(nowMs - HOURLY_RETENTION_MS);
  const incidentsCutoff = nowMs - INCIDENTS_RETENTION_MS;

  await db.batch([
    db.prepare(`DELETE FROM checks WHERE ts < ?`).bind(checksCutoff),
    db.prepare(`DELETE FROM hourly WHERE hour < ?`).bind(hourlyCutoff),
    db
      .prepare(
        `DELETE FROM incidents
         WHERE (ended_at IS NOT NULL AND ended_at < ?)
            OR (ended_at IS NULL AND started_at < ?)`,
      )
      .bind(incidentsCutoff, incidentsCutoff),
  ]);
}

function calcUptimePct(row: RawHourlyAggRow | undefined): number | null {
  if (!row || !row.total || row.total <= 0) {
    return null;
  }
  return Math.round(((row.up ?? 0) / row.total) * 10000) / 100;
}

export async function getStatusData(
  db: D1Database,
  targets: TargetConfig[],
  nowMs: number,
): Promise<TargetStatusView[]> {
  const since24h = floorHour(nowMs - DAY_MS);
  const since7d = floorHour(nowMs - 7 * DAY_MS);

  const [states, agg24hRes, agg7dRes] = await Promise.all([
    loadTargetStates(db),
    db
      .prepare(
        `SELECT target_id, SUM(total) AS total, SUM(up) AS up
         FROM hourly
         WHERE hour >= ?
         GROUP BY target_id`,
      )
      .bind(since24h)
      .all<RawHourlyAggRow>(),
    db
      .prepare(
        `SELECT target_id, SUM(total) AS total, SUM(up) AS up
         FROM hourly
         WHERE hour >= ?
         GROUP BY target_id`,
      )
      .bind(since7d)
      .all<RawHourlyAggRow>(),
  ]);

  const stateMap = new Map(states.map((s) => [s.targetId, s]));
  const map24h = new Map((agg24hRes.results ?? []).map((r) => [r.target_id, r]));
  const map7d = new Map((agg7dRes.results ?? []).map((r) => [r.target_id, r]));

  return targets.map((t) => {
    const s = stateMap.get(t.id);
    return {
      id: t.id,
      name: t.name,
      url: t.url,
      enabled: t.enabled,
      status: s ? s.status : "UNKNOWN",
      fail: s?.fail ?? 0,
      ok: s?.ok ?? 0,
      since: s?.since ?? null,
      lastChecked: s?.lastChecked ?? null,
      lastError: s?.lastError ?? null,
      latencyMs: s?.latencyMs ?? null,
      uptime24h: calcUptimePct(map24h.get(t.id)),
      uptime7d: calcUptimePct(map7d.get(t.id)),
    };
  });
}

export async function getTargetHistory24h(
  db: D1Database,
  targetId: string,
  nowMs: number,
): Promise<HistoryPoint[]> {
  const since = nowMs - DAY_MS;
  const { results } = await db
    .prepare(
      `SELECT ts, ok, latency_ms
       FROM checks
       WHERE target_id = ? AND ts >= ?
       ORDER BY ts ASC`,
    )
    .bind(targetId, since)
    .all<{ ts: number; ok: number; latency_ms: number }>();

  return (results ?? []).map((r) => ({
    ts: r.ts,
    ok: r.ok === 1,
    latencyMs: r.latency_ms,
  }));
}

export async function getRecentIncidents(
  db: D1Database,
  limit = 50,
): Promise<IncidentRow[]> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const { results } = await db
    .prepare(
      `SELECT id, target_id, started_at, ended_at, error
       FROM incidents
       ORDER BY started_at DESC, id DESC
       LIMIT ?`,
    )
    .bind(safeLimit)
    .all<{
      id: number;
      target_id: string;
      started_at: number;
      ended_at: number | null;
      error: string | null;
    }>();

  return (results ?? []).map((r) => ({
    id: r.id,
    targetId: r.target_id,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    error: r.error,
  }));
}
