import { handleApiRequest } from "./api";
import { verifyAccessRequest } from "./auth";
import { checkAllTargets } from "./checker";
import { TARGETS, type Env, type TargetConfig, validateTargets } from "./config";
import { evaluateTarget, findStaleTargetIds, type TargetState } from "./evaluate";
import {
  formatDownMessage,
  formatRecoveryMessage,
  pingHeartbeat,
  sendTelegramMessage,
} from "./notify";
import {
  cleanupOldData,
  type ClosedIncident,
  commitCycle,
  deleteOutboxItem,
  getPendingOutbox,
  getTelegramConfig,
  loadTargets,
  loadTargetStates,
  type NewIncident,
  type NewOutboxMessage,
} from "./store";

export interface CycleOptions {
  targets?: TargetConfig[];
  fetchFn?: typeof fetch;
  now?: () => number;
}

export interface CycleReport {
  checkedCount: number;
  outboxPending: number;
  outboxSent: number;
  heartbeatSent: boolean;
  cleanupRan: boolean;
}

function isDailyCleanupWindow(nowMs: number): boolean {
  const date = new Date(nowMs);
  return date.getUTCHours() === 0 && date.getUTCMinutes() < 2;
}

export async function runMonitorCycle(
  env: Env,
  options: CycleOptions = {},
): Promise<CycleReport> {
  const targets = options.targets ?? (await loadTargets(env.DB));
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const nowMs = now();

  // Validate target configuration before touching DB or network.
  validateTargets(targets);

  // Step 1: Read existing state. If this fails, abort cycle (never treat as empty).
  const [existingStates, tgConfig] = await Promise.all([
    loadTargetStates(env.DB),
    getTelegramConfig(env.DB, env),
  ]);
  const stateMap = new Map(existingStates.map((s) => [s.targetId, s]));
  const targetMap = new Map(targets.map((t) => [t.id, t]));

  // Step 2: Check all enabled targets.
  const checks = await checkAllTargets(targets, { fetchFn, now });

  // Evaluate transitions and stale targets.
  const nextStates: TargetState[] = [];
  const newIncidents: NewIncident[] = [];
  const closedIncidents: ClosedIncident[] = [];
  const outboxMessages: NewOutboxMessage[] = [];

  for (const result of checks) {
    const prev = stateMap.get(result.targetId);
    const evaluated = evaluateTarget(prev, result);
    nextStates.push(evaluated.nextState);

    const target = targetMap.get(result.targetId);
    if (!target) continue;

    if (evaluated.action.type === "OPEN_INCIDENT_AND_ALERT_DOWN") {
      newIncidents.push({
        targetId: result.targetId,
        startedAt: evaluated.action.startedAt,
        error: evaluated.action.error,
      });
      outboxMessages.push({
        message: formatDownMessage(
          target,
          evaluated.action.startedAt,
          evaluated.action.error,
          tgConfig.lang,
        ),
        createdAt: nowMs,
      });
    } else if (evaluated.action.type === "CLOSE_INCIDENT_AND_ALERT_UP") {
      closedIncidents.push({
        targetId: result.targetId,
        endedAt: evaluated.action.recoveredAt,
      });
      outboxMessages.push({
        message: formatRecoveryMessage(
          target,
          evaluated.action.recoveredAt,
          evaluated.action.durationMs,
          tgConfig.lang,
        ),
        createdAt: nowMs,
      });
    }
  }

  const staleTargetIds = findStaleTargetIds(existingStates, targets);

  // Step 3: Persist state, checks, hourly, incidents, and outbox in ONE db.batch().
  await commitCycle(env.DB, {
    nextStates,
    checks,
    newIncidents,
    closedIncidents,
    staleTargetIds,
    outboxMessages,
    nowMs,
  });

  // Step 4: Drain outbox oldest-first. Stop on first failure without deleting or pinging heartbeat.
  const pendingOutbox = await getPendingOutbox(env.DB);
  let outboxSent = 0;
  let outboxRemaining = pendingOutbox.length;

  for (const item of pendingOutbox) {
    if (!tgConfig.botToken || tgConfig.recipients.length === 0) {
      // Telegram not configured yet; leave queued until secrets exist.
      break;
    }

    try {
      for (const recipient of tgConfig.recipients) {
        await sendTelegramMessage(tgConfig.botToken, recipient.chatId, item.message, fetchFn);
      }
      await deleteOutboxItem(env.DB, item.id);
      outboxSent++;
      outboxRemaining--;
    } catch {
      // Stop immediately; retry remaining messages on next cycle.
      break;
    }
  }

  // Daily cleanup (once per day around 00:00 UTC)
  let cleanupRan = false;
  if (isDailyCleanupWindow(nowMs)) {
    await cleanupOldData(env.DB, nowMs);
    cleanupRan = true;
  }

  // Step 5: Ping heartbeat ONLY when cycle succeeded AND outbox is completely empty.
  let heartbeatSent = false;
  if (outboxRemaining === 0 && env.HEARTBEAT_URL) {
    await pingHeartbeat(env.HEARTBEAT_URL, fetchFn);
    heartbeatSent = true;
  }

  return {
    checkedCount: checks.length,
    outboxPending: outboxRemaining,
    outboxSent,
    heartbeatSent,
    cleanupRan,
  };
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const auth = await verifyAccessRequest(request, env);
    if (!auth.allowed) {
      return new Response(
        JSON.stringify({ error: auth.error ?? "Unauthorized" }),
        {
          status: auth.status,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          },
        },
      );
    }

    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return handleApiRequest(request, env);
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    await runMonitorCycle(env);
  },
} satisfies ExportedHandler<Env>;
