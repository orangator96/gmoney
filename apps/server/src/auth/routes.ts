import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { TOKEN_EXPIRY_DAYS, TOKEN_SCOPES, UsersError, checkUserName, normalizeRecovery, type TokenScope, type Users, MAX_LENGTH, checkPassword, hashPassword, needsRehash, verifyAgainstDummy, verifyPassword } from "@gmoney/core";
import { randomUUID } from "node:crypto";
import { createAssistantRoutes } from "./assistants.ts";
import { Claim, type Ticket } from "./claim.ts";
import { clientIp, fromOwnNetwork, insecureRefused, pageOrigin, trustProxy } from "./origin.ts";
import { createPeopleRoutes } from "./people.ts";
import type { Limits } from "./ratelimit.ts";
import { currentSession, endSession, requireSession, sessionOf, startSession } from "./session.ts";
import { Challenges, authenticationOptions, registrationOptions, verifyAuthentication, verifyRegistration } from "./webauthn.ts";

export type AuthDeps = { users: Users; claim: Claim; limits: Limits; householdIds: () => string[]; households?: () => { id: string; name: string }[]; removeHousehold?: (id: string) => void };

const err = (c: Context, status: number, code: string, error: string, extra: Record<string, unknown> = {}) => c.json({ error, code, ...extra }, status as any);
const limited = (c: Context, seconds: number) => {
  c.header("Retry-After", String(seconds));
  const mins = Math.ceil(seconds / 60);
  return err(c, 429, "rate_limited", `Too many tries. Try again in ${seconds < 90 ? `${seconds} seconds` : `${mins} minutes`}.`, { retryAfter: seconds });
};
const body = async (c: Context) => ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, any>;
const insecure = (c: Context) =>
  err(c, 403, "insecure", "This is plain HTTP to a public address, so gmoney won't take a password over it. Use HTTPS (see how to secure it), or continue without HTTPS on purpose.");
const IP_NAME = (s: unknown) => String(s ?? "").trim().toLowerCase();

