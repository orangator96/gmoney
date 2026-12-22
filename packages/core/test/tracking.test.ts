import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, TRACKING_NO_CATEGORY, openDb, q, type Command, type ImportTx, type ProposalResult, type TransactionQuery } from "../src/index.ts";

let L: Ledger;
let checking: string;
let broker: string;

const run = (cmd: Command, actionId?: string) => L.execute(cmd, "user", actionId);
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const rta = () => L.listCategories().find((c) => c.role === "ready_to_assign")!.id;
const account = (name: string, accountType = "checking") => (run({ type: "createAccount", name, accountType }).result as any).id as string;
const tx = (externalId: string, amount: number, description: string, date = "2026-11-05"): ImportTx => ({ externalId, date, amount, description, pending: false });
const load = (accountId: string, ...rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId, transactions: rows }] });
const row = (desc: string) => L.listTransactions({}).find((t) => t.bank_description === desc)!;
const set = (id: string, onBudget: boolean, actionId?: string) => run({ type: "updateAccount", id, version: L.getAccount(id)!.version, onBudget }, actionId);
const listed = (query: TransactionQuery) => L.listTransactions(query).map((t) => t.bank_description).sort();
const rules = (pattern: string, categoryId: string | null, payee?: string) => run({ type: "createRule", pattern, categoryId, payee });

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  checking = account("Checking");
  broker = account("Brokerage");
});

describe("what a connection creates", () => {
  const made = (name: string) => L.getAccount(L.ensureSourceAccount(L.createDataSource("simplefin", name, null), { id: name, name }))!;

  it("makes investments and loans tracking only, by whole words", () => {
    expect(made("Roth IRA")).toMatchObject({ type: "investment", on_budget: 0 });
    expect(made("Retirement Savings Plan")).toMatchObject({ type: "investment", on_budget: 0 });
    expect(made("Northwind 401(k)")).toMatchObject({ type: "investment", on_budget: 0 });
    expect(made("Auto Loan")).toMatchObject({ type: "loan", on_budget: 0 });
    expect(made("Everyday Checking")).toMatchObject({ type: "checking", on_budget: 1 });
    expect(made("Rainy Day Savings")).toMatchObject({ type: "savings", on_budget: 1 });
    expect(made("Admiral Rewards Visa")).toMatchObject({ type: "credit", on_budget: 1 });
  });
});

describe("switching an account to tracking only", () => {
  /** An inflow guess, a category the user picked and a split, all waiting on an account that is still on budget. */
  function seed() {
    set(broker, true);
    load(broker, tx("d", 500, "DIVIDEND"), tx("f", -900, "FUND FEE"), tx("s", -1000, "TWO THINGS"));
    const fee = row("FUND FEE");
    run({ type: "categorize", id: fee.id, version: fee.version, categoryId: cat("Dining Out") });
    const two = row("TWO THINGS");
    run({ type: "split", id: two.id, version: two.version, splits: [{ categoryId: cat("Dining Out"), amount: -400 }, { categoryId: cat("Groceries"), amount: -600 }] });
  }
  const snapshot = () => ({
    review: listed({ show: "review" }),
    uncategorized: listed({ show: "uncategorized" }),
    dining: listed({ categoryIds: [cat("Dining Out")] }),
    approved: listed({ status: "approved" }),
    facets: L.transactionFacets({}, "category"),
    totals: L.summary({}, { groupBy: "category" }),
    counts: L.transactionCounts(),
    unapproved: L.reviewCounts().unapproved,
  });

  it("leaves its rows out of review, categories and totals without writing them, and switching back restores all", () => {
    seed();
    const before = snapshot();
    expect(row("DIVIDEND")).toMatchObject({ category_id: rta(), category_source: "inflow" });
    expect(before.review).toEqual(["DIVIDEND", "FUND FEE", "TWO THINGS"]);
    const stored = q.all(L.db, "SELECT * FROM transactions ORDER BY id");

    set(broker, false);
    expect(q.all(L.db, "SELECT * FROM transactions ORDER BY id")).toEqual(stored);
    expect(snapshot()).toMatchObject({ review: [], uncategorized: [], dining: [], approved: [], facets: [], counts: { review: 0, uncategorized: 0 }, unapproved: 0 });
    expect(L.summary({}).totals).toMatchObject({ inflow: 0, outflow: 0, count: 0 });
    expect(L.listAccounts().find((a) => a.id === broker)!.unapproved).toBe(0);
    expect(L.pageTransactions({}).approvable).toBe(0);
    expect(L.resolveSelection({}).every((r) => r.tracking)).toBe(true);
    expect(row("DIVIDEND")).toMatchObject({ tracking: true, to_review: false, approved: false });

    set(broker, true);
    expect(snapshot()).toEqual(before);
  });

  it("gives a named tracking account's totals under no category, and the same balance", () => {
    seed();
    const balance = () => L.listAccounts().find((a) => a.id === broker)!.balance;
    const was = balance();
    set(broker, false);
    for (const query of [{ accountId: broker }, { accountIds: [broker] }]) {
      const s = L.summary(query, { groupBy: "category" });
      expect(s.totals).toMatchObject({ inflow: 500, outflow: 1900, count: 3 });
      expect(s.groups.map((g) => g.key)).toEqual([null]);
    }
    expect(balance()).toBe(was);
  });

  it("still asks about a possible duplicate or a suggested transfer", () => {
    set(broker, false);
    load(broker, tx("x", 2500, "ONE"), tx("y", 700, "TWO"));
    const [a, b] = [row("ONE"), row("TWO")];
    L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, status, created_at) VALUES ('m', 'duplicate', ?, ?, 1, 'open', '2026-11-05')").run(a.id, b.id);
    expect(listed({ show: "review" })).toEqual(["ONE", "TWO"]);
    L.db.prepare("UPDATE match_suggestions SET status = 'rejected'").run();
    L.db.prepare("UPDATE transactions SET transfer_state = 'suggested' WHERE id = ?").run(a.id);
    expect(listed({ show: "review" })).toEqual(["ONE"]);
  });

  it("still pairs a transfer with a normal account, and neither side counts", () => {
    set(broker, false);
    load(checking, tx("o", -50000, "TRANSFER TO BROKERAGE"));
    load(broker, tx("i", 50000, "TRANSFER FROM CHECKING"));
    // Suggested as today, and the tracking side waits for the answer like the other.
    expect(listed({ show: "review" })).toEqual(["TRANSFER FROM CHECKING", "TRANSFER TO BROKERAGE"]);
    run({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions[0]!.id });
    expect(row("TRANSFER FROM CHECKING").transfer_peer_id).toBe(row("TRANSFER TO BROKERAGE").id);
    expect(L.summary({}).totals).toMatchObject({ inflow: 0, outflow: 0 });
    expect(listed({ categoryIds: ["transfer:" + checking] })).toEqual(["TRANSFER FROM CHECKING"]);
  });
});

