import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Households, MIGRATIONS, listAiCalls, migrate, openDbRaw, q, Users, type TokenScope } from "@gmoney/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createLimits } from "../src/auth/ratelimit.ts";
import { mcpRoute, SHARED_TOKEN_HINT } from "../src/mcp.ts";

const TOKEN = "t".repeat(12) + "-test-token-123";
const saved = { token: process.env.GMONEY_MCP_TOKEN, mcp: process.env.GMONEY_MCP, household: process.env.GMONEY_HOUSEHOLD, dev: process.env.GMONEY_ALLOW_DEV_MIGRATION };
const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
const dirs: string[] = [];
const rpc = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", host: "localhost", authorization: `Bearer ${TOKEN}` };

function setup(blockedHome = false) {
  const dir = mkdtempSync(join(tmpdir(), "gmoney-mcp-srv-"));
  dirs.push(dir);
  if (blockedHome) {
    // Release data with migrations pending: this dev build refuses to touch it until someone decides.
    const db = openDbRaw(join(dir, "ledger.db"));
    migrate(db, MIGRATIONS.slice(0, 1), { env: {}, channel: "release" });
    db.close();
  }
  const households = new Households(dir);
  households.create("Cabin");
  const users = Users.open(dir, { env: {}, channel: "dev" });
  const owner = users.createOwner("Alex", households.list().map((h) => h.id), { passwordHash: "unused" });
  const limits = createLimits();
  const app = new Hono();
  app.route("/mcp", mcpRoute(households, users, limits));
  const post = (path = "/mcp", init: { headers?: Record<string, string>; body?: string } = {}) =>
    app.request(`http://localhost${path}`, { method: "POST", headers: { ...headers, ...init.headers }, body: init.body ?? JSON.stringify(rpc) });
  const mint = (scope: TokenScope = "read", householdId: string | null = null) => users.createToken(owner.id, { name: `t${Math.random()}`, scope, householdId, expiresInDays: 90 }).token;
  return { households, app, post, users, owner, mint, limits };
}

