import { afterEach, describe, expect, it, vi } from "vitest";
import { type TokenScope, proposer } from "@gmoney/core";
import { signedInApp } from "./helpers/auth.ts";

const setup = () => {
  const h = signedInApp();
  const cabin = h.households.create("Cabin");
  h.users.addMembership(h.owner.id, cabin.id, "owner");
  const mint = (scope: TokenScope, householdId: string | null = null, name = `t-${Math.random()}`) => h.users.createToken(h.owner.id, { name, scope, householdId, expiresInDays: 90 });
  /** A request carrying only a Bearer token: no cookie, no Origin, like a script. */
  const as = (token: string, path: string, init: RequestInit = {}) =>
    h.app.request(path, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers as Record<string, string>) } });
  return { ...h, cabin, mint, as };
};
const command = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });

afterEach(() => vi.useRealTimers());

describe("writing with a token", () => {
  it("runs commands with no Origin, records user:<id>/token:<id> as the actor, and keeps the 409", async () => {
    const h = setup();
    const t = h.mint("write");
    const res = await h.as(t.token, "/commands", command({ type: "createCategory", parentId: null, name: "Pets" }));
    expect(res.status).toBe(200);
    const pets = ((await res.json()) as any).result;
    const actors = h.households.ledger("home").db.prepare("SELECT DISTINCT actor FROM events WHERE entity_id = ?").all(pets.id) as { actor: string }[];
    expect(actors.map((a) => a.actor)).toEqual([`user:${h.owner.id}/token:${t.info.id}`]);
    expect((await h.as(t.token, "/commands", command({ type: "renameCategory", id: pets.id, version: pets.version, name: "Animals" }))).status).toBe(200);
    expect((await h.as(t.token, "/commands", command({ type: "renameCategory", id: pets.id, version: pets.version, name: "Critters" }))).status).toBe(409);
  });

  it("a transaction's history says which token did it", async () => {
    const h = setup();
    const t = h.mint("write");
    const acct = ((await (await h.as(t.token, "/commands", command({ type: "createAccount", name: "Cash" }))).json()) as any).result.id;
    const made = await h.as(t.token, "/commands", command({ type: "addTransaction", accountId: acct, date: "2026-12-05", amount: -500, payee: "Cafe" }));
    const id = ((await made.json()) as any).result.id;
    const detail = (await (await h.as(t.token, `/transactions/${id}/detail`)).json()) as any;
    expect(detail.history.length).toBeGreaterThan(0);
    expect(detail.history.every((e: any) => e.via === t.info.id)).toBe(true);
    // the same row seen from a session made by hand has no via
    const mine = await h.req("/commands", command({ type: "setPayee", id, version: detail.transaction?.version ?? 1, payee: "Cafe 2" }));
    expect([200, 409]).toContain(mine.status);
  });
});

describe("deleting an account", () => {
  it("is refused to any token, even write, and allowed when signed in", async () => {
    const h = setup();
    const t = h.mint("write");
    const acct = ((await (await h.as(t.token, "/commands", command({ type: "createAccount", name: "Cash" }))).json()) as any).result;
    const del = { type: "deleteAccount", id: acct.id, version: acct.version, confirm: "Cash" };
    expect((await h.as(t.token, "/commands", command(del))).status).toBe(403);
    expect((await h.as(t.token, "/commands/batch", command({ commands: [del] }))).status).toBe(403);
    expect(h.households.ledger("home").getAccount(acct.id)).toBeTruthy();
    expect((await h.req("/commands", command(del))).status).toBe(200);
    expect(h.households.ledger("home").getAccount(acct.id)).toBeUndefined();
  });
});