describe("bank changes while tracking only", () => {
  it("keeps a stored category when the description changes, on approved and waiting rows", () => {
    rules("CAFE", cat("Groceries"));
    const pending = (externalId: string, description: string, isPending: boolean) => ({ ...tx(externalId, -700, description), pending: isPending });
    load(broker, pending("a", "CORNER CAFE", true), pending("b", "SIDE CAFE", true));
    const a = row("CORNER CAFE");
    run({ type: "approve", id: a.id, version: a.version });
    set(broker, false);
    load(broker, pending("a", "CORNER CAFE 1234 MAIN ST", false), pending("b", "SIDE CAFE 99 OAK AVE", false));
    for (const desc of ["CORNER CAFE 1234 MAIN ST", "SIDE CAFE 99 OAK AVE"]) expect(row(desc)).toMatchObject({ category_id: cat("Groceries"), category_source: "rule" });
  });

  it("lets a split that no longer adds up be removed, so the row can be approved", () => {
    load(broker, { ...tx("a", -1000, "TWO THINGS"), pending: true });
    const t = row("TWO THINGS");
    run({ type: "split", id: t.id, version: t.version, splits: [{ categoryId: cat("Dining Out"), amount: -400 }, { categoryId: cat("Groceries"), amount: -600 }] });
    set(broker, false);
    load(broker, tx("a", -1200, "TWO THINGS"));
    expect(row("TWO THINGS")).toMatchObject({ needs_review: "split_mismatch", to_review: true });
    run({ type: "categorize", id: t.id, version: row("TWO THINGS").version, categoryId: null });
    run({ type: "approve", id: t.id, version: row("TWO THINGS").version });
    expect(row("TWO THINGS")).toMatchObject({ approved: true, needs_review: null, to_review: false, splits: [] });
  });
});