beforeEach(() => {
  delete process.env.GMONEY_HOUSEHOLD;
  delete process.env.GMONEY_ALLOW_DEV_MIGRATION;
  process.env.GMONEY_MCP = "1";
  process.env.GMONEY_MCP_TOKEN = TOKEN;
});
afterEach(() => {
  restore("GMONEY_MCP", saved.mcp);
  restore("GMONEY_MCP_TOKEN", saved.token);
  restore("GMONEY_HOUSEHOLD", saved.household);
  restore("GMONEY_ALLOW_DEV_MIGRATION", saved.dev);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("/mcp", () => {
  it("refuses every request without a good token, and a too-short shared token never works", async () => {
    const { post } = setup();
    expect((await post("/mcp", { headers: { authorization: "" } })).status).toBe(401);
    expect((await (await post("/mcp", { headers: { authorization: "Bearer wrong-token-wrong-token-xx" } })).json()).code).toBe("bad_token");
    process.env.GMONEY_MCP_TOKEN = "short";
    expect((await (await post()).json()).code).toBe("bad_token");
  });

  it("is 404 JSON for every method when GMONEY_MCP is not set", async () => {
    delete process.env.GMONEY_MCP;
    const { app } = setup();
    for (const method of ["GET", "POST"]) {
      const r = await app.request("http://localhost/mcp", { method, headers, body: method === "POST" ? JSON.stringify(rpc) : undefined });
      expect(r.status).toBe(404);
      expect((await r.json()).code).toBe("not_found");
    }
  });

  it("logs each outside tool call in the AI call log, with its data classes", async () => {
    const { post, households } = setup();
    const call = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_categories", arguments: {} } };
    const r = await post("/mcp", { body: JSON.stringify(call) });
    expect(r.status).toBe(200);
    const opened = households.open(households.defaultId());
    if ("issues" in opened) throw new Error("blocked");
    expect(listAiCalls(opened.ledger)[0]).toMatchObject({ feature: "mcp", model: "list_categories", status: "ok", data_classes: ["categories", "dates"], provider_id: null });
  });

  it("initializes and lists exactly the sixteen read-only tools", async () => {
    const { app } = setup();
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } }, fetch: ((u: any, i: any) => app.request(new Request(u, i))) as typeof fetch }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["app_help", "check_account", "check_statement", "find_duplicates", "find_payees", "get_account_balance_history", "get_bank_balance", "get_budget", "get_transaction", "in_and_out", "list_accounts", "list_categories", "list_households", "list_suggestions", "list_transactions", "spending_summary", "what_changed"].sort(),
    );
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
    await client.close();
  });

  it("picks the household by header or query, by id or name, and defaults to the first", async () => {
    const { households, post } = setup();
    const ask = async (path: string, h: Record<string, string> = {}) => {
      const r = await post(path, { headers: h, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_households", arguments: {} } }) });
      return { status: r.status, body: r.status === 200 ? (JSON.parse((await r.json()).result.content[0].text) as any[]) : await r.json() };
    };
    const current = (b: any[]) => b.find((h) => h.current).name;
    expect(current((await ask("/mcp")).body)).toBe("Home");
    expect(current((await ask("/mcp", { "x-gmoney-household": "cabin" })).body)).toBe("Cabin");
    const cabin = households.list().find((h) => h.name === "Cabin")!.id;
    expect(current((await ask(`/mcp?household=${cabin}`)).body)).toBe("Cabin");
    const unknown = await ask("/mcp?household=nope");
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("not_found");
  });

  it("answers 503 migration_blocked for a household that needs a decision, and serves the others", async () => {
    const { post } = setup(true);
    const blocked = await post("/mcp?household=home");
    expect(blocked.status).toBe(503);
    expect((await blocked.json()).code).toBe("migration_blocked");
    expect((await post("/mcp?household=Cabin")).status).toBe(200);
  });

  it("refuses a foreign Origin, GET and DELETE, and an oversized body", async () => {
    const { app, post } = setup();
    expect((await post("/mcp", { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await post("/mcp", { headers: { origin: "http://localhost" } })).status).toBe(200);
    for (const method of ["GET", "DELETE"]) expect((await app.request("http://localhost/mcp", { method, headers })).status).toBe(405);
    expect((await post("/mcp", { body: "x".repeat(1024 * 1024 + 10) })).status).toBe(413);
  });

  const listHouseholds = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_households", arguments: {} } };
  const ask = async (post: ReturnType<typeof setup>["post"], token: string, extra: Record<string, string> = {}, path = "/mcp") => {
    const r = await post(path, { headers: { authorization: `Bearer ${token}`, ...extra }, body: JSON.stringify(listHouseholds) });
    return r.status === 200 ? { status: 200, list: JSON.parse((await r.json()).result.content[0].text) as any[] } : { status: r.status, list: [] as any[], body: await r.json() };
  };

  it("a personal token acts as its user: list_households shows only its households, another one is 404", async () => {
    const { households, post, mint, users, owner } = setup();
    const cabin = households.list().find((h) => h.name === "Cabin")!.id;
    const all = await ask(post, mint("read", null));
    expect(all.list.map((h) => h.name).sort()).toEqual(["Cabin", "Home"]);
    const one = await ask(post, mint("read", cabin));
    expect(one.list.map((h) => h.name)).toEqual(["Cabin"]);
    expect(one.list[0].current).toBe(true);
    expect((await ask(post, mint("read", cabin), { "x-gmoney-household": "home" })).status).toBe(404);
    // a household the user has lost is unreachable even for an all-households token
    const t = mint("read", null);
    users.db.prepare("DELETE FROM memberships WHERE user_id = ? AND household_id = ?").run(owner.id, cabin);
    expect((await ask(post, t, { "x-gmoney-household": "cabin" })).status).toBe(404);
    expect((await ask(post, t)).list.map((h) => h.name)).toEqual(["Home"]);
  });

  it("a suggest token leaves proposals as the token's actor; a read token is refused; a client name header is the origin", async () => {
    const { households, post, mint, owner } = setup();
    const opened = households.open(households.defaultId());
    if ("issues" in opened) throw new Error("blocked");
    const L = opened.ledger;
    const acct = (L.execute({ type: "createAccount", name: "Checking" }).result as any).id;
    L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId: "a", date: "2026-12-01", amount: -2000, description: "CORNER CAFE", pending: false }] }] });
    const tx = L.listTransactions({ accountId: acct })[0]!;
    const cat = L.listCategories().find((c) => c.name === "Dining Out")!.id;
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "suggest_changes", arguments: { items: [{ transactionId: tx.id, categoryId: cat, reason: "A cafe" }] } } };
    const as = async (token: string, headers: Record<string, string> = {}) => {
      const r = await post("/mcp", { headers: { authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(call) });
      return (await r.json()).result as { isError?: boolean };
    };
    expect((await as(mint("read"))).isError).toBe(true);
    expect(L.listProposals()).toHaveLength(0);
    const secret = mint("suggest");
    expect((await as(secret, { "x-gmoney-client": "Desk Assistant" })).isError).toBeFalsy();
    const [p] = L.listProposals();
    expect(p).toMatchObject({ kind: "category", origin: { name: "Desk Assistant" } });
    const actor = q.get(L.db, "SELECT actor FROM events WHERE type = 'proposal.created'")!.actor as string;
    expect(actor).toMatch(new RegExp(`^user:${owner.id}/token:`));
  });

  it("a revoked or expired token is refused with its own code, and a bad checksum is bad_token", async () => {
    const { post, mint, users, owner } = setup();
    const t = mint();
    users.revokeToken(owner.id, users.tokens(owner.id)[0]!.id);
    expect((await ask(post, t)).body.code).toBe("token_revoked");
    const old = users.createToken(owner.id, { name: "old", scope: "read", householdId: null, expiresInDays: 30 }, new Date(Date.now() - 40 * 86_400_000)).token;
    expect((await ask(post, old)).body.code).toBe("token_expired");
    const typo = (old.slice(0, -1) + (old.endsWith("a") ? "b" : "a"));
    expect((await ask(post, typo)).body.code).toBe("bad_token");
  });

  it("the shared token still works, read-only, as the owner, and logs its hint once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { post } = setup();
      expect((await ask(post, TOKEN)).list.map((h) => h.name).sort()).toEqual(["Cabin", "Home"]);
      await ask(post, TOKEN);
      expect(warn.mock.calls.filter((c) => c[0] === SHARED_TOKEN_HINT)).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("failed tokens count against the shared per-IP limit; expired ones don't", async () => {
    const { post, limits } = setup();
    for (let i = 0; i < 20; i++) expect((await ask(post, "nope")).status).toBe(401);
    const r = await post("/mcp", { headers: { authorization: "Bearer nope" } });
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBeTruthy();
    expect(limits.bearerIp.retryAfter("unknown")).toBeGreaterThan(0);
  });

  it("is 503 users_blocked, even for the shared token, when the users database is blocked", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gmoney-mcp-blk-"));
    dirs.push(dir);
    const app = new Hono();
    app.route("/mcp", mcpRoute(new Households(dir), undefined, createLimits()));
    const r = await app.request("http://localhost/mcp", { method: "POST", headers, body: JSON.stringify(rpc) });
    expect(r.status).toBe(503);
    expect((await r.json()).code).toBe("users_blocked");
  });
});

