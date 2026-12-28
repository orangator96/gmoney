// The users store: users.db beside households.json. Users, their sign-in methods (passkeys, a password), sessions,
// household memberships, one-time reset codes and an append-only auth_log. Not a ledger: no undo, no events table.
// WebAuthn, cookies and rate limits are HTTP concerns and live in apps/server/src/auth; password hashing is passwords.ts.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { openDbRaw, type Db, type Row } from "./db.ts";
import { migrate, type MigrationOptions } from "./migrate.ts";
import { USERS_MIGRATIONS } from "./users-migrations.ts";

export type Role = "owner" | "member" | "view-only";
/** What a role may do in its household, weakest first. */
export const ROLE_RANK: readonly Role[] = ["view-only", "member", "owner"];
export const roleAtLeast = (have: Role | undefined, need: Role) => !!have && ROLE_RANK.indexOf(have) >= ROLE_RANK.indexOf(need);
export interface User {
  id: string;
  name: string;
  createdAt: string;
}
export interface PasskeyInput {
  id: string;
  publicKey: Uint8Array;
  counter: number;
  transports?: string[];
  rpId: string;
  deviceType?: string;
  backedUp?: boolean;
  label: string;
}
export interface PasskeyInfo {
  id: string;
  label: string;
  rpId: string;
  createdAt: string;
  lastUsedAt: string | null;
  counter: number;
  version: number;
}
export interface SessionRow {
  tokenHash: string;
  userId: string;
  remember: boolean;
  cookieSecure: boolean;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
}
export type AuthLogKind =
  | "claimed"
  | "signed_in"
  | "signed_out"
  | "passkey_added"
  | "passkey_removed"
  | "password_set"
  | "password_removed"
  | "reset_code_created"
  | "backup_downloaded"
  | "reset_used"
  | "recovery_codes_created"
  | "recovery_code_used"
  | "token_created"
  | "token_revoked"
  | "token_first_used"
  | "invite_created"
  | "invite_revoked"
  | "invite_used"
  | "member_added"
  | "role_changed"
  | "member_removed"
  | "assistants_on"
  | "assistants_off"
  | "member_left"
  | "user_removed";

