import { describe, expect, it, vi } from "vitest";
import { checkAllTargets, checkTarget } from "../src/checker";
import type { TargetConfig } from "../src/config";

function makeTarget(overrides: Partial<TargetConfig> = {}): TargetConfig {
  return {
    id: "vps-1",
    name: "VPS 1",
    url: "https://vps1.example.com/health",
    enabled: true,
    ...overrides,
  };
}

describe("checkTarget", () => {
  it("treats 2xx as healthy and records latency before body read", async () => {
    let clock = 1000;
    const fetchFn = vi.fn<typeof fetch>(async () => {
      clock += 42;
      const res = new Response("ok", { status: 200 });
      const origText = res.text.bind(res);
      res.text = async () => {
        clock += 500;
        return origText();
      };
      return res;
    });

    const result = await checkTarget(makeTarget({ keyword: "ok" }), {
      fetchFn,
      now: () => clock,
    });

    expect(result).toEqual({
      targetId: "vps-1",
      ok: true,
      status: 200,
      latencyMs: 42,
      checkedAt: 1000,
    });
    expect(fetchFn).toHaveBeenCalledWith(
      "https://vps1.example.com/health",
      expect.objectContaining({
        method: "GET",
        redirect: "manual",
        headers: { "Cache-Control": "no-cache" },
      }),
    );
  });

  it("treats 302 redirect to login as failure (kriteria 6)", async () => {
    const fetchFn = vi.fn<typeof fetch>(
      async () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://login.example.com" },
        }),
    );

    const result = await checkTarget(makeTarget(), {
      fetchFn,
      now: () => 2000,
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe(302);
    expect(result.error).toMatch(/302/);
    expect(result.error).toMatch(/redirect/i);
    expect(fetchFn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("treats 401 Unauthorized as UP with an explanatory note", async () => {
    const fetchFn = vi.fn<typeof fetch>(
      async () => new Response("Unauthorized", { status: 401 }),
    );

    const result = await checkTarget(makeTarget(), {
      fetchFn,
      now: () => 3000,
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe(401);
    expect(result.error).toContain("401");
    expect(result.error).toMatch(/login/i);
  });

  it("respects custom expectedStatus", async () => {
    const target = makeTarget({ expectedStatus: 204 });

    const okRes = await checkTarget(target, {
      fetchFn: vi.fn<typeof fetch>(async () => new Response(null, { status: 204 })),
      now: () => 100,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.status).toBe(204);

    const failRes = await checkTarget(target, {
      fetchFn: vi.fn<typeof fetch>(async () => new Response("ok", { status: 200 })),
      now: () => 100,
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.status).toBe(200);
    expect(failRes.error).toContain("204");
  });

  it("checks keyword when configured", async () => {
    const target = makeTarget({ keyword: "healthy" });

    const okRes = await checkTarget(target, {
      fetchFn: vi.fn<typeof fetch>(
        async () => new Response('{"status":"healthy"}', { status: 200 }),
      ),
      now: () => 100,
    });
    expect(okRes.ok).toBe(true);

    const missingRes = await checkTarget(target, {
      fetchFn: vi.fn<typeof fetch>(
        async () => new Response('{"status":"degraded"}', { status: 200 }),
      ),
      now: () => 100,
    });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.error).toBe("Keyword not found");
  });

  it("times out when request stalls", async () => {
    const fetchFn = vi.fn<typeof fetch>(
      async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    );

    const result = await checkTarget(makeTarget(), {
      fetchFn,
      timeoutMs: 25,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("Timeout after 25ms");
  });

  it("times out when reading body stalls", async () => {
    const fetchFn = vi.fn<typeof fetch>(async (_input, init) => {
      const body = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            controller.error(err);
          });
        },
      });
      return new Response(body, { status: 200 });
    });

    const result = await checkTarget(makeTarget({ keyword: "ok" }), {
      fetchFn,
      timeoutMs: 25,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("Timeout after 25ms");
  });

  it("returns error on network failure", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => {
      throw new Error("DNS resolution failed");
    });

    const result = await checkTarget(makeTarget(), { fetchFn, now: () => 500 });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("DNS resolution failed");
    expect(result.checkedAt).toBe(500);
  });
});

describe("checkAllTargets", () => {
  it("skips disabled targets and caps concurrency at 6", async () => {
    const targets: TargetConfig[] = Array.from({ length: 10 }, (_, i) =>
      makeTarget({
        id: `t-${i}`,
        name: `Target ${i}`,
        url: `https://t${i}.example.com/health`,
        enabled: i !== 2 && i !== 7,
      }),
    );

    let inFlight = 0;
    let maxInFlight = 0;

    const fetchFn = vi.fn<typeof fetch>(async () => {
      inFlight++;
      if (inFlight > maxInFlight) {
        maxInFlight = inFlight;
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight--;
      return new Response("ok", { status: 200 });
    });

    const results = await checkAllTargets(targets, { fetchFn, concurrency: 6 });

    expect(results.map((r) => r.targetId)).toEqual([
      "t-0",
      "t-1",
      "t-3",
      "t-4",
      "t-5",
      "t-6",
      "t-8",
      "t-9",
    ]);
    expect(maxInFlight).toBe(6);
  });
});