describe("a Bearer header means the token alone", () => {
  it("without a Bearer header a cross-site write is still bad_origin; with one there is no CSRF check", async () => {
    const h = setup();
    const cross = await h.req("/commands", { ...command({ type: "createCategory", parentId: null, name: "X" }), headers: { origin: "http://evil.example" } });
    expect(cross.status).toBe(403);
    expect(((await cross.json()) as any).code).toBe("bad_origin");
    const t = h.mint("write");
    expect((await h.as(t.token, "/commands", { ...command({ type: "createCategory", parentId: null, name: "Y" }), headers: { origin: "http://evil.example" } })).status).toBe(200);
  });

  it("a valid cookie with a bad Bearer token is 401 bad_token, never the cookie's session", async () => {
    const h = setup();
    const r = await h.app.request("/state", { headers: { cookie: h.cookie(), authorization: "Bearer gm_notatoken" } });
    expect(r.status).toBe(401);
    expect(((await r.json()) as any).code).toBe("bad_token");
    expect((await h.req("/state")).status).toBe(200);
  });

  it("every /auth route with a Bearer header is 403 session_required, cookie or not, including making tokens", async () => {
    const h = setup();
    const t = h.mint("write");
    for (const [method, path] of [["GET", "/auth/tokens"], ["POST", "/auth/tokens"], ["DELETE", `/auth/tokens/${t.info.id}`], ["GET", "/auth/status"], ["POST", "/auth/password"], ["POST", "/auth/signout"]]) {
      for (const cookie of [undefined, h.cookie()]) {
        const r = await h.app.request(path!, { method, body: method === "GET" ? undefined : "{}", headers: { authorization: `Bearer ${t.token}`, ...(cookie ? { cookie, origin: "http://localhost" } : {}) } });
        expect(r.status, `${method} ${path} ${cookie ? "cookie" : ""}`).toBe(403);
        expect(((await r.json()) as any).code).toBe("session_required");
      }
    }
    expect(h.users.tokens(h.owner.id)).toHaveLength(1);
    expect(h.users.tokens(h.owner.id)[0]!.revokedAt).toBeNull();
  });
});

describe("which households a token reaches", () => {
  it("a single-household token can't reach another by header or by the cookie", async () => {
    const h = setup();
    const t = h.mint("read", h.cabin.id);
    expect((await h.as(t.token, "/state")).status).toBe(200);
    expect((await h.as(t.token, "/state", { headers: { "x-gmoney-household": "home" } })).status).toBe(404);
    expect((await h.as(t.token, "/state", { headers: { cookie: `gmoney_household=home` } })).status).toBe(200);
    const list = (await (await h.as(t.token, "/households")).json()) as any;
    expect(list.households.map((x: any) => x.name)).toEqual(["Cabin"]);
    expect(list.current).toBe(h.cabin.id);
    // the cookie is never read: with "home" in it the token still reads Cabin
    h.households.ledger(h.cabin.id).execute({ type: "createAccount", name: "Only in Cabin" } as any);
    const state = (await (await h.as(t.token, "/accounts", { headers: { cookie: "gmoney_household=home" } })).json()) as any;
    expect(JSON.stringify(state)).toContain("Only in Cabin");
  });

  it("an all-households token picks one with x-gmoney-household, by id or name, and lists only the user's", async () => {
    const h = setup();
    const t = h.mint("read", null);
    const list = (await (await h.as(t.token, "/households")).json()) as any;
    expect(list.households.map((x: any) => x.name).sort()).toEqual(["Cabin", "Home"]);
    expect(list.current).toBe("home");
    h.households.ledger(h.cabin.id).execute({ type: "createAccount", name: "Cabin only" } as any);
    expect(JSON.stringify(await (await h.as(t.token, "/accounts", { headers: { "x-gmoney-household": "cabin" } })).json())).toContain("Cabin only");
    expect(JSON.stringify(await (await h.as(t.token, "/accounts", { headers: { "x-gmoney-household": h.cabin.id } })).json())).toContain("Cabin only");
    expect(JSON.stringify(await (await h.as(t.token, "/accounts")).json())).not.toContain("Cabin only");
    expect((await h.as(t.token, "/accounts", { headers: { "x-gmoney-household": "nope" } })).status).toBe(404);
  });

  it("household administration and the migration decision are session only", async () => {
    const h = setup();
    const t = h.mint("write");
    const calls: [string, string][] = [["POST", "/households"], ["POST", "/households/switch"], ["POST", `/households/${h.cabin.id}/clone`], ["POST", "/households/bundle"], ["PATCH", `/households/${h.cabin.id}`], ["DELETE", `/households/${h.cabin.id}`], ["POST", "/migration"]];
    for (const [method, path] of calls) {
      const r = await h.as(t.token, path, { method, body: method === "DELETE" ? undefined : "{}" });
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(((await r.json()) as any).code, `${method} ${path}`).toBe("session_required");
    }
    expect(h.households.list().some((x) => x.id === h.cabin.id)).toBe(true);
  });

  it("removing a household revokes the tokens scoped to it", async () => {
    const h = setup();
    const t = h.mint("write", h.cabin.id);
    expect((await h.req(`/households/${h.cabin.id}`, { method: "DELETE" })).status).toBe(200);
    const r = await h.as(t.token, "/state");
    expect(r.status).toBe(401);
    expect(((await r.json()) as any).code).toBe("token_revoked");
  });
});

