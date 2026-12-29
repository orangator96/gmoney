import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, proposer, q, type Command, type ImportTx, type ProposalItem, type ProposalOrigin, type ProposalResult } from "../src/index.ts";

let L: Ledger;
let acct: string;

const ORIGIN: ProposalOrigin = { kind: "mcp", name: "Test Client", model: "test-model" };
const run = (cmd: Command, actionId?: string) => L.execute(cmd, "user", actionId);
const suggest = (items: ProposalItem[], origin = ORIGIN) => proposer(L)(origin, items);
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const row = (desc: string) => L.listTransactions({ accountId: acct }).find((t) => t.bank_description === desc)!;
const tx = (externalId: string, amount: number, description: string): ImportTx => ({ externalId, date: "2026-11-05", amount, description, pending: false });
const open = () => L.listProposals({});
const review = () => L.listTransactions({ show: "review" }).map((t) => t.bank_description).sort();
const approve = (desc: string) => run({ type: "approve", id: row(desc).id, version: row(desc).version });
const file = (desc: string, category: string) => run({ type: "categorize", id: row(desc).id, version: row(desc).version, categoryId: cat(category) });
const accept = (actionId?: string) => run({ type: "acceptProposal", id: open()[0]!.id, version: open()[0]!.version }, actionId);
const change = (desc: string, extra: { payee?: string; categoryId?: string }): ProposalItem => ({ kind: "change", transactionId: row(desc).id, reason: "The receipt says so", ...extra });
const aliases = () => q.all(L.db, "SELECT key, payee_id FROM payee_aliases ORDER BY key");
const rows = () => JSON.stringify(q.all(L.db, "SELECT * FROM transactions ORDER BY rowid"));
const code = (r: ProposalResult) => (r.status === "skipped" ? r.code : r.status);

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (run({ type: "createAccount", name: "Checking" }).result as { id: string }).id;
  L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [tx("a", -2000, "CORNER CAFE"), tx("b", -3000, "CITY UTIL 4411"), tx("c", -1500, "BOOK SHOP")] }] });
  file("CITY UTIL 4411", "Groceries");
  approve("CITY UTIL 4411");
});

