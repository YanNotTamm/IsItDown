import type { Env } from "./config";

export interface AuthResult {
  allowed: boolean;
  status: number;
  error?: string;
  email?: string;
}

export interface AuthOptions {
  fetchFn?: typeof fetch;
  nowSec?: () => number;
  jwksCacheTtlMs?: number;
  skipCache?: boolean;
}

interface JwkKey extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

interface JwksResponse {
  keys?: JwkKey[];
}

interface JwtHeader {
  alg?: string;
  kid?: string;
}

interface JwtPayload {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  email?: string;
}

const DEFAULT_JWKS_TTL_MS = 60 * 60 * 1000; // 1 hour

const jwksCache = new Map<string, { fetchedAt: number; keys: JwkKey[] }>();

export function clearJwksCache(): void {
  jwksCache.clear();
}

function normalizeTeamDomain(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("https://")) {
    return trimmed.slice("https://".length);
  }
  if (trimmed.startsWith("http://")) {
    return trimmed.slice("http://".length);
  }
  return trimmed;
}

function base64UrlToUint8Array(input: string): Uint8Array<ArrayBuffer> {
  const base64 = input.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJsonSegment<T>(segment: string): T {
  const bytes = base64UrlToUint8Array(segment);
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as T;
}

async function fetchJwksKeys(
  teamDomain: string,
  options: AuthOptions,
  forceRefresh = false,
): Promise<JwkKey[]> {
  const ttl = options.jwksCacheTtlMs ?? DEFAULT_JWKS_TTL_MS;
  const cached = !options.skipCache ? jwksCache.get(teamDomain) : undefined;
  const nowMs = Date.now();

  if (!forceRefresh && cached && nowMs - cached.fetchedAt < ttl) {
    return cached.keys;
  }

  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const certsUrl = `https://${teamDomain}/cdn-cgi/access/certs`;
  const res = await fetchFn(certsUrl, {
    method: "GET",
    headers: { Accept: "application/json" },
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch Access certs (HTTP ${res.status})`);
  }

  const data = (await res.json()) as JwksResponse;
  const keys = Array.isArray(data.keys) ? data.keys : [];

  if (!options.skipCache) {
    jwksCache.set(teamDomain, { fetchedAt: nowMs, keys });
  }

  return keys;
}

function matchesAudience(aud: string | string[] | undefined, expectedAud: string): boolean {
  if (typeof aud === "string") {
    return aud === expectedAud;
  }
  if (Array.isArray(aud)) {
    return aud.includes(expectedAud);
  }
  return false;
}

export async function verifyAccessRequest(
  request: Request,
  env: Env,
  options: AuthOptions = {},
): Promise<AuthResult> {
  if (env.DEV_BYPASS_AUTH === "true") {
    return { allowed: true, status: 200, email: "local-dev" };
  }

  const rawDomain = env.ACCESS_TEAM_DOMAIN?.trim() ?? "";
  const expectedAud = env.ACCESS_AUD?.trim() ?? "";

  if (!rawDomain || !expectedAud) {
    return {
      allowed: false,
      status: 403,
      error: "Cloudflare Access configuration is missing",
    };
  }

  const token = request.headers.get("Cf-Access-Jwt-Assertion")?.trim() ?? "";
  if (!token) {
    return {
      allowed: false,
      status: 401,
      error: "Missing Access authentication token",
    };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return {
      allowed: false,
      status: 401,
      error: "Malformed Access token",
    };
  }

  let header: JwtHeader;
  let payload: JwtPayload;
  try {
    header = decodeJsonSegment<JwtHeader>(parts[0]);
    payload = decodeJsonSegment<JwtPayload>(parts[1]);
  } catch {
    return {
      allowed: false,
      status: 401,
      error: "Invalid Access token encoding",
    };
  }

  if (header.alg !== "RS256") {
    return {
      allowed: false,
      status: 401,
      error: "Unsupported token algorithm",
    };
  }

  const teamDomain = normalizeTeamDomain(rawDomain);
  const expectedIss = `https://${teamDomain}`;
  if (payload.iss !== expectedIss) {
    return {
      allowed: false,
      status: 401,
      error: "Invalid token issuer",
    };
  }

  if (!matchesAudience(payload.aud, expectedAud)) {
    return {
      allowed: false,
      status: 401,
      error: "Invalid token audience",
    };
  }

  const nowSec = (options.nowSec ?? (() => Math.floor(Date.now() / 1000)))();
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    return {
      allowed: false,
      status: 401,
      error: "Access token expired",
    };
  }

  if (typeof payload.nbf === "number" && payload.nbf > nowSec) {
    return {
      allowed: false,
      status: 401,
      error: "Access token not yet valid",
    };
  }

  let keys: JwkKey[];
  try {
    keys = await fetchJwksKeys(teamDomain, options, false);
  } catch {
    return {
      allowed: false,
      status: 503,
      error: "Unable to verify Access keys",
    };
  }

  let matchingKey = header.kid
    ? keys.find((k) => k.kid === header.kid)
    : undefined;

  if (!matchingKey && header.kid) {
    // Key rotation: retry once with fresh JWKS.
    try {
      keys = await fetchJwksKeys(teamDomain, options, true);
      matchingKey = keys.find((k) => k.kid === header.kid);
    } catch {
      return {
        allowed: false,
        status: 503,
        error: "Unable to verify Access keys",
      };
    }
  }

  const candidates = matchingKey ? [matchingKey] : header.kid ? [] : keys;
  if (candidates.length === 0) {
    return {
      allowed: false,
      status: 401,
      error: "Matching signing key not found",
    };
  }

  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = base64UrlToUint8Array(parts[2]);
  } catch {
    return {
      allowed: false,
      status: 401,
      error: "Invalid token signature encoding",
    };
  }

  for (const jwk of candidates) {
    try {
      const cryptoKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      const valid = await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        cryptoKey,
        signature,
        signingInput,
      );
      if (valid) {
        return {
          allowed: true,
          status: 200,
          email: payload.email,
        };
      }
    } catch {
      // Try next candidate key.
    }
  }

  return {
    allowed: false,
    status: 401,
    error: "Invalid token signature",
  };
}