describe("token states and /health", () => {
  it("expired and revoked tokens say so", async () => {
    const h = setup();
    const t = h.mint("read");
    h.users.revokeToken(h.owner.id, t.info.id);
    expect(((await (await h.as(t.token, "/state")).json()) as any).code).toBe("token_revoked");
    const old = h.users.createToken(h.owner.id, { name: "old", scope: "read", householdId: null, expiresInDays: 30 }, new Date(Date.now() - 40 * 86_400_000));
    expect(((await (await h.as(old.token, "/state")).json()) as any).code).toBe("token_expired");
  });

  it("/health: a good token gets the household's answer, a bad one the bare answer and no failure counted", async () => {
    const h = setup();
    const t = h.mint("read");
    const good = (await (await h.as(t.token, "/health")).json()) as any;
    expect(good.ok).toBe(true);
    expect(Object.keys(good).length).toBeGreaterThan(1);
    for (let i = 0; i < 30; i++) expect(await (await h.as("gm_junk", "/health")).json()).toEqual({ ok: true });
    expect((await h.as(t.token, "/state")).status).toBe(200);
  });

  it("the first use is logged once; last-used is written at most every 5 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T10:00:00Z"));
    const h = setup();
    const t = h.mint("read");
    await h.as(t.token, "/state");
    vi.setSystemTime(new Date("2026-12-17T10:02:00Z"));
    await h.as(t.token, "/state");
    expect(h.users.tokens(h.owner.id)[0]!.lastUsedAt).toBe("2026-12-17T10:00:00.000Z");
    vi.setSystemTime(new Date("2026-12-17T10:06:00Z"));
    await h.as(t.token, "/state");
    expect(h.users.tokens(h.owner.id)[0]!.lastUsedAt).toBe("2026-12-17T10:06:00.000Z");
    expect(h.users.authLog().filter((r) => r.kind === "token_first_used")).toHaveLength(1);
  });
});

describe("rate limit", () => {
  it("twenty-one bad tokens from one IP get 429 with Retry-After; expired tokens don't count", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = setup();
    const old = h.users.createToken(h.owner.id, { name: "old", scope: "read", householdId: null, expiresInDays: 30 }, new Date(Date.now() - 40 * 86_400_000));
    for (let i = 0; i < 40; i++) expect((await h.as(old.token, "/state")).status).toBe(401);
    for (let i = 0; i < 20; i++) expect((await h.as(`gm_${"x".repeat(42)}`, "/state")).status).toBe(401);
    const r = await h.as("garbage", "/state");
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(((await r.json()) as any).code).toBe("rate_limited");
    // the window ends after 15 minutes
    vi.setSystemTime(new Date(Date.now() + 16 * 60_000));
    expect((await h.as("garbage", "/state")).status).toBe(401);
  });
});

describe("the token routes", () => {
  it("make, list and revoke tokens with a session; the secret is shown once and the name is unique", async () => {
    const h = setup();
    const made = await h.req("/auth/tokens", command({ name: "Claude", scope: "read", householdId: null, expiresInDays: 90 }));
    expect(made.status).toBe(200);
    const m = (await made.json()) as any;
    expect(m.token).toMatch(/^gm_[0-9A-Za-z]{42}$/);
    expect(m.info.expiresAt).toBeTruthy();
    expect((await h.req("/auth/tokens", command({ name: "claude", scope: "read", householdId: null, expiresInDays: null }))).status).toBe(409);
    expect((await h.req("/auth/tokens", command({ name: "x", scope: "admin", householdId: null, expiresInDays: null }))).status).toBe(400);
    expect((await h.req("/auth/tokens", command({ name: "x", scope: "read", householdId: "nope", expiresInDays: null }))).status).toBe(404);
    expect((await h.req("/auth/tokens", command({ name: "x", scope: "read", householdId: null, expiresInDays: 7 }))).status).toBe(400);
    const list = (await (await h.req("/auth/tokens")).json()) as any;
    expect(list.tokens).toHaveLength(1);
    expect(list.tokens[0]).toMatchObject({ name: "Claude", state: "active", household: null });
    expect(JSON.stringify(list)).not.toContain(m.token);
    expect((await h.req(`/auth/tokens/${m.info.id}`, { method: "DELETE" })).status).toBe(200);
    expect(((await (await h.req("/auth/tokens")).json()) as any).tokens[0].state).toBe("revoked");
    expect((await h.as(m.token, "/state")).status).toBe(401);
    expect((await h.req("/auth/tokens/missing", { method: "DELETE" })).status).toBe(404);
  });

  it("refuses to make a token over plain HTTP to a public address", async () => {
    const h = setup();
    const r = await h.app.request("http://money.example.com/auth/tokens", { ...command({ name: "A", scope: "read", householdId: null, expiresInDays: 90 }), headers: { origin: "http://money.example.com", "content-type": "application/json", cookie: h.cookie() } });
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).code).toBe("insecure");
  });
});

