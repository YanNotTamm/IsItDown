import { describe, expect, it } from "vitest";
import type { CheckResult } from "../src/checker";
import type { TargetConfig } from "../src/config";
import {
  evaluateTarget,
  findStaleTargetIds,
  type TargetState,
} from "../src/evaluate";

const TWO_MIN = 120_000;

function makeResult(
  ok: boolean,
  checkedAt: number,
  overrides: Partial<CheckResult> = {},
): CheckResult {
  return {
    targetId: "vps-1",
    ok,
    latencyMs: ok ? 50 : 1000,
    error: ok ? undefined : "HTTP 503",
    checkedAt,
    ...overrides,
  };
}

describe("evaluateTarget", () => {
  it("opens one DOWN incident on 2nd consecutive failure (kriteria 1)", () => {
    const t0 = 1_700_000_000_000;
    const t1 = t0 + TWO_MIN;

    // 1st failure: new target starts as UP, no alert yet
    const first = evaluateTarget(undefined, makeResult(false, t0, { error: "Timeout" }));
    expect(first.action).toEqual({ type: "NONE" });
    expect(first.nextState).toEqual({
      targetId: "vps-1",
      status: "UP",
      fail: 1,
      ok: 0,
      since: t0,
      lastChecked: t0,
      lastError: "Timeout",
      latencyMs: 1000,
    });

    // 2nd consecutive failure: becomes DOWN with startedAt from 1st failure
    const second = evaluateTarget(
      first.nextState,
      makeResult(false, t1, { error: "HTTP 503" }),
    );
    expect(second.action).toEqual({
      type: "OPEN_INCIDENT_AND_ALERT_DOWN",
      startedAt: t0,
      error: "HTTP 503",
    });
    expect(second.nextState.status).toBe("DOWN");
    expect(second.nextState.fail).toBe(2);
    expect(second.nextState.ok).toBe(0);
    expect(second.nextState.since).toBe(t0);
  });

  it("does not emit duplicate alerts while down for 30 minutes (kriteria 2)", () => {
    let ts = 1_700_000_000_000;
    let state: TargetState | undefined;
    let downAlerts = 0;
    let upAlerts = 0;

    // 15 cycles * 2 min = 30 minutes
    for (let i = 0; i < 15; i++) {
      const evalRes = evaluateTarget(state, makeResult(false, ts));
      state = evalRes.nextState;
      if (evalRes.action.type === "OPEN_INCIDENT_AND_ALERT_DOWN") downAlerts++;
      if (evalRes.action.type === "CLOSE_INCIDENT_AND_ALERT_UP") upAlerts++;
      ts += TWO_MIN;
    }

    expect(downAlerts).toBe(1);
    expect(upAlerts).toBe(0);
    expect(state?.status).toBe("DOWN");
    expect(state?.fail).toBe(15);
  });

  it("recovers with duration after 2 consecutive successes and resets on failure (kriteria 3)", () => {
    const t0 = 1_700_000_000_000;
    let state = evaluateTarget(undefined, makeResult(false, t0)).nextState;
    state = evaluateTarget(state, makeResult(false, t0 + TWO_MIN)).nextState;
    expect(state.status).toBe("DOWN");

    // 1st success: still DOWN, ok=1
    const ok1 = evaluateTarget(state, makeResult(true, t0 + 2 * TWO_MIN));
    expect(ok1.action).toEqual({ type: "NONE" });
    expect(ok1.nextState.status).toBe("DOWN");
    expect(ok1.nextState.ok).toBe(1);

    // Failure resets ok count to 0
    const failAgain = evaluateTarget(ok1.nextState, makeResult(false, t0 + 3 * TWO_MIN));
    expect(failAgain.action).toEqual({ type: "NONE" });
    expect(failAgain.nextState.status).toBe("DOWN");
    expect(failAgain.nextState.ok).toBe(0);

    // 1st success again
    const ok2 = evaluateTarget(failAgain.nextState, makeResult(true, t0 + 4 * TWO_MIN));
    expect(ok2.action).toEqual({ type: "NONE" });
    expect(ok2.nextState.status).toBe("DOWN");
    expect(ok2.nextState.ok).toBe(1);

    // 2nd consecutive success -> UP with accurate duration from t0
    const recoveredAt = t0 + 5 * TWO_MIN;
    const ok3 = evaluateTarget(ok2.nextState, makeResult(true, recoveredAt));
    expect(ok3.action).toEqual({
      type: "CLOSE_INCIDENT_AND_ALERT_UP",
      recoveredAt,
      durationMs: 5 * TWO_MIN,
    });
    expect(ok3.nextState).toEqual({
      targetId: "vps-1",
      status: "UP",
      fail: 0,
      ok: 0,
      since: null,
      lastChecked: recoveredAt,
      lastError: null,
      latencyMs: 50,
    });
  });

  it("does not alert on single cycle failure followed by success (kriteria 4)", () => {
    const t0 = 1_700_000_000_000;
    const fail1 = evaluateTarget(undefined, makeResult(false, t0));
    expect(fail1.action).toEqual({ type: "NONE" });
    expect(fail1.nextState.fail).toBe(1);

    const recovered = evaluateTarget(fail1.nextState, makeResult(true, t0 + TWO_MIN));
    expect(recovered.action).toEqual({ type: "NONE" });
    expect(recovered.nextState).toEqual({
      targetId: "vps-1",
      status: "UP",
      fail: 0,
      ok: 0,
      since: null,
      lastChecked: t0 + TWO_MIN,
      lastError: null,
      latencyMs: 50,
    });
  });
});

describe("findStaleTargetIds", () => {
  it("returns targets that were removed or disabled", () => {
    const configured: TargetConfig[] = [
      { id: "active", name: "Active", url: "https://a.example.com", enabled: true },
      { id: "disabled", name: "Disabled", url: "https://b.example.com", enabled: false },
    ];
    const existing: TargetState[] = [
      {
        targetId: "active",
        status: "UP",
        fail: 0,
        ok: 0,
        since: null,
        lastChecked: 1000,
        lastError: null,
        latencyMs: 20,
      },
      {
        targetId: "disabled",
        status: "DOWN",
        fail: 3,
        ok: 0,
        since: 900,
        lastChecked: 1000,
        lastError: "HTTP 500",
        latencyMs: 100,
      },
      {
        targetId: "removed",
        status: "UP",
        fail: 0,
        ok: 0,
        since: null,
        lastChecked: 1000,
        lastError: null,
        latencyMs: 30,
      },
    ];

    expect(findStaleTargetIds(existing, configured)).toEqual(["disabled", "removed"]);
  });
});
