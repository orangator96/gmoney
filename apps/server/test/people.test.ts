import { q } from "@gmoney/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "../src/auth/session.ts";
import { signedInApp } from "./helpers/auth.ts";
import { addMember } from "./helpers/members.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const json = async (r: Response | Promise<Response>) => ({ status: (await r).status, body: (await (await r).json()) as any });
function setup() {
  const h = signedInApp();
  const send = (path: string, body: unknown, method = "POST") => h.req(path, { method, body: JSON.stringify(body) });
  /** A new person's browser: no cookie until they've joined. */
  const anon = (path: string, body: unknown) => h.app.request(path, { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify(body) });
  const invite = async (o: object = { householdId: "home", role: "owner" }) => (await json(send("/auth/invites", o))).body as { id: string; code: string };
  const join_ = async (code: string, name: string) => {
    const check = await json(anon("/auth/setup/check", { code }));
    if (check.status !== 200) return { ...check, res: undefined };
    const res = await anon("/auth/setup/password", { ticket: check.body.ticket, name, password: "three plain river stones" });
    return { status: res.status, body: (await res.clone().json()) as any, res };
  };
  return { ...h, send, anon, invite, join: join_ };
}

describe("joining by invite", () => {
  it("makes a person with their own recovery codes, signed in and in the household", async () => {
    const t = setup();
    const { code } = await t.invite();
    const check = await json(t.anon("/auth/setup/check", { code }));
    expect(check.body).toMatchObject({ purpose: "invite", invitedBy: "Alex", household: { name: "Home", role: "owner" } });

    const joined = await t.join(code, "Robin");
    expect(joined.status).toBe(200);
    expect(joined.body.recoveryCodes).toHaveLength(10);
    const cookie = joined.res!.headers.get("set-cookie")!.match(new RegExp(`${SESSION_COOKIE}=[^;]+`))![0];
    const status = await json(t.app.request("/auth/status", { headers: { cookie } }));
    expect(status.body.user).toMatchObject({ name: "Robin", serverOwner: false });
    expect((await json(t.app.request("/households", { headers: { cookie } }))).body.households.map((x: any) => [x.id, x.role])).toEqual([["home", "owner"]]);
    expect(await json(t.anon("/auth/setup/check", { code }))).toMatchObject({ status: 400, body: { code: "bad_code" } });
  });

  it("keeps the ticket for a taken name, and stops working when revoked or a day old", async () => {
    const t = setup();
    const made = await t.invite({});
    const check = await json(t.anon("/auth/setup/check", { code: made.code }));
    expect(check.body.household).toBeUndefined();
    const create = (name: string) => json(t.anon("/auth/setup/password", { ticket: check.body.ticket, name, password: "three plain river stones" }));
    expect(await create("alex")).toMatchObject({ status: 409, body: { code: "name_taken" } });
    expect((await create("Robin")).status).toBe(200);

    const second = await t.invite({});
    expect((await t.send(`/auth/invites/${second.id}`, {}, "DELETE")).status).toBe(200);
    expect((await json(t.anon("/auth/setup/check", { code: second.code }))).status).toBe(400);
    vi.useFakeTimers({ toFake: ["Date"] });
    const third = await t.invite({});
    vi.setSystemTime(Date.now() + 24 * 3_600_000 + 1);
    expect((await json(t.anon("/auth/setup/check", { code: third.code }))).status).toBe(400);
  });

  it("stops an invite revoked after its code was checked, and limits tries at names", async () => {
    const t = setup();
    const made = await t.invite({});
    const ticket = (await json(t.anon("/auth/setup/check", { code: made.code }))).body.ticket;
    const create = (name: string) => json(t.anon("/auth/setup/password", { ticket, name, password: "three plain river stones" }));
    for (let i = 0; i < 10; i++) expect((await create("Alex")).status).toBe(409);
    expect((await create("Alex")).status).toBe(429);
    // A fresh ticket for the same invite doesn't start the count again.
    const again = (await json(t.anon("/auth/setup/check", { code: made.code.toLowerCase().replace(/-/g, "") + " " }))).body.ticket;
    expect((await t.anon("/auth/setup/password", { ticket: again, name: "Robin", password: "three plain river stones" })).status).toBe(429);

    const other = await t.invite({});
    const held = (await json(t.anon("/auth/setup/check", { code: other.code }))).body.ticket;
    await t.send(`/auth/invites/${other.id}`, {}, "DELETE");
    expect(await json(t.anon("/auth/setup/password", { ticket: held, name: "Kim", password: "three plain river stones" }))).toMatchObject({ status: 400, body: { code: "bad_code" } });
    expect(await json(t.anon("/auth/setup/check", { code: other.code }))).toMatchObject({ status: 400, body: { error: "That invite doesn't work any more. Ask for a new one." } });
  });

  it("is made only by the server owner, over sessions only", async () => {
    const t = setup();
    const sam = addMember(t, "Sam", ["home"], "owner");
    expect(await json(sam.as("/auth/invites", { method: "POST", body: "{}" }))).toMatchObject({ status: 403, body: { code: "forbidden" } });
    for (const path of ["/auth/people", "/auth/people/x/removal"]) expect((await sam.as(path)).status, path).toBe(403);
    const { token } = t.users.createToken(t.owner.id, { name: "t", scope: "write", householdId: null, expiresInDays: 30 });
    const res = await t.app.request("/auth/invites", { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(403);
  });
});

describe("members over HTTP", () => {
  it("adds by exact name for any owner, and by id only for the server owner", async () => {
    const t = setup();
    const sam = addMember(t, "Sam", [], "owner");
    const robin = addMember(t, "Robin", []);
    const made = (await (await sam.as("/households", { method: "POST", body: JSON.stringify({ name: "Sam's" }) })).json()) as any;
    const add = (body: object) => json(sam.as(`/households/${made.id}/members`, { method: "POST", body: JSON.stringify(body) }));

    expect(await add({ userId: t.owner.id, role: "member" })).toMatchObject({ status: 403 });
    expect(await add({ name: "robin", role: "view-only" })).toMatchObject({ status: 200, body: { userId: robin.id, role: "view-only" } });
    expect(await add({ name: "Robin", role: "member" })).toMatchObject({ status: 409, body: { code: "already_member" } });
    expect((await (await robin.as("/households")).json() as any).households.map((x: any) => x.name)).toEqual(["Sam's"]);
    expect(await json(robin.as(`/households/${made.id}/members`, { method: "POST", body: JSON.stringify({ name: "Alex", role: "owner" }) }))).toMatchObject({ status: 403, body: { code: "owner_only" } });
    // The server owner isn't in it, so to them it doesn't exist.
    expect((await t.req(`/households/${made.id}/members`)).status).toBe(404);
    expect((await t.send(`/households/${made.id}/members`, { userId: t.owner.id, role: "owner" })).status).toBe(404);

    for (let i = 0; i < 10; i++) expect((await add({ name: `No ${i}`, role: "member" })).status).toBe(404);
    expect(await add({ name: "Alex", role: "member" })).toMatchObject({ status: 429, body: { code: "rate_limited" } });
    // Guessing names doesn't use up the tries for codes.
    expect((await t.anon("/auth/setup/check", { code: (await t.invite({})).code })).status).toBe(200);
  });

  it("changes roles with a version, keeps an owner, and lets anyone leave", async () => {
    const t = setup();
    const sam = addMember(t, "Sam", ["home"], "view-only");
    const list = await json(sam.as("/households/home/members"));
    expect(list.body.map((m: any) => [m.name, m.role, m.you])).toEqual([["Alex", "owner", false], ["Sam", "view-only", true]]);
    const patch = (userId: string, b: object) => json(t.send(`/households/home/members/${userId}`, b, "PATCH"));
    expect(await patch(t.owner.id, { role: "member", version: 1 })).toMatchObject({ status: 409, body: { code: "last_owner" } });
    expect(await patch(sam.id, { role: "member", version: 9 })).toMatchObject({ status: 409, body: { code: "stale" } });
    expect(await patch(sam.id, { role: "member", version: 1 })).toMatchObject({ status: 200, body: { version: 2 } });
    expect((await sam.as(`/households/home/members/${t.owner.id}`, { method: "DELETE" })).status).toBe(403);
    expect((await sam.as(`/households/home/members/${sam.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await (await sam.as("/households")).json() as any).households).toEqual([]);
  });
});

describe("removing a person over HTTP", () => {
  it("previews without changing anything, then removes them and their own households", async () => {
    const t = setup();
    const robins = t.households.create("Robin's");
    const theirs = t.households.create("Theirs");
    const robin = addMember(t, "Robin", [robins.id], "owner");
    t.users.addMembership(robin.id, theirs.id, "owner");
    const kim = addMember(t, "Kim", [theirs.id]);
    // The server owner can look into nothing: view-only in one of Kim's, which Robin has no part in.
    const kims = t.households.create("Kim's");
    t.users.addMembership(kim.id, kims.id, "owner");
    t.users.addMembership(t.owner.id, kims.id, "view-only");

    const preview = await json(t.req(`/auth/people/${robin.id}/removal`));
    expect(preview.body).toEqual({ privateHouseholds: 1, shared: [{ id: theirs.id, members: [{ userId: kim.id, name: "Kim" }] }], aiModels: 0 });
    expect(JSON.stringify(preview.body)).not.toContain("Robin's");

    const remove = (b: object) => json(t.send(`/auth/people/${robin.id}`, b, "DELETE"));
    expect(await remove({ confirm: "nope" })).toMatchObject({ status: 400, body: { code: "confirm" } });
    expect(await remove({ confirm: "Robin", removeHouseholds: true })).toMatchObject({ status: 409, body: { code: "sole_owner", households: preview.body.shared } });
    expect(await remove({ confirm: "Robin", newOwners: { [theirs.id]: kim.id } })).toMatchObject({ status: 400, body: { code: "confirm_households" } });
    expect(t.households.list().map((h) => h.id)).toContain(robins.id);

    const done = await remove({ confirm: "Robin", removeHouseholds: true, newOwners: { [theirs.id]: kim.id, [kims.id]: t.owner.id } });
    expect(done).toMatchObject({ status: 200, body: { householdsRemoved: 1 } });
    expect(t.users.roleIn(t.owner.id, kims.id)).toBe("view-only");
    expect(t.users.roleIn(kim.id, theirs.id)).toBe("owner");
    expect(t.households.list().map((h) => h.id)).not.toContain(robins.id);
    expect((await robin.as("/households")).status).toBe(401);
    expect((await json(t.req("/auth/people"))).body.people.map((p: any) => p.name)).toEqual(["Alex", "Kim"]);
  });
});

describe("removing someone whose household can't go", () => {
  /** The server owner shares Home with Kim and leaves it, so it's Kim's alone. */
  const kimsOnly = () => {
    const t = setup();
    const kim = addMember(t, "Kim", ["home"], "owner");
    t.users.removeMember(t.owner.id, "home", t.owner.id);
    return { ...t, kim };
  };

  it("refuses before changing anything when it is the only household on the server", async () => {
    const t = kimsOnly();
    const res = await json(t.send(`/auth/people/${t.kim.id}`, { confirm: "Kim", removeHouseholds: true }, "DELETE"));
    expect(res).toMatchObject({ status: 400, body: { code: "last_household" } });
    expect(t.users.roleIn(t.kim.id, "home")).toBe("owner");
    expect((await t.kim.as("/households")).status).toBe(200);
  });

  it("never syncs a household left with nobody, and still syncs one nobody has claimed", async () => {
    const t = kimsOnly();
    t.households.create("Added by hand");
    const opened = vi.spyOn(t.households, "open");
    t.users.db.prepare("DELETE FROM memberships WHERE household_id = 'home'").run();
    expect(t.households.get("home").autoSync).toBe(true);
    await t.syncDue();
    expect(opened.mock.calls.map(([id]) => t.households.get(id).name)).toEqual(["Added by hand"]);
  });

  it("says so, and stops it syncing, when removing the household fails", async () => {
    const t = kimsOnly();
    t.households.create("Spare");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(t.households, "remove").mockImplementation(() => {
      throw new Error("rename failed");
    });
    const res = await json(t.send(`/auth/people/${t.kim.id}`, { confirm: "Kim", removeHouseholds: true }, "DELETE"));
    expect(res).toMatchObject({ status: 200, body: { householdsRemoved: 0, householdsKept: 1 } });
    expect(t.households.get("home").autoSync).toBe(false);
  });
});

describe("the server owner resets someone's sign-in", () => {
  const PASSWORD = "three plain river stones";
  const NEW = "four other quiet harbour lamps";
  async function withRobin() {
    const t = setup();
    const { code } = await t.invite({});
    const joined = await t.join(code, "Robin");
    const cookie = joined.res!.headers.get("set-cookie")!.match(new RegExp(`${SESSION_COOKIE}=[^;]+`))![0];
    const robin = t.users.byName("Robin")!.id;
    t.users.addPasskey(robin, { id: "old-key", publicKey: new Uint8Array([1]), counter: 0, rpId: "localhost", label: "Laptop" });
    const token = t.users.createToken(robin, { name: "Script", scope: "read", householdId: null, expiresInDays: null }).token;
    const as = async (path: string) => json(t.app.request(path, { headers: { cookie } }));
    const link = async () => (await json(t.send(`/auth/people/${robin}/reset`, {}))).body as { code: string; expiresAt: string };
    const use = async (code: string, password = NEW) => {
      const check = await json(t.anon("/auth/setup/check", { code }));
      if (check.status !== 200) return { ...check, res: undefined };
      const res = await t.anon("/auth/setup/password", { ticket: check.body.ticket, password });
      return { status: res.status, body: (await res.clone().json()) as any, res };
    };
    const signIn = (password: string) => t.anon("/auth/password", { name: "Robin", password });
    const hash = t.users.passwordHash(robin)!;
    return { ...t, robin, token, hash, as, link, use, signIn };
  }

  it("tells them while the link waits, and changes nothing until it is used", async () => {
    const t = await withRobin();
    const { code, expiresAt } = await t.link();
    expect((await t.as("/auth/status")).body.user.resetLink).toEqual({ by: "Alex", expiresAt });
    expect((await t.signIn(PASSWORD)).status).toBe(200);
    expect(t.users.passkeys(t.robin)).toHaveLength(1);
    expect(t.users.lookupToken(t.token)).toMatchObject({ ok: true });

    // A newer link replaces it.
    await t.link();
    expect(await t.use(code)).toMatchObject({ status: 400, body: { code: "bad_code" } });
  });

  it("replaces every way in once, and gives new recovery codes", async () => {
    const t = await withRobin();
    const before = t.users.recoveryCodes(t.robin);
    const { code } = await t.link();
    const used = await t.use(code);
    expect(used.status).toBe(200);
    expect(used.body.recoveryCodes).toHaveLength(10);

    expect((await t.as("/auth/status")).body.user).toBeNull();
    expect((await t.signIn(PASSWORD)).status).toBe(401);
    expect((await t.signIn(NEW)).status).toBe(200);
    expect(t.users.passkeys(t.robin)).toHaveLength(0);
    expect(t.users.lookupToken(t.token)).toEqual({ ok: false, reason: "revoked" });
    expect(before.left).toBe(10);
    expect(t.users.recoveryCodes(t.robin).left).toBe(10);
    expect(await t.use(code)).toMatchObject({ status: 400, body: { code: "bad_code" } });
  });

  it("keeps every use on the person's account, not just the last", async () => {
    const t = await withRobin();
    await t.use((await t.link()).code);
    const second = await t.use((await t.link()).code);
    const cookie = second.res!.headers.get("set-cookie")!.match(new RegExp(`${SESSION_COOKIE}=[^;]+`))![0];
    const methods = await json(t.app.request("/auth/methods", { headers: { cookie } }));
    expect(methods.body.resets).toEqual([{ by: "Alex", at: expect.any(String) }, { by: "Alex", at: expect.any(String) }]);
    expect((await json(t.app.request("/auth/status", { headers: { cookie } }))).body.user.resetLink).toBeUndefined();
  });

  it("is for the server owner, about someone else who is still here", async () => {
    const t = await withRobin();
    const forbidden = { status: 403, body: { code: "forbidden" } };
    const cookie = (await t.signIn(PASSWORD)).headers.get("set-cookie")!.match(new RegExp(`${SESSION_COOKIE}=[^;]+`))![0];
    expect(await json(t.app.request(`/auth/people/${t.owner.id}/reset`, { method: "POST", headers: { origin: "http://localhost", cookie } }))).toMatchObject(forbidden);
    expect(await json(t.send(`/auth/people/${t.owner.id}/reset`, {}))).toMatchObject(forbidden);
    t.users.removeUser(t.owner.id, t.robin, { confirm: "Robin" });
    expect(await json(t.send(`/auth/people/${t.robin}/reset`, {}))).toMatchObject(forbidden);
  });

  it("leaves passkeys and tokens alone for a code from the server's shell", async () => {
    const t = await withRobin();
    const used = await t.use(t.users.createResetCode(t.robin));
    expect(used.body.recoveryCodes).toBeUndefined();
    expect(t.users.passkeys(t.robin)).toHaveLength(1);
    expect(t.users.lookupToken(t.token)).toMatchObject({ ok: true });
    expect(t.users.resets(t.robin)).toEqual([]);
  });

  it("gives nothing to a request that was still being checked when the reset happened", async () => {
    const t = await withRobin();
    /** The reset lands just after the old password's hash is read, while it is being verified. */
    const resetWhileChecking = (code: string) => {
      const real = t.users.passwordHash.bind(t.users);
      vi.spyOn(t.users, "passwordHash").mockImplementationOnce((id) => {
        const hash = real(id);
        t.users.useResetCode(code);
        return hash;
      });
    };
    resetWhileChecking((await t.link()).code);
    expect((await t.signIn(PASSWORD)).status).toBe(401);

    t.users.setPassword(t.robin, t.hash);
    const again = (await t.signIn(PASSWORD)).headers.get("set-cookie")!.match(new RegExp(`${SESSION_COOKIE}=[^;]+`))![0];
    resetWhileChecking((await t.link()).code);
    const changed = await t.app.request("/auth/password", { method: "PUT", headers: { origin: "http://localhost", "content-type": "application/json", cookie: again }, body: JSON.stringify({ current: PASSWORD, password: NEW }) });
    expect(changed.status).toBe(401);
    expect(t.users.passwordHash(t.robin)).toBeUndefined();
  });

  it("lets this device make a passkey again only when the old ones are about to go", async () => {
    const t = await withRobin();
    const excluded = async (code: string) => {
      const check = await json(t.anon("/auth/setup/check", { code }));
      return (await json(t.anon("/auth/setup/passkey/options", { ticket: check.body.ticket }))).body.options.excludeCredentials ?? [];
    };
    expect(await excluded(t.users.createResetCode(t.robin))).toHaveLength(1);
    expect(await excluded((await t.link()).code)).toHaveLength(0);
  });
});

describe("history says who", () => {
  it("names the other person, and leaves your own blank", async () => {
    const t = setup();
    const joined = await t.join((await t.invite()).code, "Dana");
    const dana = { cookie: joined.res!.headers.get("set-cookie")!.match(new RegExp(`${SESSION_COOKIE}=[^;]+`))![0], origin: "http://localhost", "content-type": "application/json" };
    const post = async (path: string, body: unknown) => (await json(t.app.request(path, { method: "POST", headers: dana, body: JSON.stringify(body) }))).body;
    const account = (await post("/commands", { type: "createAccount", name: "Checking" })).result.id;
    const added = (await post("/commands", { type: "addTransaction", accountId: account, date: "2026-03-01", amount: -500, payee: "Cafe" })).result.id;
    const seenByAlex = (await json(t.req(`/transactions/${added}/detail`))).body.history;
    const seenByDana = (await json(t.app.request(`/transactions/${added}/detail`, { headers: dana }))).body.history;
    expect(seenByAlex.map((e: any) => e.who)).toContain("Dana");
    expect(seenByDana.every((e: any) => e.who === null)).toBe(true);
    expect(JSON.stringify(seenByAlex)).not.toContain("userId");
  });

  it("says who imported and re-applied over HTTP, keeps a removed person's name, and names the unknown and the bare user", async () => {
    const t = setup();
    const joined = await t.join((await t.invite()).code, "Dana");
    const dana = { cookie: joined.res!.headers.get("set-cookie")!.match(new RegExp(`${SESSION_COOKIE}=[^;]+`))![0], origin: "http://localhost" };
    const asDana = async (path: string, init: RequestInit) => (await json(t.app.request(path, { ...init, headers: { ...dana, ...(init.headers as object) } }))).body;
    const staged = await asDana("/import", { method: "POST", headers: { "x-file-name": "who.csv" }, body: "Date,Description,Amount\n2026-02-01,CORNER CAFE,-4.00\n" });
    await asDana(`/import/${staged.token}/commit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mapping: staged.csv.mapping, statements: [{ accountId: "new", newName: "Everyday" }] }) });
    const profile = (await asDana("/import/profiles", {}))[0];
    await asDana(`/import/profiles/${profile.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: profile.version, invert: true, reapply: true }) });
    const L = t.households.ledger("home");
    const row = L.listTransactions({}).find((x) => x.payee === "Corner Cafe")!;
    const started = q.all(L.db, "SELECT data FROM events WHERE type = 'batch.started' ORDER BY seq").map((e) => JSON.parse(e.data as string).started_by);
    const danaId = t.users.byName("Dana")!.id;
    expect(started).toEqual([`user:${danaId}`, `user:${danaId}`]);
    const history = async () => (await json(t.req(`/transactions/${row.id}/detail`))).body.history as { kind: string; who: string | null; imported?: boolean }[];
    expect((await history())[0]).toMatchObject({ kind: "downloaded", imported: true, who: "Dana" });

    const version = () => L.getTransaction(row.id)!.version;
    L.execute({ type: "setMemo", id: row.id, version: version(), memo: "from the shell" });
    L.execute({ type: "setMemo", id: row.id, version: version(), memo: "from a bundle" }, "user:nobody-here");
    await t.send(`/auth/people/${danaId}`, { confirm: "Dana" }, "DELETE");
    const after = await history();
    expect(after[0]!.who).toBe("Dana");
    // Alex owns the server, so the bare user is Alex; an id nobody has here is "Someone".
    expect(after.slice(-2).map((e) => e.who)).toEqual([null, "Someone"]);
  });
});