describe("applying suggested fixes", () => {
  it("is for a signed-in person: listed with what it would do, refused to any token", async () => {
    const h = setup();
    const t = h.mint("write");
    const made = async (body: object) => ((await (await h.req("/commands", command(body))).json()) as any).result;
    const acct = await made({ type: "createAccount", name: "Cash", startingBalance: 0, startingDate: "2026-01-01" });
    const add = { type: "addTransaction", accountId: acct.id, date: "2026-03-01", amount: -1000, payee: "Cafe" };
    const [a, b] = [await made(add), await made(add)];
    const L = h.households.ledger("home");
    proposer(L)({ kind: "mcp", name: "Test" }, [{ kind: "duplicate", keepId: a.id, removeId: b.id, reason: "Two copies" }]);
    const listed = (await (await h.req(`/accounts/${acct.id}/fixes`)).json()) as any;
    expect(listed.fixes).toHaveLength(1);
    expect(listed.accounts[0]).toMatchObject({ now: { total: -2000 }, after: { total: -1000 } });
    const none = (await (await h.req(`/accounts/${acct.id}/fixes?ids=`)).json()) as any;
    expect(none.accounts[0].after.total).toBe(-2000);
    const apply = { type: "applyFixes", fixes: listed.fixes.map((f: any) => ({ id: f.id, version: f.version })), expected: [{ accountId: acct.id, total: -1000 }] };
    expect((await h.as(t.token, "/commands", command(apply))).status).toBe(403);
    expect((await h.as(t.token, "/commands/batch", command({ commands: [apply] }))).status).toBe(403);
    expect((await h.req("/commands", command({ ...apply, expected: [{ accountId: acct.id, total: 5 }] }))).status).toBe(409);
    expect((await h.req("/commands", command(apply))).status).toBe(200);
    expect(L.listTransactions({ accountId: acct.id })).toHaveLength(1);
  });
});

describe("unlocking and linking several transfers", () => {
  it("unlocks for a signed-in person only, and previews the links without writing", async () => {
    const h = setup();
    const t = h.mint("write");
    const made = async (body: object) => ((await (await h.req("/commands", command(body))).json()) as any).result;
    const cash = await made({ type: "createAccount", name: "Cash" });
    const jar = await made({ type: "createAccount", name: "Jar" });
    const add = { type: "addTransaction", date: "2026-03-01", payee: "Cafe" };
    const out = await made({ ...add, accountId: cash.id, amount: -1000 });
    await made({ ...add, accountId: jar.id, amount: 1000 });
    const unlock = { type: "unlockTransaction", id: out.id, version: out.version };
    expect((await h.as(t.token, "/commands", command(unlock))).status).toBe(403);
    expect((await h.as(t.token, "/commands/batch", command({ commands: [unlock] }))).status).toBe(403);
    expect((await h.req("/commands", command(unlock))).status).toBe(200);
    const plan = (await (await h.req("/transactions/transfer-preview", command({ ids: [out.id] }))).json()) as any;
    expect(plan.pairs).toHaveLength(1);
    expect((await h.req("/transactions/transfer-preview", command({}))).status).toBe(400);
    expect((await h.req("/commands", command({ type: "linkTransfers", pairs: plan.pairs }))).status).toBe(200);
  });
});

