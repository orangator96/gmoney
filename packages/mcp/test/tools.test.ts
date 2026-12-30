import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, normalizeTransactionQuery, type Command } from "@gmoney/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { callTool, createMcpServer, maskNumbers, TOOLS } from "../src/index.ts";

const URL_SECRET = "https://user:SECRET-TOKEN@bridge.example/simplefin";
let L: Ledger;
let client: Client;
let checking: string;
let manual: string;

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  return { isError: !!r.isError, text: r.content[0].text, json: r.isError ? null : JSON.parse(r.content[0].text) };
};

beforeEach(async () => {
  L = new Ledger(openDb(":memory:"));
  const ds = L.createDataSource("simplefin", "Northwind", URL_SECRET);
  checking = L.ensureSourceAccount(ds, { id: "ACT-EXTERNAL-ID-77", name: "Everyday Checking 1234", institution: "Northwind Bank" });
  const rows = [];
  for (let i = 1; i <= 7; i++) rows.push({ externalId: `TX-EXT-${i}`, date: `2026-12-0${i}`, amount: -1000 * i, description: i === 3 ? "ACH TRANSFER TO 123456789 SAVINGS" : `SHOP NUMBER ${i}`, pending: false });
  L.importBatch({ source: `simplefin:${ds}`, accounts: [{ accountId: checking, transactions: rows, window: { start: "2026-12-01", end: "2026-12-07" }, balance: -20000, balanceDate: "2026-12-07" }] });
  manual = (L.execute({ type: "createAccount", name: "Cash Jar", startingBalance: 5000, startingDate: "2026-11-01" } as Command).result as any).id;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer({ ledger: L, scope: "read", households: { list: () => [{ id: "home", name: "Home" }, { id: "x", name: "Other" }], current: () => "home" } }).connect(b);
  client = new Client({ name: "test", version: "1" });
  await client.connect(a);
});

afterEach(async () => {
  await client.close();
});

