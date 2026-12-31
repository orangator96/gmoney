import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Ledger, openDb, proposer, q, type Command } from "@gmoney/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { callTool, createMcpServer, toolSpecs, type ToolContext } from "../src/index.ts";

const setup = () => {
  const L = new Ledger(openDb(":memory:"));
  const acct = (L.execute({ type: "createAccount", name: "Checking" } as Command).result as any).id;
  L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId: "a", date: "2026-12-01", amount: -2000, description: "CORNER CAFE", pending: false }] }] });
  const tx = L.listTransactions({ accountId: acct })[0]!;
  const cat = L.listCategories().find((c) => c.name === "Dining Out")!.id;
  return { L, tx, cat };
};
const hashes = (L: Ledger) => {
  const out: Record<string, string> = {};
  for (const t of q.all(L.db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) {
    const h = createHash("sha256");
    for (const r of q.all(L.db, `SELECT * FROM "${t.name}" ORDER BY rowid`)) h.update(JSON.stringify(r));
    out[t.name as string] = h.digest("hex");
  }
  return out;
};
const ctxOf = (L: Ledger, scope?: ToolContext["scope"], extra: Partial<ToolContext> = {}): ToolContext => ({
  ledger: L,
  scope,
  propose: proposer(L),
  actor: "user:u1/token:t1",
  caller: { kind: "mcp", client: "Test Client" },
  households: { list: () => [], current: () => "home" },
  ...extra,
});

describe("suggest tools", () => {
  it("are listed only for a suggest or write scope, and refused below it", async () => {
    const { L } = setup();
    for (const [scope, listed] of [["read", false], [undefined, false], ["suggest", true], ["write", true]] as const) {
      const [a, b] = InMemoryTransport.createLinkedPair();
      await createMcpServer(ctxOf(L, scope)).connect(b);
      const client = new Client({ name: "t", version: "1" });
      await client.connect(a);
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names.includes("suggest_changes"), String(scope)).toBe(listed);
      for (const gone of ["suggest_categories", "suggest_split", "suggest_fixes"]) expect(names).not.toContain(gone);
      expect(names).toContain("list_suggestions");
      await client.close();
    }
    expect(callTool("suggest_changes", { items: [] }, ctxOf(L, "read"))).toMatchObject({ ok: false });
    expect(toolSpecs({ kind: "feature", feature: "ask" }).map((t) => t.name)).not.toContain("suggest_changes");
  });

  it("change only proposals, their events and the row's guess, as the token's actor", () => {
    const { L, tx, cat } = setup();
    const before = hashes(L);
    const r = callTool("suggest_changes", { items: [{ transactionId: tx.id, categoryId: cat, reason: "A cafe" }], model: "m1" }, ctxOf(L, "suggest"));
    expect(r).toMatchObject({ ok: true });
    const after = hashes(L);
    const changed = Object.keys(after).filter((t) => after[t] !== before[t]).sort();
    expect(changed.filter((t) => t !== "subscribers")).toEqual(["events", "proposals", "transactions"]);
    const row = L.getTransaction(tx.id)!;
    expect(row).toMatchObject({ category_source: "model", approved: false, payee_id: tx.payee_id });
    expect(q.all(L.db, "SELECT DISTINCT actor FROM events WHERE seq > 0 AND type IN ('proposal.created','transaction.suggested')").map((e) => e.actor)).toEqual(["user:u1/token:t1"]);
    const p = q.get(L.db, "SELECT origin_kind, origin_name, origin_model FROM proposals")!;
    expect(p).toMatchObject({ origin_kind: "mcp", origin_name: "Test Client", origin_model: "m1" });
  });

  it("on transactions only the guess columns, version and updated_at change", () => {
    const { L, tx, cat } = setup();
    const acct = tx.account_id;
    L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId: "b", date: "2026-12-02", amount: -3000, description: "GREEN GROCER", pending: false }] }] });
    const second = L.listTransactions({ accountId: acct }).find((t) => t.bank_description === "GREEN GROCER")!;
    const other = L.listCategories().find((c) => c.name === "Groceries")!.id;
    const snap = () => q.all(L.db, "SELECT * FROM transactions ORDER BY id");
    const before = snap();
    callTool("suggest_changes", { items: [{ transactionId: tx.id, categoryId: cat, reason: "x" }] }, ctxOf(L, "suggest"));
    callTool("suggest_changes", { items: [{ transactionId: second.id, split: [{ categoryId: cat, amount: -1000 }, { categoryId: other, amount: -2000 }], reason: "x" }] }, ctxOf(L, "suggest"));
    const touched = new Set<string>();
    for (const a of snap()) {
      const b = before.find((r) => r.id === a.id)!;
      for (const k of Object.keys(a)) if (a[k] !== b[k]) touched.add(k);
    }
    const allowed = new Set(["category_id", "category_source", "category_confidence", "version", "updated_at"]);
    expect([...touched].filter((k) => !allowed.has(k))).toEqual([]);
    expect(touched.has("category_id")).toBe(true);
  });

  it("a split and list_suggestions work, and a bad total is a skip, not an error", () => {
    const { L, tx, cat } = setup();
    const other = L.listCategories().find((c) => c.name === "Groceries")!.id;
    const bad = callTool("suggest_changes", { items: [{ transactionId: tx.id, reason: "x", split: [{ categoryId: cat, amount: -500 }, { categoryId: other, amount: -500 }] }] }, ctxOf(L, "suggest")) as any;
    expect(bad.value.results[0].suggestions[0]).toMatchObject({ status: "skipped", code: "bad_parts" });
    const ok = callTool("suggest_changes", { items: [{ transactionId: tx.id, reason: "x", split: [{ categoryId: cat, amount: -500 }, { categoryId: other, amount: -1500 }] }] }, ctxOf(L, "suggest")) as any;
    expect(ok.value.results[0].suggestions[0].status).toBe("created");
    const list = callTool("list_suggestions", {}, ctxOf(L, "read")) as any;
    expect(list.value).toHaveLength(1);
    expect(JSON.stringify(list.value)).not.toMatch(/user:u1|token:t1/);
  });

  it("suggest_rule leaves a rule proposal only, and a repeat or an equal rule is not a new one", () => {
    const { L, cat } = setup();
    const before = hashes(L);
    const args = { pattern: "Corner Cafe", categoryId: cat, payee: "Corner Cafe", reason: "Seen weekly", model: "m1" };
    const r = callTool("suggest_rule", args, ctxOf(L, "suggest")) as any;
    expect(r.value.results[0].status).toBe("created");
    const after = hashes(L);
    expect(Object.keys(after).filter((t) => after[t] !== before[t] && t !== "subscribers").sort()).toEqual(["events", "proposals"]);
    expect((callTool("suggest_rule", args, ctxOf(L, "suggest")) as any).value.results[0].status).toBe("already_suggested");
    expect(callTool("suggest_rule", args, ctxOf(L, "read"))).toMatchObject({ ok: false });
    const list = callTool("list_suggestions", {}, ctxOf(L, "read")) as any;
    expect(list.value[0]).toMatchObject({ kind: "rule", transactionId: null });
  });

  it("leaves a change on an approved row, which Ask Glen can't", () => {
    const { L, tx } = setup();
    L.execute({ type: "approve", id: tx.id, version: tx.version } as Command);
    const before = hashes(L);
    const args = { items: [{ transactionId: tx.id, payee: "Corner Coffee", reason: "The receipt says so" }], model: "m1" };
    expect((callTool("suggest_changes", args, ctxOf(L, "suggest")) as any).value.results[0].suggestions[0].status).toBe("created");
    const after = hashes(L);
    expect(Object.keys(after).filter((t) => after[t] !== before[t] && t !== "subscribers").sort()).toEqual(["events", "proposals"]);
    expect((callTool("list_suggestions", {}, ctxOf(L, "read")) as any).value[0]).toMatchObject({ kind: "change", transactionId: tx.id, payee: "Corner Coffee", outOfDate: false });
    expect(callTool("suggest_changes", args, ctxOf(L, "read"))).toMatchObject({ ok: false });
    expect(toolSpecs({ kind: "feature", feature: "ask" }, "write").map((t) => t.name)).not.toContain("suggest_changes");
  });

  it("without propose, a suggest tool returns a plain error", () => {
    const { L, tx, cat } = setup();
    expect(callTool("suggest_changes", { items: [{ transactionId: tx.id, categoryId: cat, reason: "x" }] }, ctxOf(L, "suggest", { propose: undefined }))).toMatchObject({ ok: false });
  });
});