describe("applying suggested category changes", () => {
  it("is for a signed-in person: listed with what it would do, refused to any token", async () => {
    const h = setup();
    const t = h.mint("write");
    const made = async (body: object) => ((await (await h.req("/commands", command(body))).json()) as any).result;
    const coffee = await made({ type: "createCategory", parentId: null, name: "Coffee shops" });
    const L = h.households.ledger("home");
    proposer(L)({ kind: "mcp", name: "Test" }, [{ kind: "categories", changes: [{ action: "rename", category: coffee.id, name: "Cafes" }] }]);
    const listed = (await (await h.req("/categories/changes")).json()) as any;
    expect(listed.steps).toMatchObject([{ action: "rename", from: ["Coffee shops"], to: ["Cafes"], problem: null }]);
    const without = (await (await h.req("/categories/changes?leaveOut=1")).json()) as any;
    expect(without.steps[0].leftOut).toBe(true);
    const apply = { type: "applyCategoryChanges", id: listed.id, version: listed.version, basis: listed.basis, leaveOut: [] };
    expect((await h.as(t.token, "/commands", command(apply))).status).toBe(403);
    expect((await h.as(t.token, "/commands/batch", command({ commands: [apply] }))).status).toBe(403);
    expect((await h.req("/commands", command({ ...apply, basis: "old" }))).status).toBe(409);
    expect((await h.req("/commands", command(apply))).status).toBe(200);
    expect(await (await h.req("/categories/changes")).json()).toBeNull();
  });
});

describe("applying what assistants suggested", () => {
  const made = async (h: ReturnType<typeof setup>, body: object) => ((await (await h.req("/commands", command(body))).json()) as any).result;

  it("is for a signed-in person: listed for any reader, refused to every token, alone and in a batch", async () => {
    const h = setup();
    const t = h.mint("write");
    const read = h.mint("read");
    const cash = await made(h, { type: "createAccount", name: "Cash" });
    const L = h.households.ledger("home");
    proposer(L)({ kind: "mcp", name: "Test" }, [{ kind: "add", accountId: cash.id, date: "2026-03-01", amount: -500, payee: "Cafe", reason: "Missing" }]);
    const res = await h.as(read.token, "/suggestions");
    expect(res.status).toBe(200);
    const listed = (await res.json()) as any;
    expect(listed.suggestions).toMatchObject([{ kind: "add", stale: null }]);
    expect(listed).not.toHaveProperty("outcome");
    const figures = await h.req("/suggestions/outcome", command({}));
    expect(((await figures.json()) as any).accounts).toMatchObject([{ accountId: cash.id, now: { total: 0 }, after: { total: -500 } }]);
    expect((await h.as(read.token, "/suggestions/outcome", command({}))).status).toBe(403);
    expect((await (await h.req(`/suggestions?account=${cash.id}`)).json() as any).suggestions).toHaveLength(1);
    expect((await h.req("/suggestions?account=nope")).status).toBe(404);
    const without = await h.req("/suggestions/outcome", command({ leaveOut: [listed.suggestions[0].id] }));
    expect(((await without.json()) as any).accounts[0].after.total).toBe(0);
    expect((await h.req("/suggestions/outcome", command({ leaveOut: "all" }))).status).toBe(400);
    const apply = { type: "applySuggestions", items: listed.suggestions.map((s: any) => ({ id: s.id, version: s.version })) };
    expect((await h.as(t.token, "/commands", command(apply))).status).toBe(403);
    expect((await h.as(t.token, "/commands/batch", command({ commands: [apply] }))).status).toBe(403);
    const done = await h.req("/commands", command(apply));
    expect(done.status).toBe(200);
    expect(((await done.json()) as any).result).toMatchObject({ applied: 1, leftOut: [] });
    expect(L.listTransactions({ accountId: cash.id }).find((x) => x.amount === -500)).toMatchObject({ approved: false });
  });

  it("can't choose a hand-added row's approval over HTTP", async () => {
    const h = setup();
    const cash = await made(h, { type: "createAccount", name: "Cash" });
    const add = { type: "addTransaction", accountId: cash.id, date: "2026-03-01", amount: -500, payee: "Cafe", approved: false };
    expect((await h.req("/commands", command(add))).status).toBe(400);
    expect((await h.req("/commands/batch", command({ commands: [add] }))).status).toBe(400);
    expect(h.households.ledger("home").listTransactions({ accountId: cash.id }).filter((x) => x.amount === -500)).toEqual([]);
  });
});