/** The /auth routes. Everything under them either needs no session (setup, sign-in) or says so. */
export function createAuthRoutes({ users, claim, limits, householdIds, households, removeHousehold }: AuthDeps) {
  const auth = new Hono();
  auth.use(bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "That request is too large.", code: "too_large" }, 413) }));
  const challenges = new Challenges();
  let totalWarned = false;

  /** A token's household by name, unless you've left it since. */
  const nameFor = (userId: string, id: string, names: Map<string, string>) => {
    const name = names.get(id);
    if (!name) return "A removed household";
    return users.roleIn(userId, id) ? name : "Another household";
  };

  auth.get("/status", (c) => {
    const s = currentSession(c, users);
    const user = s ? users.byId(s.userId) : undefined;
    const claimed = users.hasOwner();
    const resetLink = user && users.pendingResetLink(user.id);
    return c.json({ claimed, claimOpen: !claimed && claimOpen(c), user: user ? { id: user.id, name: user.name, serverOwner: users.isServerOwner(user.id), ...(resetLink ? { resetLink } : {}) } : null, httpAllowed: process.env.GMONEY_ALLOW_HTTP === "1", trustProxy: trustProxy() });
  });

  // ---------- setup: claim a new server, or use a reset code ----------

  /** No claim code was set at deploy time and this visit is from the user's own network: no code needed. */
  const claimOpen = (c: Context) => !claim.required && fromOwnNetwork(c);

  auth.post("/setup/open", (c) => {
    if (users.hasOwner()) return err(c, 409, "already_claimed", "This server already has an owner. Sign in instead.");
    if (!claimOpen(c)) return err(c, 403, "code_required", "Enter the claim code to set up this server.");
    const ip = clientIp(c);
    const wait = limits.setupIp.retryAfter(ip);
    if (wait) return limited(c, wait);
    limits.setupIp.hit(ip); // a few Get started clicks per 15 minutes, so tickets can't pile up
    console.log(`[auth] setup opened without a claim code from ${ip} (host ${c.req.header("host") ?? "?"}); set GMONEY_CLAIM_CODE to always require one.`);
    return c.json({ ticket: claim.issue({ purpose: "claim" }), purpose: "claim" });
  });

  auth.post("/setup/check", async (c) => {
    if (insecureRefused(c)) return insecure(c);
    const ip = clientIp(c);
    const wait = Math.max(limits.setupIp.retryAfter(ip), limits.setupTotal.retryAfter("all"));
    if (wait) return limited(c, wait);
    const code = String((await body(c)).code ?? "");
    let ticket: Omit<Ticket, "expires"> | undefined;
    let name: string | undefined;
    let recoveryLeft: number | undefined;
    let invite: { invitedBy: string; household?: { name: string; role: string } } | undefined;
    if (!users.hasOwner()) {
      if (claim.matches(code)) ticket = { purpose: "claim" };
    } else {
      const reset = users.checkResetCode(code);
      const recovery = reset ? undefined : users.checkRecoveryCode(code);
      const user = reset ?? recovery;
      if (user) {
        ticket = { purpose: "reset", userId: user.id, code, via: recovery ? "recovery" : "reset" };
        name = user.name;
        // What's left once this one is spent, so the next screen can say so.
        if (recovery) recoveryLeft = users.recoveryCodes(user.id).left - 1;
      } else {
        const found = users.checkInvite(code);
        if (found) {
          ticket = { purpose: "invite", code };
          const h = found.householdId ? households?.().find((x) => x.id === found.householdId) : undefined;
          invite = { invitedBy: found.invitedBy.name, ...(h ? { household: { name: h.name, role: found.role! } } : {}) };
        } else if (claim.matches(code)) return err(c, 409, "already_claimed", "This server already has an owner. Sign in instead.");
      }
    }
    if (!ticket) {
      limits.setupIp.hit(ip);
      limits.setupTotal.hit("all");
      if (limits.setupTotal.retryAfter("all") && !totalWarned) {
        totalWarned = true;
        console.warn("[auth] too many wrong setup codes in the last hour; setup is closed for the rest of the hour.");
      }
      // Shaped like an invite (16 characters): say what to do about it.
      const invite = users.hasOwner() && normalizeRecovery(code).length === 16;
      return err(c, 400, "bad_code", invite ? "That invite doesn't work any more. Ask for a new one." : "That code isn't right.");
    }
    limits.setupIp.clear(ip);
    return c.json({ ticket: claim.issue(ticket), purpose: ticket.purpose, ...invite, ...(name ? { name } : {}), ...(ticket.via ? { via: ticket.via } : {}), ...(recoveryLeft !== undefined ? { recoveryLeft } : {}) });
  });

  const ticketFor = (c: Context, id: unknown) => {
    const t = claim.peek(id);
    return t ? t : (err(c, 400, "bad_ticket", "That took too long. Start again.") as Response);
  };

  /** Finishes setup with a first sign-in method: creates the owner (claim) or adds to the owner (reset). */
  const finishSetup = (c: Context, ticketId: string, t: Ticket, name: string | undefined, cred: { passwordHash: string } | { passkey: any }, userId: string | undefined, remember: boolean) => {
    let id: string;
    let recoveryCodes: string[] | undefined;
    try {
      if (t.purpose === "claim") {
        id = users.createOwner(name!, householdIds(), cred as any, new Date(), userId).id;
        users.assignOrphans(householdIds());
        // Shown once on the next screen: the way back in for someone who can't run a command on the server.
        recoveryCodes = users.createRecoveryCodes(id);
      } else if (t.purpose === "invite") {
        id = users.useInvite(t.code!, name!, cred as any, new Date(), userId).id;
        // Their own codes, shown once to them alone, as at claim.
        recoveryCodes = users.createRecoveryCodes(id);
      } else {
        const recovery = t.via === "recovery";
        // Spending the code and adding the new way in are one transaction, so a failed add leaves everything as it was.
        const user = users.atomically(() => {
          const u = recovery ? users.useRecoveryCode(t.code!) : users.useResetCode(t.code!);
          if (!u) return undefined;
          if ("passwordHash" in cred) users.setPassword(u.id, cred.passwordHash);
          else users.addPasskey(u.id, (cred as any).passkey);
          // The server owner's link took their recovery codes too: they get a new set, shown once.
          if ("by" in u && u.by) recoveryCodes = users.createRecoveryCodes(u.id);
          return u;
        });
        if (!user) return err(c, 400, "bad_ticket", recovery ? "That recovery code was already used. Try another one." : "That reset code has expired or was already used. Make a new one.");
        id = user.id;
        users.assignOrphans(householdIds());
      }
    } catch (e) {
      if (e instanceof UsersError) return err(c, e.code === "already_claimed" || e.code === "name_taken" ? 409 : 400, e.code, e.message);
      throw e;
    }
    claim.consume(ticketId);
    startSession(c, users, id, !!remember);
    users.log("signed_in", id, { method: t.via === "recovery" ? "recovery_code" : "setup" });
    return c.json({ ok: true, ...(recoveryCodes ? { recoveryCodes } : {}) });
  };

  const validName = (c: Context, t: Ticket, raw: unknown): { name?: string } | Response => {
    if (t.purpose === "reset") return { name: users.byId(t.userId!)?.name };
    let name: string;
    try {
      name = checkUserName(String(raw ?? ""));
    } catch (e) {
      return err(c, 400, "bad_name", (e as Error).message);
    }
    // Said before a passkey is made on the device, not after. The ticket stays good for another name.
    if (t.purpose === "invite") {
      // Counted per invite, so one can't be used to try name after name and learn who has an account.
      const key = `invite:${normalizeRecovery(t.code!)}`; // one count however the code was typed
      const wait = limits.nameMiss.retryAfter(key);
      if (wait) return limited(c, wait);
      if (users.nameTaken(name)) {
        limits.nameMiss.hit(key);
        return err(c, 409, "name_taken", "Someone here already has that name.");
      }
    }
    return { name };
  };

  auth.post("/setup/password", async (c) => {
    if (insecureRefused(c)) return insecure(c);
    const b = await body(c);
    const t = ticketFor(c, b.ticket);
    if (t instanceof Response) return t;
    const n = validName(c, t, b.name);
    if (n instanceof Response) return n;
    const pw = String(b.password ?? "");
    const why = checkPassword(pw);
    if (why) return err(c, 400, "weak_password", why);
    return finishSetup(c, b.ticket, t, n.name, { passwordHash: await hashPassword(pw) }, undefined, !!b.remember);
  });

  auth.post("/setup/passkey/options", async (c) => {
    const b = await body(c);
    const t = ticketFor(c, b.ticket);
    if (t instanceof Response) return t;
    const origin = pageOrigin(c);
    if (!origin) return err(c, 400, "bad_origin", "The browser didn't say which address this is.");
    const n = validName(c, t, b.name);
    if (n instanceof Response) return n;
    const userId = t.purpose === "reset" ? t.userId! : randomUUID();
    // The server owner's link removes the old passkeys, so this device may make one again.
    const replacesAll = t.purpose === "reset" && t.via === "reset" && !!users.pendingResetLink(userId);
    const existing = t.purpose === "reset" && !replacesAll ? users.passkeys(userId) : [];
    const r = await registrationOptions({ origin, userId, userName: n.name!, existing });
    const challengeId = challenges.issue({ challenge: r.challenge, rpId: r.rpId, origin, purpose: "register", userId, name: n.name, ticket: b.ticket });
    return c.json({ options: r.options, challengeId });
  });

  auth.post("/setup/passkey/verify", async (c) => {
    const b = await body(c);
    const t = ticketFor(c, b.ticket);
    if (t instanceof Response) return t;
    const d = challenges.take(b.challengeId);
    if (!d || d.purpose !== "register" || d.ticket !== b.ticket) return err(c, 400, "bad_ticket", "That took too long. Start again.");
    let passkey;
    try {
      passkey = await verifyRegistration(d, b.response, String(b.label ?? "").trim() || "Passkey");
    } catch {
      return err(c, 400, "bad_passkey", "The browser's passkey couldn't be verified. Try again.");
    }
    return finishSetup(c, b.ticket, t, d.name, { passkey }, d.userId, !!b.remember);
  });

  // ---------- sign in ----------

  auth.post("/passkey/options", async (c) => {
    const ip = clientIp(c);
    if (limits.passkeyOptions.retryAfter(ip)) return limited(c, limits.passkeyOptions.retryAfter(ip));
    limits.passkeyOptions.hit(ip);
    const origin = pageOrigin(c);
    if (!origin) return err(c, 400, "bad_origin", "The browser didn't say which address this is.");
    const r = await authenticationOptions(origin);
    return c.json({ options: r.options, challengeId: challenges.issue({ challenge: r.challenge, rpId: r.rpId, origin, purpose: "authenticate" }) });
  });

  auth.post("/passkey/verify", async (c) => {
    const ip = clientIp(c);
    const wait = limits.passkeyVerify.retryAfter(ip);
    if (wait) return limited(c, wait);
    const b = await body(c);
    const fail = () => {
      limits.passkeyVerify.hit(ip);
      return err(c, 401, "bad_credentials", "That passkey didn't work here. Passkeys only work on the address they were made on; try your password, or the address you added the passkey on.");
    };
    const d = challenges.take(b.challengeId);
    if (!d || d.purpose !== "authenticate") return err(c, 400, "bad_ticket", "That took too long. Try again.");
    const stored = typeof b.response?.id === "string" ? users.passkey(b.response.id) : undefined;
    if (!stored || stored.rpId !== d.rpId) return fail();
    let counter: number;
    try {
      counter = await verifyAuthentication(d, b.response, { id: stored.id, publicKey: stored.publicKey, counter: stored.counter, transports: stored.transports });
    } catch {
      return fail();
    }
    if (!users.passkey(stored.id)) return fail(); // removed while this was being checked
    users.touchPasskey(stored.id, counter);
    limits.passkeyVerify.clear(ip);
    startSession(c, users, stored.userId, !!b.remember);
    users.log("signed_in", stored.userId, { method: "passkey" });
    return c.json({ ok: true });
  });

  auth.post("/password", async (c) => {
    if (insecureRefused(c)) return insecure(c);
    const b = await body(c);
    const ip = clientIp(c);
    const nameKey = IP_NAME(b.name);
    const wait = Math.max(limits.passwordName.retryAfter(nameKey), limits.passwordIp.retryAfter(ip));
    if (wait) return limited(c, wait);
    const password = String(b.password ?? "");
    const user = users.byName(String(b.name ?? ""));
    const hash = user ? users.passwordHash(user.id) : undefined;
    // Nothing over the longest allowed password is ever hashed, so a huge body can't tie up Argon2.
    const ok = password.length > MAX_LENGTH ? false : user && hash ? await verifyPassword(password, hash) : await verifyAgainstDummy(password);
    if (!ok || !user) {
      limits.passwordName.hit(nameKey);
      limits.passwordIp.hit(ip);
      return err(c, 401, "bad_credentials", "That name and password don't match.");
    }
    limits.passwordName.clear(nameKey);
    limits.passwordIp.clear(ip);
    const stronger = needsRehash(hash!) ? await hashPassword(password) : undefined;
    // Nothing is waited on from here on: a password replaced or removed meanwhile opens no session and isn't put back.
    if (users.passwordHash(user.id) !== hash) return err(c, 401, "bad_credentials", "That name and password don't match.");
    if (stronger) users.setPassword(user.id, stronger);
    startSession(c, users, user.id, !!b.remember);
    users.log("signed_in", user.id, { method: "password" });
    return c.json({ ok: true });
  });

  // ---------- needs a session ----------

  const signed = new Hono();
  signed.use("*", requireSession(users));
  /**
   * Asked again after a route has waited on something: a reset may have ended this session meanwhile, and nothing it
   * started may give a way back in.
   */
  const ended = (c: Context) => !users.lookupSession(sessionOf(c).token);
  const signedOut = (c: Context) => err(c, 401, "signed_out", "You're signed out. Sign in again.");

  signed.post("/signout", (c) => {
    users.log("signed_out", sessionOf(c).userId);
    endSession(c, users);
    return c.json({ ok: true });
  });

  signed.get("/methods", (c) => {
    const { userId } = sessionOf(c);
    return c.json({
      passkeys: users.passkeys(userId).map((p) => ({ id: p.id, label: p.label, rpId: p.rpId, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt })),
      hasPassword: !!users.passwordHash(userId),
      recoveryCodes: users.recoveryCodes(userId),
      resets: users.resets(userId),
    });
  });

  /** A new set of recovery codes, replacing the old set. The codes are in this answer only. */
  signed.post("/recovery-codes", (c) => {
    // The codes would travel in the clear.
    if (insecureRefused(c)) return err(c, 403, "insecure", "This is plain HTTP to a public address, so gmoney won't hand out recovery codes over it. Use HTTPS (see how to secure it), or continue without HTTPS on purpose.");
    return c.json({ codes: users.createRecoveryCodes(sessionOf(c).userId) });
  });

  signed.post("/passkeys/options", async (c) => {
    const { userId } = sessionOf(c);
    const origin = pageOrigin(c);
    if (!origin) return err(c, 400, "bad_origin", "The browser didn't say which address this is.");
    const r = await registrationOptions({ origin, userId, userName: users.byId(userId)!.name, existing: users.passkeys(userId) });
    return c.json({ options: r.options, challengeId: challenges.issue({ challenge: r.challenge, rpId: r.rpId, origin, purpose: "register", userId }) });
  });

  signed.post("/passkeys", async (c) => {
    const { userId } = sessionOf(c);
    const b = await body(c);
    const d = challenges.take(b.challengeId);
    if (!d || d.purpose !== "register" || d.userId !== userId) return err(c, 400, "bad_ticket", "That took too long. Try again.");
    try {
      const passkey = await verifyRegistration(d, b.response, String(b.label ?? "").trim() || "Passkey");
      if (ended(c)) return signedOut(c);
      users.addPasskey(userId, passkey);
    } catch {
      return err(c, 400, "bad_passkey", "The browser's passkey couldn't be verified. Try again.");
    }
    return c.json({ ok: true });
  });

  signed.delete("/passkeys/:id", (c) => {
    try {
      users.removePasskey(sessionOf(c).userId, c.req.param("id"));
      return c.json({ ok: true });
    } catch (e) {
      if (e instanceof UsersError) return err(c, e.code === "last_method" ? 409 : 404, e.code, e.message);
      throw e;
    }
  });

  signed.put("/password", async (c) => {
    if (insecureRefused(c)) return insecure(c);
    const { userId, token } = sessionOf(c);
    const user = users.byId(userId)!;
    const b = await body(c);
    const existing = users.passwordHash(userId);
    if (existing) {
      const key = IP_NAME(user.name);
      const wait = limits.passwordName.retryAfter(key);
      if (wait) return limited(c, wait);
      if (!(await verifyPassword(String(b.current ?? ""), existing))) {
        limits.passwordName.hit(key);
        return err(c, 401, "bad_credentials", "The current password isn't right.");
      }
      limits.passwordName.clear(key);
    }
    const pw = String(b.password ?? "");
    const why = checkPassword(pw);
    if (why) return err(c, 400, "weak_password", why);
    const hash = await hashPassword(pw);
    if (ended(c)) return signedOut(c);
    users.setPassword(userId, hash);
    users.deleteSessionsForUser(userId, token);
    return c.json({ ok: true });
  });

  signed.delete("/password", (c) => {
    try {
      users.removePassword(sessionOf(c).userId);
      return c.json({ ok: true });
    } catch (e) {
      if (e instanceof UsersError) return err(c, 409, e.code, e.message);
      throw e;
    }
  });

  signed.route("/", createPeopleRoutes({ users, householdIds, removeHousehold }));
  signed.route("/", createAssistantRoutes(users));

  // ---------- personal API tokens ----------

  signed.get("/tokens", (c) => {
    const names = new Map((households?.() ?? []).map((h) => [h.id, h.name]));
    const now = new Date().toISOString();
    return c.json({
      tokens: users.tokens(sessionOf(c).userId).map((t) => ({
        ...t,
        household: t.householdId ? { id: t.householdId, name: nameFor(sessionOf(c).userId, t.householdId, names) } : null,
        state: t.revokedAt ? "revoked" : t.expiresAt && t.expiresAt <= now ? "expired" : "active",
      })),
    });
  });

  signed.post("/tokens", async (c) => {
    // The secret would travel in the clear.
    if (insecureRefused(c)) return err(c, 403, "insecure", "This is plain HTTP to a public address, so gmoney won't hand out a token over it. Use HTTPS (see how to secure it), or continue without HTTPS on purpose.");
    const { userId } = sessionOf(c);
    const b = await body(c);
    if (!TOKEN_SCOPES.includes(b.scope)) return err(c, 400, "bad_scope", "Choose what the token may do.");
    if (b.householdId !== null && typeof b.householdId !== "string") return err(c, 400, "bad_household", "Choose a household, or all of them.");
    if (ended(c)) return signedOut(c);
    const days = b.expiresInDays ?? null;
    if (days !== null && !(TOKEN_EXPIRY_DAYS as readonly number[]).includes(days)) return err(c, 400, "bad_expiry", "Choose 30 days, 90 days, 1 year or never.");
    try {
      return c.json(users.createToken(userId, { name: String(b.name ?? ""), scope: b.scope as TokenScope, householdId: b.householdId ?? null, expiresInDays: days }));
    } catch (e) {
      if (e instanceof UsersError) return err(c, e.code === "name_taken" ? 409 : e.code === "not_found" ? 404 : 400, e.code, e.message);
      throw e;
    }
  });

  signed.delete("/tokens/:id", (c) => {
    try {
      users.revokeToken(sessionOf(c).userId, c.req.param("id"));
      return c.json({ ok: true });
    } catch (e) {
      if (e instanceof UsersError) return err(c, 404, e.code, e.message);
      throw e;
    }
  });

  auth.route("/", signed);
  return auth;
}
