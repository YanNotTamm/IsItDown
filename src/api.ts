import { checkAllTargets } from "./checker";
import {
  type Env,
  type TargetConfig,
  validateTargets,
} from "./config";
import { formatTestMessage, sendTelegramMessage } from "./notify";
import {
  getRecentIncidents,
  getStatusData,
  getTargetHistory24h,
  loadTargets,
  removeTarget,
  saveTarget,
} from "./store";

export interface ApiOptions {
  targets?: TargetConfig[];
  fetchFn?: typeof fetch;
  now?: () => number;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function hasValidOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) {
    return false;
  }
  const requestOrigin = new URL(request.url).origin;
  return origin === requestOrigin;
}

function slugifyId(name: string, existing: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "server";

  if (!existing.has(base)) {
    return base;
  }
  let n = 2;
  while (existing.has(`${base}-${n}`)) {
    n++;
  }
  return `${base}-${n}`;
}

interface TargetPayload {
  id?: string;
  name?: unknown;
  url?: unknown;
  expectedStatus?: unknown;
  keyword?: unknown;
  enabled?: unknown;
}

function parseOptionalStatus(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : NaN;
}

function parseOptionalKeyword(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export async function handleApiRequest(
  request: Request,
  env: Env,
  options: ApiOptions = {},
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const nowMs = now();

  const isMutating = method === "POST" || method === "PUT" || method === "DELETE";
  if (isMutating && !hasValidOrigin(request)) {
    return jsonResponse({ error: "Forbidden: invalid or missing Origin header" }, 403);
  }

  const targets = options.targets ?? (await loadTargets(env.DB));

  if (path === "/api/status") {
    if (method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    const items = await getStatusData(env.DB, targets, nowMs);
    return jsonResponse({
      generatedAt: nowMs,
      targets: items,
    });
  }

  if (path === "/api/history") {
    if (method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    const targetId = url.searchParams.get("target")?.trim() ?? "";
    if (!targetId || !targets.some((t) => t.id === targetId)) {
      return jsonResponse({ error: "Invalid or unknown target parameter" }, 400);
    }
    const points = await getTargetHistory24h(env.DB, targetId, nowMs);
    return jsonResponse({
      targetId,
      generatedAt: nowMs,
      points,
    });
  }

  if (path === "/api/incidents") {
    if (method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    const incidents = await getRecentIncidents(env.DB, 50);
    const nameMap = new Map(targets.map((t) => [t.id, t.name]));
    return jsonResponse({
      generatedAt: nowMs,
      incidents: incidents.map((inc) => ({
        ...inc,
        targetName: nameMap.get(inc.targetId) ?? inc.targetId,
      })),
    });
  }

  if (path === "/api/targets") {
    if (method === "GET") {
      return jsonResponse({ targets });
    }
    if (method === "POST") {
      let body: TargetPayload;
      try {
        body = (await request.json()) as TargetPayload;
      } catch {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
      }

      const existingIds = new Set(targets.map((t) => t.id));
      const newTarget: TargetConfig = {
        id:
          typeof body.id === "string" && body.id.trim()
            ? body.id.trim()
            : slugifyId(typeof body.name === "string" ? body.name : "server", existingIds),
        name: typeof body.name === "string" ? body.name.trim() : "",
        url: typeof body.url === "string" ? body.url.trim() : "",
        expectedStatus: parseOptionalStatus(body.expectedStatus),
        keyword: parseOptionalKeyword(body.keyword),
        enabled: body.enabled === undefined ? true : Boolean(body.enabled),
      };

      const nextList = [...targets, newTarget];
      try {
        validateTargets(nextList);
      } catch (err) {
        return jsonResponse(
          { error: err instanceof Error ? err.message : "Invalid target" },
          400,
        );
      }

      await saveTarget(env.DB, newTarget, nowMs);
      return jsonResponse({ target: newTarget, targets: nextList }, 201);
    }
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  if (path.startsWith("/api/targets/")) {
    const targetId = decodeURIComponent(path.slice("/api/targets/".length)).trim();
    if (!targetId) {
      return jsonResponse({ error: "Missing target id" }, 400);
    }

    const existing = targets.find((t) => t.id === targetId);
    if (!existing) {
      return jsonResponse({ error: "Target not found" }, 404);
    }

    if (method === "PUT") {
      let body: TargetPayload;
      try {
        body = (await request.json()) as TargetPayload;
      } catch {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
      }

      const updated: TargetConfig = {
        id: existing.id,
        name: typeof body.name === "string" ? body.name.trim() : existing.name,
        url: typeof body.url === "string" ? body.url.trim() : existing.url,
        expectedStatus:
          "expectedStatus" in body
            ? parseOptionalStatus(body.expectedStatus)
            : existing.expectedStatus,
        keyword:
          "keyword" in body
            ? parseOptionalKeyword(body.keyword)
            : existing.keyword,
        enabled:
          typeof body.enabled === "boolean" ? body.enabled : existing.enabled,
      };

      const nextList = targets.map((t) => (t.id === targetId ? updated : t));
      try {
        validateTargets(nextList);
      } catch (err) {
        return jsonResponse(
          { error: err instanceof Error ? err.message : "Invalid target" },
          400,
        );
      }

      await saveTarget(env.DB, updated, nowMs);
      return jsonResponse({ target: updated, targets: nextList });
    }

    if (method === "DELETE") {
      if (targets.length <= 1) {
        return jsonResponse(
          { error: "Minimal harus ada 1 target server yang tersisa" },
          400,
        );
      }
      await removeTarget(env.DB, targetId, nowMs);
      return jsonResponse({ ok: true, deletedId: targetId });
    }

    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  if (path === "/api/check") {
    if (method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    const results = await checkAllTargets(targets, { fetchFn, now });
    const nameMap = new Map(targets.map((t) => [t.id, t.name]));
    return jsonResponse({
      checkedAt: nowMs,
      results: results.map((r) => ({
        ...r,
        targetName: nameMap.get(r.targetId) ?? r.targetId,
      })),
    });
  }

  if (path === "/api/test-alert") {
    if (method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    if (!env.TG_BOT_TOKEN || !env.TG_CHAT_ID) {
      return jsonResponse(
        { error: "Telegram secrets (TG_BOT_TOKEN / TG_CHAT_ID) are not configured" },
        503,
      );
    }
    try {
      await sendTelegramMessage(
        env.TG_BOT_TOKEN,
        env.TG_CHAT_ID,
        formatTestMessage(nowMs),
        fetchFn,
      );
      return jsonResponse({ ok: true, sentAt: nowMs });
    } catch {
      return jsonResponse({ error: "Failed to send Telegram test alert" }, 502);
    }
  }

  return jsonResponse({ error: "Not found" }, 404);
}
