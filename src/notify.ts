import type { TargetConfig } from "./config";

const MAX_TELEGRAM_LENGTH = 4000;
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 5_000;
const DEFAULT_TELEGRAM_TIMEOUT_MS = 10_000;

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatWibTime(epochMs: number): string {
  const wib = new Date(epochMs + WIB_OFFSET_MS);
  const year = wib.getUTCFullYear();
  const month = pad2(wib.getUTCMonth() + 1);
  const day = pad2(wib.getUTCDate());
  const hour = pad2(wib.getUTCHours());
  const minute = pad2(wib.getUTCMinutes());
  const second = pad2(wib.getUTCSeconds());
  return `${year}-${month}-${day} ${hour}:${minute}:${second} WIB`;
}

export function formatDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) {
    return `${days}h ${hours}j ${minutes}m`;
  }
  if (hours > 0) {
    return `${hours}j ${minutes}m`;
  }
  return `${minutes}m ${seconds}d`;
}

const ALERT_STRINGS: Record<
  string,
  {
    downTitle: string;
    upTitle: string;
    testTitle: string;
    url: string;
    firstFail: string;
    cause: string;
    actions: string;
    downFooter: string;
    duration: string;
    recoveredAt: string;
    notes: string;
    upNote: string;
    testBody: string;
    testTime: string;
    testFooter: string;
    advice530: string;
    advice521: string;
    advice5xx: string;
    adviceSsl: string;
    advice404: string;
    advice403: string;
    advice3xx: string;
    adviceTimeout: string;
    adviceDns: string;
    adviceKeyword: string;
    adviceDefault: string;
  }
