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

function getActionAdvice(error: string): string {
  const s = error;
  if (/\bHTTP\s+530\b/i.test(s)) {
    return "• Cek apakah server/VPS hidup dan terkoneksi internet.\n• Restart layanan Cloudflare Tunnel (<code>systemctl status cloudflared</code>).\n• Periksa konfigurasi DNS origin di Cloudflare.";
  }
  if (/\bHTTP\s+521\b/i.test(s)) {
    return "• Pastikan web server (Nginx/Apache/aaPanel) berjalan.\n• Cek port 80/443 tidak tertutup firewall.\n• Periksa apakah layanan baru saja crash/restart.";
  }
  if (/\bHTTP\s+52[234]\b/i.test(s)) {
    return "• Cek beban CPU/RAM/disk di server.\n• Pastikan IP/firewall tidak memblokir koneksi Cloudflare.\n• Cek koneksi jaringan ISP atau datacenter server.";
  }
  if (/\bHTTP\s+52[56]\b|ssl|tls|certificate/i.test(s)) {
    return "• Periksa masa berlaku sertifikat SSL (Let's Encrypt/Origin Cert).\n• Pastikan mode SSL di Cloudflare sesuai (Full / Full Strict).";
  }
  if (/\bHTTP\s+50[234]\b/i.test(s)) {
    return "• Cek status backend/container/PHP/Node di belakang reverse proxy.\n• Periksa log error web server & penggunaan RAM/disk.\n• Restart layanan aplikasi jika hang.";
  }
  if (/\bHTTP\s+500\b/i.test(s)) {
    return "• Cek log error aplikasi di server.\n• Pastikan koneksi database dan disk tidak penuh.";
  }
  if (/\bHTTP\s+404\b/i.test(s)) {
    return "• Pastikan URL endpoint yang dipantau benar dan masih tersedia.\n• Cek konfigurasi route/vhost di web server.";
  }
  if (/\bHTTP\s+403\b/i.test(s)) {
    return "• Cek aturan WAF/Cloudflare Security/firewall agar tidak memblokir monitor.\n• Pastikan izin akses endpoint sesuai.";
  }
  if (/\bHTTP\s+30[12378]\b|redirect/i.test(s)) {
    return "• Server mengalihkan ke halaman lain (mis. login).\n• Gunakan endpoint khusus <code>/health</code> yang langsung membalas HTTP 200.";
  }
  if (/timeout|aborted/i.test(s)) {
    return "• Server tidak membalas dalam 10 detik.\n• Cek beban CPU/RAM, koneksi jaringan, dan status web server.";
  }
  if (/dns|enotfound|name not resolved/i.test(s)) {
    return "• Periksa record DNS domain dan status nameserver Cloudflare.";
  }
  if (/keyword/i.test(s)) {
    return "• Server membalas HTTP 2xx, tetapi teks kunci (keyword) tidak ditemukan.\n• Cek apakah halaman menampilkan pesan error atau berubah.";
  }
  return "• Cek status server via SSH/console dan periksa log layanan terkait.\n• Pastikan jaringan, firewall, dan resource (CPU/RAM/disk) normal.";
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
): string {
  const safeName = escapeHtml(target.name);
  const safeUrl = escapeHtml(target.url);
  const safeError = escapeHtml(error);
  const timeText = escapeHtml(formatWibTime(startedAt));
  const advice = getActionAdvice(error);

  const header =
    `<b>🔴 SERVER DOWN: ${safeName}</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `<b>URL:</b> ${safeUrl}\n` +
    `<b>Gagal pertama:</b> ${timeText}\n` +
    `<b>Penyebab:</b> `;
  const footer =
    `\n\n<b>Saran tindakan:</b>\n${advice}\n\n` +
    `<i>Monitor: Is-It-Down? (cek ulang tiap 2 menit)</i>`;

  return fitMessageLimit(header, safeError, footer);
}

export function formatRecoveryMessage(
  target: TargetConfig,
  recoveredAt: number,
  durationMs: number,
): string {
  const safeName = escapeHtml(target.name);
  const safeUrl = escapeHtml(target.url);
  const durationText = escapeHtml(formatDuration(durationMs));
  const timeText = escapeHtml(formatWibTime(recoveredAt));

  const header =
    `<b>🟢 SERVER PULIH: ${safeName}</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `<b>URL:</b> ${safeUrl}\n` +
    `<b>Durasi gangguan:</b> ${durationText}\n` +
    `<b>Pulih pada:</b> `;
  const footer =
    `\n\n<b>Catatan:</b>\n• Layanan sudah kembali merespons normal (2x cek berturut-turut).\n• Jika gangguan ini sering berulang, cek log sistem & resource server.\n\n` +
    `<i>Monitor: Is-It-Down?</i>`;

  return fitMessageLimit(header, timeText, footer);
}

export function formatTestMessage(nowMs: number): string {
  const timeText = escapeHtml(formatWibTime(nowMs));
  return (
    `<b>🧪 TES ALERT — Is-It-Down?</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `Koneksi bot Telegram berfungsi dengan baik.\n` +
    `<b>Waktu uji:</b> ${timeText}\n\n` +
    `<i>Alert otomatis akan dikirim saat server gagal 2x berturut-turut (DOWN) dan saat pulih 2x berturut-turut (PULIH).</i>`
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
