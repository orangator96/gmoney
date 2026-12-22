import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, Ledger, descriptionKey, findLookalike, openDb, q, type Command, type HistoryEntry, type ImportTx } from "../src/index.ts";

let L: Ledger;
let acct: string;
let n = 0;
const run = (cmd: Command, actor = "user") => L.execute(cmd, actor);
const tx = (description: string, amount = -1500): ImportTx => ({ externalId: `x${++n}`, date: "2026-11-05", amount, description, pending: false });
const sync = (...rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: rows }] });
const payee = (name: string) => q.get(L.db, "SELECT * FROM payees WHERE name = ? COLLATE NOCASE", name);
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const question = () => L.listProposals({ status: "all" }).find((p) => p.kind === "payee_merge")!;

// Everything a merge can touch, without the version and timestamp columns undo does not put back.
const snapshot = () =>
  ["payees", "payee_aliases", "rules", "proposals", "transactions"]
    .map((t) => q.all(L.db, `SELECT * FROM ${t} ORDER BY 1, 2`).map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => k !== "version" && k !== "updated_at")))).join("\n"))
    .join("\n--\n");

beforeEach(() => {
  n = 0;
  L = new Ledger(openDb(":memory:"));
  acct = (run({ type: "createAccount", name: "Checking", last4: "1234" }).result as any).id;
  run({ type: "createRule", pattern: "SBX", payee: "Starbucks Store" } as Command);
  sync(tx("STARBUCKS"));
  sync(tx("STARBUCKS STORE 5 SAN JOSE CA"), tx("SBX 22 PORTLAND OR"));
});

describe("mergePayees", () => {
  it("moves rows (deleted too), aliases and rules, learns descriptions, nulls proposals and removes the payee", () => {
    const from = payee("Starbucks Store")!;
    const into = payee("Starbucks")!;
    const rows = L.listTransactions({ accountId: acct, includeDeleted: true });
    const mine = rows.filter((t) => t.payee_id === from.id);
    expect(mine).toHaveLength(2);
    const gone = mine.find((t) => t.bank_description === "SBX 22 PORTLAND OR")!;
    const kept = mine.find((t) => t !== gone)!;
    L.db.prepare("UPDATE transactions SET deleted = 1 WHERE id = ?").run(gone.id);
    q.run(L.db, "INSERT INTO payee_aliases (key, payee_id) VALUES ('OLD NAME', ?)", from.id);
    const p = question();
    expect(p).toMatchObject({ status: "open", otherPayee: "Starbucks" });

    run({ type: "mergePayees", id: from.id, version: from.version, intoId: into.id });

    expect(payee("Starbucks Store")).toBeUndefined();
    const after = L.listTransactions({ accountId: acct, includeDeleted: true });
    for (const t of mine) expect(after.find((x) => x.id === t.id)!.payee_id).toBe(into.id);
    expect(q.get(L.db, "SELECT payee_id FROM payee_aliases WHERE key = 'OLD NAME'")!.payee_id).toBe(into.id);
    expect(q.get(L.db, "SELECT payee_id FROM payee_aliases WHERE key = ?", descriptionKey("STARBUCKS STORE 5 SAN JOSE CA"))!.payee_id).toBe(into.id);
    expect(q.get(L.db, "SELECT set_payee FROM rules WHERE pattern = 'SBX'")!.set_payee).toBe("Starbucks");
    expect(after.find((x) => x.id === kept.id)!.user_touched).toBeFalsy();
    const merged = question();
    expect(merged).toMatchObject({ status: "superseded", payeeId: null, otherPayeeId: into.id, payee: "Starbucks Store" });

    // The next import of the old description lands on the target.
    sync(tx("STARBUCKS STORE 5 SAN JOSE CA"));
    const last = L.listTransactions({ accountId: acct }).filter((t) => t.bank_description === "STARBUCKS STORE 5 SAN JOSE CA");
    expect(last).toHaveLength(2);
    expect(last.every((t) => t.payee_id === into.id)).toBe(true);
  });

  it("refuses a stale version (409), the same payee and the starting balance", () => {
    const from = payee("Starbucks Store")!;
    const into = payee("Starbucks")!;
    expect(() => run({ type: "mergePayees", id: from.id, version: from.version + 5, intoId: into.id })).toThrow(ConflictError);
    expect(() => run({ type: "mergePayees", id: from.id, version: from.version, intoId: from.id })).toThrow();
    expect(payee("Starbucks Store")).toBeDefined();
  });

  it("rows waiting for review take the target's default category", () => {
    const into = payee("Starbucks")!;
    const first = L.listTransactions({ accountId: acct }).find((t) => t.payee_id === into.id)!;
    run({ type: "categorize", id: first.id, version: first.version, categoryId: cat("Dining Out") });
    run({ type: "approve", id: first.id, version: L.getTransaction(first.id)!.version });
    const second = L.listTransactions({ accountId: acct }).find((t) => t.bank_description === "STARBUCKS STORE 5 SAN JOSE CA")!;
    run({ type: "mergePayees", id: payee("Starbucks Store")!.id, version: payee("Starbucks Store")!.version, intoId: into.id });
    expect(L.getTransaction(second.id)!.category_id).toBe(cat("Dining Out"));
  });
});