> = {
  id: {
    downTitle: "SERVER DOWN",
    upTitle: "SERVER PULIH",
    testTitle: "TES ALERT",
    url: "URL",
    firstFail: "Gagal pertama",
    cause: "Penyebab",
    actions: "Saran tindakan",
    downFooter: "Monitor: Is-It-Down? (cek ulang tiap 2 menit)",
    duration: "Durasi gangguan",
    recoveredAt: "Pulih pada",
    notes: "Catatan",
    upNote: "• Layanan sudah kembali merespons normal (2x cek berturut-turut).\n• Jika sering berulang, cek log sistem & resource server.",
    testBody: "Koneksi bot Telegram berfungsi dengan baik.",
    testTime: "Waktu uji",
    testFooter: "Alert otomatis dikirim saat server gagal 2x berturut-turut (DOWN) dan saat pulih 2x berturut-turut (PULIH).",
    advice530: "• Cek apakah server/VPS hidup dan terkoneksi internet.\n• Restart Cloudflare Tunnel (<code>systemctl status cloudflared</code>).\n• Periksa DNS origin di Cloudflare.",
    advice521: "• Pastikan web server (Nginx/Apache/aaPanel) berjalan.\n• Cek port 80/443 tidak tertutup firewall.",
    advice5xx: "• Cek status backend/container & penggunaan CPU/RAM/disk.\n• Periksa log error web server dan restart layanan jika hang.",
    adviceSsl: "• Periksa masa berlaku sertifikat SSL.\n• Pastikan mode SSL di Cloudflare sesuai (Full / Full Strict).",
    advice404: "• Pastikan URL endpoint benar dan masih tersedia.\n• Cek konfigurasi route/vhost di web server.",
    advice403: "• Cek aturan WAF/firewall agar tidak memblokir monitor.",
    advice3xx: "• Server mengalihkan ke halaman lain (mis. login).\n• Gunakan endpoint <code>/health</code> yang membalas HTTP 200.",
    adviceTimeout: "• Server tidak membalas dalam 10 detik.\n• Cek beban CPU/RAM, jaringan, dan status web server.",
    adviceDns: "• Periksa record DNS domain dan status nameserver Cloudflare.",
    adviceKeyword: "• Server membalas 2xx, tetapi keyword tidak ditemukan di isi halaman.",
    adviceDefault: "• Cek status server via SSH/console dan periksa log layanan terkait.",
  },
  ms: {
    downTitle: "PELAYAN DOWN",
    upTitle: "PELAYAN PULIH",
    testTitle: "UJIAN AMARAN",
    url: "URL",
    firstFail: "Gagal pertama",
    cause: "Punca",
    actions: "Cadangan tindakan",
    downFooter: "Pemantau: Is-It-Down? (semak semula setiap 2 minit)",
    duration: "Tempoh gangguan",
    recoveredAt: "Pulih pada",
    notes: "Nota",
    upNote: "• Perkhidmatan kembali normal (2x semakan berturut-turut).\n• Jika berulang, semak log sistem & sumber pelayan.",
    testBody: "Sambungan bot Telegram berfungsi dengan baik.",
    testTime: "Masa ujian",
    testFooter: "Amaran automatik dihantar apabila gagal 2x berturut-turut (DOWN) dan pulih 2x (PULIH).",
    advice530: "• Semak pelayan & sambungan internet.\n• Mulakan semula Cloudflare Tunnel.\n• Semak DNS origin di Cloudflare.",
    advice521: "• Pastikan pelayan web sedang berjalan dan port 80/443 terbuka.",
    advice5xx: "• Semak CPU/RAM/disk dan log ralat pelayan.",
    adviceSsl: "• Semak kesahihan sijil SSL dan mod SSL Cloudflare.",
    advice404: "• Pastikan URL endpoint betul dan wujud.",
    advice403: "• Semak peraturan WAF/firewall.",
    advice3xx: "• Pelayan mengubah hala. Gunakan endpoint <code>/health</code>.",
    adviceTimeout: "• Pelayan tidak membalas dalam 10 saat.",
    adviceDns: "• Semak rekod DNS domain.",
    adviceKeyword: "• Kata kunci tidak ditemui dalam respons.",
    adviceDefault: "• Semak status pelayan melalui SSH/konsol.",
  },
  en: {
    downTitle: "SERVER DOWN",
    upTitle: "SERVER RECOVERED",
    testTitle: "TEST ALERT",
    url: "URL",
    firstFail: "First failure",
    cause: "Cause",
    actions: "Suggested actions",
    downFooter: "Monitor: Is-It-Down? (re-checks every 2 minutes)",
    duration: "Downtime",
    recoveredAt: "Recovered at",
    notes: "Notes",
    upNote: "• Service is responding normally again (2 consecutive checks).\n• If this repeats, inspect system logs and server resources.",
    testBody: "Telegram bot connection is working properly.",
    testTime: "Test time",
    testFooter: "Alerts fire automatically after 2 consecutive failures (DOWN) and 2 consecutive successes (RECOVERED).",
    advice530: "• Verify the server/VPS is online and reachable.\n• Restart Cloudflare Tunnel (<code>systemctl status cloudflared</code>).\n• Check origin DNS records in Cloudflare.",
    advice521: "• Ensure the web server (Nginx/Apache) is running.\n• Check ports 80/443 are open in the firewall.",
    advice5xx: "• Check backend/container status and CPU/RAM/disk usage.\n• Review web server error logs and restart if hung.",
    adviceSsl: "• Check SSL certificate expiration.\n• Verify Cloudflare SSL mode (Full / Full Strict).",
    advice404: "• Verify the monitored URL/endpoint exists.\n• Check vhost/route configuration.",
    advice403: "• Check WAF/firewall rules so the monitor is not blocked.",
    advice3xx: "• Server redirected (e.g. to a login page).\n• Use a lightweight <code>/health</code> endpoint returning HTTP 200.",
    adviceTimeout: "• Server did not respond within 10 seconds.\n• Check CPU/RAM load, network, and web server health.",
    adviceDns: "• Verify domain DNS records and Cloudflare nameservers.",
    adviceKeyword: "• Server returned 2xx, but the required keyword was missing.",
    adviceDefault: "• Check server status via SSH/console and review service logs.",
  },
};

function getAlertLocale(lang?: string) {
  if (lang && ALERT_STRINGS[lang]) return ALERT_STRINGS[lang];
  return ALERT_STRINGS.en;
}

function getActionAdvice(error: string, lang?: string): string {
  const s = getAlertLocale(lang);
  if (/\bHTTP\s+530\b/i.test(error)) return s.advice530;
  if (/\bHTTP\s+521\b/i.test(error)) return s.advice521;
  if (/\bHTTP\s+52[56]\b|ssl|tls|certificate/i.test(error)) return s.adviceSsl;
  if (/\bHTTP\s+5(0[0234]|2[234])\b/i.test(error)) return s.advice5xx;
  if (/\bHTTP\s+404\b/i.test(error)) return s.advice404;
  if (/\bHTTP\s+403\b/i.test(error)) return s.advice403;
  if (/\bHTTP\s+30[12378]\b|redirect/i.test(error)) return s.advice3xx;
  if (/timeout|aborted/i.test(error)) return s.adviceTimeout;
  if (/dns|enotfound|name not resolved/i.test(error)) return s.adviceDns;
  if (/keyword/i.test(error)) return s.adviceKeyword;
  return s.adviceDefault;
}