describe("correcting gmoney's guesses", () => {
  it("lists guessed rows, takes a better category, and leaves them out afterwards", () => {
    const L = new Ledger(openDb(":memory:"));
    const acct = (L.execute({ type: "createAccount", name: "Checking" } as Command).result as any).id;
    const load = (externalId: string, date: string) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId, date, amount: -2000, description: "CORNER CAFE", pending: false }] }] });
    const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
    load("a", "2026-12-01");
    const first = L.listTransactions({ accountId: acct })[0]!;
    L.execute({ type: "categorize", id: first.id, version: first.version, categoryId: cat("Dining Out") } as Command);
    L.execute({ type: "approve", id: first.id, version: L.getTransaction(first.id)!.version } as Command);
    load("b", "2026-12-02");
    const ctx: ToolContext = { ledger: L, scope: "suggest", propose: proposer(L), actor: "user:u1/token:t1", caller: { kind: "mcp", client: "Test" }, households: { list: () => [], current: () => "home" } };
    const call = (name: string, args: object) => (callTool(name, args, ctx) as any).value;
    const listed = call("list_transactions", { guessedFrom: ["history"] });
    expect(listed.rows).toHaveLength(1);
    expect(listed.rows[0]).toMatchObject({ guessedFrom: "history", category: "Dining Out" });
    expect(call("suggest_changes", { items: [{ transactionId: listed.rows[0].id, categoryId: cat("Coffee"), reason: "x" }] }).results[0].suggestions[0]).toMatchObject({ status: "created" });
    expect(call("list_transactions", { guessedFrom: ["history"] }).rows).toEqual([]);
    expect(call("list_transactions", { guessedFrom: ["model"] }).rows[0]).toMatchObject({ guessedFrom: "model" });
    expect(call("list_transactions", {}).rows.find((r: any) => r.id === first.id).guessedFrom).toBeNull();
  });
});