describe("accepting the question", () => {
  it("is one action: Undo restores the payee, rows (a deleted one too), aliases, rules and the open question", () => {
    const sbx = L.listTransactions({ accountId: acct }).find((t) => t.bank_description === "SBX 22 PORTLAND OR")!;
    L.db.prepare("UPDATE transactions SET deleted = 1 WHERE id = ?").run(sbx.id);
    const before = snapshot();
    const p = question();
    const r = run({ type: "acceptProposal", id: p.id, version: p.version });
    expect(r.undoable).toBe(true);
    expect(payee("Starbucks Store")).toBeUndefined();
    expect(question().status).toBe("accepted");
    expect(snapshot()).not.toBe(before);
    run({ type: "undoAction", actionId: r.actionId });
    expect(snapshot()).toBe(before);
    expect(question().status).toBe("open");
  });

  it("is closed when the other payee is merged away, and can't be accepted", () => {
    const p = question();
    const into = payee("Starbucks")!;
    const other = (run({ type: "createAccount", name: "Card", last4: "9999" }).result as any).id;
    L.importBatch({ source: "test:bank", accounts: [{ accountId: other, transactions: [tx("COFFEE PLACE")] }] });
    run({ type: "mergePayees", id: into.id, version: into.version, intoId: payee("Coffee Place")!.id });
    const merged = L.listProposals({ status: "all" }).find((x) => x.id === p.id)!;
    expect(merged).toMatchObject({ status: "superseded", otherPayeeId: null });
    expect(() => run({ type: "acceptProposal", id: p.id, version: merged.version })).toThrow();
  });

  it("goes stale when no live row uses the new payee", () => {
    const p = question();
    for (const t of L.listTransactions({ accountId: acct }).filter((t) => t.payee_id === p.payeeId)) L.db.prepare("UPDATE transactions SET deleted = 1 WHERE id = ?").run(t.id);
    const now = L.listProposals({ status: "all" }).find((x) => x.id === p.id)!;
    expect(now.stale).toBeTruthy();
    expect(() => run({ type: "acceptProposal", id: p.id, version: now.version })).toThrow();
  });

  it("renaming the row's payee supersedes it", () => {
    const p = question();
    const t = L.getTransaction(p.transactionId!)!;
    run({ type: "setPayee", id: t.id, version: t.version, payee: "Something Else" });
    expect(question().status).toBe("superseded");
  });

  it("approving the row supersedes it; categorizing leaves it open", () => {
    const p = question();
    let t = L.getTransaction(p.transactionId!)!;
    run({ type: "categorize", id: t.id, version: t.version, categoryId: cat("Dining Out") });
    expect(question().status).toBe("open");
    t = L.getTransaction(p.transactionId!)!;
    run({ type: "approve", id: t.id, version: t.version });
    expect(question().status).toBe("superseded");
  });
});

describe("keeping them separate", () => {
  it("blocks the pair, and Undo reopens the question", () => {
    const p = question();
    const r = run({ type: "dismissProposals", ids: [p.id] });
    expect(findLookalike(L.db, payee("Starbucks Store")!.id)).toBeNull();
    run({ type: "undoAction", actionId: r.actionId });
    expect(question().status).toBe("open");
    expect(findLookalike(L.db, payee("Starbucks Store")!.id)).toBeNull(); // still an open question: not asked twice
  });
});

describe("history", () => {
  const history = (id: string): HistoryEntry[] => L.transactionDetail(id)!.history;

  it("says who asked, what was merged (with the old name) and what was kept apart", () => {
    const p = question();
    expect(history(p.transactionId!).find((h) => h.kind === "proposed")).toMatchObject({ by: "gmoney", proposal: "payee_merge", otherPayee: "Starbucks" });
    run({ type: "acceptProposal", id: p.id, version: p.version });
    const h = history(p.transactionId!);
    expect(h.find((e) => e.kind === "payee_merged")).toMatchObject({ from: "Starbucks Store", into: "Starbucks", by: "you" });
    expect(h.find((e) => e.kind === "proposal_accepted")).toBeUndefined();
    expect(h.find((e) => e.kind === "proposed")).toMatchObject({ otherPayee: "Starbucks" });
  });

  it("a kept-separate question reads as a dismissal", () => {
    const p = question();
    run({ type: "dismissProposals", ids: [p.id] });
    expect(history(p.transactionId!).find((e) => e.kind === "proposal_dismissed")).toMatchObject({ proposal: "payee_merge" });
  });
});