describe("suggested changes", () => {
  it("writes nothing on the row and puts it in To review until answered", () => {
    const before = rows();
    expect(review()).not.toContain("CITY UTIL 4411");
    expect(code(suggest([change("CITY UTIL 4411", { payee: "City Water", categoryId: cat("Dining Out") })])[0]!)).toBe("created");
    expect(rows()).toBe(before);
    expect(review()).toContain("CITY UTIL 4411");
    expect(row("CITY UTIL 4411")).toMatchObject({ approved: true, change_waiting: true, to_review: true });
    expect(open()[0]).toMatchObject({ kind: "change", name: "City Water", categoryId: cat("Dining Out"), parts: null, stale: null });
    expect(L.reviewCounts()).toMatchObject({ proposals: 1 });
  });

  it("Change renames only its row, teaches no name, and one undo restores it", () => {
    const before = rows();
    const names = JSON.stringify(aliases());
    suggest([change("CITY UTIL 4411", { payee: "City Water" })]);
    accept("act-1");
    expect(row("CITY UTIL 4411")).toMatchObject({ payee: "City Water", approved: true, change_waiting: false, to_review: false });
    expect(JSON.stringify(aliases())).toBe(names);
    expect(open()).toEqual([]);
    run({ type: "undoAction", actionId: "act-1" });
    expect(row("CITY UTIL 4411").payee).not.toBe("City Water");
    expect(JSON.parse(rows())[1].category_id).toBe(JSON.parse(before)[1].category_id);
    expect(open()).toHaveLength(1);
    expect(review()).toContain("CITY UTIL 4411");
  });

  it("Approve answers it, on an approved row and on a waiting one", () => {
    suggest([change("CITY UTIL 4411", { categoryId: cat("Dining Out") }), change("CORNER CAFE", { payee: "Corner Coffee" })]);
    approve("CITY UTIL 4411");
    approve("CORNER CAFE");
    expect(row("CITY UTIL 4411")).toMatchObject({ category_id: cat("Dining Out"), approved: true });
    expect(row("CORNER CAFE")).toMatchObject({ payee: "Corner Coffee", approved: true });
    expect(open()).toEqual([]);
  });

  it("Change on a waiting row approves it too", () => {
    suggest([change("CORNER CAFE", { payee: "Corner Coffee" })]);
    accept();
    expect(row("CORNER CAFE")).toMatchObject({ payee: "Corner Coffee", approved: true });
  });

  it("Keep dismisses, and the same change isn't suggested again", () => {
    suggest([change("CITY UTIL 4411", { payee: "City Water" })]);
    run({ type: "dismissProposals", ids: [open()[0]!.id] });
    expect(review()).not.toContain("CITY UTIL 4411");
    expect(code(suggest([change("CITY UTIL 4411", { payee: "city water" })])[0]!)).toBe("dismissed_before");
    expect(code(suggest([change("CITY UTIL 4411", { payee: "City Water", categoryId: cat("Dining Out") })])[0]!)).toBe("created");
    expect(open()[0]).toMatchObject({ name: null, categoryId: cat("Dining Out") });
  });

  it("is out of date once a value it would replace is different, and only then", () => {
    suggest([change("CITY UTIL 4411", { payee: "City Water" })]);
    file("CITY UTIL 4411", "Dining Out");
    expect(open()).toHaveLength(1);
    const r = row("CITY UTIL 4411");
    run({ type: "setPayee", id: r.id, version: r.version, payee: "Someone Else" });
    expect(open()).toEqual([]);
    expect(review()).not.toContain("CITY UTIL 4411");

    suggest([change("CITY UTIL 4411", { categoryId: cat("Groceries") })]);
    file("CITY UTIL 4411", "Gas");
    expect(open()).toEqual([]);
  });

  it("drops out of To review when its category is hidden", () => {
    suggest([change("CITY UTIL 4411", { categoryId: cat("Dining Out") })]);
    L.db.prepare("UPDATE categories SET hidden = 1 WHERE id = ?").run(cat("Dining Out"));
    expect(review()).not.toContain("CITY UTIL 4411");
    expect(open()[0]!.stale).toBeTruthy();
    expect(L.reviewCounts().proposals).toBe(0);
  });

  it("refuses the whole change when a part of it can't go on", () => {
    suggest([change("CITY UTIL 4411", { payee: "City Water", categoryId: cat("Dining Out") })]);
    const p = open()[0]!;
    L.db.prepare("UPDATE transactions SET category_id = ? WHERE bank_description = 'CITY UTIL 4411'").run(cat("Gas"));
    expect(() => run({ type: "acceptProposal", id: p.id, version: p.version })).toThrow(/out of date/);
    expect(row("CITY UTIL 4411").payee).not.toBe("City Water");
  });

  it("skips what can't or needn't change", () => {
    const start = (run({ type: "createAccount", name: "Savings", startingBalance: 5000 }).result as { id: string }).id;
    const startRow = L.listTransactions({ accountId: start }).find((t) => t.is_starting_balance)!;
    const payee = row("CITY UTIL 4411").payee!;
    const results = suggest([
      { kind: "change", transactionId: "nope", payee: "X" },
      { kind: "change", transactionId: startRow.id, payee: "X" },
      change("CITY UTIL 4411", {}),
      change("CITY UTIL 4411", { payee: payee.toUpperCase(), categoryId: cat("Groceries") }),
      change("CORNER CAFE", { categoryId: cat("Dining Out") }),
      change("CITY UTIL 4411", { categoryId: "no-such" }),
    ]);
    expect(results.map(code)).toEqual(["not_found", "starting_balance", "invalid", "no_difference", "use_suggest_categories", "bad_category"]);
  });

  it("holds one per row: its own is replaced, another assistant's stands, a repeat is nothing new", () => {
    suggest([change("CITY UTIL 4411", { payee: "City Water" })]);
    expect(code(suggest([change("CITY UTIL 4411", { payee: "City Water" })])[0]!)).toBe("already_suggested");
    expect(code(suggest([change("CITY UTIL 4411", { payee: "Water Works" })], { kind: "mcp", name: "Other", model: "x" })[0]!)).toBe("already_proposed");
    expect(code(suggest([change("CITY UTIL 4411", { payee: "Water Works" })])[0]!)).toBe("created");
    expect(open().map((p) => p.name)).toEqual(["Water Works"]);
  });

  it("keeps a known payee's capitals", () => {
    const r = row("BOOK SHOP");
    run({ type: "setPayee", id: r.id, version: r.version, payee: "City Water" });
    suggest([change("CITY UTIL 4411", { payee: "CITY WATER" })]);
    accept();
    expect([row("CITY UTIL 4411").payee, row("BOOK SHOP").payee]).toEqual(["City Water", "City Water"]);
  });

  it("is in the row's history", () => {
    suggest([change("CITY UTIL 4411", { payee: "City Water" })]);
    accept();
    const kinds = L.transactionDetail(row("CITY UTIL 4411").id)!.history.map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["proposed", "proposal_accepted"]));
  });

  it("marks the rows a bulk approval over a whole list has to answer", () => {
    suggest([change("CITY UTIL 4411", { payee: "City Water" })]);
    const picked = L.resolveSelection({ show: "review" });
    expect(picked.find((r) => r.id === row("CITY UTIL 4411").id)).toMatchObject({ approved: true, change_waiting: true });
    expect(L.pageTransactions({ show: "review" }).approvable).toBe(3);
  });
});
