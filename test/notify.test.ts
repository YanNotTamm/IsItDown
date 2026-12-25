import { describe, expect, it, vi } from "vitest";
import type { TargetConfig } from "../src/config";
import {
  escapeHtml,
  formatDownMessage,
  formatDuration,
  formatRecoveryMessage,
  formatWibTime,
  pingHeartbeat,
  sendTelegramMessage,
} from "../src/notify";

const TARGET: TargetConfig = {
  id: "vps-1",
  name: "Proxmox <Utama> & VPS",
  url: "https://vps.example.com/health?a=1&b=2",
  enabled: true,
};

describe("notify formatting", () => {
  it("escapes HTML special characters", () => {
    expect(escapeHtml(`<script>"a"&'b'</script>`)).toBe(
      "&lt;script&gt;&quot;a&quot;&amp;&#39;b&#39;&lt;/script&gt;",
    );
  });

  it("formats epoch UTC to WIB (UTC+7)", () => {
    // 2026-01-01 00:00:00 UTC -> 2026-01-01 07:00:00 WIB
    const utcMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    expect(formatWibTime(utcMs)).toBe("2026-01-01 07:00:00 WIB");
  });

  it("formats durations clearly", () => {
    expect(formatDuration(240_000)).toBe("4m 0d");
    expect(formatDuration(4_500_000)).toBe("1j 15m");
    expect(formatDuration(90_060_000)).toBe("1h 1j 1m");
  });

  it("formats DOWN message with escaping and <= 4000 chars", () => {
    const startedAt = Date.UTC(2026, 5, 10, 1, 30, 0);
    const hugeError = "<err>&".repeat(1200);
    const msg = formatDownMessage(TARGET, startedAt, hugeError);

    expect(msg.length).toBeLessThanOrEqual(4000);
    expect(msg).toContain("DOWN");
    expect(msg).toContain("Proxmox &lt;Utama&gt; &amp; VPS");
    expect(msg).toContain("https://vps.example.com/health?a=1&amp;b=2");
    expect(msg).toContain("2026-06-10 08:30:00 WIB");
    expect(msg).not.toContain("<script>");
  });

  it("formats recovery message with duration and WIB time", () => {
    const recoveredAt = Date.UTC(2026, 5, 10, 2, 0, 0);
    const msg = formatRecoveryMessage(TARGET, recoveredAt, 1_800_000);

    expect(msg.length).toBeLessThanOrEqual(4000);
    expect(msg).toContain("PULIH");
    expect(msg).toContain("30m 0d");
    expect(msg).toContain("2026-06-10 09:00:00 WIB");
  });
});

describe("sendTelegramMessage & pingHeartbeat", () => {
  it("does not leak bot token when Telegram fetch fails", async () => {
    const secretToken = "123456:SUPER_SECRET_TOKEN";
    const fetchFn = vi.fn<typeof fetch>(async () => {
      throw new Error(`fetch failed for https://api.telegram.org/bot${secretToken}/sendMessage`);
    });

    await expect(
      sendTelegramMessage(secretToken, "999", "<b>hi</b>", fetchFn),
    ).rejects.toSatisfy((err: Error) => !err.message.includes(secretToken));
  });

  it("does not leak heartbeat URL when ping fails", async () => {
    const secretUrl = "https://hc-ping.com/secret-uuid-123";
    const fetchFn = vi.fn<typeof fetch>(async () => {
      throw new Error(`failed to fetch ${secretUrl}`);
    });

    await expect(pingHeartbeat(secretUrl, fetchFn)).rejects.toSatisfy(
      (err: Error) => !err.message.includes(secretUrl),
    );
  });
});
