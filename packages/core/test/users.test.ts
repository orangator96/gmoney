import { describe, expect, it } from "vitest";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MigrationGuardError, TOKEN_SCOPES, USERS_MIGRATIONS, Users, UsersError, checkTokenFormat, isPersonActor, makeToken, migrate, openDbRaw, parseActor, scopeAtLeast, RECOVERY_CODE_COUNT, capScope, roleAtLeast } from "../src/index.ts";
import { readFileSync } from "node:fs";

const dir = () => mkdtempSync(join(tmpdir(), "gmoney-users-"));
const pk = (id = "cred1") => ({ id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, rpId: "localhost", label: "Laptop" });
const T0 = new Date("2026-12-01T10:00:00Z");
const plus = (ms: number) => new Date(T0.getTime() + ms);

describe("users.db", () => {
  it("creates users.db with its own migrations, owner-only", () => {
    const d = dir();
    const u = Users.open(d, { env: {}, channel: "dev" });
    expect(u.db.prepare("SELECT max(version) v FROM schema_migrations").get()).toEqual({ v: USERS_MIGRATIONS.length });
    expect(statSync(join(d, "users.db")).mode & 0o777).toBe(0o600);
  });

  it("a dev build on release data with pending migrations is blocked unless overridden", () => {
    const d = dir();
    const raw = openDbRaw(join(d, "users.db"));
    migrate(raw, USERS_MIGRATIONS, { env: {}, channel: "release" });
    raw.close();
    // Nothing pending: fine. Pretend one more migration exists by forgetting the applied row's twin.
    const raw2 = openDbRaw(join(d, "users.db"));
    const more = [...USERS_MIGRATIONS, { version: USERS_MIGRATIONS.length + 1, sql: "CREATE TABLE extra (x TEXT);" }];
    expect(() => migrate(raw2, more, { env: {}, channel: "dev", path: join(d, "users.db") })).toThrow(MigrationGuardError);
    migrate(raw2, more, { env: { GMONEY_ALLOW_DEV_MIGRATION: "1" }, channel: "dev", path: join(d, "users.db") });
    raw2.close();
  });

  it("creates one owner, with every household, and refuses a second claim", () => {
    const u = Users.open(dir(), { env: {}, channel: "dev" });
    expect(u.hasOwner()).toBe(false);
    const owner = u.createOwner("Alex", ["home", "b"], { passwordHash: "$argon2id$x" });
    expect(u.hasOwner()).toBe(true);
    expect(u.memberships(owner.id)).toEqual([{ householdId: "home", role: "owner" }, { householdId: "b", role: "owner" }]);
    expect(() => u.createOwner("Sam", [], { passkey: pk() })).toThrow(expect.objectContaining({ code: "already_claimed" }));
    expect(u.byName("alex")?.id).toBe(owner.id);
    expect(() => u.createOwner("", [], { passkey: pk() })).toThrow(UsersError);
  });

  it("never removes the last sign-in method", () => {
    const u = Users.open(dir(), { env: {}, channel: "dev" });
    const o = u.createOwner("Alex", ["home"], { passkey: pk("a") });
    expect(() => u.removePasskey(o.id, "a")).toThrow(expect.objectContaining({ code: "last_method" }));
    u.setPassword(o.id, "$argon2id$h");
    u.removePasskey(o.id, "a");
    expect(() => u.removePassword(o.id)).toThrow(expect.objectContaining({ code: "last_method" }));
    u.addPasskey(o.id, pk("b"));
    u.removePassword(o.id);
    expect(u.passwordHash(o.id)).toBeUndefined();
    u.touchPasskey("b", 7, T0);
    expect(u.passkey("b")).toMatchObject({ counter: 7, lastUsedAt: T0.toISOString(), rpId: "localhost" });
  });

  it("sessions store only a hash, and expire by remember", () => {
    const u = Users.open(dir(), { env: {}, channel: "dev" });
    const o = u.createOwner("Alex", ["home"], { passwordHash: "h" }, T0);
    u.createSession("tok-remember", o.id, { remember: true, cookieSecure: true }, T0);
    u.createSession("tok-plain", o.id, { remember: false, cookieSecure: false }, T0);
    const stored = u.db.prepare("SELECT token_hash FROM sessions").all().map((r: any) => r.token_hash);
    expect(stored).not.toContain("tok-remember");
    expect(u.lookupSession("tok-plain", plus(11 * 3_600_000))).toBeDefined();
    expect(u.lookupSession("tok-plain", plus(13 * 3_600_000))).toBeUndefined();
    expect(u.lookupSession("tok-remember", plus(89 * 86_400_000))).toBeDefined();
    expect(u.lookupSession("tok-remember", plus(91 * 86_400_000))).toBeUndefined();
    const s = u.lookupSession("tok-plain", plus(10 * 3_600_000))!;
    u.renewSession(s.tokenHash, plus(10 * 3_600_000));
    expect(u.lookupSession("tok-plain", plus(21 * 3_600_000))).toBeDefined();
    u.deleteSessionsForUser(o.id, "tok-plain");
    expect(u.lookupSession("tok-remember", T0)).toBeUndefined();
    u.deleteExpired(plus(40 * 3_600_000));
    expect(u.db.prepare("SELECT COUNT(*) n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("gives households nobody owns to the owner, and forgets removed ones", () => {
    const u = Users.open(dir(), { env: {}, channel: "dev" });
    const o = u.createOwner("Alex", ["home"], { passwordHash: "h" });
    expect(u.assignOrphans(["home", "late"])).toEqual(["late"]);
    expect(u.roleIn(o.id, "late")).toBe("owner");
    u.forgetHousehold("late");
    expect(u.roleIn(o.id, "late")).toBeUndefined();
  });

  it("never hands a household that someone owns, or owned, to the server owner", () => {
    const u = Users.open(dir(), { env: {}, channel: "dev" });
    const o = u.createOwner("Alex", ["home"], { passwordHash: "h" });
    // The claim itself records what it gave, before any restart.
    expect(u.db.prepare("SELECT household_id FROM known_households").all()).toEqual([{ household_id: "home" }]);
    u.db.prepare("INSERT INTO users (id, name, created_at, updated_at) VALUES ('s', 'Sam', 'z', 'z')").run();
    u.addMembership("s", "home", "owner");
    u.db.prepare("DELETE FROM memberships WHERE user_id = ? AND household_id = 'home'").run(o.id);
    u.db.prepare("DELETE FROM memberships WHERE user_id = 's'").run();
    expect(u.assignOrphans(["home"])).toEqual([]);
    expect(u.roleIn(o.id, "home")).toBeUndefined();
  });

  it("an upgraded users.db knows the households it had members in", () => {
    const d = dir();
    const raw = openDbRaw(join(d, "users.db"));
    migrate(raw, USERS_MIGRATIONS.slice(0, 4), { env: {}, channel: "dev", path: join(d, "users.db") });
    raw.exec("INSERT INTO users (id, name, created_at, updated_at) VALUES ('a', 'Alex', 't', 't'); INSERT INTO memberships (user_id, household_id, role, created_at) VALUES ('a', 'home', 'owner', 't')");
    raw.close();
    const u = Users.open(d, { env: {}, channel: "dev" });
    expect(u.db.prepare("SELECT household_id, first_seen_at FROM known_households").all()).toEqual([{ household_id: "home", first_seen_at: "t" }]);
    expect(u.db.prepare("SELECT version FROM memberships").all()).toEqual([{ version: 1 }]);
    expect(u.owner()?.name).toBe("Alex");
  });

  it("version 9 adds the server settings to a filled users.db, with the switch never used", () => {
    const d = dir();
    const raw = openDbRaw(join(d, "users.db"));
    migrate(raw, USERS_MIGRATIONS.slice(0, 8), { env: {}, channel: "dev", path: join(d, "users.db") });
    raw.exec("INSERT INTO users (id, name, created_at, updated_at) VALUES ('a', 'Alex', 't', 't')");
    raw.close();
    const u = Users.open(d, { env: {}, channel: "dev" });
    expect(u.assistantsChoice()).toBeUndefined();
    expect(() => u.setAssistants("someone else", true, false)).toThrow(UsersError);
    u.setAssistants("a", true, false);
    expect(u.assistantsChoice()).toBe(true);
    expect(u.owner()?.name).toBe("Alex");
  });

  it("caps a token at its person's role", () => {
    expect(roleAtLeast("member", "member")).toBe(true);
    expect(roleAtLeast("view-only", "member")).toBe(false);
    expect(roleAtLeast(undefined, "view-only")).toBe(false);
    expect(capScope("write", "view-only")).toBe("read");
    expect(capScope("suggest", undefined)).toBe("read");
    expect(capScope("write", "member")).toBe("write");
  });

  it("a reset code works once, expires after an hour, and ends sessions", () => {
    const u = Users.open(dir(), { env: {}, channel: "dev" });
    const o = u.createOwner("Alex", ["home"], { passwordHash: "h" }, T0);
    u.createSession("tok", o.id, { remember: true, cookieSecure: true }, T0);
    const code = u.createResetCode(o.id, T0);
    expect(u.db.prepare("SELECT code_hash FROM reset_codes").all().map((r: any) => r.code_hash)).not.toContain(code);
    const code2 = u.createResetCode(o.id, T0);
    expect(u.checkResetCode(code, T0)).toBeUndefined(); // replaced
    expect(u.checkResetCode(code2.toLowerCase().replace(/-/g, ""), plus(59 * 60_000))?.id).toBe(o.id);
    expect(u.useResetCode(code2, plus(30 * 60_000))?.id).toBe(o.id);
    expect(u.lookupSession("tok", T0)).toBeUndefined();
    expect(u.useResetCode(code2, plus(31 * 60_000))).toBeUndefined();
    const code3 = u.createResetCode(o.id, T0);
    expect(u.useResetCode(code3, plus(61 * 60_000))).toBeUndefined();
  });

  it("recognizes person actors", () => {
    expect(isPersonActor("user")).toBe(true);
    expect(isPersonActor("user:abc")).toBe(true);
    expect(isPersonActor("sync")).toBe(false);
    expect(isPersonActor("subscriber:user")).toBe(false);
  });
});

describe("personal API tokens", () => {
  const setup = () => {
    const d = dir();
    const u = Users.open(d, { env: {}, channel: "dev" });
    const owner = u.createOwner("Alex", ["home", "cabin"], { passwordHash: "x" }, T0);
    const make = (name = "Claude", o: Partial<{ scope: "read" | "suggest" | "write"; householdId: string | null; expiresInDays: number | null }> = {}, now = T0) =>
      u.createToken(owner.id, { name, scope: o.scope ?? "read", householdId: o.householdId ?? null, expiresInDays: o.expiresInDays === undefined ? 90 : o.expiresInDays }, now);
    return { d, u, owner, make };
  };

  it("version 2 applies on top of a slice 1 users.db", () => {
    const d = dir();
    const raw = openDbRaw(join(d, "users.db"));
    migrate(raw, USERS_MIGRATIONS.slice(0, 1), { env: {}, channel: "dev", path: join(d, "users.db") });
    raw.close();
    const u = Users.open(d, { env: {}, channel: "dev" });
    expect(u.db.prepare("SELECT max(version) v FROM schema_migrations").get()).toEqual({ v: USERS_MIGRATIONS.at(-1)!.version });
    expect(u.db.prepare("SELECT count(*) n FROM api_tokens").get()).toEqual({ n: 0 });
  });

  it("makes 45-character gm_ tokens with a checksum, and rejects a changed character", () => {
    for (let i = 0; i < 50; i++) {
      const t = makeToken();
      expect(t).toMatch(/^gm_[0-9A-Za-z]{42}$/);
      expect(t).toHaveLength(45);
      expect(checkTokenFormat(t)).toBe(true);
      const i2 = 3 + (i % 42);
      const bad = t.slice(0, i2) + (t[i2] === "a" ? "b" : "a") + t.slice(i2 + 1);
      expect(checkTokenFormat(bad)).toBe(false);
    }
    expect(checkTokenFormat("gm_short")).toBe(false);
    expect(checkTokenFormat("not a token")).toBe(false);
    expect(new Set(Array.from({ length: 200 }, makeToken)).size).toBe(200);
  });

  it("keeps only the SHA-256 and a prefix: the secret is nowhere in the database file", () => {
    const { u, d, make } = setup();
    const { token, info } = make();
    expect(checkTokenFormat(token)).toBe(true);
    expect(info.prefix).toBe(token.slice(0, 7));
    const row = u.db.prepare("SELECT token_hash FROM api_tokens").get() as { token_hash: string };
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    u.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    for (const ext of ["", "-wal"]) {
      try {
        expect(readFileSync(join(d, "users.db" + ext)).includes(token)).toBe(false);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
    expect(u.lookupToken(token, T0)).toMatchObject({ ok: true, token: { id: info.id, scope: "read", householdId: null } });
    expect(u.lookupToken(makeToken(), T0)).toBeUndefined();
  });

  it("orders the scopes read < suggest < write", () => {
    expect(TOKEN_SCOPES).toEqual(["read", "suggest", "write"]);
    expect(scopeAtLeast("read", "write")).toBe(false);
    expect(scopeAtLeast("suggest", "write")).toBe(false);
    expect(scopeAtLeast("suggest", "read")).toBe(true);
    expect(scopeAtLeast("write", "suggest")).toBe(true);
    expect(scopeAtLeast("write", "write")).toBe(true);
    expect(() => setup().u.createToken(setup().owner.id, { name: "x", scope: "admin" as any, householdId: null, expiresInDays: null })).toThrow(UsersError);
  });

  it("expiry choices set expires_at; expired and revoked tokens give their reason", () => {
    const { u, owner, make } = setup();
    expect(make("a", { expiresInDays: 30 }).info.expiresAt).toBe(plus(30 * 86_400_000).toISOString());
    expect(make("b", { expiresInDays: 90 }).info.expiresAt).toBe(plus(90 * 86_400_000).toISOString());
    expect(make("c", { expiresInDays: 365 }).info.expiresAt).toBe(plus(365 * 86_400_000).toISOString());
    const never = make("d", { expiresInDays: null });
    expect(never.info.expiresAt).toBeNull();
    const a = make("e", { expiresInDays: 30 });
    expect(u.lookupToken(a.token, plus(29 * 86_400_000))?.ok).toBe(true);
    expect(u.lookupToken(a.token, plus(30 * 86_400_000))).toEqual({ ok: false, reason: "expired" });
    expect(u.lookupToken(never.token, plus(3000 * 86_400_000))?.ok).toBe(true);
    u.revokeToken(owner.id, never.info.id, plus(1000));
    expect(u.lookupToken(never.token, plus(2000))).toEqual({ ok: false, reason: "revoked" });
    // revoking twice is a no-op, someone else's token is not_found
    u.revokeToken(owner.id, never.info.id, plus(5000));
    expect(u.authLog(100).filter((r) => r.kind === "token_revoked")).toHaveLength(1);
    expect(() => u.revokeToken("someone-else", a.info.id)).toThrow(expect.objectContaining({ code: "not_found" }));
    // active first, then the rest
    const list = u.tokens(owner.id, plus(2000));
    expect(list.at(-1)!.id).toBe(never.info.id);
  });

  it("checks names, the household and the limits", () => {
    const { u, owner, make } = setup();
    make("Claude");
    expect(() => make("claude")).toThrow(expect.objectContaining({ code: "name_taken" }));
    expect(() => make("  ")).toThrow(expect.objectContaining({ code: "bad_name" }));
    expect(() => make("x".repeat(61))).toThrow(expect.objectContaining({ code: "bad_name" }));
    expect(() => make("y", { householdId: "elsewhere" })).toThrow(expect.objectContaining({ code: "not_found" }));
    // a revoked token frees its name
    u.revokeToken(owner.id, u.tokens(owner.id)[0]!.id);
    make("claude");
    for (let i = 0; i < 49; i++) make(`t${i}`);
    expect(() => make("one too many")).toThrow(expect.objectContaining({ code: "too_many_tokens" }));
  });

  it("removing a household revokes the tokens scoped to it, and tokenHouseholds follows memberships", () => {
    const { u, owner, make } = setup();
    const all = make("all");
    const cabin = make("cabin", { householdId: "cabin" });
    const home = make("home", { householdId: "home" });
    expect(u.tokenHouseholds({ userId: owner.id, householdId: null })).toEqual(["home", "cabin"]);
    expect(u.tokenHouseholds({ userId: owner.id, householdId: "cabin" })).toEqual(["cabin"]);
    expect(u.tokenHouseholds({ userId: owner.id, householdId: "gone" })).toEqual([]);
    u.forgetHousehold("cabin", plus(1000));
    expect(u.lookupToken(cabin.token, plus(2000))).toEqual({ ok: false, reason: "revoked" });
    expect(u.lookupToken(home.token, plus(2000))?.ok).toBe(true);
    expect(u.lookupToken(all.token, plus(2000))?.ok).toBe(true);
    expect(u.tokenHouseholds({ userId: owner.id, householdId: null })).toEqual(["home"]);
  });

  it("logs created, revoked and exactly one first use, never a secret; last_used_at moves at most every 5 minutes", () => {
    const { u, owner, make } = setup();
    const { token, info } = make("Claude", { scope: "write" });
    const lastUsed = () => u.tokens(owner.id, T0)[0]!.lastUsedAt;
    expect(lastUsed()).toBeNull();
    u.touchToken(info.id, "mcp", plus(1000));
    expect(lastUsed()).toBe(plus(1000).toISOString());
    u.touchToken(info.id, "api", plus(1000 + 4 * 60_000));
    expect(lastUsed()).toBe(plus(1000).toISOString());
    u.touchToken(info.id, "api", plus(1000 + 6 * 60_000));
    expect(lastUsed()).toBe(plus(1000 + 6 * 60_000).toISOString());
    u.revokeToken(owner.id, info.id, plus(10 * 60_000));
    const log = u.authLog(100);
    expect(log.filter((r) => r.kind === "token_first_used")).toHaveLength(1);
    expect(JSON.parse(log.find((r) => r.kind === "token_first_used")!.data as string)).toEqual({ tokenId: info.id, via: "mcp" });
    expect(JSON.parse(log.find((r) => r.kind === "token_created")!.data as string)).toEqual({ tokenId: info.id, scope: "write", householdId: null });
    expect(log.some((r) => r.kind === "token_revoked")).toBe(true);
    expect(JSON.stringify(log)).not.toContain(token);
    expect(JSON.stringify(log)).not.toContain(info.prefix);
  });

  it("parseActor splits user ids and token ids, and isPersonActor accepts both", () => {
    expect(parseActor("user:abc")).toEqual({ userId: "abc" });
    expect(parseActor("user:abc/token:t1")).toEqual({ userId: "abc", tokenId: "t1" });
    expect(parseActor("user")).toEqual({});
    expect(parseActor("system")).toEqual({});
    expect(parseActor(null)).toEqual({});
    expect(isPersonActor("user:abc/token:t1")).toBe(true);
    expect(isPersonActor("user:abc")).toBe(true);
  });
});

describe("recovery codes", () => {
  const owner = () => {
    const u = Users.memory();
    const o = u.createOwner("Alex", [], { passwordHash: "h" }, T0);
    return { u, o };
  };

  it("makes 10 distinct XXXXX-XXXXX codes, keeps only their hashes, and counts what's left", () => {
    const { u, o } = owner();
    expect(u.recoveryCodes(o.id)).toEqual({ left: 0, total: 0, createdAt: null });
    const codes = u.createRecoveryCodes(o.id, T0);
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    const stored = JSON.stringify(u.db.prepare("SELECT * FROM recovery_codes").all());
    for (const c of codes) expect(stored).not.toContain(c.replace("-", ""));
    expect(u.recoveryCodes(o.id)).toEqual({ left: 10, total: 10, createdAt: T0.toISOString() });
  });

  it("a code works once, however it's typed, and ends the user's sessions", () => {
    const { u, o } = owner();
    const [first, second] = u.createRecoveryCodes(o.id);
    u.createSession("s1", o.id, { remember: true, cookieSecure: false });
    const sloppy = ` ${first!.toLowerCase().replace("-", " ").replace(/0/g, "o").replace(/1/g, "l")} `;
    expect(u.checkRecoveryCode(sloppy)?.id).toBe(o.id);
    expect(u.useRecoveryCode(sloppy)?.id).toBe(o.id);
    expect(u.lookupSession("s1")).toBeUndefined();
    expect(u.useRecoveryCode(first!)).toBeUndefined();
    expect(u.checkRecoveryCode(first!)).toBeUndefined();
    expect(u.recoveryCodes(o.id).left).toBe(9);
    expect(u.checkRecoveryCode(second!)?.id).toBe(o.id);
    expect(u.authLog().map((r) => r.kind)).toEqual(expect.arrayContaining(["recovery_codes_created", "recovery_code_used"]));
    expect(JSON.stringify(u.authLog())).not.toContain(first!);
  });

  it("a new set replaces the old one, used codes included", () => {
    const { u, o } = owner();
    const old = u.createRecoveryCodes(o.id);
    u.useRecoveryCode(old[0]!);
    const fresh = u.createRecoveryCodes(o.id);
    for (const c of old) expect(u.checkRecoveryCode(c)).toBeUndefined();
    expect(u.checkRecoveryCode(fresh[0]!)?.id).toBe(o.id);
    expect(u.recoveryCodes(o.id)).toMatchObject({ left: 10, total: 10 });
    expect(u.list()[0]!.recoveryCodesLeft).toBe(10);
  });

  it("spending a code inside atomically is undone when what follows fails", () => {
    const { u, o } = owner();
    const [code] = u.createRecoveryCodes(o.id);
    u.addPasskey(o.id, pk("dup"));
    expect(() => u.atomically(() => (u.useRecoveryCode(code!), u.addPasskey(o.id, pk("dup"))))).toThrow();
    expect(u.checkRecoveryCode(code!)?.id).toBe(o.id);
  });

  it("anything not shaped like a code is never a match", () => {
    const { u, o } = owner();
    u.createRecoveryCodes(o.id);
    for (const s of ["", "ABCDE", "ABCDE-FGHJK-MNPQR", u.createResetCode(o.id)]) expect(u.checkRecoveryCode(s)).toBeUndefined();
  });
});

describe("visits to Today", () => {
  const H = 3_600_000;
  it("starts a new visit only after 4 hours away, so reloading keeps the previous one", () => {
    const u = Users.memory();
    const alex = u.createOwner("Alex", ["home"], { passwordHash: "x" });
    const look = (ms: number, household = "home") => u.recordVisit(alex.id, household, plus(ms)).previous;
    expect(look(0)).toBeNull();
    expect(look(H)).toBeNull();
    expect(look(6 * H)).toBe(plus(H).toISOString());
    expect(look(7 * H)).toBe(plus(H).toISOString());
    expect(look(11 * H)).toBe(plus(H).toISOString()); // exactly 4 hours is the same visit
    expect(look(16 * H)).toBe(plus(11 * H).toISOString());
    expect(look(16 * H, "cabin")).toBeNull();
    u.forgetHousehold("home");
    expect(look(17 * H)).toBeNull();
  });

  it("keeps each person's visits apart, and deletes them with the membership or the person", () => {
    const u = Users.memory();
    const alex = u.createOwner("Alex", ["home", "cabin"], { passwordHash: "x" });
    const { code } = u.createInvite(alex.id, { householdId: "home", role: "member" }, T0);
    const sam = u.useInvite(code, "Sam", { passwordHash: "x" }, T0).id;
    u.addMember(alex.id, "cabin", { userId: sam }, "member");
    for (const who of [alex.id, sam]) for (const home of ["home", "cabin"]) u.recordVisit(who, home, plus(0));
    const rows = () =>
      u.db.prepare("SELECT user_id, household_id FROM visits").all().map((r) => `${r.user_id === sam ? "sam" : "alex"}:${r.household_id}`).sort();
    u.removeMember(alex.id, "home", sam);
    expect(rows()).toEqual(["alex:cabin", "alex:home", "sam:cabin"]);
    u.removeUser(alex.id, sam, { confirm: "Sam" });
    expect(rows()).toEqual(["alex:cabin", "alex:home"]);
  });
});
