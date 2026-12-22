import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export type Location = "network" | "cloud";
export type Lookup = (host: string) => Promise<string[]>;

const systemLookup: Lookup = async (host) => (await dnsLookup(host, { all: true })).map((a) => a.address);

function v4(ip: string): number[] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  return m ? m.slice(1).map(Number) : null;
}

/** Loopback, private (RFC 1918), shared 100.64.0.0/10 (Tailscale), link-local, and the IPv6 equivalents. */
export function isPrivateAddress(ip: string): boolean {
  const a = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) return isPrivateAddress(mapped[1]);
  const four = v4(a);
  if (four) {
    const [x, y] = four;
    return x === 127 || x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127) || (x === 169 && y === 254);
  }
  if (isIP(a) === 6) {
    if (a === "::1") return true;
    const first = parseInt(a.split(":")[0] || "0", 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  return false;
}

/**
 * "network" only when every address the host resolves to is local; anything else, or anything that doesn't resolve,
 * is "cloud". A name is never trusted for how it looks (`localhost`, a single-label name): only what it resolves to.
 * Checked when a provider is saved and on every call.
 */
export async function classify(baseUrl: string, lookup: Lookup = systemLookup): Promise<Location> {
  let host: string;
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "cloud";
    host = u.hostname.replace(/^\[|\]$/g, "");
  } catch {
    return "cloud";
  }
  if (isIP(host)) return isPrivateAddress(host) ? "network" : "cloud";
  try {
    const addrs = await lookup(host);
    if (!addrs.length) return "cloud";
    return addrs.every(isPrivateAddress) ? "network" : "cloud";
  } catch {
    return "cloud";
  }
}