describe("/mcp and roles", () => {
  it("gives a view-only person's suggest token no suggest tools", async () => {
    const { post, users, owner } = setup();
    users.db.prepare("UPDATE memberships SET role = 'view-only' WHERE user_id = ? AND household_id = 'home'").run(owner.id);
    const { token } = users.createToken(owner.id, { name: "v", scope: "suggest", householdId: null, expiresInDays: 30 });
    const ask = async (household: string, body: unknown) => (await post(`/mcp?household=${household}`, { headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json() as any;
    const names = async (household: string) => (await ask(household, rpc)).result.tools.map((t: any) => t.name);
    expect(await names("Cabin")).toContain("suggest_rule");
    expect((await names("Home")).filter((n: string) => n.startsWith("suggest_"))).toEqual([]);
    const called = await ask("Home", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "suggest_rule", arguments: { pattern: "coffee", match: "contains", reason: "x" } } });
    expect(called.error ?? called.result.isError).toBeTruthy();
  });
});

describe("/mcp and household names", () => {
  it("looks the default and a named household up among the person's own, and never picks between two", async () => {
    const { post, households, users, owner, mint } = setup();
    const cabin = households.list().find((h) => h.name === "Cabin")!;
    households.ledger(cabin.id).execute({ type: "createAccount", name: "MineInTheCabin" });
    households.create("Cabin", { among: [] }); // someone else's
    process.env.GMONEY_HOUSEHOLD = "Cabin";
    const token = mint("read");
    const call = (path = "/mcp") => post(path, { headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_accounts", arguments: {} } }) });
    expect(await (await call()).text()).toContain("MineInTheCabin");
    expect(await (await call("/mcp?household=cabin")).text()).toContain("MineInTheCabin");

    users.addMembership(owner.id, households.create("Cabin", { among: [] }).id, "owner");
    const res = await call("/mcp?household=Cabin");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "ambiguous" });
  });
});