describe("guesses", () => {
  beforeEach(() => void set(broker, false));

  it("learns nothing from a tracking row", () => {
    load(checking, tx("a", -100, "CORNER CAFE", "2026-10-01"));
    const first = row("CORNER CAFE");
    run({ type: "categorize", id: first.id, version: first.version, categoryId: cat("Dining Out") });
    set(broker, true);
    load(broker, tx("b", -200, "CORNER CAFE", "2026-10-02"), tx("c", -300, "CORNER CAFE", "2026-10-03"));
    for (const t of L.listTransactions({ accountId: broker })) run({ type: "categorize", id: t.id, version: t.version, categoryId: cat("Groceries") });
    set(broker, false);
    load(checking, tx("d", -400, "CORNER CAFE", "2026-10-20"));
    expect(L.listTransactions({ accountId: checking })[0]).toMatchObject({ amount: -400, category_id: cat("Dining Out") });
    expect(L.listPayees().find((p) => p.id === first.payee_id)!.defaultCategoryId).toBe(cat("Dining Out"));
  });

  it("guesses no category from a rule, a source's category or history, but still applies the rule's payee", () => {
    load(checking, tx("a", -100, "CORNER CAFE", "2026-10-01"));
    const first = row("CORNER CAFE");
    run({ type: "categorize", id: first.id, version: first.version, categoryId: cat("Dining Out") });
    rules("FUND", cat("Groceries"), "The Fund");
    run({ type: "setImportCategories", key: "bank", label: "My bank", version: 0, mode: "map", maps: [{ sourceCategory: "Fees", categoryId: cat("Groceries") }] } as any);
    load(broker, tx("b", -200, "CORNER CAFE"), tx("c", 300, "FUND DIVIDEND"), { ...tx("d", -50, "SERVICE CHARGE"), category: { key: "bank", text: "Fees" } } as ImportTx);
    for (const t of L.listTransactions({ accountId: broker })) expect(t).toMatchObject({ category_id: null, category_source: null });
    expect(row("FUND DIVIDEND").payee).toBe("The Fund");
  });

  it("guesses the waiting rows when the account goes on budget, as one action", () => {
    load(broker, tx("d", 500, "DIVIDEND"));
    expect(row("DIVIDEND").category_id).toBeNull();
    set(broker, true);
    expect(row("DIVIDEND").category_id).toBe(rta());
    rules("DIVIDEND", cat("Groceries"));
    set(broker, false);
    load(broker, tx("e", -500, "DIVIDEND TAX"));
    expect(row("DIVIDEND TAX").category_id).toBeNull();
    const stored = q.all(L.db, "SELECT on_budget FROM accounts WHERE id = ?", broker);
    set(broker, true, "switch-again");
    expect(row("DIVIDEND TAX").category_id).toBe(cat("Groceries"));
    run({ type: "undoAction", actionId: "switch-again" });
    expect(row("DIVIDEND TAX").category_id).toBeNull();
    expect(q.all(L.db, "SELECT on_budget FROM accounts WHERE id = ?", broker)).toEqual(stored);
  });
});

describe("what a tracking row refuses", () => {
  beforeEach(() => {
    set(broker, false);
    load(broker, tx("a", -100, "FUND FEE"));
  });

  it("refuses a category, a split and a bulk change, and lets one be cleared", () => {
    const t = row("FUND FEE");
    const at = { id: t.id, version: t.version };
    expect(() => run({ type: "categorize", ...at, categoryId: cat("Dining Out") })).toThrow(TRACKING_NO_CATEGORY);
    expect(() => run({ type: "split", ...at, splits: [{ categoryId: cat("Dining Out"), amount: -40 }, { categoryId: cat("Groceries"), amount: -60 }] })).toThrow(TRACKING_NO_CATEGORY);
    expect(() => run({ type: "addTransaction", accountId: broker, date: "2026-11-05", amount: -100, payee: "Fee", categoryId: cat("Dining Out") })).toThrow(TRACKING_NO_CATEGORY);
    const bulk = run({ type: "applyChanges", changes: [{ id: t.id, categoryId: { from: null, to: cat("Dining Out") } }] }).result as any;
    expect(bulk.skipped).toEqual([{ id: t.id, reason: TRACKING_NO_CATEGORY }]);
    run({ type: "categorize", ...at, categoryId: null });
    run({ type: "addTransaction", accountId: broker, date: "2026-11-05", amount: -100, payee: "Fee", categoryId: null });
  });

  it("skips a proposal, and an open one goes stale when the account becomes tracking only", () => {
    const suggest = (id: string) => (run({ type: "proposeSuggestions", origin: { kind: "mcp", name: "c", model: null }, items: [{ kind: "category", transactionId: id, categoryId: cat("Dining Out") }] }).result as ProposalResult[])[0];
    expect(suggest(row("FUND FEE").id)).toMatchObject({ status: "skipped", code: "tracking_account" });
    set(broker, true);
    expect(suggest(row("FUND FEE").id).status).toBe("created");
    set(broker, false);
    expect(L.listProposals({})[0]!.stale).toBe("the account is tracking only now");
    const t = row("FUND FEE");
    run({ type: "approve", id: t.id, version: t.version });
    expect(L.listProposals({ status: "superseded" })).toHaveLength(1);
  });
});