function truncateHtmlSafe(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  const sliced = text.slice(0, maxLength - 3);
  const lastAmp = sliced.lastIndexOf("&");
  const lastSemi = sliced.lastIndexOf(";");
  const safeSlice = lastAmp > lastSemi ? sliced.slice(0, lastAmp) : sliced;
  return `${safeSlice}...`;
}

function fitMessageLimit(prefix: string, body: string, suffix: string): string {
  const full = `${prefix}${body}${suffix}`;
  if (full.length <= MAX_TELEGRAM_LENGTH) {
    return full;
  }
  const available = Math.max(0, MAX_TELEGRAM_LENGTH - prefix.length - suffix.length);
  return `${prefix}${truncateHtmlSafe(body, available)}${suffix}`;
}

export function formatDownMessage(
  target: TargetConfig,
  startedAt: number,
  error: string,
  lang = "id",
): string {
  const loc = getAlertLocale(lang);
  const safeName = escapeHtml(target.name);
  const safeUrl = escapeHtml(target.url);
  const safeError = escapeHtml(error);
  const timeText = escapeHtml(formatWibTime(startedAt));
  const advice = getActionAdvice(error, lang);

  const header =
    `<b>🔴 ${loc.downTitle}: ${safeName}</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `<b>${loc.url}:</b> ${safeUrl}\n` +
    `<b>${loc.firstFail}:</b> ${timeText}\n` +
    `<b>${loc.cause}:</b> `;
  const footer =
    `\n\n<b>${loc.actions}:</b>\n${advice}\n\n` +
    `<i>${loc.downFooter}</i>`;

  return fitMessageLimit(header, safeError, footer);
}

export function formatRecoveryMessage(
  target: TargetConfig,
  recoveredAt: number,
  durationMs: number,
  lang = "id",
): string {
  const loc = getAlertLocale(lang);
  const safeName = escapeHtml(target.name);
  const safeUrl = escapeHtml(target.url);
  const durationText = escapeHtml(formatDuration(durationMs));
  const timeText = escapeHtml(formatWibTime(recoveredAt));

  const header =
    `<b>🟢 ${loc.upTitle}: ${safeName}</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `<b>${loc.url}:</b> ${safeUrl}\n` +
    `<b>${loc.duration}:</b> ${durationText}\n` +
    `<b>${loc.recoveredAt}:</b> `;
  const footer =
    `\n\n<b>${loc.notes}:</b>\n${loc.upNote}\n\n` +
    `<i>Monitor: Is-It-Down?</i>`;

  return fitMessageLimit(header, timeText, footer);
}

export function formatTestMessage(nowMs: number, lang = "id"): string {
  const loc = getAlertLocale(lang);
  const timeText = escapeHtml(formatWibTime(nowMs));
  return (
    `<b>🧪 ${loc.testTitle} — Is-It-Down?</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `${loc.testBody}\n` +
    `<b>${loc.testTime}:</b> ${timeText}\n\n` +
    `<i>${loc.testFooter}</i>`
  );
}

export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  htmlMessage: string,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<void> {
  if (!botToken || !chatId) {
    throw new Error("Telegram configuration is missing");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TELEGRAM_TIMEOUT_MS);

  try {
    const endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: htmlMessage,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Telegram API returned HTTP ${res.status}`);
    }

    const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
    if (data !== null && data.ok === false) {
      throw new Error("Telegram API rejected the message");
    }
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("Telegram API request timed out");
    }
    if (err instanceof Error && err.message.startsWith("Telegram API")) {
      throw err;
    }
    // Never include botToken or endpoint URL in thrown error messages.
    throw new Error("Failed to send Telegram message");
  } finally {
    clearTimeout(timer);
  }
}

export async function pingHeartbeat(
  heartbeatUrl: string,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<void> {
  if (!heartbeatUrl) {
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_HEARTBEAT_TIMEOUT_MS);

  try {
    const res = await fetchFn(heartbeatUrl, {
      method: "GET",
      headers: { "Cache-Control": "no-cache" },
      signal: controller.signal,
    });
    await res.body?.cancel().catch(() => {});

    if (!res.ok) {
      throw new Error(`Heartbeat endpoint returned HTTP ${res.status}`);
    }
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("Heartbeat ping timed out");
    }
    if (err instanceof Error && err.message.startsWith("Heartbeat endpoint")) {
      throw err;
    }
    // Never include heartbeatUrl in thrown error messages.
    throw new Error("Failed to ping heartbeat endpoint");
  } finally {
    clearTimeout(timer);
  }
}
