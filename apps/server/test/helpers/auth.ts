import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Households, Secrets, Users } from "@gmoney/core";
import { Claim } from "../../src/auth/claim.ts";
import { SESSION_COOKIE } from "../../src/auth/session.ts";
import { HOUSEHOLD_COOKIE, createHouseholdApp } from "../../src/households.ts";

export const ORIGIN = "http://localhost";

/**
 * A household app with an owner already signed in: the owner is made directly in Users (no HTTP), with a session
 * whose token is returned as a cookie. `req` sends it, plus the Origin a same-origin browser would.
 */
export function signedInApp(o: { dir?: string; households?: Households; env?: Record<string, string | undefined>; guesses?: { delayMs: number } } = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "gmoney-auth-"));
  const households = o.households ?? new Households(dir);
  const users = Users.open(dir, { env: {}, channel: "dev" });
  const secrets = Secrets.fromEnvOrFile(join(dir, "secret.key"));
  const owner = users.createOwner("Alex", households.list().map((h) => h.id), { passwordHash: "unused" });
  const token = "test-session-token-" + owner.id;
  users.createSession(token, owner.id, { remember: true, cookieSecure: false });
  const claim = new Claim(users, o.env ?? {});
  const made = createHouseholdApp(households, secrets, users, { claim, guesses: o.guesses });
  const cookie = (householdId?: string) => `${SESSION_COOKIE}=${token}${householdId ? `; ${HOUSEHOLD_COOKIE}=${householdId}` : ""}`;
  const req = (path: string, init: RequestInit & { household?: string } = {}) => {
    const { household, headers, ...rest } = init;
    return made.app.request(path, { ...rest, headers: { origin: ORIGIN, "content-type": "application/json", cookie: cookie(household), ...(headers as Record<string, string>) } });
  };
  return { ...made, dir, households, users, owner, token, cookie, req, claim, secrets };
}

/** A household app with nobody signed in and no owner (a fresh server). */
export function freshApp(o: { env?: Record<string, string | undefined>; dir?: string } = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "gmoney-fresh-"));
  const households = new Households(dir);
  const users = Users.open(dir, { env: {}, channel: "dev" });
  const claim = new Claim(users, o.env ?? {});
  const secrets = Secrets.fromEnvOrFile(join(dir, "secret.key"));
  const made = createHouseholdApp(households, secrets, users, { claim });
  const call = (path: string, init: RequestInit = {}) =>
    made.app.request(path, { ...init, headers: { origin: ORIGIN, "content-type": "application/json", ...(init.headers as Record<string, string>) } });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => call(path, { method: "POST", body: JSON.stringify(body), headers });
  return { ...made, dir, households, users, claim, call, post, secrets };
}
