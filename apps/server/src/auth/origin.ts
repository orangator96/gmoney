import type { Context } from "hono";
import { readFileSync } from "node:fs";
import { getConnInfo } from "@hono/node-server/conninfo";
import { addressKind, type AddressKind } from "./network.ts";

// Which connection is this, and is the request from our own page? gmoney never terminates TLS itself.

export const trustProxy = () => process.env.GMONEY_TRUST_PROXY === "1";
const lower = (s: string | undefined) => (s ?? "").trim().toLowerCase();

export const hostname = (hostOrOrigin: string): string => {
  try {
    return new URL(hostOrOrigin.includes("://") ? hostOrOrigin : `http://${hostOrOrigin}`).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return "";
  }
};
export const isLoopbackHost = (h: string) => ["localhost", "127.0.0.1", "::1"].includes(hostname(h)) || hostname(h).endsWith(".localhost");

/** The host the browser used: Host, or X-Forwarded-Host when the proxy is trusted. */
export function requestHost(c: Context): string {
  const fwd = trustProxy() ? c.req.header("x-forwarded-host")?.split(",")[0] : undefined;
  return lower(fwd ?? c.req.header("host") ?? new URL(c.req.url).host);
}

/** The Origin header, or undefined. */
export const originHeader = (c: Context) => c.req.header("origin") || undefined;

/** Is the connection secure (HTTPS, or a loopback address)? Decided from the request, not the browser's view. */
export function isSecure(c: Context): boolean {
  if (trustProxy()) {
    const proto = lower(c.req.header("x-forwarded-proto")?.split(",")[0]);
    if (proto) return proto === "https";
  }
  const origin = originHeader(c);
  if (origin && origin !== "null") {
    if (origin.startsWith("https://")) return true;
    return isLoopbackHost(origin);
  }
  return new URL(c.req.url).protocol === "https:" || isLoopbackHost(requestHost(c));
}

/** Whether this request came over HTTPS (loopback doesn't count): decides the cookie's Secure flag, which some browsers drop on http://localhost. */
export function isHttps(c: Context): boolean {
  if (trustProxy()) {
    const proto = lower(c.req.header("x-forwarded-proto")?.split(",")[0]);
    if (proto) return proto === "https";
  }
  const origin = originHeader(c);
  if (origin && origin !== "null") return origin.startsWith("https://");
  return new URL(c.req.url).protocol === "https:";
}

/** The request's own origin for WebAuthn: the Origin header (the CSRF rule has already checked it). */
export function pageOrigin(c: Context): string | undefined {
  const o = originHeader(c);
  return o && o !== "null" ? o : undefined;
}

const configured = () =>
  (process.env.GMONEY_ORIGINS ?? "")
    .split(",")
    .map((s) => lower(s).replace(/\/+$/, ""))
    .filter(Boolean);

export const BAD_ORIGIN_MESSAGE =
  "This request didn't come from gmoney's own page, so it was refused. If you reach gmoney through a proxy that changes the host name, list the address you type in the browser in GMONEY_ORIGINS (for example https://money.example.ts.net).";

/** The CSRF rule for non-GET requests. Returns true when the request may go ahead. */
export function checkOrigin(c: Context): boolean {
  const method = c.req.method;
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  const site = lower(c.req.header("sec-fetch-site"));
  if (site) return site === "same-origin";
  const origin = originHeader(c);
  if (!origin || origin === "null") return false;
  const o = lower(origin).replace(/\/+$/, "");
  let host: string;
  try {
    host = new URL(o).host;
  } catch {
    return false;
  }
  if (host === requestHost(c)) return true;
  if (configured().includes(o)) return true;
  return isLoopbackHost(o) && isLoopbackHost(requestHost(c));
}

