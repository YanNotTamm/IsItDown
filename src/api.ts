import { checkAllTargets } from "./checker";
import {
  type Env,
  type TargetConfig,
  validateTargets,
} from "./config";
import { formatTestMessage, sendTelegramMessage } from "./notify";
import {
  addTelegramRecipient,
  getRecentIncidents,
  getStatusData,
  getTargetHistory24h,
  getTelegramConfig,
  loadTargets,
  removeTarget,
  removeTelegramRecipient,
  saveTarget,
  saveTelegramLang,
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

  if (path === "/api/telegram/status") {
    if (method !== "GET") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    const tg = await getTelegramConfig(env.DB, env);
    return jsonResponse({
      configured: Boolean(tg.botToken && tg.recipients.length > 0),
      hasBotToken: Boolean(tg.botToken),
      source: tg.source,
      recipients: tg.recipients,
    });
  }

  if (path === "/api/telegram/detect") {
    if (method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    let body: { botToken?: unknown };
    try {
      body = (await request.json()) as { botToken?: unknown };
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }

    const rawToken = typeof body.botToken === "string" ? body.botToken.trim() : "";
    const existing = await getTelegramConfig(env.DB, env);
    const token = rawToken || existing.botToken;
    if (!token) {
      return jsonResponse({ error: "Bot token wajib diisi." }, 400);
    }

    const connectedIds = new Set(existing.recipients.map((r) => r.chatId));

    try {
      const meRes = await fetchFn(`https://api.telegram.org/bot${token}/getMe`);
      const meData = (await meRes.json().catch(() => null)) as {
        ok?: boolean;
        result?: { username?: string; first_name?: string };
      } | null;
      if (!meRes.ok || !meData?.ok) {
        return jsonResponse({ error: "Bot token tidak valid atau ditolak Telegram." }, 400);
      }

      const updRes = await fetchFn(`https://api.telegram.org/bot${token}/getUpdates?limit=30`);
      const updData = (await updRes.json().catch(() => null)) as {
        ok?: boolean;
        result?: Array<{
          message?: {
            chat?: {
              id?: number;
              type?: string;
              title?: string;
              username?: string;
              first_name?: string;
              last_name?: string;
            };
          };
        }>;
      } | null;

      if (!updRes.ok || !updData?.ok) {
        return jsonResponse({ error: "Gagal membaca pesan bot dari Telegram." }, 502);
      }

      const seen = new Set<string>();
      const candidates: Array<{
        chatId: string;
        displayName: string;
        username: string | null;
        type: string;
      }> = [];
      let alreadyConnectedCount = 0;

      const updates = [...(updData.result ?? [])].reverse();
      for (const u of updates) {
        const chat = u.message?.chat;
        if (!chat || chat.id === undefined) continue;
        const idStr = String(chat.id);
        if (seen.has(idStr)) continue;
        seen.add(idStr);
        if (connectedIds.has(idStr)) {
          alreadyConnectedCount++;
          continue;
        }
        const fullName = [chat.first_name, chat.last_name].filter(Boolean).join(" ").trim();
        candidates.push({
          chatId: idStr,
          displayName: chat.title || fullName || chat.username || `Chat ${idStr}`,
          username: chat.username || null,
          type: chat.type || "private",
        });
      }

      return jsonResponse({
        botUsername: meData.result?.username || null,
        botName: meData.result?.first_name || "Telegram Bot",
        candidates,
        alreadyConnectedCount,
      });
    } catch {
      return jsonResponse({ error: "Gagal menghubungi server Telegram." }, 502);
    }
  }

  if (path === "/api/telegram/lang") {
    if (method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    let body: { lang?: unknown };
    try {
      body = (await request.json()) as { lang?: unknown };
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    const lang = typeof body.lang === "string" ? body.lang.trim().slice(0, 10) : "id";
    await saveTelegramLang(env.DB, lang, nowMs);
    return jsonResponse({ ok: true, lang });
  }

  if (path === "/api/telegram/save") {
    if (method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    let body: { botToken?: unknown; chatId?: unknown; accountName?: unknown };
    try {
      body = (await request.json()) as {
        botToken?: unknown;
        chatId?: unknown;
        accountName?: unknown;
      };
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }

    const rawToken = typeof body.botToken === "string" ? body.botToken.trim() : "";
    const chatId = typeof body.chatId === "string" ? body.chatId.trim() : "";
    const accountName = typeof body.accountName === "string" ? body.accountName.trim() : "";

    const existing = await getTelegramConfig(env.DB, env);
    const token = rawToken || existing.botToken;

    if (!token || !chatId) {
      return jsonResponse({ error: "Bot token dan Chat ID wajib tersedia." }, 400);
    }

    const recipients = await addTelegramRecipient(
      env.DB,
      token,
      { chatId, accountName: accountName || chatId },
      existing.recipients,
      nowMs,
    );

    let testSent = false;
    try {
      await sendTelegramMessage(token, chatId, formatTestMessage(nowMs, existing.lang), fetchFn);
      testSent = true;
    } catch {
      testSent = false;
    }

    return jsonResponse({
      ok: true,
      recipients,
      testSent,
    });
  }

  if (path.startsWith("/api/telegram/recipients/")) {
    if (method !== "DELETE") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    const chatId = decodeURIComponent(
      path.slice("/api/telegram/recipients/".length),
    ).trim();
    if (!chatId) {
      return jsonResponse({ error: "Missing chatId" }, 400);
    }
    const existing = await getTelegramConfig(env.DB, env);
    const recipients = await removeTelegramRecipient(
      env.DB,
      chatId,
      existing.recipients,
      nowMs,
    );
    return jsonResponse({ ok: true, recipients });
  }

  if (path === "/api/test-alert") {
    if (method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }
    const tg = await getTelegramConfig(env.DB, env);
    if (!tg.botToken || tg.recipients.length === 0) {
      return jsonResponse(
        { error: "Telegram secrets (TG_BOT_TOKEN / TG_CHAT_ID) are not configured" },
        503,
      );
    }
    let sentCount = 0;
    for (const r of tg.recipients) {
      try {
        await sendTelegramMessage(
          tg.botToken,
          r.chatId,
          formatTestMessage(nowMs, tg.lang),
          fetchFn,
        );
        sentCount++;
      } catch {
        // Continue sending to other recipients
      }
    }
    if (sentCount === 0) {
      return jsonResponse({ error: "Failed to send Telegram test alert" }, 502);
    }
    return jsonResponse({ ok: true, sentCount, total: tg.recipients.length, sentAt: nowMs });
  }

  return jsonResponse({ error: "Not found" }, 404);
}
