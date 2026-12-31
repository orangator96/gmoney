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
/** What A and Approve send: the approval with the change the row shows. */
const approveWith = (desc: string) => run({ type: "approve", id: row(desc).id, version: row(desc).version, changeId: row(desc).change_id! });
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
  it("writes nothing on the row, which stays out of To review", () => {
    const before = rows();
    expect(review()).not.toContain("CITY UTIL 4411");
    expect(code(suggest([change("CITY UTIL 4411", { payee: "City Water", categoryId: cat("Dining Out") })])[0]!)).toBe("created");
    expect(rows()).toBe(before);
    expect(review()).not.toContain("CITY UTIL 4411");
    expect(row("CITY UTIL 4411")).toMatchObject({ approved: true, change_id: open()[0]!.id, to_review: false });
    expect(open()[0]).toMatchObject({ kind: "change", name: "City Water", categoryId: cat("Dining Out"), parts: null, stale: null });
    expect(L.reviewCounts()).toMatchObject({ proposals: 1 });
  });

  it("Change renames only its row, teaches no name, and one undo restores it", () => {
    const before = rows();
    const names = JSON.stringify(aliases());
    suggest([change("CITY UTIL 4411", { payee: "City Water" })]);
    accept("act-1");
    expect(row("CITY UTIL 4411")).toMatchObject({ payee: "City Water", approved: true, change_id: null, to_review: false });
    expect(JSON.stringify(aliases())).toBe(names);
    expect(open()).toEqual([]);
    run({ type: "undoAction", actionId: "act-1" });
    expect(row("CITY UTIL 4411").payee).not.toBe("City Water");
    expect(JSON.parse(rows())[1].category_id).toBe(JSON.parse(before)[1].category_id);
    expect(open()).toHaveLength(1);
    expect(row("CITY UTIL 4411").change_id).not.toBeNull();
  });

  it("Approve with the change takes it, on an approved row and on a waiting one", () => {
    suggest([change("CITY UTIL 4411", { categoryId: cat("Dining Out") }), change("CORNER CAFE", { payee: "Corner Coffee" })]);
    approveWith("CITY UTIL 4411");
    approveWith("CORNER CAFE");
    expect(row("CITY UTIL 4411")).toMatchObject({ category_id: cat("Dining Out"), approved: true });
    expect(row("CORNER CAFE")).toMatchObject({ payee: "Corner Coffee", approved: true });
    expect(open()).toEqual([]);
  });

  it("leaves it waiting for any other approval", () => {
    suggest([change("CORNER CAFE", { payee: "Corner Coffee" })]);
    approve("CORNER CAFE");
    expect(row("CORNER CAFE")).toMatchObject({ payee: "Corner Cafe", approved: true, change_id: open()[0]!.id });
    // A list of changes someone previewed applies only what it showed.
    suggest([change("BOOK SHOP", { payee: "Book Nook" })]);
    run({ type: "applyChanges", changes: [{ id: row("BOOK SHOP").id, categoryId: { from: null, to: cat("Gas") }, approve: true }] });
    expect(row("BOOK SHOP")).toMatchObject({ payee: "Book Shop", category_id: cat("Gas"), approved: true });
    expect(open()).toHaveLength(2);
  });

  it("refuses an approval carrying a change that was replaced", () => {
    suggest([change("CORNER CAFE", { payee: "Corner Coffee" })]);
    const old = row("CORNER CAFE");
    suggest([change("CORNER CAFE", { payee: "Corner Roasters" })]);
    expect(() => run({ type: "approve", id: old.id, version: old.version, changeId: old.change_id! })).toThrow();
    expect(row("CORNER CAFE")).toMatchObject({ payee: "Corner Cafe", approved: false });
  });

  it("Change on a waiting row leaves it waiting", () => {
    suggest([change("CORNER CAFE", { payee: "Corner Coffee" })]);
    accept();
    expect(row("CORNER CAFE")).toMatchObject({ payee: "Corner Coffee", approved: false });
  });

  it("asks nothing once the row would not change", () => {
    const gone = (name: string, mergeInto?: string) => {
      const c = L.listCategories().find((x) => x.name === name)!;
      run({ type: "deleteCategory", id: c.id, version: c.version, ...(mergeInto ? { mergeInto } : {}) } as Command);
    };
    suggest([change("CITY UTIL 4411", { categoryId: cat("Dining Out") })]);
    gone("Dining Out");
    expect(review()).not.toContain("CITY UTIL 4411");
    suggest([change("CITY UTIL 4411", { categoryId: cat("Gas") })]);
    gone("Gas", cat("Groceries"));
    expect(review()).not.toContain("CITY UTIL 4411");
    suggest([change("CITY UTIL 4411", { payee: "City Water" })]);
    const payee = L.listPayees().find((p) => p.name === row("CITY UTIL 4411").payee)!;
    L.db.prepare("UPDATE payees SET name = 'City Water' WHERE id = ?").run(payee.id);
    expect(review()).not.toContain("CITY UTIL 4411");
    expect(L.reviewCounts().proposals).toBe(0);
  });

  it("skips a category on a transfer, a split, a tracking row and a hidden category", () => {
    const account = (name: string, extra: object = {}) => (run({ type: "createAccount", name, ...extra } as Command).result as { id: string }).id;
    const typed = (accountId: string, amount: number) => {
      const id = (run({ type: "addTransaction", accountId, date: "2026-11-06", amount, payee: "Typed" } as Command).result as { id: string }).id;
      return id;
    };
    const out = typed(acct, -700);
    run({ type: "linkTransfer", id: out, otherId: typed(account("Card"), 700) } as Command);
    const split = typed(acct, -900);
    run({ type: "split", id: split, version: L.getTransaction(split)!.version, splits: [{ categoryId: cat("Gas"), amount: -400 }, { categoryId: cat("Groceries"), amount: -500 }] } as Command);
    const tracked = typed(account("Brokerage", { accountType: "investment" }), -100);
    L.db.prepare("UPDATE categories SET hidden = 1 WHERE id = ?").run(cat("Dining Out"));
    const results = suggest([
      { kind: "change", transactionId: out, categoryId: cat("Gas") },
      { kind: "change", transactionId: split, categoryId: cat("Gas") },
      { kind: "change", transactionId: tracked, categoryId: cat("Gas") },
      change("CITY UTIL 4411", { categoryId: cat("Dining Out") }),
    ]);
    expect(results.map(code)).toEqual(["transfer", "has_splits", "tracking_account", "bad_category"]);
  });

  it("is released when the add of its hand-entered row is undone", () => {
    const made = run({ type: "addTransaction", accountId: acct, date: "2026-11-06", amount: -700, payee: "Typed" } as Command, "act-add").result as { id: string };
    suggest([{ kind: "change", transactionId: made.id, payee: "Typed Twice" }]);
    run({ type: "undoAction", actionId: "act-add" });
    expect(L.getTransaction(made.id)).toBeFalsy();
    expect(open()).toEqual([]);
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

  it("marks a waiting row for a bulk approval, and leaves an approved one out of it", () => {
    suggest([change("CITY UTIL 4411", { payee: "City Water" }), change("CORNER CAFE", { payee: "Corner Coffee" })]);
    const picked = L.resolveSelection({ show: "review" });
    expect(picked.find((r) => r.id === row("CORNER CAFE").id)).toMatchObject({ approved: false, change_id: row("CORNER CAFE").change_id });
    expect(picked.map((r) => r.id)).not.toContain(row("CITY UTIL 4411").id);
    expect(L.pageTransactions({ show: "review" }).approvable).toBe(2);
  });
});

