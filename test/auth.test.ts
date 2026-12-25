import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearJwksCache, verifyAccessRequest } from "../src/auth";
import type { Env } from "../src/config";
import worker from "../src/index";

function toBase64Url(input: ArrayBuffer | Uint8Array | string): string {
  const bytes =
    typeof input === "string"
      ? new TextEncoder().encode(input)
      : input instanceof Uint8Array
        ? input
        : new Uint8Array(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function generateTestKeyPair() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey & {
    kid?: string;
    use?: string;
    alg?: string;
  };
  publicJwk.kid = "test-kid-1";
  publicJwk.use = "sig";
  publicJwk.alg = "RS256";
  return { privateKey: pair.privateKey, publicJwk };
}

async function signJwt(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const h = toBase64Url(JSON.stringify(header));
  const p = toBase64Url(JSON.stringify(payload));
  const data = new TextEncoder().encode(`${h}.${p}`);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, data);
  return `${h}.${p}.${toBase64Url(sig)}`;
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    ASSETS: { fetch: async () => new Response("<h1>Dashboard</h1>", { status: 200 }) } as unknown as Fetcher,
    ACCESS_TEAM_DOMAIN: "myteam.cloudflareaccess.com",
    ACCESS_AUD: "expected-aud-tag",
    ...overrides,
  };
}

describe("verifyAccessRequest (kriteria 8)", () => {
  beforeEach(() => {
    clearJwksCache();
  });

  it("rejects static asset and API requests without Access JWT", async () => {
    const env = makeEnv();
    const staticRes = await worker.fetch(
      new Request("https://monitor.example.com/"),
      env,
      {} as ExecutionContext,
    );
    expect(staticRes.status).toBe(401);

    const apiRes = await worker.fetch(
      new Request("https://monitor.example.com/api/status"),
      env,
      {} as ExecutionContext,
    );
    expect(apiRes.status).toBe(401);
  });

  it("rejects when ACCESS_TEAM_DOMAIN or ACCESS_AUD is empty", async () => {
    const env = makeEnv({ ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" });
    const result = await verifyAccessRequest(
      new Request("https://monitor.example.com/"),
      env,
    );
    expect(result.allowed).toBe(false);
    expect(result.status).toBe(403);
  });

  it("allows bypass only when DEV_BYPASS_AUTH=true", async () => {
    const env = makeEnv({ DEV_BYPASS_AUTH: "true", ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" });
    const result = await verifyAccessRequest(
      new Request("https://localhost:8787/"),
      env,
    );
    expect(result.allowed).toBe(true);
  });

  it("accepts a valid RS256 Cloudflare Access JWT", async () => {
    const { privateKey, publicJwk } = await generateTestKeyPair();
    const nowSec = 1_700_000_000;
    const jwt = await signJwt(
      privateKey,
      { alg: "RS256", kid: "test-kid-1" },
      {
        iss: "https://myteam.cloudflareaccess.com",
        aud: ["expected-aud-tag"],
        exp: nowSec + 300,
        email: "owner@example.com",
      },
    );

    const fetchFn = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 }),
    );

    const result = await verifyAccessRequest(
      new Request("https://monitor.example.com/", {
        headers: { "Cf-Access-Jwt-Assertion": jwt },
      }),
      makeEnv(),
      { fetchFn, nowSec: () => nowSec, skipCache: true },
    );

    expect(result.allowed).toBe(true);
    expect(result.email).toBe("owner@example.com");
  });

  it("rejects expired JWT, wrong aud, and wrong iss", async () => {
    const { privateKey, publicJwk } = await generateTestKeyPair();
    const nowSec = 1_700_000_000;
    const fetchFn = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 }),
    );

    const cases = [
      { iss: "https://myteam.cloudflareaccess.com", aud: "expected-aud-tag", exp: nowSec - 1 },
      { iss: "https://myteam.cloudflareaccess.com", aud: "wrong-aud", exp: nowSec + 300 },
      { iss: "https://evil.cloudflareaccess.com", aud: "expected-aud-tag", exp: nowSec + 300 },
    ];

    for (const payload of cases) {
      const jwt = await signJwt(privateKey, { alg: "RS256", kid: "test-kid-1" }, payload);
      const result = await verifyAccessRequest(
        new Request("https://monitor.example.com/", {
          headers: { "Cf-Access-Jwt-Assertion": jwt },
        }),
        makeEnv(),
        { fetchFn, nowSec: () => nowSec, skipCache: true },
      );
      expect(result.allowed).toBe(false);
      expect(result.status).toBe(401);
    }
  });
});
