import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Ledger, openDb, q, type Command } from "@gmoney/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { callTool, createMcpServer, FEATURE_ONLY, TOOLS, type ToolContext, type ToolDef } from "../src/index.ts";

const tableHashes = (L: Ledger) => {
  const out: Record<string, string> = {};
  for (const t of q.all(L.db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) {
    const h = createHash("sha256");
    for (const r of q.all(L.db, `SELECT * FROM "${t.name}" ORDER BY rowid`)) h.update(JSON.stringify(r));
    out[t.name as string] = h.digest("hex");
  }
  return out;
};
const totalChanges = (L: Ledger) => q.get(L.db, "SELECT total_changes() AS n")!.n as number;

describe("read-only", () => {
  it("running every tool changes nothing", async () => {
    const L = new Ledger(openDb(":memory:"));
    const acct = (L.execute({ type: "createAccount", name: "Cash Jar", startingBalance: 5000, startingDate: "2026-11-01" } as Command).result as any).id;
    const tx = (L.execute({ type: "addTransaction", accountId: acct, date: "2026-12-05", amount: -1250, payee: "Corner Cafe" } as Command).result as any).id;
    // A look-alike payee question in the data: tools list it and must not change it.
    L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId: "la1", date: "2026-12-06", amount: -900, description: "CORNER CAFFE", pending: false }] }] });
    expect(L.listProposals({}).filter((p) => p.kind === "payee_merge")).toHaveLength(1);
    // An account with a bank balance that is off, so check_account runs the whole report.
    const ds = L.createDataSource("simplefin", "Northwind", "https://u:p@bridge.example/simplefin");
    const banked = L.ensureSourceAccount(ds, { id: "A1", name: "Banked", institution: "Northwind" });
    L.importBatch({ source: `simplefin:${ds}`, accounts: [{ accountId: banked, transactions: [{ externalId: "b1", date: "2026-12-02", amount: -700, description: "HARDWARE BARN", pending: false }], window: { start: "2026-12-01", end: "2026-12-05" }, balance: -999, balanceDate: "2026-12-05" }] });
    // The first import works the starting balance out from the bank's, so only a later balance can disagree.
    L.importBatch({ source: `simplefin:${ds}`, accounts: [{ accountId: banked, transactions: [], window: { start: "2026-12-01", end: "2026-12-06" }, balance: -1234, balanceDate: "2026-12-06" }] });
    expect(L.reconcileReport(banked).check.agrees).toBe(false);
    const args: Record<string, Record<string, unknown>> = {
      list_households: {},
      app_help: { topic: "split" },
      list_accounts: {},
      list_categories: { usage: true },
      list_suggestions: { status: "all" },
      find_payees: { search: "corner" },
      list_transactions: { accountId: acct, limit: 10 },
      get_transaction: { id: tx },
      get_account_balance_history: { accountId: acct, dateFrom: "2026-11-01", dateTo: "2026-12-31" },
      get_bank_balance: {},
      check_account: { accountId: banked },
      check_statement: { accountId: acct, date: "2026-12-31", balance: 3000 },
      find_duplicates: { accountId: acct },
      get_budget: {},
      spending_summary: { groupBy: "payee", dateFrom: "2026-11-01" },
      in_and_out: { dateFrom: "2026-11-01", dateTo: "2026-12-31", by: "month" },
      what_changed: { dates: "this-month", against: "average-3" },
    };
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createMcpServer({ ledger: L, scope: "read", households: { list: () => [{ id: "home", name: "Home" }], current: () => "home" } }).connect(b);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(a);
    const { tools } = await client.listTools();

    const before = { changes: totalChanges(L), seq: L.latestSeq(), tables: tableHashes(L) };
    for (const t of tools) {
      expect(args, `a test for new tool ${t.name} is missing here`).toHaveProperty(t.name);
      const r = (await client.callTool({ name: t.name, arguments: args[t.name] })) as { isError?: boolean };
      expect(r.isError, t.name).toBeFalsy();
    }
    // Tools only gmoney's own features get (an outside client never sees them) must change nothing either.
    const featureArgs: Record<string, Record<string, unknown>> = {
      propose_changes: { summary: "Tidy up", changes: [{ transactionId: tx, payee: "Corner Cafe Co", memo: "coffee", approve: true }] },
    };
    for (const name of FEATURE_ONLY) {
      expect(featureArgs, `a test for new feature-only tool ${name} is missing here`).toHaveProperty(name);
      const r = callTool(name, featureArgs[name], { ledger: L, caller: { kind: "feature", feature: "ask" }, households: { list: () => [], current: () => "home" } });
      expect(r, name).toMatchObject({ ok: true });
    }
    expect({ changes: totalChanges(L), seq: L.latestSeq(), tables: tableHashes(L) }).toEqual(before);
    await client.close();
  });

  it("the package source has no way to write", () => {
    const dir = join(import.meta.dirname, "../src");
    const banned = ["execute(", "insertRow", "updateRow", "deleteRow", "appendEvent", ".transaction(", ".db"];
    for (const f of readdirSync(dir)) {
      const text = readFileSync(join(dir, f), "utf8");
      for (const b of banned) expect(text.includes(b), `${f} contains ${b}`).toBe(false);
    }
  });

  it("callTool refuses a tool whose needs are above the token's scope (read < suggest < write)", () => {
    const L = new Ledger(openDb(":memory:"));
    const ctx = (scope: ToolContext["scope"]): ToolContext => ({ ledger: L, scope, households: { list: () => [], current: () => "home" } });
    const probe: ToolDef = { name: "probe_write", title: "Probe", description: "test only", shares: "nothing at all, a test", dataClasses: [], needs: "write", inputSchema: {}, handler: () => "done" };
    const suggest: ToolDef = { ...probe, name: "probe_suggest", needs: "suggest" };
    (TOOLS as ToolDef[]).push(probe, suggest);
    try {
      expect(callTool("probe_write", {}, ctx("read"))).toMatchObject({ ok: false });
      expect(callTool("probe_write", {}, ctx("suggest"))).toMatchObject({ ok: false });
      expect(callTool("probe_write", {}, ctx("write"))).toEqual({ ok: true, value: "done" });
      expect(callTool("probe_suggest", {}, ctx("read"))).toMatchObject({ ok: false });
      expect(callTool("probe_suggest", {}, ctx("suggest"))).toEqual({ ok: true, value: "done" });
      expect(callTool("probe_suggest", {}, ctx("write"))).toEqual({ ok: true, value: "done" });
      expect(callTool("list_households", {}, ctx("read"))).toMatchObject({ ok: true });
    } finally {
      (TOOLS as ToolDef[]).splice((TOOLS as ToolDef[]).indexOf(probe), 1);
      (TOOLS as ToolDef[]).splice((TOOLS as ToolDef[]).indexOf(suggest), 1);
    }
  });
});
