import type { Context } from "hono";
import { checkTokenFormat, type TokenAuth, type Users } from "@gmoney/core";
import { clientIp } from "./origin.ts";
import type { Limits } from "./ratelimit.ts";

/** The secret after `Authorization: Bearer`, or undefined when the request has no Bearer header. An empty one is "". */
export function bearerOf(c: Context): string | undefined {
  const m = /^Bearer(?:\s+(.*))?$/i.exec((c.req.header("authorization") ?? "").trim());
  return m ? (m[1] ?? "").trim() : undefined;
}

const reply = (c: Context, status: number, code: string, error: string, extra?: Record<string, string>) => c.json({ error, code }, status as any, extra);

/** Counts a failed Bearer attempt and answers 401 bad_token (or 429 once the IP is over its limit). */
export function badToken(c: Context, limits: Limits): Response {
  limits.bearerIp.hit(clientIp(c));
  return reply(c, 401, "bad_token", "That token isn't right.");
}
/** 429 when this IP has failed too often, else undefined. */
export function bearerLimited(c: Context, limits: Limits): Response | undefined {
  const wait = limits.bearerIp.retryAfter(clientIp(c));
  if (!wait) return undefined;
  return reply(c, 429, "rate_limited", `Too many tries. Try again in ${wait < 90 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}.`, { "Retry-After": String(wait) });
}

/**
 * Checks the request's Bearer token: the token's auth, or a ready 401/429 response. A wrong format or checksum never
 * reaches the database. Expired and revoked tokens are real, so they aren't counted as failures. A good token is
 * marked used (the first use is logged).
 */
export function resolveBearer(c: Context, users: Users, limits: Limits, via: "api" | "mcp"): { ok: true; token: TokenAuth } | { ok: false; response: Response } {
  const limited = bearerLimited(c, limits);
  if (limited) return { ok: false, response: limited };
  const secret = bearerOf(c) ?? "";
  if (!checkTokenFormat(secret)) return { ok: false, response: badToken(c, limits) };
  const found = users.lookupToken(secret);
  if (!found) return { ok: false, response: badToken(c, limits) };
  if (!found.ok) {
    return found.reason === "expired"
      ? { ok: false, response: reply(c, 401, "token_expired", "That token has expired. Make a new one in Settings.") }
      : { ok: false, response: reply(c, 401, "token_revoked", "That token was revoked.") };
  }
  users.touchToken(found.token.id, via);
  return { ok: true, token: found.token };
}
