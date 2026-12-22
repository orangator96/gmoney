import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomBytes } from "node:crypto";
import { hashToken, SESSION_REMEMBER_MS, type TokenScope, type Users } from "@gmoney/core";
import { bearerOf, resolveBearer } from "./bearer.ts";
import { isHttps } from "./origin.ts";
import type { Limits } from "./ratelimit.ts";

export const SESSION_COOKIE = "gmoney_session";
const ROW_RENEW_MS = 5 * 60_000;
const COOKIE_RENEW_MS = 86_400_000;

// The last time each session's cookie was written, so a remembered cookie's 90 days move at most once a day.
const cookieWritten = new Map<string, number>();

function writeCookie(c: Context, token: string, remember: boolean, secure: boolean) {
  setCookie(c, SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    secure,
    ...(remember ? { maxAge: Math.floor(SESSION_REMEMBER_MS / 1000) } : {}),
  });
}

/** Signs the user in: a new random token (the server keeps only its hash) and the cookie. */
export function startSession(c: Context, users: Users, userId: string, remember: boolean): string {
  const token = randomBytes(32).toString("base64url");
  const secure = isHttps(c);
  users.createSession(token, userId, { remember, cookieSecure: secure, userAgent: c.req.header("user-agent") });
  cookieWritten.set(hashToken(token), Date.now());
  writeCookie(c, token, remember, secure);
  return token;
}

export function endSession(c: Context, users: Users) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) users.deleteSession(token);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

export type Signed = { kind: "session"; userId: string; token: string };
/** Who is calling: a signed-in browser session, or a personal API token. */
export type Auth = Signed | { kind: "token"; userId: string; tokenId: string; scope: TokenScope; householdId: string | null };

/** The live session for this request, renewing it as the spec says. Undefined when signed out. */
export function currentSession(c: Context, users: Users): Signed | undefined {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return undefined;
  const now = new Date();
  const s = users.lookupSession(token, now);
  if (!s) return undefined;
  if (now.getTime() - Date.parse(s.lastSeenAt) > ROW_RENEW_MS) users.renewSession(s.tokenHash, now);
  if (s.remember) {
    const last = cookieWritten.get(s.tokenHash) ?? 0;
    if (now.getTime() - last > COOKIE_RENEW_MS) {
      cookieWritten.set(s.tokenHash, now.getTime());
      writeCookie(c, token, true, s.cookieSecure);
    }
  }
  return { kind: "session", userId: s.userId, token };
}

export function userOf(c: Context): Auth {
  return (c as any).get("session") as Auth;
}
/** For routes behind requireSession only (the /auth ones), where it can only be a session. */
export function sessionOf(c: Context): Signed {
  return (c as any).get("session") as Signed;
}

/** 401 signed_out unless there is a live session. Puts the user on the context. */
export const requireSession = (users: Users): MiddlewareHandler => async (c, next) => {
  const s = currentSession(c, users);
  if (!s) return c.json({ error: "You're signed out. Sign in again.", code: "signed_out" }, 401);
  (c as any).set("session", s);
  await next();
};

/** Is this session still alive (without renewing it)? For the live stream's pings. */
export const stillSignedIn = (users: Users, token: string) => !!users.lookupSession(token);

/**
 * A session or a personal API token. A Bearer header means the token alone: the session cookie is never read, and a
 * bad token is 401 rather than a fall-back to the cookie. Without one it is exactly requireSession.
 */
export const requireAuth = (users: Users, limits: Limits): MiddlewareHandler => async (c, next) => {
  if (bearerOf(c) !== undefined) {
    const r = resolveBearer(c, users, limits, "api");
    if (!r.ok) return r.response;
    (c as any).set("session", { kind: "token", userId: r.token.userId, tokenId: r.token.id, scope: r.token.scope, householdId: r.token.householdId } satisfies Auth);
    return next();
  }
  return requireSession(users)(c, next);
};
