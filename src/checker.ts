import type { TargetConfig } from "./config";

export interface CheckResult {
  targetId: string;
  ok: boolean;
  status?: number;
  latencyMs: number;
  error?: string;
  checkedAt: number;
}

export interface CheckerOptions {
  concurrency?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  now?: () => number;
}

const DEFAULT_CONCURRENCY = 6;
const DEFAULT_TIMEOUT_MS = 10_000;

function isStatusHealthy(status: number, expectedStatus?: number): boolean {
  if (expectedStatus !== undefined) {
    return status === expectedStatus;
  }
  return (status >= 200 && status < 300) || status === 401;
}

const HTTP_STATUS_HINTS: Record<number, string> = {
  301: "pindah permanen / redirect",
  302: "redirect ke halaman lain (mis. login)",
  303: "redirect ke halaman lain",
  307: "redirect sementara",
  308: "redirect permanen",
  400: "permintaan tidak valid",
  401: "server hidup, hanya butuh login",
  403: "akses ditolak / terblokir firewall",
  404: "halaman/endpoint tidak ditemukan",
  405: "metode GET tidak diizinkan",
  408: "server terlalu lama merespons",
  429: "terlalu banyak permintaan (rate limit)",
  500: "error internal di aplikasi server",
  501: "fitur belum didukung server",
  502: "gateway gagal terhubung ke server asal",
  503: "server sedang sibuk / maintenance",
  504: "gateway timeout menunggu server asal",
  520: "Cloudflare menerima balasan tidak dikenal dari server",
  521: "server asal mati / menolak koneksi (Web server down)",
  522: "koneksi dari Cloudflare ke server timeout",
  523: "server asal tidak dapat dijangkau (unreachable)",
  524: "server asal terlalu lama membalas (timeout)",
  525: "SSL handshake gagal antara Cloudflare & server",
  526: "sertifikat SSL server asal tidak valid",
  530: "origin/tunnel Cloudflare mati atau DNS origin bermasalah",
};

function describeHttpStatus(status: number): string {
  const hint = HTTP_STATUS_HINTS[status];
  if (hint) {
    return hint;
  }
  if (status >= 300 && status < 400) {
    return "redirect ke halaman lain";
  }
  if (status >= 400 && status < 500) {
    return "error permintaan / izin dari server";
  }
  if (status >= 500 && status < 600) {
    return "error internal / gangguan di server";
  }
  return "status tidak sesuai";
}

function formatStatusError(status: number, expectedStatus?: number): string {
  const hint = describeHttpStatus(status);
  if (expectedStatus !== undefined) {
    return `HTTP ${status} (${hint}; diharapkan ${expectedStatus})`;
  }
  return `HTTP ${status} (${hint})`;
}

function formatFetchError(err: unknown, timeoutMs: number): string {
  if (err instanceof Error) {
    if (err.name === "AbortError") {
      return `Timeout after ${timeoutMs}ms (server tidak membalas tepat waktu)`;
    }
    const msg = err.message || err.name;
    if (/dns|enotfound|name not resolved/i.test(msg)) {
      return `${msg} (domain tidak ditemukan di DNS)`;
    }
    if (/econnrefused|connection refused/i.test(msg)) {
      return `${msg} (koneksi ditolak — layanan server mati)`;
    }
    if (/certificate|ssl|tls/i.test(msg)) {
      return `${msg} (masalah sertifikat SSL/TLS)`;
    }
    return msg;
  }
  return String(err);
}

async function cancelBodySafely(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // Ignore body cancellation errors so check outcome is preserved.
  }
}

export async function checkTarget(
  target: TargetConfig,
  options: CheckerOptions = {},
): Promise<CheckResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());

  const startTime = now();
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  let latencyMs = 0;

  try {
    const res = await fetchFn(target.url, {
      method: "GET",
      redirect: "manual",
      headers: { "Cache-Control": "no-cache" },
      signal: controller.signal,
    });

    latencyMs = Math.max(0, Math.round(now() - startTime));

    if (!isStatusHealthy(res.status, target.expectedStatus)) {
      await cancelBodySafely(res);
      return {
        targetId: target.id,
        ok: false,
        status: res.status,
        latencyMs,
        error: formatStatusError(res.status, target.expectedStatus),
        checkedAt: startTime,
      };
    }

    if (target.keyword && target.keyword.length > 0) {
      const bodyText = await res.text();
      if (!bodyText.includes(target.keyword)) {
        return {
          targetId: target.id,
          ok: false,
          status: res.status,
          latencyMs,
          error: "Keyword not found",
          checkedAt: startTime,
        };
      }
    } else {
      await cancelBodySafely(res);
    }

    return {
      targetId: target.id,
      ok: true,
      status: res.status,
      latencyMs,
      error:
        res.status === 401
          ? `HTTP 401 (UP — ${describeHttpStatus(401)})`
          : undefined,
      checkedAt: startTime,
    };
  } catch (err) {
    if (latencyMs === 0) {
      latencyMs = Math.max(0, Math.round(now() - startTime));
    }
    return {
      targetId: target.id,
      ok: false,
      latencyMs,
      error: formatFetchError(err, timeoutMs),
      checkedAt: startTime,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkAllTargets(
  targets: TargetConfig[],
  options: CheckerOptions = {},
): Promise<CheckResult[]> {
  const activeTargets = targets.filter((t) => t.enabled);
  if (activeTargets.length === 0) {
    return [];
  }

  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, activeTargets.length),
  );
  const results = new Array<CheckResult>(activeTargets.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (true) {
      const index = nextIndex++;
      if (index >= activeTargets.length) {
        return;
      }
      results[index] = await checkTarget(activeTargets[index], options);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}
