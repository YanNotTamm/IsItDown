import type { CheckResult } from "./checker";
import type { TargetConfig } from "./config";

export type TargetStatus = "UP" | "DOWN";

export interface TargetState {
  targetId: string;
  status: TargetStatus;
  fail: number;
  ok: number;
  since: number | null;
  lastChecked: number;
  lastError: string | null;
  latencyMs: number | null;
}

export type TransitionAction =
  | { type: "NONE" }
  | { type: "OPEN_INCIDENT_AND_ALERT_DOWN"; startedAt: number; error: string }
  | { type: "CLOSE_INCIDENT_AND_ALERT_UP"; recoveredAt: number; durationMs: number };

export interface EvaluationResult {
  nextState: TargetState;
  action: TransitionAction;
}

export function evaluateTarget(
  prevState: TargetState | undefined,
  result: CheckResult,
): EvaluationResult {
  const current: TargetState = prevState ?? {
    targetId: result.targetId,
    status: "UP",
    fail: 0,
    ok: 0,
    since: null,
    lastChecked: result.checkedAt,
    lastError: null,
    latencyMs: null,
  };

  if (current.status === "UP") {
    if (result.ok) {
      return {
        nextState: {
          targetId: result.targetId,
          status: "UP",
          fail: 0,
          ok: 0,
          since: null,
          lastChecked: result.checkedAt,
          lastError: result.error ?? null,
          latencyMs: result.latencyMs,
        },
        action: { type: "NONE" },
      };
    }

    const error = result.error ?? "Unknown error";

    if (current.fail === 0) {
      return {
        nextState: {
          targetId: result.targetId,
          status: "UP",
          fail: 1,
          ok: 0,
          since: result.checkedAt,
          lastChecked: result.checkedAt,
          lastError: error,
          latencyMs: result.latencyMs,
        },
        action: { type: "NONE" },
      };
    }

    const startedAt = current.since ?? result.checkedAt;
    return {
      nextState: {
        targetId: result.targetId,
        status: "DOWN",
        fail: current.fail + 1,
        ok: 0,
        since: startedAt,
        lastChecked: result.checkedAt,
        lastError: error,
        latencyMs: result.latencyMs,
      },
      action: {
        type: "OPEN_INCIDENT_AND_ALERT_DOWN",
        startedAt,
        error,
      },
    };
  }

  // current.status === "DOWN"
  if (!result.ok) {
    const error = result.error ?? "Unknown error";
    return {
      nextState: {
        targetId: result.targetId,
        status: "DOWN",
        fail: current.fail + 1,
        ok: 0,
        since: current.since,
        lastChecked: result.checkedAt,
        lastError: error,
        latencyMs: result.latencyMs,
      },
      action: { type: "NONE" },
    };
  }

  if (current.ok === 0) {
    return {
      nextState: {
        targetId: result.targetId,
        status: "DOWN",
        fail: current.fail,
        ok: 1,
        since: current.since,
        lastChecked: result.checkedAt,
        lastError: null,
        latencyMs: result.latencyMs,
      },
      action: { type: "NONE" },
    };
  }

  const durationMs =
    current.since !== null ? Math.max(0, result.checkedAt - current.since) : 0;

  return {
    nextState: {
      targetId: result.targetId,
      status: "UP",
      fail: 0,
      ok: 0,
      since: null,
      lastChecked: result.checkedAt,
      lastError: result.error ?? null,
      latencyMs: result.latencyMs,
    },
    action: {
      type: "CLOSE_INCIDENT_AND_ALERT_UP",
      recoveredAt: result.checkedAt,
      durationMs,
    },
  };
}

export function findStaleTargetIds(
  existingStates: TargetState[],
  configuredTargets: TargetConfig[],
): string[] {
  const activeIds = new Set(
    configuredTargets.filter((t) => t.enabled).map((t) => t.id),
  );
  return existingStates
    .filter((state) => !activeIds.has(state.targetId))
    .map((state) => state.targetId);
}