describe("suggested memos and splits", () => {
  const approved = () => row("CITY UTIL 4411");
  const parts = (a = -1000, b = -2000) => [
    { categoryId: cat("Groceries"), amount: a, memo: "water" },
    { categoryId: cat("Dining Out"), amount: b },
  ];
  const memo = (desc: string, text: string) => run({ type: "setMemo", id: row(desc).id, version: row(desc).version, memo: text });

  it("Change sets the memo and the split, approves nothing new, and one undo restores them", () => {
    memo("CITY UTIL 4411", "old note");
    const before = rows();
    expect(code(suggest([{ kind: "change", transactionId: approved().id, memo: "new note", split: parts(), reason: "The bill" }])[0]!)).toBe("created");
    expect(rows()).toBe(before);
    expect(open()[0]).toMatchObject({ kind: "change", memo: { from: "old note", to: "new note" }, parts: [{ categoryPath: expect.stringContaining("Groceries"), amount: -1000, memo: "water" }, { amount: -2000 }], stale: null });
    accept("act-1");
    expect(approved()).toMatchObject({ memo: "new note", approved: true, category_id: null });
    expect(approved().splits.map((s) => s.amount).sort()).toEqual([-1000, -2000]);
    expect(open()).toEqual([]);
    run({ type: "undoAction", actionId: "act-1" });
    expect(approved()).toMatchObject({ memo: "old note", category_id: cat("Groceries") });
    expect(approved().splits).toEqual([]);
    expect(open()).toHaveLength(1);
  });

  it("takes a memo on a waiting row, which stays waiting, but no split", () => {
    expect(suggest([{ kind: "change", transactionId: row("CORNER CAFE").id, memo: "coffee" }]).map(code)).toEqual(["created"]);
    accept();
    expect(row("CORNER CAFE")).toMatchObject({ memo: "coffee", approved: false });
    const two = [{ categoryId: cat("Groceries"), amount: -1000 }, { categoryId: cat("Gas"), amount: -500 }];
    expect(suggest([{ kind: "change", transactionId: row("BOOK SHOP").id, split: two }]).map(code)).toEqual(["use_suggest_categories"]);
  });

  it("refuses a split that doesn't add up, sits beside a category or changes nothing", () => {
    const id = approved().id;
    const item = (extra: object) => ({ kind: "change" as const, transactionId: id, ...extra });
    expect(suggest([item({ split: parts(-1000, -1000) }), item({ split: parts(), categoryId: cat("Gas") }), item({ memo: "" })]).map(code)).toEqual(["bad_parts", "invalid", "no_difference"]);
  });

  it("is live only while the row holds what it replaces", () => {
    suggest([{ kind: "change", transactionId: approved().id, memo: "new note" }]);
    memo("CITY UTIL 4411", "my own");
    expect(open()[0]!.stale).not.toBeNull();
    expect(approved().change_id).toBeNull();

    suggest([{ kind: "change", transactionId: approved().id, split: parts() }]);
    const split = () => open().find((p) => p.parts)!;
    expect(split().stale).toBeNull();
    file("CITY UTIL 4411", "Gas");
    expect(approved().change_id).toBeNull();
  });

  it("goes out of date once the row is split", () => {
    suggest([{ kind: "change", transactionId: approved().id, split: parts() }]);
    run({ type: "split", id: approved().id, version: approved().version, splits: parts(-500, -2500) });
    expect(approved().change_id).toBeNull();
  });

  it("isn't suggested again once kept", () => {
    const item = { kind: "change" as const, transactionId: approved().id, memo: "new note", split: parts() };
    suggest([item]);
    run({ type: "dismissProposals", ids: [open()[0]!.id] });
    expect(suggest([item, { ...item, split: undefined, reason: "again" }]).map(code)).toEqual(["dismissed_before", "dismissed_before"]);
  });

  it("follows a category merged away, and blocks deleting one it names", () => {
    suggest([{ kind: "change", transactionId: approved().id, split: parts() }]);
    expect(L.categorySetRefusal({ changes: [{ action: "delete", category: cat("Dining Out") }] })).toMatchObject({ problems: [expect.objectContaining({ message: expect.stringContaining("waiting suggestion") })] });
    const dining = L.listCategories().find((c) => c.name === "Dining Out")!;
    run({ type: "deleteCategory", id: dining.id, version: dining.version, mergeInto: cat("Gas") } as Command);
    expect(approved().change_id).toBeNull();
    expect(open()[0]!.stale).not.toBeNull();
  });
});

describe("an approved row with a suggested change", () => {
  it("is not in To review or its count, and still has the question", () => {
    const count = L.reviewCounts().toReview;
    suggest([change("CITY UTIL 4411", { payee: "City Water" })]);
    expect(review()).not.toContain("CITY UTIL 4411");
    expect(L.reviewCounts().toReview).toBe(count);
    expect(row("CITY UTIL 4411")).toMatchObject({ change_id: open()[0]!.id, to_review: false });
    expect(L.pageTransactions({}).approvable).toBe(2);
    expect(L.reviewQueue().proposals.map((p) => p.kind)).toEqual(["change"]);
  });
});