describe("tools", () => {
  it("lists the sixteen read-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["app_help", "check_account", "check_statement", "find_duplicates", "find_payees", "get_account_balance_history", "get_bank_balance", "get_budget", "get_transaction", "in_and_out", "list_accounts", "list_categories", "list_households", "list_suggestions", "list_transactions", "spending_summary", "what_changed"].sort(),
    );
    for (const t of tools) expect(t.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true, openWorldHint: false });
  });

  it("list_households marks the current one", async () => {
    expect((await call("list_households")).json).toEqual([
      { id: "home", name: "Home", current: true },
      { id: "x", name: "Other", current: false },
    ]);
  });

  it("list_transactions matches pageTransactions for each filter and clamps the limit", async () => {
    const cat = L.listCategories().find((c) => c.name === "Groceries")!.id;
    const filters: Record<string, unknown>[] = [
      {},
      { show: "review" },
      { accountId: checking },
      { search: "SHOP" },
      { dateFrom: "2026-12-02", dateTo: "2026-12-05" },
      { amountDirection: "out", amountMin: 2000, amountMax: 5000 },
      { accountIds: [manual] },
      { categoryIds: [cat] },
      { categoryIds: ["uncategorized"] },
      { status: "approved" },
    ];
    for (const f of filters) {
      const expected = L.pageTransactions(normalizeTransactionQuery(f), { limit: 3 });
      const got = (await call("list_transactions", { ...f, limit: 3 })).json;
      expect(got.rows.map((r: any) => r.id)).toEqual(expected.rows.map((r) => r.id));
      expect(got.total).toBe(expected.total);
      expect(got.next).toBe(expected.next);
    }
    const first = (await call("list_transactions", { limit: 3 })).json;
    const second = (await call("list_transactions", { limit: 3, cursor: first.next })).json;
    expect(second.rows[0].id).toBe(L.pageTransactions({}, { cursor: first.next, limit: 3 }).rows[0].id);
    for (let i = 0; i < 120; i++) L.execute({ type: "addTransaction", accountId: manual, date: "2026-12-10", amount: -1, payee: "Penny" } as Command);
    expect((await call("list_transactions", { limit: 500 })).json.rows).toHaveLength(100);
  });

  it("reports a bad filter as a plain error result", async () => {
    const r = await call("list_transactions", { dateFrom: "2026-12-09", dateTo: "2026-12-01" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/dateFrom/);
    expect((await call("list_transactions", { cursor: "garbage" })).isError).toBe(true);
    expect((await call("get_transaction", { id: "nope" })).isError).toBe(true);
    expect((await call("get_account_balance_history", { accountId: checking, dateFrom: "2020-01-01", dateTo: "2026-12-31" })).isError).toBe(true);
  });

  it("returns no credential, number or record id, and masks long digit runs", async () => {
    const savings = (L.execute({ type: "createAccount", name: "Savings 987654321", startingBalance: 0, startingDate: "2026-11-01" } as Command).result as any).id;
    const side = L.execute({ type: "addTransaction", accountId: savings, date: "2026-12-03", amount: 3000, payee: "Payee 55512345678" } as Command).result as any;
    const out = L.listTransactions({ accountId: checking }).find((t) => t.amount === -3000)!;
    L.execute({ type: "linkTransfer", id: out.id, otherId: side.id } as Command);
    const list = (await call("list_transactions", { limit: 100 })).json;
    expect(list.rows.find((r: any) => r.id === out.id).transferAccount).toBe("Savings ••••");
    const transfer = list.rows.find((r: any) => r.bankDescription?.includes("TRANSFER"));
    expect(transfer.bankDescription).toBe("ACH TRANSFER TO •••• SAVINGS");
    const id = L.listTransactions({ accountId: checking }).find((t) => t.amount === -3000)!.id;
    const everything = [
      list,
      (await call("get_transaction", { id })).json,
      (await call("list_accounts")).json,
      (await call("get_bank_balance")).json,
      (await call("list_categories")).json,
      (await call("find_payees")).json,
      (await call("get_account_balance_history", { accountId: checking, dateFrom: "2026-12-01", dateTo: "2026-12-07" })).json,
    ];
    const text = JSON.stringify(everything);
    for (const banned of ["SECRET-TOKEN", "bridge.example", "ACT-EXTERNAL-ID-77", "TX-EXT-", "123456789", "987654321", "55512345678"]) expect(text).not.toContain(banned);
    expect(text).not.toContain('"last4"');
    expect(text).not.toContain('"raw"');
    expect(text).not.toContain('"external');
    expect(text).not.toContain('"version"');
    expect(maskNumbers("a 12345 b 123456 c")).toBe("a 12345 b •••• c");
  });

  it("get_transaction returns the records and the history", async () => {
    const id = L.listTransactions({ accountId: checking }).find((t) => t.amount === -1000)!.id;
    const d = (await call("get_transaction", { id })).json;
    expect(d.transaction.id).toBe(id);
    expect(d.records).toHaveLength(1);
    expect(d.records[0]).toMatchObject({ amount: -1000, description: "SHOP NUMBER 1", sourceLabel: "SimpleFIN · Everyday Checking 1234" });
    expect(d.history[0].kind).toBe("downloaded");
    expect(d.historyCut).toBe(false);
  });

  it("history never carries the API token a change came through", async () => {
    const id = L.listTransactions({ accountId: checking }).find((t) => t.amount === -1000)!.id;
    const t = L.listTransactions({ accountId: checking }).find((x) => x.id === id)!;
    L.execute({ type: "setMemo", id, version: t.version, memo: "via a token" } as Command, "user:u1/token:tok-123");
    L.importBatch({ source: "file:ofx:x", startedBy: "user:u2/token:tok-456", accounts: [{ accountId: checking, transactions: [{ externalId: "who", date: "2026-03-02", amount: -321, description: "IMPORTED BY SOMEONE", pending: false }] }] });
    const imported = L.listTransactions({ accountId: checking }).find((x) => x.amount === -321)!.id;
    const file = JSON.stringify((await call("get_transaction", { id: imported })).json.history);
    expect(file).not.toMatch(/u2|tok-456|startedBy|userId/);
    const d = (await call("get_transaction", { id })).json;
    expect(d.history.length).toBeGreaterThan(1);
    expect(JSON.stringify(d.history)).not.toContain("tok-123");
    expect(d.history.some((h: any) => "via" in h || "userId" in h)).toBe(false);
  });

  it("list_accounts reports the bank difference, and null for a manual account", async () => {
    const accounts = (await call("list_accounts")).json;
    const c = accounts.find((a: any) => a.id === checking);
    expect(c).toMatchObject({ connection: "simplefin", bank: { balance: -20000, asOf: "2026-12-07" }, postedBalance: -20000 + 0, difference: 0, agrees: true });
    L.execute({ type: "addTransaction", accountId: checking, date: "2026-12-08", amount: -100, payee: "Late" } as Command);
    const later = (await call("list_accounts")).json.find((a: any) => a.id === checking);
    // Typed in and not at the bank yet: still agrees, as the app says.
    expect(later).toMatchObject({ difference: 0, agrees: true });
    const m = accounts.find((a: any) => a.id === manual);
    expect(m).toMatchObject({ connection: "manual", bank: null, difference: null, agrees: null });
    const bank = (await call("get_bank_balance", { accountId: checking })).json;
    expect(bank).toEqual([expect.objectContaining({ accountId: checking, balance: -20000, agrees: true, difference: 0, historyStored: false })]);
    // The bank's balance already holds the typed row: the totals match, but it isn't marked cleared.
    L.importBatch({ source: "simplefin:x", accounts: [{ accountId: checking, transactions: [], balance: -20100, balanceDate: "2026-12-08" }] });
    expect((await call("get_bank_balance", { accountId: checking })).json).toEqual([expect.objectContaining({ agrees: false, difference: 0 })]);
  });

  it("get_account_balance_history ends on the listed balance", async () => {
    const s = (await call("get_account_balance_history", { accountId: checking, dateFrom: "2026-12-01", dateTo: "2026-12-31" })).json;
    const listed = (L.listAccounts() as any[]).find((a) => a.id === checking);
    expect(s.points[s.points.length - 1]).toMatchObject({ balance: listed.balance, cleared: listed.cleared_balance, posted: listed.posted_balance });
    const monthly = (await call("get_account_balance_history", { accountId: checking, dateFrom: "2026-11-01", dateTo: "2026-12-31", granularity: "month" })).json;
    expect(monthly.points).toHaveLength(2);
  });

  it("find_payees filters and clamps", async () => {
    L.execute({ type: "addTransaction", accountId: manual, date: "2026-12-10", amount: -1, payee: "Corner Cafe" } as Command);
    const r = (await call("find_payees", { search: "corner" })).json;
    expect(r).toEqual([{ id: expect.any(String), name: "Corner Cafe", transactions: 1 }]);
  });
});

describe("transport-neutral tools", () => {
  const ctx = () => ({ ledger: L, scope: "read" as const, households: { list: () => [{ id: "home", name: "Home" }], current: () => "home" } });
  it("every tool says in plain words what it shares", () => {
    for (const t of TOOLS) expect(t.shares.length, t.name).toBeGreaterThan(10);
  });
  it("callTool runs a handler without MCP and gives the same answer", async () => {
    const r = callTool("list_transactions", { limit: 2 }, ctx());
    expect(r.ok).toBe(true);
    expect((await call("list_transactions", { limit: 2 })).json).toEqual(r.ok ? JSON.parse(JSON.stringify(r.value)) : null);
  });
  it("callTool refuses an unknown tool or bad arguments with a message", () => {
    expect(callTool("nope", {}, ctx())).toMatchObject({ ok: false });
    expect(callTool("get_transaction", { id: 5 }, ctx())).toMatchObject({ ok: false });
    expect(callTool("get_transaction", { id: "missing" }, ctx())).toEqual({ ok: false, error: "There's no transaction with that id." });
  });
});
