import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ProviderStore, Users, UsersError, type Role } from "../src/index.ts";

const T0 = new Date("2026-12-01T12:00:00.000Z");
const plus = (ms: number) => new Date(T0.getTime() + ms);
const DAY = 86_400_000;
const pw = { passwordHash: "h" };

function setup() {
  const u = Users.open(mkdtempSync(join(tmpdir(), "gmoney-people-")), { env: {}, channel: "dev" });
  const alex = u.createOwner("Alex", ["home"], pw, T0);
  /** A new person by invite, into a household or none. */
  const join_ = (name: string, householdId?: string, role?: Role) => u.useInvite(u.createInvite(alex.id, { householdId, role }, T0).code, name, pw, T0);
  const count = (table: string, userId: string) => (u.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE user_id = ?`).get(userId) as { n: number }).n;
  const kinds = () => u.authLog(100).map((r: any) => r.kind);
  return { u, alex, join: join_, count, kinds };
}
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as UsersError).code;
  }
  return "no error";
};

describe("invites", () => {
  it("make a new person once, within 24 hours, and keep only a hash", () => {
    const { u, alex } = setup();
    const made = u.createInvite(alex.id, { householdId: "home", role: "member" }, T0);
    expect(made.code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(JSON.stringify([u.db.prepare("SELECT * FROM invites").all(), u.authLog()])).not.toContain(made.code.replace(/-/g, ""));
    expect(u.checkInvite(made.code.toLowerCase().replace(/-/g, ""), T0)).toMatchObject({ householdId: "home", role: "member", invitedBy: { name: "Alex" } });
    expect(u.checkInvite(made.code, plus(DAY + 1))).toBeUndefined();

    const sam = u.useInvite(made.code, "Sam", pw, T0);
    expect(u.roleIn(sam.id, "home")).toBe("member");
    expect(code(() => u.useInvite(made.code, "Kim", pw, T0))).toBe("bad_code");
    expect(u.invites(alex.id, T0)).toEqual([]);
  });

  it("stay usable after a taken name, and stop working when revoked or the inviter loses the right", () => {
    const { u, alex, join } = setup();
    const made = u.createInvite(alex.id, { householdId: "home", role: "member" }, T0);
    expect(code(() => u.useInvite(made.code, "alex", pw, T0))).toBe("name_taken");
    expect(u.checkInvite(made.code, T0)).toBeDefined();
    u.revokeInvite(alex.id, made.id, T0);
    expect(u.checkInvite(made.code, T0)).toBeUndefined();

    const second = u.createInvite(alex.id, { householdId: "home", role: "member" }, T0);
    const sam = join("Sam", "home", "owner");
    u.setRole(sam.id, "home", alex.id, "member", 1, T0);
    expect(u.checkInvite(second.code, T0)).toBeUndefined();
  });

  it("never change who the server owner is, even when the clock has gone back", () => {
    const { u, alex } = setup();
    const early = new Date(T0.getTime() - DAY);
    const sam = u.useInvite(u.createInvite(alex.id, {}, early).code, "Sam", pw, early);
    expect(u.owner()?.id).toBe(alex.id);
    expect(u.isServerOwner(sam.id)).toBe(false);
  });

  it("make a person with a passkey too", () => {
    const { u, alex } = setup();
    const passkey = { id: "k", publicKey: new Uint8Array([1]), counter: 0, rpId: "localhost", label: "Phone" };
    const sam = u.useInvite(u.createInvite(alex.id, {}, T0).code, "Sam", { passkey }, T0);
    expect(u.passkeys(sam.id).map((p) => p.id)).toEqual(["k"]);
  });

  it("are the server owner's alone, and only into a household they own", () => {
    const { u, alex, join } = setup();
    const sam = join("Sam", "home", "owner");
    expect(code(() => u.createInvite(sam.id, {}, T0))).toBe("forbidden");
    expect(code(() => u.invites(sam.id, T0))).toBe("forbidden");
    u.addMembership(sam.id, "sams", "owner");
    expect(code(() => u.createInvite(alex.id, { householdId: "sams", role: "member" }, T0))).toBe("forbidden");
    expect(code(() => u.createInvite(alex.id, { householdId: "home" }, T0))).toBe("bad_role");
  });
});

describe("members", () => {
  it("are added by exact name by any owner, and by id only by the server owner", () => {
    const { u, alex, join, kinds } = setup();
    const sam = join("Sam");
    const kim = join("Kim");
    u.addMembership(sam.id, "sams", "owner");
    expect(u.addMember(sam.id, "sams", { name: "kim" }, "member", T0)).toMatchObject({ userId: kim.id, role: "member" });
    expect(code(() => u.addMember(sam.id, "sams", { name: "Kim" }, "member", T0))).toBe("already_member");
    expect(code(() => u.addMember(sam.id, "sams", { name: "Nobody" }, "member", T0))).toBe("no_such_person");
    expect(code(() => u.addMember(sam.id, "sams", { userId: alex.id }, "member", T0))).toBe("forbidden");
    expect(code(() => u.addMember(kim.id, "sams", { name: "Alex" }, "owner", T0))).toBe("forbidden");
    // Not even the server owner gets into a household they're not in.
    expect(code(() => u.addMember(alex.id, "sams", { userId: alex.id }, "owner", T0))).toBe("forbidden");
    expect(u.addMember(alex.id, "home", { userId: sam.id }, "view-only", T0).name).toBe("Sam");
    expect(kinds()).toContain("member_added");
  });

  it("keep at least one owner, with a version check on role changes", () => {
    const { u, alex, join, kinds } = setup();
    const sam = join("Sam", "home", "member");
    expect(code(() => u.setRole(alex.id, "home", alex.id, "member", 1, T0))).toBe("last_owner");
    expect(code(() => u.removeMember(alex.id, "home", alex.id, T0))).toBe("last_owner");
    expect(code(() => u.setRole(sam.id, "home", sam.id, "owner", 1, T0))).toBe("forbidden");
    expect(u.setRole(alex.id, "home", sam.id, "owner", 1, T0)).toMatchObject({ role: "owner", version: 2 });
    expect(code(() => u.setRole(alex.id, "home", sam.id, "member", 1, T0))).toBe("stale");
    u.setRole(sam.id, "home", alex.id, "member", 1, T0);
    u.removeMember(alex.id, "home", alex.id, T0);
    expect(u.members("home").map((m) => m.name)).toEqual(["Sam"]);
    expect(kinds()).toEqual(expect.arrayContaining(["role_changed", "member_left"]));
  });

  it("lose only their own tokens for a household they're removed from", () => {
    const { u, alex, join } = setup();
    const sam = join("Sam", "home", "member");
    const token = (who: string, name: string) => u.createToken(who, { name, scope: "read", householdId: "home", expiresInDays: 30 }, T0).token;
    const [mine, theirs] = [token(alex.id, "a"), token(sam.id, "s")];
    u.removeMember(alex.id, "home", sam.id, T0);
    expect(u.lookupToken(theirs, T0)).toEqual({ ok: false, reason: "revoked" });
    expect(u.lookupToken(mine, T0)).toMatchObject({ ok: true });
  });
});

describe("removing a person", () => {
  it("takes every way in, keeps the name, and deletes their AI models", () => {
    const { u, alex, join, count, kinds } = setup();
    const sam = join("Sam", "home", "member");
    u.createSession("sam-token", sam.id, { remember: true, cookieSecure: false }, T0);
    const recovery = u.createRecoveryCodes(sam.id, T0)[0]!;
    const reset = u.createResetCode(sam.id, T0);
    const { token } = u.createToken(sam.id, { name: "t", scope: "read", householdId: null, expiresInDays: 30 }, T0);
    u.db.prepare("INSERT INTO ai_providers (id, owner_user_id, name, adapter, base_url, location, shared, created_at, updated_at) VALUES ('p', ?, 'M', 'openai', 'http://x', 'network', 1, 't', 't')").run(sam.id);

    expect(code(() => u.removeUser(alex.id, sam.id, { confirm: "Kim" }, T0))).toBe("confirm");
    expect(u.removeUser(alex.id, sam.id, { confirm: "sam" }, T0)).toEqual({ removeHouseholds: [] });

    expect(u.lookupSession("sam-token", T0)).toBeUndefined();
    expect(u.checkRecoveryCode(recovery)).toBeUndefined();
    expect(u.checkResetCode(reset, T0)).toBeUndefined();
    expect(u.lookupToken(token, T0)).toBeUndefined();
    for (const table of ["passkeys", "passwords", "sessions", "reset_codes", "recovery_codes", "api_tokens", "memberships"]) expect(count(table, sam.id), table).toBe(0);
    expect(new ProviderStore(u.db).get("p")).toBeUndefined();
    expect(u.byName("Sam")).toBeUndefined();
    expect(u.list().map((x) => x.name)).toEqual(["Alex"]);
    expect(u.byId(sam.id)?.name).toBe("Sam");
    // A session made for them afterwards (a sign-in that was in flight) still doesn't work.
    u.createSession("late", sam.id, { remember: true, cookieSecure: false }, T0);
    expect(u.lookupSession("late", T0)).toBeUndefined();
    // Nor can a request still in flight make them a token or give them a household.
    expect(code(() => u.createToken(sam.id, { name: "late", scope: "write", householdId: null, expiresInDays: null }, T0))).toBe("not_found");
    expect(code(() => u.addMembership(sam.id, "new", "owner"))).toBe("not_found");
    expect(code(() => u.addMember(alex.id, "home", { name: "Sam" }, "member", T0))).toBe("no_such_person");
    expect(code(() => u.addMember(alex.id, "home", { userId: sam.id }, "member", T0))).toBe("no_such_person");
    const passkey = { id: "late", publicKey: new Uint8Array([1]), counter: 0, rpId: "localhost", label: "Phone" };
    expect(code(() => u.addPasskey(sam.id, passkey, T0))).toBe("not_found");
    expect(code(() => u.setPassword(sam.id, "h2", T0))).toBe("not_found");
    expect(code(() => u.createResetCode(sam.id, T0))).toBe("not_found");
    expect(code(() => u.createRecoveryCodes(sam.id, T0))).toBe("not_found");
    expect(code(() => new ProviderStore(u.db).create(sam.id, { name: "M", adapter: "openai", baseUrl: "http://x", location: "network" } as any))).toBe("not_found");
    for (const table of ["passkeys", "passwords", "reset_codes", "recovery_codes"]) expect(count(table, sam.id), table).toBe(0);
    expect(new ProviderStore(u.db).all()).toEqual([]);
    expect(code(() => u.useInvite(u.createInvite(alex.id, {}, T0).code, "Sam", pw, T0))).toBe("name_taken");
    expect(kinds()).toContain("user_removed");
  });

  it("asks for a new owner from inside a shared household, and changes nothing without one", () => {
    const { u, alex, join } = setup();
    const sam = join("Sam");
    const kim = join("Kim");
    u.addMembership(sam.id, "theirs", "owner");
    u.addMember(sam.id, "theirs", { name: "Kim" }, "member", T0);
    const remove = (newOwners?: Record<string, string>) => u.removeUser(alex.id, sam.id, { confirm: "Sam", newOwners }, T0);

    let failed: UsersError | undefined;
    try {
      remove();
    } catch (e) {
      failed = e as UsersError;
    }
    expect(failed?.code).toBe("sole_owner");
    expect(failed?.details).toEqual({ households: [{ id: "theirs", members: [{ userId: kim.id, name: "Kim" }] }] });
    // Someone who isn't in it, the server owner included, is refused.
    expect(code(() => remove({ theirs: alex.id }))).toBe("sole_owner");
    expect(u.roleIn(alex.id, "theirs")).toBeUndefined();
    expect(u.roleIn(sam.id, "theirs")).toBe("owner");

    remove({ theirs: kim.id });
    expect(u.roleIn(kim.id, "theirs")).toBe("owner");
    expect(u.members("theirs").map((m) => m.name)).toEqual(["Kim"]);
  });

  it("removes households only they are in only when told to, and hands them to nobody", () => {
    const { u, alex, join } = setup();
    const sam = join("Sam");
    u.addMembership(sam.id, "private", "owner");
    expect(code(() => u.removeUser(alex.id, sam.id, { confirm: "Sam" }, T0))).toBe("confirm_households");
    expect(u.roleIn(sam.id, "private")).toBe("owner");
    // A new owner chosen for a shared household isn't written when the removal is refused for another reason.
    const kim = join("Kim", "home", "member");
    u.addMembership(sam.id, "shared", "owner");
    u.addMember(sam.id, "shared", { name: "Kim" }, "member", T0);
    expect(code(() => u.removeUser(alex.id, sam.id, { confirm: "Sam", newOwners: { shared: kim.id } }, T0))).toBe("confirm_households");
    expect(u.roleIn(kim.id, "shared")).toBe("member");
    u.db.prepare("DELETE FROM memberships WHERE household_id = 'shared'").run();
    expect(u.removeUser(alex.id, sam.id, { confirm: "Sam", removeHouseholds: true }, T0)).toEqual({ removeHouseholds: ["private"] });
    expect(u.assignOrphans(["home", "private"])).toEqual([]);
  });

  it("is the server owner's alone, and never themselves", () => {
    const { u, alex, join } = setup();
    const sam = join("Sam", "home", "owner");
    expect(code(() => u.removeUser(sam.id, alex.id, { confirm: "Alex" }, T0))).toBe("forbidden");
    expect(code(() => u.removeUser(alex.id, alex.id, { confirm: "Alex" }, T0))).toBe("forbidden");
    expect(u.owner()?.id).toBe(alex.id);
  });
});