/** Who is calling, for rate limits. The rightmost X-Forwarded-For entry when the proxy is trusted. */
export function clientIp(c: Context): string {
  if (trustProxy()) {
    const parts = (c.req.header("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1]!;
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** Headers a proxy or tunnel adds. Without GMONEY_TRUST_PROXY any of them means "came through something": not home. */
const FORWARDING = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "x-real-ip", "cf-connecting-ip", "cf-ray", "true-client-ip", "via"];

let gatewayCache: string[] | undefined;
/**
 * The default gateway of the network gmoney runs in (Linux, from /proc/net/route). Inside a Docker container with a
 * published port, some setups (the userland proxy for IPv6 clients, Docker Desktop, rootless Docker or Podman) show
 * every outside client as this address, so it never counts as "home" on its own.
 */
export function defaultGateways(): string[] {
  if (gatewayCache !== undefined) return gatewayCache;
  const found: string[] = [];
  try {
    for (const line of readFileSync("/proc/net/route", "utf8").split("\n").slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f[1] === "00000000" && f[2] && f[2] !== "00000000") {
        const n = parseInt(f[2], 16);
        found.push([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255].join("."));
      }
    }
  } catch {
    /* not Linux, or no /proc */
  }
  try {
    // IPv6 default routes: destination ::/0, next hop in the 5th column (32 hex digits).
    for (const line of readFileSync("/proc/net/ipv6_route", "utf8").split("\n")) {
      const f = line.trim().split(/\s+/);
      if (f[0] === "0".repeat(32) && f[1] === "00" && f[4] && f[4] !== "0".repeat(32)) {
        const groups = f[4].match(/.{4}/g)!.map((g) => parseInt(g, 16).toString(16));
        found.push(normalizeV6(groups.join(":")));
      }
    }
  } catch {
    /* no IPv6 */
  }
  gatewayCache = found;
  return found;
}
/** One spelling for an IPv6 address, so a gateway compares equal however the socket writes it. */
const normalizeV6 = (a: string) => {
  if (!a.includes(":")) return a;
  const [head, tail = ""] = a.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = a.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return full.map((g) => parseInt(g || "0", 16).toString(16)).join(":");
};
export const setGatewayForTests = (g: string[] | undefined) => (gatewayCache = g);

/**
 * Is this request from the user's own network or tailnet? Used only to let the first owner be created without a claim
 * code, so it errs towards "no". All of these must hold:
 * - the connection's address (the socket, or the trusted proxy's X-Forwarded-For) is a local or private literal, and not
 *   the container's default gateway (which can stand for every outside client) unless the proxy is trusted;
 * - without GMONEY_TRUST_PROXY, no forwarding header at all (a proxy or tunnel that carries public traffic adds one);
 * - every address the client named (Origin, Host, and X-Forwarded-Host when trusted) is local or private;
 * - it isn't Tailscale Funnel (public traffic on a *.ts.net name through the local tailscaled, which marks it).
 * A non-browser client can forge Origin and Host, so the connection's address is the real check; the rest catches
 * proxies and tunnels.
 */
export function fromOwnNetwork(c: Context): boolean {
  if (c.req.header("tailscale-funnel-request")) return false;
  const trusted = trustProxy();
  if (!trusted && FORWARDING.some((h) => c.req.header(h) !== undefined)) return false;
  const ip = clientIp(c).replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
  // Only an address literal counts: "unknown" (no socket) or a name must never read as a home machine name.
  const literal = /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || ip.includes(":");
  if (!literal || addressKind(ip) === "public") return false;
  if (!trusted && defaultGateways().some((g) => g === (ip.includes(":") ? normalizeV6(ip) : ip))) return false;
  const named = [originHeader(c), c.req.header("host"), trusted ? c.req.header("x-forwarded-host")?.split(",")[0] : undefined];
  return named.every((n) => n === undefined || (n !== "null" && n.trim() !== "" && addressKind(hostname(n)) !== "public"));
}

/** Plain HTTP to a public address allowed on purpose: GMONEY_ALLOW_HTTP=1, or "Continue without HTTPS" on this browser. */
export function httpAllowed(c: Context): boolean {
  return process.env.GMONEY_ALLOW_HTTP === "1" || c.req.header("x-gmoney-allow-http") === "1";
}
/** The kind of address the browser used (its Origin, else the Host): this computer, the user's own network, or public. */
export function browserAddress(c: Context): AddressKind {
  const o = originHeader(c);
  return addressKind(hostname(o && o !== "null" ? o : requestHost(c)));
}
/**
 * A password is refused only over plain HTTP to a public address. On a home network or a tailnet (Tailscale already
 * encrypts it) plain HTTP is the user's call; the web app says passkeys need HTTPS, gently.
 */
export const insecureRefused = (c: Context) => !isSecure(c) && !httpAllowed(c) && browserAddress(c) === "public";
