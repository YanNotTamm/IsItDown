export interface TargetConfig {
  id: string;
  name: string;
  url: string;
  expectedStatus?: number;
  keyword?: string;
  enabled: boolean;
}

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  TG_BOT_TOKEN?: string;
  TG_CHAT_ID?: string;
  HEARTBEAT_URL?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  DEV_BYPASS_AUTH?: string;
}

const IPV4_PATTERN =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isIpAddress(hostname: string): boolean {
  const bare = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;

  if (bare.includes(":")) {
    return true;
  }

  return IPV4_PATTERN.test(bare);
}

export function validateTargets(targets: TargetConfig[]): void {
  if (targets.length < 1 || targets.length > 10) {
    throw new Error(`Target count must be between 1 and 10, got ${targets.length}`);
  }

  const seenIds = new Set<string>();

  for (const target of targets) {
    if (!target.id || target.id.trim() === "") {
      throw new Error("Target id must not be empty");
    }

    if (seenIds.has(target.id)) {
      throw new Error(`Duplicate target id: ${target.id}`);
    }
    seenIds.add(target.id);

    if (!target.name || target.name.trim() === "") {
      throw new Error(`Target ${target.id} name must not be empty`);
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(target.url);
    } catch {
      throw new Error(`Target ${target.id} has invalid URL: ${target.url}`);
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(
        `Target ${target.id} URL must use http or https protocol, got ${parsedUrl.protocol}`,
      );
    }

    if (!parsedUrl.hostname || isIpAddress(parsedUrl.hostname)) {
      throw new Error(
        `Target ${target.id} URL must use a hostname, not an IP address: ${parsedUrl.hostname}`,
      );
    }

    if (target.expectedStatus !== undefined) {
      if (
        !Number.isInteger(target.expectedStatus) ||
        target.expectedStatus < 100 ||
        target.expectedStatus > 599
      ) {
        throw new Error(
          `Target ${target.id} expectedStatus must be an integer between 100 and 599, got ${target.expectedStatus}`,
        );
      }
    }
  }
}

export const TARGETS: TargetConfig[] = [
  {
    id: "server-1",
    name: "Server I",
    url: "https://server1.example.com/health",
    enabled: true,
  },
  {
    id: "server-2",
    name: "Server II",
    url: "https://server2.example.com/health",
    enabled: true,
  },
];