/** What a personal API token may do, weakest first. `suggest` is for assistants (proposals that wait in To review); REST treats it like `read`. */
export const TOKEN_SCOPES = ["read", "suggest", "write"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
export const scopeAtLeast = (have: TokenScope, need: TokenScope) => TOKEN_SCOPES.indexOf(have) >= TOKEN_SCOPES.indexOf(need);
/** A token never goes beyond its user's role in the household: view-only (or no membership) reads, whatever the scope. */
export const capScope = (scope: TokenScope, role: Role | undefined): TokenScope => (roleAtLeast(role, "member") ? scope : "read");
export const TOKEN_EXPIRY_DAYS = [30, 90, 365] as const;
export const MAX_ACTIVE_TOKENS = 50;
export const TOKEN_TOUCH_MS = 5 * 60_000;

export interface TokenInfo {
  id: string;
  name: string;
  prefix: string;
  scope: TokenScope;
  householdId: string | null;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  version: number;
}
/** A token that passed lookup: who it acts as and what it reaches. */
export interface TokenAuth {
  id: string;
  userId: string;
  scope: TokenScope;
  householdId: string | null;
}

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const base62Random = (n: number) => {
  let out = "";
  while (out.length < n) {
    // 248 = 62 * 4: bytes above it are dropped so every character is equally likely.
    for (const b of randomBytes(n * 2)) if (b < 248 && out.length < n) out += B62[b % 62];
  }
  return out;
};
const checksum = (body: string) => {
  let n = crc32(body);
  let out = "";
  for (let i = 0; i < 6; i++) {
    out = B62[n % 62] + out;
    n = Math.floor(n / 62);
  }
  return out;
};
/** A new secret: gm_ + 36 random base62 characters + 6 of their CRC32, 45 characters in all. */
export function makeToken(): string {
  const body = base62Random(36);
  return `gm_${body}${checksum(body)}`;
}
/** Is this shaped like a gmoney token with a matching checksum? No database involved. */
export function checkTokenFormat(s: string): boolean {
  if (!/^gm_[0-9A-Za-z]{42}$/.test(s)) return false;
  const body = s.slice(3, 39);
  return checksum(body) === s.slice(39);
}

export class UsersError extends Error {
  constructor(
    message: string,
    public code:
      | "already_claimed" | "bad_name" | "last_method" | "not_found" | "bad_code" | "name_taken" | "too_many_tokens" | "bad_scope"
      | "forbidden" | "bad_role" | "already_member" | "no_such_person" | "last_owner" | "stale" | "confirm" | "confirm_households" | "sole_owner" | "last_household",
    /** What the caller needs to fix it: for `sole_owner`, who could take over each household (never a household's name). */
    public details?: unknown,
  ) {
    super(message);
  }
}

export interface Member {
  userId: string;
  name: string;
  role: Role;
  version: number;
}
export interface InviteInfo {
  id: string;
  householdId: string | null;
  role: Role | null;
  createdAt: string;
  expiresAt: string;
}
/** For `sole_owner`: a household that needs a new owner, and who is in it to choose from. */
export interface NeedsOwner {
  id: string;
  members: { userId: string; name: string }[];
}

export const SESSION_REMEMBER_MS = 90 * 86_400_000;
export const SESSION_PLAIN_MS = 12 * 3_600_000;
export const RESET_CODE_MS = 3_600_000;
export const RECOVERY_CODE_COUNT = 10;
export const INVITE_MS = 24 * 3_600_000;

/** Crockford base32 (no I, L, O, U), so a code read off paper can't be mistyped as a look-alike. */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** A recovery code: 10 random Crockford characters (50 bits) as XXXXX-XXXXX. */
export function makeRecoveryCode(): string {
  let raw = "";
  for (const b of randomBytes(10)) raw += CROCKFORD[b % 32]; // 256 is a multiple of 32, so every character is equally likely
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}
/** Upper case, no spaces or dashes, and the letters people confuse with digits read as those digits. */
export const normalizeRecovery = (code: string) =>
  String(code ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");

/** An invite code: 16 Crockford characters (80 bits), shown as XXXX-XXXX-XXXX-XXXX and typed back any way. */
export function makeInviteCode(): string {
  let raw = "";
  for (const b of randomBytes(16)) raw += CROCKFORD[b % 32];
  return raw.match(/.{4}/g)!.join("-");
}

/** A look at Today this long after the last one starts a new visit. */
export const VISIT_GAP_MS = 4 * 3_600_000;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const iso = (d: Date) => d.toISOString();

export class Users {
  /** Opens (creating if needed) <dataDir>/users.db and migrates it with the same guard a household has. */
  static open(dataDir: string, opts: Omit<MigrationOptions, "path"> = {}): Users {
    mkdirSync(dataDir, { recursive: true });
    const path = join(dataDir, "users.db");
    const fresh = !existsSync(path);
    const db = openDbRaw(path);
    try {
      migrate(db, USERS_MIGRATIONS, { ...opts, path });
    } catch (e) {
      db.close();
      throw e;
    }
    if (fresh) for (const ext of ["", "-wal", "-shm"]) if (existsSync(path + ext)) chmodSync(path + ext, 0o600);
    return new Users(db);
  }

  /** An in-memory users database, for tests and for a server with nobody to sign in. */
  static memory(): Users {
    const db = openDbRaw(":memory:");
    migrate(db, USERS_MIGRATIONS, { path: ":memory:", env: {}, channel: "dev" });
    return new Users(db);
  }

  constructor(readonly db: Db) {}

  /** Runs several Users calls as one transaction: all of them, or none if one throws. */
  atomically<T>(fn: () => T): T {
    return this.tx(fn);
  }

  private depth = 0;
  private tx<T>(fn: () => T): T {
    // A transaction inside one (forgetHousehold revoking tokens) just joins it.
    if (this.depth > 0) return fn();
    this.depth++;
    try {
      return this.tx1(fn);
    } finally {
      this.depth--;
    }
  }
  private tx1<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  private get(sql: string, ...p: any[]) {
    return this.db.prepare(sql).get(...p) as Row | undefined;
  }
  private all(sql: string, ...p: any[]) {
    return this.db.prepare(sql).all(...p) as Row[];
  }
  private run(sql: string, ...p: any[]) {
    return this.db.prepare(sql).run(...p);
  }

  // ---------- users ----------

  /** The server owner is the first user ever added (rows are never deleted): by row order, so a clock set back can't change who it is. */
  hasOwner(): boolean {
    return !!this.get("SELECT 1 AS x FROM users LIMIT 1");
  }
  owner(): User | undefined {
    const r = this.get("SELECT id, name, created_at FROM users WHERE removed_at IS NULL ORDER BY rowid LIMIT 1");
    return r && toUser(r);
  }

  /**
   * Creates the owner with their first sign-in method and an owner membership in every household, all or nothing.
   * Refuses when an owner already exists (two claims at once: the second finds the first's row).
   */
  createOwner(name: string, householdIds: string[], credential: { passwordHash: string } | { passkey: PasskeyInput }, now = new Date(), userId?: string): User {
    const n = checkUserName(name);
    return this.tx(() => {
      if (this.hasOwner()) throw new UsersError("This server already has an owner.", "already_claimed");
      const id = userId ?? randomUUID();
      const ts = iso(now);
      this.run("INSERT INTO users (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", id, n, ts, ts);
      for (const h of householdIds) this.addMembership(id, h, "owner", now);
      if ("passwordHash" in credential) this.run("INSERT INTO passwords (user_id, hash, created_at, updated_at) VALUES (?, ?, ?, ?)", id, credential.passwordHash, ts, ts);
      else this.insertPasskey(id, credential.passkey, ts);
      this.log("claimed", id, undefined, now);
      return { id, name: n, createdAt: ts };
    });
  }

  byName(name: string): User | undefined {
    const r = this.get("SELECT id, name, created_at FROM users WHERE name = ? AND removed_at IS NULL", String(name).trim());
    return r && toUser(r);
  }
  byId(id: string): User | undefined {
    const r = this.get("SELECT id, name, created_at FROM users WHERE id = ?", id);
    return r && toUser(r);
  }

  /** Everyone, with what the CLI shows. */
  list() {
    return this.all("SELECT id, name, created_at FROM users WHERE removed_at IS NULL ORDER BY created_at, rowid").map((r) => {
      const last = this.get("SELECT ts FROM auth_log WHERE user_id = ? AND kind = 'signed_in' ORDER BY seq DESC LIMIT 1", r.id);
      return {
        ...toUser(r),
        memberships: this.memberships(r.id as string),
        passkeys: (this.get("SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?", r.id)!.n as number) ?? 0,
        hasPassword: !!this.get("SELECT 1 AS x FROM passwords WHERE user_id = ?", r.id),
        recoveryCodesLeft: this.recoveryCodes(r.id as string).left,
        lastSignIn: (last?.ts as string | undefined) ?? null,
      };
    });
  }

  // ---------- passkeys ----------

  private insertPasskey(userId: string, p: PasskeyInput, ts: string) {
    this.run(
      `INSERT INTO passkeys (id, user_id, public_key, counter, transports, rp_id, device_type, backed_up, label, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id, userId, p.publicKey, p.counter, p.transports ? JSON.stringify(p.transports) : null, p.rpId, p.deviceType ?? null, p.backedUp ? 1 : 0, p.label.slice(0, 60) || "Passkey", ts,
    );
  }
  addPasskey(userId: string, p: PasskeyInput, now = new Date()) {
    this.tx(() => {
      this.requireNotRemoved(userId);
      this.insertPasskey(userId, p, iso(now));
      this.log("passkey_added", userId, { rpId: p.rpId }, now);
    });
  }
  passkeys(userId: string): PasskeyInfo[] {
    return this.all("SELECT id, label, rp_id, created_at, last_used_at, counter, version FROM passkeys WHERE user_id = ? ORDER BY created_at, rowid", userId).map(toPasskeyInfo);
  }
  /** The stored credential for a sign-in, with what verification needs. */
  passkey(id: string) {
    const r = this.get("SELECT * FROM passkeys WHERE id = ?", id);
    if (!r) return undefined;
    return {
      ...toPasskeyInfo(r),
      userId: r.user_id as string,
      publicKey: r.public_key as Uint8Array,
      transports: r.transports ? (JSON.parse(r.transports as string) as string[]) : undefined,
    };
  }
  touchPasskey(id: string, counter: number, now = new Date()) {
    this.run("UPDATE passkeys SET counter = ?, last_used_at = ?, version = version + 1 WHERE id = ?", counter, iso(now), id);
  }
  removePasskey(userId: string, id: string, now = new Date()) {
    this.tx(() => {
      if (!this.get("SELECT 1 AS x FROM passkeys WHERE id = ? AND user_id = ?", id, userId)) throw new UsersError("There's no such passkey.", "not_found");
      if (this.methodCount(userId) <= 1) throw new UsersError("That's your only way to sign in. Add another first.", "last_method");
      this.run("DELETE FROM passkeys WHERE id = ?", id);
      this.log("passkey_removed", userId, undefined, now);
    });
  }

  // ---------- password ----------

  passwordHash(userId: string): string | undefined {
    return this.get("SELECT hash FROM passwords WHERE user_id = ?", userId)?.hash as string | undefined;
  }
  setPassword(userId: string, hash: string, now = new Date()) {
    const ts = iso(now);
    this.tx(() => {
      this.requireNotRemoved(userId);
      this.run(
        "INSERT INTO passwords (user_id, hash, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET hash = excluded.hash, updated_at = excluded.updated_at",
        userId, hash, ts, ts,
      );
      this.log("password_set", userId, undefined, now);
    });
  }
  /**
   * The server owner's new password, set from the server's shell (`gmoney users reset-owner`). Ends all of their
   * sessions and deletes their unused reset codes; passkeys, recovery codes and API tokens stay. Takes a hash, so
   * nothing slow runs inside the transaction. Returns the owner.
   */
  resetOwnerPassword(hash: string, now = new Date()): User {
    return this.tx(() => {
      const owner = this.owner();
      if (!owner) throw new UsersError("This server has no owner yet.", "not_found");
      this.setPassword(owner.id, hash, now);
      this.deleteSessionsForUser(owner.id);
      this.run("DELETE FROM reset_codes WHERE user_id = ? AND used_at IS NULL", owner.id);
      return owner;
    });
  }
  removePassword(userId: string, now = new Date()) {
    this.tx(() => {
      if (!this.passwordHash(userId)) return;
      if (this.methodCount(userId) <= 1) throw new UsersError("That's your only way to sign in. Add a passkey first.", "last_method");
      this.run("DELETE FROM passwords WHERE user_id = ?", userId);
      this.log("password_removed", userId, undefined, now);
    });
  }
  private methodCount(userId: string): number {
    return (this.get("SELECT (SELECT COUNT(*) FROM passkeys WHERE user_id = ?) + (SELECT COUNT(*) FROM passwords WHERE user_id = ?) AS n", userId, userId)!.n as number) ?? 0;
  }

  // ---------- sessions ----------

  /** Stores only the token's hash. The expiry is derived from `remember` and renewed by renewSession. */
  createSession(token: string, userId: string, o: { remember: boolean; cookieSecure: boolean; userAgent?: string }, now = new Date()): SessionRow {
    const ts = iso(now);
    const expires = iso(new Date(now.getTime() + (o.remember ? SESSION_REMEMBER_MS : SESSION_PLAIN_MS)));
    const tokenHash = hashToken(token);
    this.run(
      "INSERT INTO sessions (token_hash, user_id, remember, cookie_secure, user_agent, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      tokenHash, userId, o.remember ? 1 : 0, o.cookieSecure ? 1 : 0, o.userAgent ? o.userAgent.slice(0, 200) : null, ts, ts, expires,
    );
    return { tokenHash, userId, remember: o.remember, cookieSecure: o.cookieSecure, createdAt: ts, lastSeenAt: ts, expiresAt: expires };
  }
  /** The live session for a token, or undefined when it's unknown or expired. */
  lookupSession(token: string, now = new Date()): SessionRow | undefined {
    const r = this.get("SELECT s.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND u.removed_at IS NULL", hashToken(token));
    if (!r || (r.expires_at as string) <= iso(now)) return undefined;
    return {
      tokenHash: r.token_hash as string,
      userId: r.user_id as string,
      remember: !!r.remember,
      cookieSecure: !!r.cookie_secure,
      createdAt: r.created_at as string,
      lastSeenAt: r.last_seen_at as string,
      expiresAt: r.expires_at as string,
    };
  }
  /** Marks the session used now and moves its expiry out. Returns the new expiry. */
  renewSession(tokenHash: string, now = new Date()): string {
    const r = this.get("SELECT remember FROM sessions WHERE token_hash = ?", tokenHash);
    const expires = iso(new Date(now.getTime() + (r?.remember ? SESSION_REMEMBER_MS : SESSION_PLAIN_MS)));
    this.run("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?", iso(now), expires, tokenHash);
    return expires;
  }
  deleteSession(token: string) {
    this.run("DELETE FROM sessions WHERE token_hash = ?", hashToken(token));
  }
  /** Ends every session of a user, optionally keeping the one with this token. */
  deleteSessionsForUser(userId: string, keepToken?: string) {
    if (keepToken) this.run("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?", userId, hashToken(keepToken));
    else this.run("DELETE FROM sessions WHERE user_id = ?", userId);
  }
  deleteExpired(now = new Date()) {
    this.run("DELETE FROM sessions WHERE expires_at <= ?", iso(now));
    this.run("DELETE FROM reset_codes WHERE expires_at <= ?", iso(new Date(now.getTime() - 86_400_000)));
  }

  // ---------- memberships ----------

  memberships(userId: string): { householdId: string; role: Role }[] {
    return this.all("SELECT household_id, role FROM memberships WHERE user_id = ? ORDER BY created_at, rowid", userId).map((r) => ({ householdId: r.household_id as string, role: r.role as Role }));
  }
  roleIn(userId: string, householdId: string): Role | undefined {
    return this.get("SELECT role FROM memberships WHERE user_id = ? AND household_id = ?", userId, householdId)?.role as Role | undefined;
  }
  addMembership(userId: string, householdId: string, role: Role = "owner", now = new Date()) {
    this.tx(() => {
      this.requireNotRemoved(userId);
      this.run("INSERT OR IGNORE INTO memberships (user_id, household_id, role, created_at) VALUES (?, ?, ?, ?)", userId, householdId, role, iso(now));
      this.markKnown(householdId, iso(now));
    });
  }
  /** A request already in flight when its person was removed must not give them anything new. */
  private requireNotRemoved(userId: string) {
    if (this.get("SELECT 1 AS x FROM users WHERE id = ? AND removed_at IS NOT NULL", userId)) throw new UsersError("There's no such person.", "not_found");
  }
  private markKnown(householdId: string, ts: string) {
    this.run("INSERT OR IGNORE INTO known_households (household_id, first_seen_at) VALUES (?, ?)", householdId, ts);
  }
  /**
   * Records that a person, signed in through the browser, is looking at a household's Today. Returns when the visit
   * before this one was last seen, or null on their first visit. Reloading within a visit doesn't move it.
   */
  recordVisit(userId: string, householdId: string, now = new Date()): { previous: string | null } {
    return this.tx(() => {
      const row = this.get("SELECT current_visit_at, previous_visit_at, last_seen_at FROM visits WHERE user_id = ? AND household_id = ?", userId, householdId);
      const fresh = !row || now.getTime() - Date.parse(row.last_seen_at as string) > VISIT_GAP_MS;
      const previous = (row ? (fresh ? row.last_seen_at : row.previous_visit_at) : null) as string | null;
      const current = fresh ? iso(now) : (row!.current_visit_at as string);
      this.run(
        `INSERT INTO visits (user_id, household_id, current_visit_at, previous_visit_at, last_seen_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (user_id, household_id) DO UPDATE SET current_visit_at = excluded.current_visit_at,
           previous_visit_at = excluded.previous_visit_at, last_seen_at = excluded.last_seen_at`,
        userId, householdId, current, previous, iso(now),
      );
      return { previous };
    });
  }

  /** What a person keeps about a household's reports. A value never saved, or one that no longer reads, is null. */
  reportSettings(userId: string, householdId: string): { last: unknown; tiles: unknown } {
    const row = this.get("SELECT last, tiles FROM report_settings WHERE user_id = ? AND household_id = ?", userId, householdId);
    const read = (text: unknown) => {
      try {
        return typeof text === "string" ? (JSON.parse(text) as unknown) : null;
      } catch {
        return null;
      }
    };
    return { last: read(row?.last), tiles: read(row?.tiles) };
  }

  /** Writes only the fields given, so remembering `last` on one device never touches the tiles pinned on another. */
  saveReportSettings(userId: string, householdId: string, patch: { last?: unknown; tiles?: unknown }, now = new Date()): void {
    const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
    this.tx(() => {
      this.requireNotRemoved(userId);
      // The person may have been taken out of the household while the request was still arriving.
      if (!this.roleIn(userId, householdId)) throw new UsersError("There's no household with that id.", "not_found");
      this.run(
        `INSERT INTO report_settings (user_id, household_id, last, tiles, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (user_id, household_id) DO UPDATE SET last = COALESCE(excluded.last, last),
           tiles = COALESCE(excluded.tiles, tiles), updated_at = excluded.updated_at`,
        userId, householdId, json(patch.last), json(patch.tiles), iso(now),
      );
    });
  }

  /** How a person looks at a household's budget, kept beside their report settings. Null until saved. */
  budgetSettings(userId: string, householdId: string): unknown {
    const text = this.get("SELECT budget FROM report_settings WHERE user_id = ? AND household_id = ?", userId, householdId)?.budget;
    try {
      return typeof text === "string" ? (JSON.parse(text) as unknown) : null;
    } catch {
      return null;
    }
  }

  saveBudgetSettings(userId: string, householdId: string, value: unknown, now = new Date()): void {
    this.tx(() => {
      this.requireNotRemoved(userId);
      if (!this.roleIn(userId, householdId)) throw new UsersError("There's no household with that id.", "not_found");
      this.run(
        `INSERT INTO report_settings (user_id, household_id, budget, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id, household_id) DO UPDATE SET budget = excluded.budget, updated_at = excluded.updated_at`,
        userId, householdId, JSON.stringify(value), iso(now),
      );
    });
  }

  forgetHousehold(householdId: string, now = new Date()) {
    this.tx(() => {
      this.run("DELETE FROM memberships WHERE household_id = ?", householdId);
      this.run("DELETE FROM invites WHERE household_id = ?", householdId);
      this.run("DELETE FROM known_households WHERE household_id = ?", householdId);
      this.run("DELETE FROM visits WHERE household_id = ?", householdId);
      this.run("DELETE FROM report_settings WHERE household_id = ?", householdId);
      this.revokeTokensForHousehold(householdId, now);
    });
  }
  /**
   * Households users.db has never seen (added to households.json by hand, or copied in) go to the server owner.
   * One that somebody owns, or used to, is never handed over. Returns the ids it assigned.
   */
  assignOrphans(householdIds: string[], now = new Date()): string[] {
    const owner = this.owner();
    if (!owner) return [];
    return this.tx(() => {
      // Every household with a membership counts as seen, so no insert path can miss one.
      this.run("INSERT OR IGNORE INTO known_households (household_id, first_seen_at) SELECT household_id, MIN(created_at) FROM memberships GROUP BY household_id");
      const out: string[] = [];
      for (const h of householdIds) {
        if (this.get("SELECT 1 AS x FROM known_households WHERE household_id = ?", h)) continue;
        this.addMembership(owner.id, h, "owner", now);
        out.push(h);
      }
      return out;
    });
  }

  // ---------- API tokens ----------

  /** Makes a token for a user. Only its SHA-256 and a short prefix are kept; the secret is returned this once. */
  createToken(userId: string, o: { name: string; scope: TokenScope; householdId: string | null; expiresInDays: number | null }, now = new Date()): { token: string; info: TokenInfo } {
    const name = String(o.name ?? "").trim();
    if (!name || name.length > 60) throw new UsersError("Give the token a name of 1 to 60 characters.", "bad_name");
    if (!TOKEN_SCOPES.includes(o.scope)) throw new UsersError("That isn't an access level.", "bad_scope");
    if (o.householdId !== null && !this.roleIn(userId, o.householdId)) throw new UsersError("There's no household with that id.", "not_found");
    if (o.expiresInDays !== null && !(Number.isInteger(o.expiresInDays) && o.expiresInDays > 0 && o.expiresInDays <= 3650)) throw new UsersError("That isn't a valid expiry.", "bad_name");
    return this.tx(() => {
      this.requireNotRemoved(userId);
      const t = iso(now);
      const active = this.all("SELECT name, expires_at FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL", userId).filter((r) => !r.expires_at || (r.expires_at as string) > t);
      if (active.length >= MAX_ACTIVE_TOKENS) throw new UsersError(`You can have up to ${MAX_ACTIVE_TOKENS} active tokens. Revoke one first.`, "too_many_tokens");
      if (active.some((r) => (r.name as string).toLowerCase() === name.toLowerCase())) throw new UsersError("You already have an active token with that name.", "name_taken");
      const token = makeToken();
      const id = randomUUID();
      const expiresAt = o.expiresInDays === null ? null : iso(new Date(now.getTime() + o.expiresInDays * 86_400_000));
      this.run(
        "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, scope, household_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id, userId, name, hashToken(token), token.slice(0, 7), o.scope, o.householdId, t, expiresAt,
      );
      this.log("token_created", userId, { tokenId: id, scope: o.scope, householdId: o.householdId }, now);
      return { token, info: this.tokenInfo(id)! };
    });
  }
  private tokenInfo(id: string): TokenInfo | undefined {
    const r = this.get("SELECT * FROM api_tokens WHERE id = ?", id);
    return r && toTokenInfo(r);
  }
  /** Every token of a user, active ones first (newest first), then expired and revoked. */
  tokens(userId: string, now = new Date()): TokenInfo[] {
    const t = iso(now);
    const list = this.all("SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC, rowid DESC", userId).map(toTokenInfo);
    const live = (x: TokenInfo) => !x.revokedAt && (!x.expiresAt || x.expiresAt > t);
    return [...list.filter(live), ...list.filter((x) => !live(x))];
  }
  /** Finds a token by its secret. undefined = unknown; otherwise ok, or why it can't be used. Doesn't touch it. */
  lookupToken(secret: string, now = new Date()): { ok: true; token: TokenAuth } | { ok: false; reason: "expired" | "revoked" } | undefined {
    const r = this.get("SELECT t.* FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND u.removed_at IS NULL", hashToken(secret));
    if (!r) return undefined;
    if (r.revoked_at) return { ok: false, reason: "revoked" };
    if (r.expires_at && (r.expires_at as string) <= iso(now)) return { ok: false, reason: "expired" };
    return { ok: true, token: { id: r.id as string, userId: r.user_id as string, scope: r.scope as TokenScope, householdId: (r.household_id as string | null) ?? null } };
  }
  /** Marks a token used: at most every 5 minutes, but the very first use at once (and logged). */
  touchToken(id: string, via: "api" | "mcp", now = new Date()) {
    const r = this.get("SELECT user_id, last_used_at FROM api_tokens WHERE id = ?", id);
    if (!r) return;
    const last = r.last_used_at as string | null;
    if (last && now.getTime() - Date.parse(last) <= TOKEN_TOUCH_MS) return;
    this.tx(() => {
      this.run("UPDATE api_tokens SET last_used_at = ?, version = version + 1 WHERE id = ?", iso(now), id);
      if (!last) this.log("token_first_used", r.user_id as string, { tokenId: id, via }, now);
    });
  }
  /** Revokes one of the user's own tokens. Revoking twice does nothing more; someone else's token is not_found. */
  revokeToken(userId: string, id: string, now = new Date()) {
    this.tx(() => {
      const r = this.get("SELECT revoked_at FROM api_tokens WHERE id = ? AND user_id = ?", id, userId);
      if (!r) throw new UsersError("There's no such token.", "not_found");
      if (r.revoked_at) return;
      this.run("UPDATE api_tokens SET revoked_at = ?, version = version + 1 WHERE id = ?", iso(now), id);
      this.log("token_revoked", userId, { tokenId: id }, now);
    });
  }
  /** Every token scoped to the household, or only one person's (they left it; others keep theirs). */
  revokeTokensForHousehold(householdId: string, now = new Date(), userId?: string) {
    this.tx(() => {
      for (const r of this.all("SELECT id, user_id FROM api_tokens WHERE household_id = ? AND revoked_at IS NULL AND (? IS NULL OR user_id = ?)", householdId, userId ?? null, userId ?? null)) {
        this.run("UPDATE api_tokens SET revoked_at = ?, version = version + 1 WHERE id = ?", iso(now), r.id);
        this.log("token_revoked", r.user_id as string, { tokenId: r.id }, now);
      }
    });
  }
  /** The household ids a token reaches right now: its own (if the user is still a member), or all the user's memberships. */
  tokenHouseholds(token: Pick<TokenAuth, "userId" | "householdId">): string[] {
    if (token.householdId) return this.roleIn(token.userId, token.householdId) ? [token.householdId] : [];
    return this.memberships(token.userId).map((m) => m.householdId);
  }

  // ---------- reset codes ----------

  /** A one-time code from the server's shell, valid an hour, replacing any earlier unused one. Only its hash is kept. */
  createResetCode(userId: string, now = new Date()): string {
    return this.tx(() => {
      this.requireNotRemoved(userId);
      return this.insertResetCode(userId, null, now).code;
    });
  }
  /**
   * The same code made by the server owner for someone who can't sign in. Using it replaces every way in (see
   * useResetCode), and the person is told while it waits and after (pendingResetLink, resets).
   */
  createResetLink(by: string, userId: string, now = new Date()): { code: string; expiresAt: string } {
    return this.tx(() => {
      this.requireServerOwner(by);
      // Not themselves: they have recovery codes and the server's shell. Forbidden, too, for anyone who isn't here.
      if (userId === by || !this.present(userId)) throw new UsersError("You can't reset that sign-in.", "forbidden");
      return this.insertResetCode(userId, by, now);
    });
  }
  private insertResetCode(userId: string, by: string | null, now: Date): { code: string; expiresAt: string } {
    const code = randomBytes(10).toString("hex").toUpperCase().replace(/(.{5})(?=.)/g, "$1-");
    const expiresAt = iso(new Date(now.getTime() + RESET_CODE_MS));
    this.run("DELETE FROM reset_codes WHERE user_id = ? AND used_at IS NULL", userId);
    this.run("INSERT INTO reset_codes (code_hash, user_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)", hashToken(normalizeReset(code)), userId, by, iso(now), expiresAt);
    this.log("reset_code_created", userId, by ? { by } : undefined, now);
    return { code, expiresAt };
  }
  /** Who a reset code belongs to when it is unused and unexpired (changes nothing). */
  checkResetCode(code: string, now = new Date()): User | undefined {
    const r = this.get("SELECT user_id FROM reset_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?", hashToken(normalizeReset(code)), iso(now));
    return r ? this.byId(r.user_id as string) : undefined;
  }
  /**
   * Spends a reset code (once) and ends all of that user's sessions. One the server owner made (`by` set) also removes
   * their password, passkeys and recovery codes and revokes their tokens, so whoever uses it can't do so unnoticed:
   * the caller adds the new way in within the same transaction. Returns undefined when the code isn't valid.
   */
  useResetCode(code: string, now = new Date()): (User & { by: string | null }) | undefined {
    return this.tx(() => {
      const user = this.checkResetCode(code, now);
      if (!user) return undefined;
      const hash = hashToken(normalizeReset(code));
      const by = this.get("SELECT created_by FROM reset_codes WHERE code_hash = ?", hash)!.created_by as string | null;
      this.run("UPDATE reset_codes SET used_at = ? WHERE code_hash = ?", iso(now), hash);
      this.run("DELETE FROM sessions WHERE user_id = ?", user.id);
      if (by) {
        for (const table of ["passkeys", "passwords", "recovery_codes"]) this.run(`DELETE FROM ${table} WHERE user_id = ?`, user.id);
        for (const t of this.all("SELECT id FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL", user.id)) this.revokeToken(user.id, t.id as string, now);
      }
      this.log("reset_used", user.id, by ? { by } : undefined, now);
      return { ...user, by };
    });
  }
  /** The server owner's link that is waiting for this person, if any: who made it (a name) and until when. */
  pendingResetLink(userId: string, now = new Date()): { by: string; expiresAt: string } | undefined {
    const r = this.get(
      "SELECT u.name, r.expires_at FROM reset_codes r JOIN users u ON u.id = r.created_by WHERE r.user_id = ? AND r.used_at IS NULL AND r.expires_at > ?",
      userId, iso(now),
    );
    return r && { by: r.name as string, expiresAt: r.expires_at as string };
  }
  /** Every server-owner link ever used on this person's sign-in, newest first. Read from the log, which is kept. */
  resets(userId: string): { by: string; at: string }[] {
    return this.all("SELECT ts, data FROM auth_log WHERE user_id = ? AND kind = 'reset_used' AND data IS NOT NULL ORDER BY seq DESC", userId).map((r) => ({
      by: this.byId((JSON.parse(r.data as string) as { by: string }).by)!.name,
      at: r.ts as string,
    }));
  }

  // ---------- recovery codes ----------

  /**
   * A new set of one-time recovery codes for a user, replacing every earlier one (used or not). Only their hashes are
   * kept; the codes are returned this once.
   */
  createRecoveryCodes(userId: string, now = new Date()): string[] {
    const codes = new Set<string>();
    while (codes.size < RECOVERY_CODE_COUNT) codes.add(makeRecoveryCode());
    const list = [...codes];
    this.tx(() => {
      this.requireNotRemoved(userId);
      this.run("DELETE FROM recovery_codes WHERE user_id = ?", userId);
      for (const c of list) this.run("INSERT INTO recovery_codes (code_hash, user_id, created_at) VALUES (?, ?, ?)", hashToken(normalizeRecovery(c)), userId, iso(now));
      this.log("recovery_codes_created", userId, { count: list.length }, now);
    });
    return list;
  }
  /** How many unused recovery codes a user has, and when the set was made (null when they have none). */
  recoveryCodes(userId: string): { left: number; total: number; createdAt: string | null } {
    const r = this.get("SELECT COUNT(*) AS total, SUM(used_at IS NULL) AS left, MIN(created_at) AS created_at FROM recovery_codes WHERE user_id = ?", userId)!;
    return { left: (r.left as number | null) ?? 0, total: (r.total as number) ?? 0, createdAt: (r.created_at as string | null) ?? null };
  }
  /** Who an unused recovery code belongs to (changes nothing). Anything not shaped like one is never looked up. */
  checkRecoveryCode(code: string): User | undefined {
    const n = normalizeRecovery(code);
    if (n.length !== 10) return undefined;
    const r = this.get("SELECT user_id FROM recovery_codes WHERE code_hash = ? AND used_at IS NULL", hashToken(n));
    return r ? this.byId(r.user_id as string) : undefined;
  }
  /** Spends a recovery code (once) and ends all of that user's sessions, like a reset code. undefined when it isn't valid. */
  useRecoveryCode(code: string, now = new Date()): User | undefined {
    return this.tx(() => {
      const user = this.checkRecoveryCode(code);
      if (!user) return undefined;
      this.run("UPDATE recovery_codes SET used_at = ? WHERE code_hash = ?", iso(now), hashToken(normalizeRecovery(code)));
      this.run("DELETE FROM sessions WHERE user_id = ?", user.id);
      this.log("recovery_code_used", user.id, { left: this.recoveryCodes(user.id).left }, now);
      return user;
    });
  }

  // ---------- people: who the server owner is ----------

  isServerOwner(userId: string): boolean {
    return this.owner()?.id === userId;
  }
  private requireServerOwner(userId: string) {
    if (!this.isServerOwner(userId)) throw new UsersError("Only whoever runs this gmoney can do that.", "forbidden");
  }
  private requireHouseholdOwner(userId: string, householdId: string) {
    if (this.roleIn(userId, householdId) !== "owner") throw new UsersError("Only an owner of this household can do that.", "forbidden");
  }

  // ---------- invites (for new people only) ----------

  /** A one-time code for a new person, valid 24 hours. Only its hash is kept; the code is returned this once. */
  createInvite(by: string, o: { householdId?: string; role?: Role } = {}, now = new Date()): { id: string; code: string; expiresAt: string } {
    return this.tx(() => {
      this.requireServerOwner(by);
      if ((o.householdId === undefined) !== (o.role === undefined)) throw new UsersError("Choose both a household and a role, or neither.", "bad_role");
      if (o.householdId !== undefined) {
        this.requireHouseholdOwner(by, o.householdId);
        checkRole(o.role!);
      }
      const id = randomUUID();
      const code = makeInviteCode();
      const expiresAt = iso(new Date(now.getTime() + INVITE_MS));
      // `kind` is left over from a second kind of invite that was dropped before anyone could make one.
      this.run(
        "INSERT INTO invites (id, code_hash, kind, household_id, role, created_by, created_at, expires_at) VALUES (?, ?, 'account', ?, ?, ?, ?, ?)",
        id, hashToken(normalizeRecovery(code)), o.householdId ?? null, o.role ?? null, by, iso(now), expiresAt,
      );
      this.log("invite_created", by, { inviteId: id, householdId: o.householdId ?? null, role: o.role ?? null }, now);
      return { id, code, expiresAt };
    });
  }
  /**
   * What a code would do, when it can still be used (changes nothing). Whoever made it must still be allowed to: the
   * server owner, and still an owner of the household it names.
   */
  checkInvite(code: string, now = new Date()): (InviteInfo & { invitedBy: User }) | undefined {
    const n = normalizeRecovery(code);
    if (n.length !== 16) return undefined;
    const r = this.get("SELECT * FROM invites WHERE code_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?", hashToken(n), iso(now));
    if (!r || !this.isServerOwner(r.created_by as string)) return undefined;
    if (r.household_id && this.roleIn(r.created_by as string, r.household_id as string) !== "owner") return undefined;
    return { ...toInvite(r), invitedBy: this.byId(r.created_by as string)! };
  }
  /**
   * Makes the new person with their first way to sign in (and the invite's membership, if it has one) and spends the
   * code, all or nothing. A taken name leaves the code usable.
   */
  useInvite(code: string, name: string, credential: { passwordHash: string } | { passkey: PasskeyInput }, now = new Date(), userId?: string): User {
    const n = checkUserName(name);
    return this.tx(() => {
      const invite = this.checkInvite(code, now);
      if (!invite) throw new UsersError("That invite doesn't work any more. Ask for a new one.", "bad_code");
      // A removed person's name stays theirs, so history can't be taken over.
      if (this.nameTaken(n)) throw new UsersError("Someone here already has that name.", "name_taken");
      const id = userId ?? randomUUID();
      const ts = iso(now);
      this.run("INSERT INTO users (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", id, n, ts, ts);
      if (invite.householdId) this.addMembership(id, invite.householdId, invite.role!, now);
      if ("passwordHash" in credential) this.run("INSERT INTO passwords (user_id, hash, created_at, updated_at) VALUES (?, ?, ?, ?)", id, credential.passwordHash, ts, ts);
      else this.insertPasskey(id, credential.passkey, ts);
      this.run("UPDATE invites SET used_at = ?, used_by = ?, version = version + 1 WHERE id = ?", ts, id, invite.id);
      this.log("invite_used", id, { inviteId: invite.id, subject: id }, now);
      return { id, name: n, createdAt: ts };
    });
  }
  /** The invites still waiting to be used, newest first. */
  invites(by: string, now = new Date()): InviteInfo[] {
    this.requireServerOwner(by);
    return this.all("SELECT * FROM invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC, rowid DESC", iso(now)).map(toInvite);
  }
  revokeInvite(by: string, id: string, now = new Date()) {
    this.tx(() => {
      this.requireServerOwner(by);
      const r = this.get("SELECT revoked_at, used_at FROM invites WHERE id = ?", id);
      if (!r) throw new UsersError("There's no such invite.", "not_found");
      if (r.revoked_at || r.used_at) return;
      this.run("UPDATE invites SET revoked_at = ?, version = version + 1 WHERE id = ?", iso(now), id);
      this.log("invite_revoked", by, { inviteId: id }, now);
    });
  }

  /** A household that had people and has none now (one that couldn't be removed with them). Nobody can open it. */
  isAbandoned(householdId: string): boolean {
    return !this.members(householdId).length && !!this.get("SELECT 1 AS x FROM known_households WHERE household_id = ?", householdId);
  }

  /** Is this name in use, a removed person's included (theirs stays theirs)? */
  nameTaken(name: string): boolean {
    return !!this.get("SELECT 1 AS x FROM users WHERE name = ?", String(name).trim());
  }

  // ---------- members ----------

  members(householdId: string): Member[] {
    return this.all(
      "SELECT m.user_id, u.name, m.role, m.version FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.household_id = ? AND u.removed_at IS NULL ORDER BY m.created_at, m.rowid",
      householdId,
    ).map((r) => ({ userId: r.user_id as string, name: r.name as string, role: r.role as Role, version: r.version as number }));
  }
  /**
   * Adds someone who already signs in here, with no invite. The server owner may name them by id (they see the list);
   * any other owner has to type their exact name, so only the server owner learns who has an account.
   */
  addMember(by: string, householdId: string, who: { userId: string } | { name: string }, role: Role, now = new Date()): Member {
    return this.tx(() => {
      this.requireHouseholdOwner(by, householdId);
      checkRole(role);
      if ("userId" in who) this.requireServerOwner(by);
      const user = "userId" in who ? this.present(who.userId) : this.byName(who.name);
      if (!user) throw new UsersError("No one here has that name. Whoever runs this server can invite them.", "no_such_person");
      if (this.roleIn(user.id, householdId)) throw new UsersError("They're already in this household.", "already_member");
      this.addMembership(user.id, householdId, role, now);
      this.log("member_added", by, { householdId, role, subject: user.id }, now);
      return { userId: user.id, name: user.name, role, version: 1 };
    });
  }
  private present(userId: string): User | undefined {
    const r = this.get("SELECT id, name, created_at FROM users WHERE id = ? AND removed_at IS NULL", userId);
    return r && toUser(r);
  }
  private membership(householdId: string, userId: string): Member {
    const m = this.members(householdId).find((x) => x.userId === userId);
    if (!m) throw new UsersError("They aren't in this household.", "not_found");
    return m;
  }
  private lastOwner(householdId: string, userId: string): boolean {
    const owners = this.members(householdId).filter((m) => m.role === "owner");
    return owners.length === 1 && owners[0]!.userId === userId;
  }
  private writeRole(by: string, householdId: string, m: Member, role: Role, now: Date) {
    this.run("UPDATE memberships SET role = ?, version = version + 1 WHERE household_id = ? AND user_id = ?", role, householdId, m.userId);
    this.log("role_changed", by, { householdId, from: m.role, to: role, subject: m.userId }, now);
  }
  setRole(by: string, householdId: string, userId: string, role: Role, version: number, now = new Date()): Member {
    return this.tx(() => {
      this.requireHouseholdOwner(by, householdId);
      checkRole(role);
      const m = this.membership(householdId, userId);
      if (m.version !== version) throw new UsersError("The list of members changed. Look again.", "stale");
      if (m.role === role) return m;
      if (this.lastOwner(householdId, userId)) throw new UsersError("A household needs an owner. Make someone else one first.", "last_owner");
      this.writeRole(by, householdId, m, role, now);
      return { ...m, role, version: m.version + 1 };
    });
  }
  /** An owner removes someone, or someone leaves (`by` is them). Their tokens for this household stop working. */
  removeMember(by: string, householdId: string, userId: string, now = new Date()) {
    this.tx(() => {
      const leaving = by === userId;
      if (!leaving) this.requireHouseholdOwner(by, householdId);
      this.membership(householdId, userId);
      if (this.lastOwner(householdId, userId)) throw new UsersError("A household needs an owner. Make someone else one first.", "last_owner");
      this.run("DELETE FROM memberships WHERE household_id = ? AND user_id = ?", householdId, userId);
      this.run("DELETE FROM visits WHERE household_id = ? AND user_id = ?", householdId, userId);
      this.run("DELETE FROM report_settings WHERE household_id = ? AND user_id = ?", householdId, userId);
      this.revokeTokensForHousehold(householdId, now, userId);
      this.log(leaving ? "member_left" : "member_removed", by, { householdId, subject: userId }, now);
    });
  }

  // ---------- removing a person ----------

  /**
   * The server owner removes someone. Their ways to sign in, codes, sessions, tokens, memberships and AI models go; the
   * row stays (`removed_at`), so history can name them. A household they alone own, but others are in, needs a new
   * owner from among those others (`newOwners`): never anyone from outside it, so this opens nobody's household.
   * Households only they are in are returned for the caller to remove, and only with `removeHouseholds`. With `onServer`
   * (every household's id) it refuses, before changing anything, when those would leave the server with none.
   */
  removeUser(by: string, userId: string, o: { confirm: string; removeHouseholds?: boolean; newOwners?: Record<string, string>; onServer?: string[] }, now = new Date()): { removeHouseholds: string[] } {
    return this.tx(() => {
      this.requireServerOwner(by);
      if (userId === by) throw new UsersError("You can't remove yourself.", "forbidden");
      const user = this.present(userId);
      if (!user) throw new UsersError("There's no such person.", "not_found");
      if (String(o.confirm ?? "").trim().toLowerCase() !== user.name.toLowerCase()) throw new UsersError(`Type their name, ${user.name}, to remove them.`, "confirm");

      const { own, shared } = this.households(userId);
      const promote: { householdId: string; member: Member }[] = [];
      const needs: NeedsOwner[] = [];
      // A choice counts only for a household they alone own and others are in; any other entry is ignored.
      for (const { id, members } of shared) {
        const next = members.find((m) => m.userId === o.newOwners?.[id]);
        if (next) promote.push({ householdId: id, member: this.membership(id, next.userId) });
        else needs.push({ id, members });
      }
      if (needs.length) throw new UsersError("Choose a new owner for the households they alone own.", "sole_owner", { households: needs });
      if (own.length && !o.removeHouseholds) throw new UsersError(`They have ${own.length} household(s) of their own. Say to remove those too.`, "confirm_households", { households: own.length });

      if (o.onServer?.length && o.onServer.every((h) => own.includes(h))) {
        throw new UsersError("That would remove the only household on this server. Start one of your own first.", "last_household");
      }

      for (const p of promote) this.writeRole(by, p.householdId, p.member, "owner", now);
      for (const table of ["passkeys", "passwords", "sessions", "reset_codes", "recovery_codes", "api_tokens", "memberships", "visits", "report_settings"]) this.run(`DELETE FROM ${table} WHERE user_id = ?`, userId);
      this.run("DELETE FROM invites WHERE created_by = ? AND used_at IS NULL", userId);
      // Their AI models hold their own keys, which must not go on being used.
      this.run("DELETE FROM ai_provider_usage WHERE provider_id IN (SELECT id FROM ai_providers WHERE owner_user_id = ?)", userId);
      this.run("DELETE FROM ai_providers WHERE owner_user_id = ?", userId);
      this.run("UPDATE users SET removed_at = ?, updated_at = ?, version = version + 1 WHERE id = ?", iso(now), iso(now), userId);
      this.log("user_removed", by, { subject: userId, householdsRemoved: own.length }, now);
      return { removeHouseholds: own };
    });
  }

  /** A person's households as removing them sees it: theirs alone, and those shared ones only they own. */
  private households(userId: string): { own: string[]; shared: NeedsOwner[] } {
    const own: string[] = [];
    const shared: NeedsOwner[] = [];
    for (const { householdId } of this.memberships(userId)) {
      const others = this.members(householdId).filter((m) => m.userId !== userId);
      if (!others.length) own.push(householdId);
      else if (this.lastOwner(householdId, userId)) shared.push({ id: householdId, members: others.map((m) => ({ userId: m.userId, name: m.name })) });
    }
    return { own, shared };
  }
  /** What the server owner is asked before removing someone. Changes nothing, and names no household or model. */
  removalPreview(by: string, userId: string): { privateHouseholds: number; shared: NeedsOwner[]; aiModels: number } {
    this.requireServerOwner(by);
    if (userId === by) throw new UsersError("You can't remove yourself.", "forbidden");
    if (!this.present(userId)) throw new UsersError("There's no such person.", "not_found");
    const { own, shared } = this.households(userId);
    const aiModels = this.get("SELECT COUNT(*) AS n FROM ai_providers WHERE owner_user_id = ?", userId)!.n as number;
    return { privateHouseholds: own.length, shared, aiModels };
  }

  // ---------- server settings ----------

  /** The stored switch for outside assistants (`/mcp`); undefined when nobody has used it. */
  assistantsChoice(): boolean | undefined {
    const r = this.get("SELECT value FROM server_settings WHERE key = 'mcp'");
    return r && r.value === "on";
  }
  /**
   * Stores the switch for outside assistants; only whoever runs the server may. `was` is whether they could connect
   * until now, which the stored choice alone can't say: a change is logged, saying the same thing again isn't.
   */
  setAssistants(by: string, on: boolean, was: boolean, now = new Date()) {
    this.tx(() => {
      this.requireServerOwner(by);
      this.run(
        "INSERT INTO server_settings (key, value, updated_at) VALUES ('mcp', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        on ? "on" : "off",
        iso(now),
      );
      if (on !== was) this.log(on ? "assistants_on" : "assistants_off", by, undefined, now);
    });
  }

  // ---------- log ----------

  /** What happened, never a secret. */
  log(kind: AuthLogKind, userId: string | null, data?: Record<string, unknown>, now = new Date()) {
    this.run("INSERT INTO auth_log (ts, user_id, kind, data) VALUES (?, ?, ?, ?)", iso(now), userId, kind, data ? JSON.stringify(data) : null);
  }
  /** Written before a whole backup is sent, so a download can't happen unnoticed. */
  logBackupDownload(userId: string, backupId: string, now = new Date()) {
    this.log("backup_downloaded", userId, { backupId }, now);
  }
  /** When each backup that was ever downloaded was last downloaded, by backup id. */
  backupDownloads(): Map<string, string> {
    const rows = this.all("SELECT ts, data FROM auth_log WHERE kind = 'backup_downloaded' ORDER BY seq");
    return new Map(rows.map((r) => [JSON.parse(r.data as string).backupId as string, r.ts as string]));
  }

  authLog(limit = 50) {
    return this.all("SELECT seq, ts, user_id, kind, data FROM auth_log ORDER BY seq DESC LIMIT ?", limit);
  }
}

const normalizeReset = (code: string) => String(code).toUpperCase().replace(/[^0-9A-Z]/g, "");
const toUser = (r: Row): User => ({ id: r.id as string, name: r.name as string, createdAt: r.created_at as string });
const toPasskeyInfo = (r: Row): PasskeyInfo => ({
  id: r.id as string,
  label: r.label as string,
  rpId: r.rp_id as string,
  createdAt: r.created_at as string,
  lastUsedAt: (r.last_used_at as string | null) ?? null,
  counter: r.counter as number,
  version: r.version as number,
});

const toTokenInfo = (r: Row): TokenInfo => ({
  id: r.id as string,
  name: r.name as string,
  prefix: r.prefix as string,
  scope: r.scope as TokenScope,
  householdId: (r.household_id as string | null) ?? null,
  createdAt: r.created_at as string,
  expiresAt: (r.expires_at as string | null) ?? null,
  lastUsedAt: (r.last_used_at as string | null) ?? null,
  revokedAt: (r.revoked_at as string | null) ?? null,
  version: r.version as number,
});

function checkRole(role: Role) {
  if (!ROLE_RANK.includes(role)) throw new UsersError("That isn't a role.", "bad_role");
}

const toInvite = (r: Row): InviteInfo => ({
  id: r.id as string,
  householdId: (r.household_id as string | null) ?? null,
  role: (r.role as Role | null) ?? null,
  createdAt: r.created_at as string,
  expiresAt: r.expires_at as string,
});

export function checkUserName(name: string): string {
  const n = String(name ?? "").trim();
  if (!n) throw new UsersError("Enter a name.", "bad_name");
  if (n.length > 40) throw new UsersError("Names can be up to 40 characters.", "bad_name");
  return n;
}

/** Event actors written by a person (rather than by gmoney's own matching): "user", or "user:<id>" once there is login. */
export const isPersonActor = (actor: string | null | undefined) => actor === "user" || (typeof actor === "string" && actor.startsWith("user:"));

/** Splits an event actor: "user:<id>" or "user:<id>/token:<tokenId>". Anything else has neither. */
export function parseActor(actor: string | null | undefined): { userId?: string; tokenId?: string } {
  const m = /^user:([^/]+)(?:\/token:(.+))?$/.exec(actor ?? "");
  return m ? { userId: m[1], ...(m[2] ? { tokenId: m[2] } : {}) } : {};
}
