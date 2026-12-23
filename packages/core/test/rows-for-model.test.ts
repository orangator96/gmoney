import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, recordAsked, type Command, type ImportTx, type ProposalResult } from "../src/index.ts";

let L: Ledger;
let acct: string;
const run = (cmd: Command) => L.execute(cmd);
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const row = (desc: string) => L.listTransactions({ accountId: acct }).find((t) => t.bank_description === desc)!;
const names = () => L.rowsForModel().map((r) => r.description).sort();
let n = 0;
const tx = (description: string, over: Partial<ImportTx> = {}): ImportTx => ({ externalId: `e${++n}`, date: "2026-11-05", amount: -2000, description, pending: false, ...over });
const propose = (transactionId: string) =>
  (run({ type: "proposeSuggestions", origin: { kind: "feature", name: "Glen" }, items: [{ kind: "category", transactionId, categoryId: cat("Dining Out") }] }).result as ProposalResult[])[0]!;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (run({ type: "createAccount", name: "Checking" }).result as any).id;
});

describe("rowsForModel", () => {
  it("agrees with what a suggestion is taken for, but for pending and hand-entered rows", () => {
    L.importBatch({
      source: "test:bank",
      accounts: [{ accountId: acct, transactions: ["OPEN", "APPROVED", "CHOSEN", "CLEARED", "SUGGESTED", "DISMISSED", "SPLIT"].map((d) => tx(`${d} SHOP`)).concat(tx("ONLINE TRANSFER TO SAVINGS"), tx("PENDING SHOP", { pending: true })) }],
    });
    const id = (d: string) => row(`${d} SHOP`).id;
    const version = (d: string) => row(`${d} SHOP`).version;
    run({ type: "approve", id: id("APPROVED"), version: version("APPROVED") });
    run({ type: "categorize", id: id("CHOSEN"), version: version("CHOSEN"), categoryId: cat("Groceries") });
    run({ type: "categorize", id: id("CLEARED"), version: version("CLEARED"), categoryId: cat("Groceries") });
    run({ type: "categorize", id: id("CLEARED"), version: version("CLEARED"), categoryId: null });
    propose(id("SUGGESTED"));
    propose(id("DISMISSED"));
    run({ type: "dismissProposals", ids: [L.listProposals().find((p) => p.transactionId === id("DISMISSED"))!.id] });
    run({ type: "split", id: id("SPLIT"), version: version("SPLIT"), splits: [{ categoryId: cat("Groceries"), amount: -1000 }, { categoryId: cat("Dining Out"), amount: -1000 }] });
    run({ type: "addTransaction", accountId: acct, date: "2026-11-05", amount: -100, payee: "Typed" });

    expect(names()).toEqual(["OPEN SHOP"]);
    for (const t of L.listTransactions({ accountId: acct })) {
      if (t.pending || !t.bank_description || t.bank_description === "OPEN SHOP") continue;
      const r = propose(t.id);
      expect([t.bank_description, r.status]).not.toEqual([t.bank_description, "created"]);
    }
    expect(propose(id("OPEN")).status).toBe("created");
  });

  it("leaves out rows already asked with the same provider and model", () => {
    L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [tx("OPEN SHOP")] }] });
    recordAsked(L, [row("OPEN SHOP").id], { feature: "categorize", providerId: "p", model: "a", callId: "c" });
    const ask = (model: string) => L.rowsForModel({ notAsked: { feature: "categorize", providerId: "p", model } }).length;
    expect([ask("a"), ask("b")]).toEqual([0, 1]);
    expect(q.get(L.db, "SELECT COUNT(*) AS n FROM ai_asked")!.n).toBe(1);
  });

  it("gives gmoney's own features a larger cap that leaves the assistants' room alone", () => {
    L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [tx("OPEN SHOP")] }] });
    const fill = (kind: string, count: number) => {
      for (let i = 0; i < count; i++) q.run(L.db, "INSERT INTO proposals (id, kind, status, origin_kind, origin_name, dedupe_key, created_at, updated_at, version) VALUES (?, 'rule', 'open', ?, 'Glen', ?, ?, 't', 1)", `${kind}${i}`, kind, `${kind}${i}`, L.now());
    };
    fill("feature", 1999);
    expect(propose(row("OPEN SHOP").id).status).toBe("created");
    expect(L.reviewCounts().proposals).toBe(2000);
    const mcp = run({ type: "proposeSuggestions", origin: { kind: "mcp", name: "Helper" }, items: [{ kind: "rule", pattern: "CAFE", categoryId: cat("Dining Out") }] }).result as ProposalResult[];
    expect(mcp[0]!.status).toBe("created");
  });
});
