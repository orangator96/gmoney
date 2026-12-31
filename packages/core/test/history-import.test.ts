import { beforeEach, describe, expect, it } from "vitest";
import { importRetailOrders, Ledger, openDb, q, type HistoryAccount, type HistoryInput, type HistoryRow, type ImportTx, type RetailOrder } from "../src/index.ts";
import { PayeeLookup } from "../src/payee-split.ts";

let L: Ledger;
let chk: string;

const account = (name: string, type = "checking", extra: Record<string, unknown> = {}) => (L.execute({ type: "createAccount", name, accountType: type, ...extra } as never).result as { id: string }).id;
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const groceries = () => ({ text: "Everyday: Groceries", id: cat("Groceries") });
const dining = () => ({ text: "Everyday: Dining", id: cat("Dining Out") });

const row = (date: string, amount: number, payee: string, extra: Partial<HistoryRow> = {}): HistoryRow => ({
  date,
  amount,
  payee,
  memo: null,
  cleared: "cleared",
  raw: { account: "Everyday Checking", lines: [] },
  ...extra,
});
const one = (accountId: string | null, rows: HistoryRow[], startingBalance?: HistoryAccount["startingBalance"]): HistoryAccount => ({ accountId, rows, ...(startingBalance ? { startingBalance } : {}) });
const input = (accounts: HistoryAccount[], leftovers: HistoryInput["leftovers"] = "leave"): HistoryInput => ({ origin: "ynab", leftovers, accounts });
const bring = (accounts: HistoryAccount[], leftovers?: HistoryInput["leftovers"]) => L.importHistory(input(accounts, leftovers));

let n = 0;
const bankRow = (date: string, amount: number, description: string, extra: Partial<ImportTx> = {}): ImportTx => ({ externalId: `b${n++}`, date, amount, description, pending: false, ...extra });
const sync = (accountId: string, rows: ImportTx[], extra: { balance?: number; balanceDate?: string; start?: string } = {}) =>
  L.importBatch({
    source: "test:bank",
    accounts: [{ accountId, transactions: rows, ...(extra.balance != null ? { balance: extra.balance, balanceDate: extra.balanceDate, window: { start: extra.start!, end: extra.balanceDate! } } : {}) }],
  });

const rows = (accountId: string) => L.listTransactions({ accountId, limit: 100000 }).filter((t) => !t.is_starting_balance);
const byPayee = (accountId: string, payee: string) => rows(accountId).find((t) => t.payee === payee)!;
const opening = (accountId: string) => L.listTransactions({ accountId, limit: 100000 }).find((t) => t.is_starting_balance)!;
const total = (accountId: string) => q.get(L.db, "SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE account_id = ? AND deleted = 0", accountId)!.s as number;
const records = (id: string) => q.all(L.db, "SELECT * FROM imported_records WHERE transaction_id = ?", id);
const suggestions = () => q.all(L.db, "SELECT * FROM match_suggestions WHERE status = 'open'");
const recompute = (accountId: string) => {
  // Anything that recomputes a starting balance: unmatching, merging or undoing. An empty import batch undone does it.
  const before = opening(accountId)?.amount;
  L.importHistory(input([one(accountId, [])]));
  return { before, after: opening(accountId)?.amount };
};

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  chk = account("Everyday Checking");
  n = 0;
});

describe("history into an account gmoney doesn't know", () => {
  const file = () => [row("2026-08-14", -640, "Corner Bakery", { category: dining() }), row("2026-08-15", -4200, "Big Box", { memo: "snacks" })];
  const start = { date: "2026-08-01", amount: 100_00 };

  it("adds everything approved with the user's choices and ends at the source's total", () => {
    const r = bring([one(chk, file(), start)]);
    expect(r.accounts[0]).toMatchObject({ older: 2, matched: 0, known: 0, changed: 0, leftovers: [] });
    expect(r.added).toBe(2);
    expect(byPayee(chk, "Corner Bakery")).toMatchObject({ approved: true, category_source: "user", category_id: cat("Dining Out"), bank_description: null, manual: false, user_touched: false });
    expect(byPayee(chk, "Big Box")).toMatchObject({ approved: true, category_id: null, memo: "snacks" });
    expect(total(chk)).toBe(100_00 - 640 - 4200);
    expect(opening(chk)).toMatchObject({ date: "2026-08-13", approved: true, cleared: "reconciled", amount: 100_00 });
    expect(L.getAccount(chk)!.starting_balance_from).toBe("2026-08-14");
  });

  it("adds nothing for the same file again, and only the new rows of a newer one", () => {
    bring([one(chk, file(), start)]);
    const again = bring([one(chk, file(), start)]);
    expect(again.accounts[0]).toMatchObject({ known: 2, older: 0 });
    expect(again.added).toBe(0);
    const newer = bring([one(chk, [...file(), row("2026-08-20", -100, "Kiosk")], start)]);
    expect(newer.added).toBe(1);
    expect(total(chk)).toBe(100_00 - 640 - 4200 - 100);
    const early = bring([one(chk, [row("2026-08-02", -50, "Early"), ...file()], start)]);
    expect(early.added).toBe(1);
    expect(total(chk)).toBe(100_00 - 640 - 4200 - 100 - 50);
  });

  it("opens with the source's balance even when a bank row arrives from before it, and a later export adds to it", () => {
    bring([one(chk, [row("2026-11-20", 1, "Opener")], { date: "2026-11-20", amount: 1000_00 })]);
    sync(chk, [bankRow("2026-11-12", -100_00, "GADGET HUT")]);
    expect(total(chk)).toBe(1000_00 + 1);
    bring([one(chk, [row("2026-09-15", -100_00, "Old"), row("2026-11-20", 1, "Opener")], { date: "2026-09-15", amount: 1000_00 })]);
    expect(total(chk)).toBe(1000_00 + 1 - 100_00);
    const r = recompute(chk);
    expect(r.after).toBe(r.before);
    expect(total(chk)).toBe(1000_00 + 1 - 100_00);
  });

  it("moves the total only by a hand-typed row from before the first one", () => {
    bring([one(chk, [row("2026-11-20", -500, "Cafe")], { date: "2026-11-20", amount: 1000_00 })]);
    const base = total(chk);
    const added = L.execute({ type: "addTransaction", accountId: chk, date: "2026-11-01", amount: -300, payee: "Stall" });
    const t = added.result as { id: string; version: number };
    expect(total(chk)).toBe(base - 300);
    expect(recompute(chk)).toEqual({ before: 1000_00, after: 1000_00 });
    const edited = L.execute({ type: "editManualTransaction", id: t.id, version: t.version, amount: -700 }).result as { version: number };
    expect(total(chk)).toBe(base - 700);
    const del = L.execute({ type: "deleteManualTransaction", id: t.id, version: edited.version });
    expect(total(chk)).toBe(base);
    L.execute({ type: "undoAction", actionId: del.actionId });
    expect(total(chk)).toBe(base - 700);
    expect(recompute(chk)).toEqual({ before: 1000_00, after: 1000_00 });
  });

  it("moves the total by what the bank says an added row's amount now is", () => {
    bring([one(chk, [row("2026-11-20", -500, "Cafe Verde")], { date: "2026-11-20", amount: 1000_00 })]);
    sync(chk, [bankRow("2026-11-20", -500, "CAFE VERDE", { externalId: "x" })]);
    const before = total(chk);
    sync(chk, [bankRow("2026-11-20", -550, "CAFE VERDE", { externalId: "x" })]);
    expect(total(chk)).toBe(before - 50);
    expect(recompute(chk)).toEqual({ before: 1000_00, after: 1000_00 });
  });

  it("moves it too for an added row dated before the opening balance's day", () => {
    const opener = row("2026-11-20", -1, "Opener");
    bring([one(chk, [opener], { date: "2026-11-20", amount: 1000_00 })]);
    bring([one(chk, [row("2026-09-15", -500, "Cafe Verde"), opener], { date: "2026-09-15", amount: 1000_00 })]);
    sync(chk, [bankRow("2026-09-15", -500, "CAFE VERDE", { externalId: "y" })]);
    const before = total(chk);
    sync(chk, [bankRow("2026-09-15", -550, "CAFE VERDE", { externalId: "y" })]);
    expect(total(chk)).toBe(before - 50);
  });
});

describe("history beside a bank's rows", () => {
  const bank = () => {
    sync(chk, [bankRow("2026-10-10", -640, "SQ *CORNER BAKERY"), bankRow("2026-10-15", -4200, "BIGBOX 0042")], { balance: 50_00, balanceDate: "2026-10-20", start: "2026-10-01" });
  };

  it("keeps the total and every date, amount and description", () => {
    bank();
    const before = total(chk);
    const facts = () => rows(chk).map((t) => [t.date, t.amount, t.bank_description, t.cleared]).sort();
    const was = facts();
    const r = bring([one(chk, [row("2026-09-01", -100, "Old"), row("2026-10-10", -640, "Corner Bakery", { category: dining() }), row("2026-10-15", -4200, "Big Box", { category: groceries() })])]);
    expect(r.accounts[0]).toMatchObject({ older: 1, matched: 2 });
    expect(total(chk)).toBe(before);
    expect(facts().filter((f) => f[2] !== null)).toEqual(was);
    const bakery = byPayee(chk, "Corner Bakery");
    expect(bakery).toMatchObject({ category_id: cat("Dining Out"), category_source: "user", approved: true });
    expect(records(bakery.id).map((x) => x.source)).toContain(`history:ynab:${chk}`);
    expect(bakery.records.length).toBe(2);
  });

  it("leaves what the user set", () => {
    bank();
    const [bakery, big] = [rows(chk).find((t) => t.amount === -640)!, rows(chk).find((t) => t.amount === -4200)!];
    L.execute({ type: "setPayee", id: bakery.id, version: bakery.version, payee: "My Baker" });
    const b = L.getTransaction(big.id)!;
    L.execute({ type: "categorize", id: big.id, version: b.version, categoryId: cat("Dining Out") });
    L.execute({ type: "setMemo", id: big.id, version: L.getTransaction(big.id)!.version, memo: "mine" });
    bring([one(chk, [row("2026-10-10", -640, "Corner Bakery", { category: dining() }), row("2026-10-15", -4200, "Big Box", { category: groceries(), memo: "theirs" })])]);
    expect(L.getTransaction(bakery.id)!.payee).toBe("My Baker");
    expect(L.getTransaction(big.id)).toMatchObject({ category_id: cat("Dining Out"), memo: "mine" });
  });

  it("doesn't approve a matched row on a guess alone", () => {
    L.execute({ type: "createRule", pattern: "BIGBOX", categoryId: cat("Groceries") });
    bank();
    bring([one(chk, [row("2026-10-15", -4200, "Big Box")])]);
    expect(byPayee(chk, "Big Box")).toMatchObject({ category_source: "rule", approved: false });
  });

  it("leaves a leftover out, or adds it to review with the question, and merging never changes the bank's fields", () => {
    bank();
    const before = total(chk);
    const file = [row("2026-10-12", -100, "Hand Entry"), row("2026-10-15", -999, "Phantom")];
    const left = bring([one(chk, file)]);
    expect(left.accounts[0].leftovers).toHaveLength(2);
    expect(left.added).toBe(0);
    expect(total(chk)).toBe(before);
    const added = bring([one(chk, [...file, row("2026-10-11", -640, "Again")])], "review");
    expect(added.accounts[0].leftovers).toHaveLength(2);
    expect(added.accounts[0].matched).toBe(1);
    expect(byPayee(chk, "Hand Entry")).toMatchObject({ approved: false, to_review: true });
  });

  it("asks about a leftover near a bank row, and accepting keeps the bank's facts", () => {
    sync(chk, [bankRow("2026-10-10", -640, "AAA"), bankRow("2026-10-10", -640, "BBB")], { balance: 50_00, balanceDate: "2026-10-20", start: "2026-10-01" });
    const before = total(chk);
    bring([one(chk, [row("2026-10-11", -640, "Stall")])], "review");
    const [s] = suggestions();
    expect(s).toMatchObject({ kind: "duplicate" });
    const kept = L.getTransaction(s.other_transaction_id as string)!;
    L.execute({ type: "acceptSuggestion", suggestionId: s.id as string });
    expect(L.getTransaction(kept.id)).toMatchObject({ date: kept.date, amount: kept.amount, bank_description: kept.bank_description, cleared: kept.cleared });
    expect(total(chk)).toBe(before);
  });

  it("flags splits that no longer add up when a changed row is merged into the earlier one", () => {
    const split = row("2026-08-15", -4200, "Big Box", { splits: [{ amount: -3000, memo: null, category: groceries() }, { amount: -1200, memo: null, category: dining() }] });
    bring([one(chk, [split])]);
    bring([one(chk, [row("2026-08-15", -4300, "Big Box")])]);
    const [s] = suggestions();
    L.execute({ type: "acceptSuggestion", suggestionId: s.id as string });
    expect(L.getTransaction(s.other_transaction_id as string)).toMatchObject({ amount: -4300, needs_review: "split_mismatch", approved: false });
  });

  it("opens with the source's balance when the bank gave none, and merging a leftover keeps it", () => {
    sync(chk, [bankRow("2026-11-25", -100_00, "AAA"), bankRow("2026-11-25", -100_00, "BBB")]);
    bring([one(chk, [row("2026-11-20", 1, "Opener"), row("2026-11-26", -100_00, "Stall")], { date: "2026-11-20", amount: 1000_00 })], "review");
    expect(total(chk)).toBe(1000_00 + 1 - 300_00);
    const [s] = suggestions();
    L.execute({ type: "acceptSuggestion", suggestionId: s.id as string });
    expect(total(chk)).toBe(1000_00 + 1 - 200_00);
    expect(opening(chk).amount).toBe(1000_00);
  });

  it("matches a payee renamed in the source to its earlier row", () => {
    bring([one(chk, [row("2026-08-14", -640, "Corner Bakery")])]);
    const r = bring([one(chk, [row("2026-08-14", -640, "Bakery on Main")])]);
    expect(r.accounts[0]).toMatchObject({ matched: 1, older: 0 });
    expect(rows(chk)).toHaveLength(1);
    expect(rows(chk)[0].payee).toBe("Bakery on Main");
  });

  it("pairs two equal amounts on one day with two, and none with one when the names aren't alike", () => {
    sync(chk, [bankRow("2026-10-10", -500, "AAA"), bankRow("2026-10-10", -500, "BBB")]);
    const both = bring([one(chk, [row("2026-10-10", -500, "Stall"), row("2026-10-10", -500, "Kiosk")])]);
    expect(both.accounts[0]).toMatchObject({ matched: 2, leftovers: [] });
    L = new Ledger(openDb(":memory:"));
    chk = account("Other");
    sync(chk, [bankRow("2026-10-10", -500, "AAA"), bankRow("2026-10-10", -500, "BBB")]);
    const two = bring([one(chk, [row("2026-10-10", -500, "Stall")])]);
    expect(two.accounts[0]).toMatchObject({ matched: 0 });
    expect(two.accounts[0].leftovers).toHaveLength(1);
  });

  it("matches a row dated before the bank's first one to the bank's copy after it", () => {
    sync(chk, [bankRow("2026-10-11", -500, "AAA")]);
    const r = bring([one(chk, [row("2026-10-08", -500, "Stall")])]);
    expect(r.accounts[0]).toMatchObject({ matched: 1, older: 0 });
  });

  it("takes rows before a starting balance's coverage as older, not leftovers, and after it as leftovers", () => {
    sync(chk, [bankRow("2026-10-10", -500, "AAA")], { balance: 50_00, balanceDate: "2026-10-20", start: "2026-10-01" });
    const before = total(chk);
    const r = bring([one(chk, [row("2026-09-30", -100, "Before"), row("2026-10-05", -100, "Inside")])]);
    expect(r.accounts[0]).toMatchObject({ older: 1 });
    expect(r.accounts[0].leftovers).toHaveLength(1);
    expect(total(chk)).toBe(before);
  });

  it("isn't held back by one early hand-entered row", () => {
    L.execute({ type: "addTransaction", accountId: chk, date: "2026-01-01", amount: -1, payee: "Old note" });
    const r = bring([one(chk, [row("2026-05-05", -500, "Stall")])]);
    expect(r.accounts[0]).toMatchObject({ older: 1 });
  });

  it("opens with the source's balance plus every row since, when gmoney's own rows are older than the source's first", () => {
    sync(chk, [bankRow("2026-10-01", -700, "AAA"), bankRow("2026-11-25", -200, "BBB")]);
    L.execute({ type: "addTransaction", accountId: chk, date: "2026-10-02", amount: -50, payee: "Hand" });
    bring([one(chk, [row("2026-11-20", -300, "Cafe")], { date: "2026-11-20", amount: 1000_00 })]);
    // The source's row is a leftover here: the total is its opening balance plus the bank's rows since, and the hand-typed one.
    expect(total(chk)).toBe(1000_00 - 200 - 50);
  });

  it("adds a changed row once, with a question, when the bank has neither", () => {
    bring([one(chk, [row("2026-08-14", -640, "Corner Bakery")])]);
    const r = bring([one(chk, [row("2026-08-14", -700, "Corner Bakery")])]);
    expect(r.accounts[0]).toMatchObject({ changed: 1 });
    expect(rows(chk)).toHaveLength(2);
    expect(suggestions()).toHaveLength(1);
  });

  it("counts a changed amount on a bank row as a leftover and leaves the bank's fields", () => {
    bank();
    bring([one(chk, [row("2026-10-15", -4200, "Big Box")])]);
    const before = total(chk);
    const r = bring([one(chk, [row("2026-10-15", -4300, "Big Box")])]);
    expect(r.accounts[0]).toMatchObject({ changed: 0, matched: 0 });
    expect(r.accounts[0].leftovers).toHaveLength(1);
    expect(total(chk)).toBe(before);
  });

  it("keeps the payee, category and approval when the bank's copy of an added row arrives", () => {
    bring([one(chk, [row("2026-08-14", -640, "Corner Bakery", { category: dining() })])]);
    // A rule that would rename it: the user's choice in the other app stands.
    L.execute({ type: "createRule", pattern: "BAKERY", payee: "Renamed by rule" });
    sync(chk, [bankRow("2026-08-15", -640, "SQ *CORNER BAKERY")]);
    expect(rows(chk)).toHaveLength(1);
    expect(rows(chk)[0]).toMatchObject({ payee: "Corner Bakery", category_id: cat("Dining Out"), approved: true, bank_description: "SQ *CORNER BAKERY" });
  });

  it("lets a matched hand-entered row be edited until the bank's copy arrives, then matches and clears it", () => {
    L.execute({ type: "addTransaction", accountId: chk, date: "2026-12-05", amount: -900, payee: "Stall" });
    bring([one(chk, [row("2026-12-05", -900, "Stall")])]);
    let t = rows(chk)[0];
    expect(t).toMatchObject({ hand_entered: true, manual: true });
    L.execute({ type: "editManualTransaction", id: t.id, version: t.version, date: "2026-12-06" });
    sync(chk, [bankRow("2026-12-06", -900, "STALL 22")]);
    t = rows(chk)[0];
    expect(rows(chk)).toHaveLength(1);
    expect(t).toMatchObject({ hand_entered: false, cleared: "cleared" });
    expect(() => L.execute({ type: "editManualTransaction", id: t.id, version: t.version, date: "2026-12-07" })).toThrow(/bank/);
  });

  it("refuses to split off the other app's record, or the bank's last one", () => {
    bank();
    bring([one(chk, [row("2026-10-10", -640, "Corner Bakery")])]);
    const recs = records(byPayee(chk, "Corner Bakery").id);
    const history = recs.find((r) => String(r.source).startsWith("history:"))!;
    const banks = recs.find((r) => r.source === "test:bank")!;
    expect(() => L.execute({ type: "unmatch", recordId: history.id as string })).toThrow(/history/);
    expect(() => L.execute({ type: "unmatch", recordId: banks.id as string })).toThrow(/only one/);
  });

  it("guesses categories for a row with history but never renames it", () => {
    bank();
    bring([one(chk, [row("2026-10-15", -4200, "Big Box")])]);
    L.execute({ type: "createRule", pattern: "BIGBOX", categoryId: cat("Groceries"), payee: "Renamed by rule" });
    expect(byPayee(chk, "Big Box")).toMatchObject({ category_id: cat("Groceries"), approved: false });
  });

  it("doesn't match a pending row", () => {
    sync(chk, [bankRow("2026-10-10", -500, "AAA", { pending: true })]);
    const r = bring([one(chk, [row("2026-10-10", -500, "Stall")])]);
    expect(r.accounts[0]).toMatchObject({ matched: 0 });
  });

  it("learns a payee name from two matched rows, and marks nothing edited", () => {
    sync(chk, [bankRow("2026-10-01", -500, "XYZ STORE #1"), bankRow("2026-10-08", -600, "XYZ STORE #2")]);
    bring([one(chk, [row("2026-10-01", -500, "Big Box"), row("2026-10-08", -600, "Big Box")])]);
    expect(new PayeeLookup(L).find({ accountId: chk, description: "XYZ STORE #3", date: "2026-10-15", amount: -700 })?.name).toBe("Big Box");
    expect(rows(chk).every((t) => !t.user_touched)).toBe(true);
  });

  it("writes history lines for what was imported and matched", () => {
    bank();
    bring([one(chk, [row("2026-09-01", -100, "Old"), row("2026-10-10", -640, "Corner Bakery", { category: dining() })])]);
    const lines = (p: string) => L.transactionDetail(byPayee(chk, p).id)!.history;
    expect(lines("Old").map((h) => h.kind)).toContain("history_added");
    expect(lines("Corner Bakery").find((h) => h.kind === "history_matched")).toMatchObject({ sourceLabel: "YNAB", fields: ["category", "approved"] });
  });

  it("remembers which account each name went to", () => {
    bring([one(chk, [row("2026-10-01", -1, "A")])]);
    expect(L.historyAccounts("ynab")).toEqual([{ accountId: chk, name: "Everyday Checking" }]);
  });

  it("refuses bad input before writing anything", () => {
    const before = () => q.get(L.db, "SELECT COUNT(*) AS n FROM import_batches")!.n;
    const bad = [
      [one("nope", [row("2026-10-01", -1, "A")])],
      [one(chk, [row("2026-10-01", -1.5, "A")])],
      [one(chk, [row("2026-02-30", -1, "A")])],
      [one(chk, [row("2026-10-01", -100, "A", { splits: [{ amount: -10, memo: null }, { amount: -10, memo: null }] })])],
      [one(chk, [row("2026-10-01", -1, "A", { category: { text: "x", id: "nope" } })])],
      [one(chk, [row("2026-10-01", -1, "A", { transferTo: 3 })])],
      [one(chk, []), one(chk, [])],
      [one(null, [row("2026-10-01", -1, "A")])],
    ];
    for (const accounts of bad) expect(() => bring(accounts)).toThrow();
    expect(before()).toBe(0);
  });

  it("plans without writing, including for accounts not made yet", () => {
    bank();
    const seq = L.latestSeq();
    const plan = L.planHistory(input([one(chk, [row("2026-09-01", -1, "Old")]), one(null, [row("2026-10-01", -2, "New")])]));
    expect(plan.accounts.map((a) => a.older)).toEqual([1, 1]);
    expect(L.latestSeq()).toBe(seq);
  });
});

describe("transfers", () => {
  let card: string;
  beforeEach(() => {
    card = account("Card", "credit");
  });
  const side = (date: string, amount: number, to: number, extra: Partial<HistoryRow> = {}) => row(date, amount, "Transfer : Other", { transferTo: to, ...extra });

  it("links two older sides, with no category", () => {
    const r = bring([one(chk, [side("2026-08-01", -5000, 1)]), one(card, [side("2026-08-01", 5000, 0)])]);
    expect(r.unpairedTransfers).toBe(0);
    const [a, b] = [rows(chk)[0], rows(card)[0]];
    expect(a.transfer_peer_id).toBe(b.id);
    expect(a.category_id).toBeNull();
    expect(L.summary({}).totals.outflow).toBe(0);
  });

  it("links a side gmoney already had to one that is older", () => {
    sync(chk, [bankRow("2026-10-05", -5000, "CARD PAYMENT")]);
    bring([one(chk, [side("2026-10-05", -5000, 1)]), one(card, [side("2026-10-05", 5000, 0)])]);
    expect(rows(chk)[0].transfer_peer_id).toBe(rows(card)[0].id);
  });

  it("leaves an unfound side ready to pair when the other arrives", () => {
    const r = bring([one(chk, [side("2026-10-05", -5000, 1)]), one(card, [])]);
    expect(r.unpairedTransfers).toBe(1);
    expect(rows(chk)[0]).toMatchObject({ transfer_state: "none", transfer_like: true });
    sync(card, [bankRow("2026-10-06", 5000, "PAYMENT RECEIVED THANK YOU")]);
    expect(suggestions().some((s) => s.kind === "transfer")).toBe(true);
  });

  it("takes a split with a transfer part apart into rows that add up", () => {
    const paycheck = row("2026-08-01", 1000_00, "Employer", {
      splits: [
        { amount: -200_00, memo: "save", transferTo: 1 },
        { amount: 900_00, memo: null, category: { text: "Income", id: cat("Ready to Assign") } },
        { amount: 300_00, memo: null, category: groceries() },
      ],
    });
    const sav = account("Savings", "savings");
    const file = () => [one(chk, [paycheck]), one(sav, [side("2026-08-01", 200_00, 0)])];
    const r = bring(file());
    expect(rows(chk).map((t) => t.amount).sort((a, b) => a - b)).toEqual([-200_00, 1200_00]);
    expect(rows(chk).find((t) => t.amount < 0)!.transfer_peer_id).toBe(rows(sav)[0].id);
    expect(rows(chk).find((t) => t.amount > 0)!.splits).toHaveLength(2);
    expect(r.accounts[0].older).toBe(1);
    expect(r.added).toBe(3);
    const again = bring(file());
    expect(again.added).toBe(0);
    expect(again.accounts[0].known).toBe(1);
  });

  it("keeps a categorized payment to a tracking account apart", () => {
    const loan = account("Mortgage", "loan");
    bring([one(chk, [side("2026-08-01", -1500_00, 1, { category: { text: "Bills: Mortgage", id: cat("Groceries") } })]), one(loan, [side("2026-08-01", 1500_00, 0)])]);
    expect(rows(chk)[0]).toMatchObject({ category_id: cat("Groceries"), transfer_peer_id: null, transfer_state: "declined" });
    expect(rows(loan)[0]).toMatchObject({ transfer_state: "declined", transfer_peer_id: null, category_id: null });
  });
});

describe("undo", () => {
  const undo = (batchId: string) => L.execute({ type: "undoBatch", batchId }).result as { reverted: number; kept: number };
  const state = () => ({
    txs: q.all(L.db, "SELECT id, date, amount, payee_id, category_id, category_source, memo, approved, transfer_peer_id, transfer_state, transfer_like, deleted FROM transactions WHERE deleted = 0 ORDER BY id"),
    splits: q.all(L.db, "SELECT * FROM splits ORDER BY id"),
    records: q.all(L.db, "SELECT id, transaction_id, source FROM imported_records ORDER BY id"),
    aliases: q.all(L.db, "SELECT * FROM payee_aliases ORDER BY key"),
    accounts: q.all(L.db, "SELECT id, starting_balance_from FROM accounts ORDER BY id"),
  });
  const file = () => [
    one(chk, [
      row("2026-09-01", -100, "Old", { category: dining() }),
      row("2026-10-01", -500, "Big Box"),
      row("2026-10-08", -600, "Big Box"),
      row("2026-10-10", -640, "Corner Bakery", { splits: [{ amount: -600, memo: null, category: groceries() }, { amount: -40, memo: null, category: dining() }] }),
    ], { date: "2026-09-01", amount: 1000_00 }),
  ];
  const bank = () => sync(chk, [bankRow("2026-10-01", -500, "XYZ STORE #1"), bankRow("2026-10-08", -600, "XYZ STORE #2"), bankRow("2026-10-10", -640, "SQ BAKERY")], { balance: 50_00, balanceDate: "2026-10-20", start: "2026-10-01" });

  it("puts everything back, and a second import gives the same result", () => {
    bank();
    const before = state();
    const sum = total(chk);
    const first = bring(file());
    expect(total(chk)).toBe(sum);
    const after = () => rows(chk).map((t) => [t.date, t.amount, t.payee, t.category_id, t.approved, t.splits.length]).sort();
    const imported = after();
    undo(first.batchId);
    expect(state()).toEqual(before);
    expect(total(chk)).toBe(sum);
    const second = bring(file());
    expect(second.accounts).toEqual(first.accounts);
    expect(after()).toEqual(imported);
  });

  it("keeps a row edited after the import, with what the import gave it", () => {
    bank();
    const sum = total(chk);
    const r = bring(file());
    const old = byPayee(chk, "Old");
    L.execute({ type: "setMemo", id: old.id, version: old.version, memo: "kept" });
    const matched = rows(chk).find((t) => t.amount === -500)!;
    L.execute({ type: "setMemo", id: matched.id, version: matched.version, memo: "too" });
    const out = undo(r.batchId);
    expect(out.kept).toBe(2);
    expect(byPayee(chk, "Old")).toMatchObject({ memo: "kept", category_id: cat("Dining Out"), approved: true });
    expect(records(old.id)).toHaveLength(1);
    expect(L.getTransaction(matched.id)).toMatchObject({ payee: "Big Box", memo: "too" });
    expect(rows(chk).find((t) => t.amount === -600)!.payee).not.toBe("Big Box");
    expect(total(chk)).toBe(sum);
  });

  it("keeps a row the bank has since confirmed, and the bank's total", () => {
    const r = bring([one(chk, [row("2026-10-01", -500, "Stall")])]);
    sync(chk, [bankRow("2026-10-01", -500, "STALL 9")], { balance: 80_00, balanceDate: "2026-10-05", start: "2026-09-01" });
    const out = undo(r.batchId);
    expect(out.kept).toBe(1);
    expect(rows(chk)).toHaveLength(1);
  });

  it("gives an account that loses the history's opening balance one from the bank", () => {
    const r = bring([one(chk, [row("2026-10-01", -500, "Stall")], { date: "2026-10-01", amount: 100_00 })]);
    sync(chk, [bankRow("2026-10-02", -100, "AAA")], { balance: 80_00, balanceDate: "2026-10-05", start: "2026-09-25" });
    expect(opening(chk).amount).toBe(100_00);
    undo(r.batchId);
    expect(total(chk)).toBe(80_00);
    expect(q.get(L.db, "SELECT created_batch_id AS b FROM transactions WHERE id = ?", opening(chk).id)!.b).toBeNull();
  });

  it("keeps both sides of a linked pair when one was edited", () => {
    const card = account("Card", "credit");
    const r = bring([one(chk, [row("2026-08-01", -5000, "Transfer : Card", { transferTo: 1 })]), one(card, [row("2026-08-01", 5000, "Transfer : Everyday", { transferTo: 0 })])]);
    const a = rows(chk)[0];
    L.execute({ type: "setMemo", id: a.id, version: a.version, memo: "x" });
    expect(undo(r.batchId).kept).toBe(2);
    expect(rows(chk)[0].transfer_peer_id).toBe(rows(card)[0].id);
  });
});

describe("a long history", () => {
  /** Ten years of made-up rows in three accounts, two of which a bank already covers for the last months. */
  function world() {
    const sav = account("Savings", "savings");
    const card = account("Card", "credit");
    let seed = 7;
    const rand = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
    const day = (i: number) => new Date(Date.UTC(2016, 0, 1 + i)).toISOString().slice(0, 10);
    const names = ["Stall", "Kiosk", "Grocer", "Cafe", "Depot", "Cinema", "Pharmacy", "Garage"];
    const make = (count: number) => Array.from({ length: count }, (_, i) => row(day(Math.floor((i * 3600) / count)), -(100 + rand(20000)), names[rand(names.length)], { category: rand(3) ? groceries() : undefined }));
    const files = [make(12000), make(4000), make(4000)];
    const ids = [chk, sav, card];
    for (const [i, id] of [chk, sav].entries()) {
      const recent = files[i].filter((r) => r.date >= day(3500));
      sync(id, recent.map((r) => bankRow(r.date, r.amount, r.payee.toUpperCase())), { balance: 500_00, balanceDate: day(3600), start: day(3500) });
    }
    const accounts = () => files.map((f, i) => one(ids[i], f, { date: f[0].date, amount: 1000_00 }));
    return { ids, files, accounts };
  }

  it("keeps bank totals, ends new accounts at the source's, accounts for every row, undoes, and is quick", () => {
    const w = world();
    const before = w.ids.map(total);
    const state = () => q.all(L.db, "SELECT id, date, amount, payee_id, category_id, memo, approved, transfer_peer_id FROM transactions WHERE deleted = 0 ORDER BY id");
    const was = state();
    const started = Date.now();
    const r = bring(w.accounts());
    expect(Date.now() - started).toBeLessThan(60_000);
    r.accounts.forEach((a, i) => expect(a.older + a.matched + a.known + a.changed + a.leftovers.length).toBe(w.files[i].length));
    expect(total(w.ids[0])).toBe(before[0]);
    expect(total(w.ids[1])).toBe(before[1]);
    expect(total(w.ids[2])).toBe(1000_00 + w.files[2].reduce((n, x) => n + x.amount, 0));
    L.execute({ type: "undoBatch", batchId: r.batchId });
    expect(state()).toEqual(was);
    expect(w.ids.map(total)).toEqual(before);
    expect(bring(w.accounts()).accounts).toEqual(r.accounts);
  }, 180_000);
});

const undoImport = (batchId: string) => L.execute({ type: "undoBatch", batchId }).result as { reverted: number; kept: number };

describe("a split with a transfer part, seen again", () => {
  let sav: string;
  beforeEach(() => {
    sav = account("Savings", "savings");
  });
  const paycheck = (date: string, payee: string, extra = 900_00) =>
    row(date, extra - 200_00, payee, { splits: [{ amount: -200_00, memo: null, transferTo: 1 }, { amount: extra, memo: null, category: groceries() }] });
  const file = (p = paycheck("2026-08-01", "Employer")) => [one(chk, [p]), one(sav, [row("2026-08-01", 200_00, "Transfer : Everyday", { transferTo: 0 })])];
  const amounts = () => rows(chk).map((t) => t.amount).sort((a, b) => a - b);

  it("doesn't add it twice when its payee or date changes", () => {
    bring(file());
    const renamed = bring(file(paycheck("2026-08-01", "Employer Inc")));
    expect(renamed.added).toBe(0);
    expect(rows(chk).every((t) => t.payee === "Employer Inc" || t.transfer_peer_id)).toBe(true);
    const moved = bring(file(paycheck("2026-08-02", "Employer Inc")));
    expect(moved.added).toBe(0);
    expect(amounts()).toEqual([-200_00, 900_00]);
    expect(suggestions()).toHaveLength(0);
  });

  it("asks piece by piece when its amount changes, and accepting both gives the new total", () => {
    bring(file());
    const r = bring(file(paycheck("2026-08-02", "Employer", 950_00)));
    expect(r.accounts[0]).toMatchObject({ changed: 1 });
    expect(suggestions()).toHaveLength(2);
    for (const x of suggestions()) L.execute({ type: "acceptSuggestion", suggestionId: x.id as string });
    expect(amounts()).toEqual([-200_00, 950_00]);
  });

  it("counts one that now has other pieces as a leftover", () => {
    bring(file());
    const r = bring(file(row("2026-08-01", 750_00, "Employer")));
    expect(r.accounts[0].leftovers).toHaveLength(1);
    expect(amounts()).toEqual([-200_00, 900_00]);
  });

  it("keeps every piece when one is edited or the bank has one, so a re-import restores the total", () => {
    for (const how of ["edit", "bank"]) {
      L = new Ledger(openDb(":memory:"));
      chk = account("Everyday Checking");
      sav = account("Savings", "savings");
      const r = bring(file());
      const total900 = rows(chk).find((t) => t.amount === 900_00)!;
      if (how === "edit") L.execute({ type: "setMemo", id: total900.id, version: total900.version, memo: "x" });
      else sync(chk, [bankRow("2026-08-01", 900_00, "EMPLOYER")]);
      undoImport(r.batchId);
      expect(amounts()).toEqual([-200_00, 900_00]);
      bring(file());
      expect(total(chk)).toBe(700_00);
    }
  });
});

describe("undo, with other imports around it", () => {
  it("keeps a row a later import matched, so importing again doesn't lose it", () => {
    const start = { date: "2026-08-14", amount: 1000_00 };
    const a = bring([one(chk, [row("2026-08-14", -640, "Corner Bakery")], start)]);
    const newer = () => [one(chk, [row("2026-08-14", -640, "Bakery on Main")], start)];
    bring(newer());
    undoImport(a.batchId);
    bring(newer());
    expect(rows(chk)).toHaveLength(1);
    expect(total(chk)).toBe(1000_00 - 640);
  });

  it("leaves the bank's total when the opening balance was made after the import", () => {
    const r = bring([one(chk, [row("2026-10-01", -640, "Stall")])]);
    sync(chk, [bankRow("2026-10-18", -100, "AAA")], { balance: 80_00, balanceDate: "2026-10-20", start: "2026-10-15" });
    expect(total(chk)).toBe(80_00);
    undoImport(r.batchId);
    expect(total(chk)).toBe(80_00);
    const again = bring([one(chk, [row("2026-10-01", -640, "Stall")])]);
    expect(again.accounts[0]).toMatchObject({ older: 1, leftovers: [] });
    expect(rows(chk).filter((t) => t.payee === "Stall")).toHaveLength(1);
    expect(total(chk)).toBe(80_00);
  });

  it("lets the history bring back rows that undoing a bank file took away", () => {
    const b = L.importBatch({ source: "file:csv:a", accounts: [{ accountId: chk, transactions: [bankRow("2026-10-01", -640, "STALL")] }] });
    const file = () => [one(chk, [row("2026-10-01", -640, "Stall")], { date: "2026-10-01", amount: 1000_00 })];
    bring(file());
    undoImport(b.batchId);
    bring(file());
    expect(total(chk)).toBe(1000_00 - 640);
  });

  it("doesn't ask about a row the file already accounts for", () => {
    bring([one(chk, [row("2026-08-14", -500, "Cafe")])]);
    bring([one(chk, [row("2026-08-14", -600, "Cafe")])]);
    L.execute({ type: "acceptSuggestion", suggestionId: suggestions()[0].id as string });
    const r = bring([one(chk, [row("2026-08-14", -600, "Cafe"), row("2026-08-18", -500, "Cafe")])]);
    expect(r.accounts[0].changed).toBe(0);
    expect(suggestions()).toHaveLength(0);
  });
});

describe("transfers that are decided, or wait", () => {
  let card: string;
  beforeEach(() => {
    card = account("Card", "credit");
  });
  const out = (extra: Partial<HistoryRow> = {}) => row("2026-10-05", -5000, "Transfer : Card", { transferTo: 1, ...extra });
  const back = () => row("2026-10-05", 5000, "Transfer : Everyday", { transferTo: 0 });

  it("declines a categorized transfer with no other side, and a waiting row that takes a category", () => {
    bring([one(chk, [out({ category: groceries() })]), one(card, [])]);
    expect(rows(chk)[0].transfer_state).toBe("declined");
    sync(card, [bankRow("2026-10-07", -900, "ONLINE TRANSFER TO SAV")]);
    expect(rows(card)[0].transfer_state).toBe("awaiting");
    bring([one(card, [row("2026-10-07", -900, "Stall", { category: groceries() })])]);
    expect(rows(card)[0]).toMatchObject({ transfer_state: "declined", category_id: cat("Groceries") });
  });

  it("accepts the open transfer question for exactly that pair, and leaves a row with another question alone", () => {
    sync(chk, [bankRow("2026-10-05", -5000, "ONLINE TRANSFER")]);
    sync(card, [bankRow("2026-10-06", 5000, "PAYMENT RECEIVED THANK YOU")]);
    expect(suggestions().filter((x) => x.kind === "transfer")).toHaveLength(1);
    bring([one(chk, [out()]), one(card, [back()])]);
    expect(rows(chk)[0].transfer_peer_id).toBe(rows(card)[0].id);
    expect(suggestions()).toHaveLength(0);
  });

  it("links a side brought in earlier when its account is imported later", () => {
    bring([one(chk, [out()]), one(card, [])]);
    const r = bring([one(chk, [out()]), one(card, [back()])]);
    expect(r.unpairedTransfers).toBe(0);
    expect(rows(chk)[0].transfer_peer_id).toBe(rows(card)[0].id);
  });
  it("links two equal parts seen earlier to two rows, not one twice", () => {
    const paid = () => row("2026-10-05", -10000, "Card", { splits: [{ amount: -5000, memo: null, transferTo: 1 }, { amount: -5000, memo: null, transferTo: 1 }] });
    bring([one(chk, [paid()]), one(card, [])]);
    const r = bring([one(chk, [paid()]), one(card, [back(), back()])]);
    expect(r.unpairedTransfers).toBe(0);
    expect(rows(chk).filter((t) => t.transfer_peer_id)).toHaveLength(2);
    expect(rows(card).filter((t) => t.transfer_peer_id)).toHaveLength(2);
  });

  it("links a side seen earlier that is still awaiting its other one", () => {
    sync(chk, [bankRow("2026-10-05", -5000, "ONLINE TRANSFER")]);
    bring([one(chk, [out()]), one(card, [])]);
    expect(rows(chk)[0].transfer_state).toBe("awaiting");
    bring([one(chk, [out()]), one(card, [back()])]);
    expect(rows(chk)[0].transfer_peer_id).toBe(rows(card)[0].id);
  });
});

describe("an order's suggestion on a matched row", () => {
  const order: RetailOrder = {
    orderRef: "111-1", date: "2026-10-01", total: 3000, tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false,
    items: [{ name: "Garden hose", quantity: 1, amount: 3000, total: null }],
    raw: [{ "order id": "111-1" }],
  };
  const file = () => [one(chk, [row("2026-10-02", -3000, "Amazon", { category: groceries() })])];
  const setup = () => {
    sync(chk, [bankRow("2026-10-02", -3000, "AMAZON MKTP")]);
    importRetailOrders(L, { retailer: "amazon", orders: [order], refunds: [] });
    expect(charges()).toEqual(["suggested"]);
  };
  const charges = () => q.all(L.db, "SELECT state FROM retail_charges WHERE transaction_id IS NOT NULL").map((c) => c.state);
  const learned = () => q.get(L.db, "SELECT COUNT(*) AS n FROM retail_product_categories")!.n;

  it("isn't accepted by the import, and undoing the import leaves it as before", () => {
    setup();
    const r = bring(file());
    expect(rows(chk)[0]).toMatchObject({ category_id: cat("Groceries"), approved: true });
    expect(charges()).not.toContain("accepted");
    expect(learned()).toBe(0);
    undoImport(r.batchId);
    expect(rows(chk)[0]).toMatchObject({ approved: false, category_source: null });
    expect(charges()).toEqual(["suggested"]);
  });

  it("stays unaccepted on a row kept by the undo", () => {
    setup();
    const r = bring(file());
    const t = rows(chk)[0];
    L.execute({ type: "setMemo", id: t.id, version: t.version, memo: "x" });
    undoImport(r.batchId);
    expect(rows(chk)[0]).toMatchObject({ category_id: cat("Groceries"), memo: "x" });
    expect(charges()).not.toContain("accepted");
  });
});

describe("a row only the history knows, then the bank", () => {
  const pending = (description: string) => bankRow("2026-09-11", -3200, description, { externalId: "p", pending: true });

  it("asks about it once the bank's row posts, whatever the two are called", () => {
    sync(chk, [pending("SQ BISTRO 12")]);
    bring([one(chk, [row("2026-09-10", -3200, "Dinner with friends")])], "review");
    sync(chk, [bankRow("2026-09-11", -3200, "SQ BISTRO 12", { externalId: "p" })]);
    const [s, ...more] = suggestions();
    expect(more).toEqual([]);
    expect(JSON.parse(s!.reasons)).toEqual(["same amount", "1 day apart"]);
  });

  it("stays one row when a pending copy joins it and posts under another id", () => {
    bring([one(chk, [row("2026-09-10", -3200, "Corner Bistro")])]);
    sync(chk, [pending("CORNER BISTRO")]);
    sync(chk, [bankRow("2026-09-11", -3200, "CORNER BISTRO", { externalId: "q" })]);
    expect(rows(chk)).toHaveLength(1);
  });

  it("keeps the bank's date and total when a file dates a later bank row before the history's first day", () => {
    bring([one(chk, [row("2026-11-20", -500, "Opener")], { date: "2026-11-20", amount: 1000_00 })]);
    sync(chk, [bankRow("2026-11-22", -700, "GADGET HUT")]);
    const base = total(chk);
    L.importBatch({ source: "file:csv:a", accounts: [{ accountId: chk, transactions: [{ externalId: null, date: "2026-11-19", amount: -700, description: "GADGET HUT", pending: false }] }] });
    expect(rows(chk).map((t) => t.date)).toContain("2026-11-22");
    recompute(chk);
    expect(total(chk)).toBe(base);
  });
});

describe("history into days an earlier file covered", () => {
  const load = () =>
    L.importBatch({
      source: "file:ofx:a",
      accounts: [{ accountId: chk, transactions: [bankRow("2026-08-01", -1000, "GROCER"), bankRow("2026-09-10", -4520, "PINE MARKET"), bankRow("2026-10-10", -700, "CAFE")] }],
    });
  const first = () => sync(chk, [bankRow("2026-12-01", -900, "GROCER")], { balance: 100000, balanceDate: "2026-12-08", start: "2026-11-15" });
  const history = (leftovers?: HistoryInput["leftovers"], ...extra: HistoryRow[]) =>
    bring([one(chk, [row("2026-08-01", -1000, "Grocer"), row("2026-09-10", -4500, "Pine Market"), row("2026-10-10", -700, "Cafe"), ...extra], { date: "2026-08-01", amount: 5000 })], leftovers);

  it.each([
    ["before the first sync", [load, first]],
    ["after the first sync", [first, load]],
  ])("leaves out a row from the file's days that pairs with nothing, with the file loaded %s", (_, steps) => {
    for (const step of steps) step();
    const before = total(chk);
    const r = history();
    expect(r.accounts[0]).toMatchObject({ older: 0, matched: 2, leftovers: [{ date: "2026-09-10", amount: -4500 }] });
    expect(total(chk)).toBe(before);
  });

  it("fills a gap between the file's last day and the sync's window", () => {
    load();
    first();
    const before = total(chk);
    const r = history("leave", row("2026-11-01", -333, "Kiosk"));
    expect(r.accounts[0]).toMatchObject({ older: 1 });
    expect(byPayee(chk, "Kiosk")).toMatchObject({ approved: true });
    expect(total(chk)).toBe(before);
  });

  it("counts no day of an undone file, also for the rows the undo kept", () => {
    first();
    const batch = load().batchId;
    for (const t of rows(chk).filter((t) => [-1000, -700].includes(t.amount))) L.execute({ type: "categorize", id: t.id, version: t.version, categoryId: cat("Groceries") });
    L.execute({ type: "undoBatch", batchId: batch });
    expect(history("leave", row("2026-09-02", -333, "Kiosk")).accounts[0]).toMatchObject({ older: 2, leftovers: [] });
  });

  it("counts two overlapping downloads as one stretch of days", () => {
    const file = (...transactions: ImportTx[]) => L.importBatch({ source: "file:csv:a", accounts: [{ accountId: chk, transactions }] });
    const early = [bankRow("2026-08-01", -1000, "GROCER", { externalId: null }), bankRow("2026-08-28", -1100, "BAKERY", { externalId: null })];
    file(...early);
    // A week to the day after the first one's last row.
    file(...early, bankRow("2026-09-04", -4520, "PINE MARKET", { externalId: null }), bankRow("2026-10-10", -700, "CAFE", { externalId: null }));
    first();
    const r = bring([one(chk, [row("2026-08-30", -4500, "Pine Market")])]);
    expect(r.accounts[0]).toMatchObject({ older: 0, leftovers: [{ date: "2026-08-30" }] });
  });

  it("keeps the total when a leftover from before the coverage is added to review", () => {
    load();
    first();
    const before = total(chk);
    history("review");
    expect(byPayee(chk, "Pine Market")).toMatchObject({ amount: -4500, approved: false });
    expect(total(chk)).toBe(before);
  });
});

describe("undoing a history whose opening balance stood in for the bank's", () => {
  it("counts a row the bank dated after its balance", () => {
    const batch = bring([one(chk, [row("2026-11-20", -500, "Old Shop")], { date: "2026-11-01", amount: 101500 })]).batchId;
    sync(chk, [bankRow("2026-12-09", -4520, "PINE MARKET")], { balance: 95480, balanceDate: "2026-12-08", start: "2026-11-15" });
    L.execute({ type: "undoBatch", batchId: batch });
    expect(total(chk)).toBe(95480);
  });

  it("leaves out a row only a file dated after that balance", () => {
    const batch = bring([one(chk, [row("2026-11-20", -500, "Old Shop")], { date: "2026-11-01", amount: 101500 })]).batchId;
    sync(chk, [bankRow("2026-12-02", -900, "GROCER")], { balance: 100000, balanceDate: "2026-12-08", start: "2026-11-15" });
    L.importBatch({ source: "file:ofx:a", accounts: [{ accountId: chk, transactions: [bankRow("2026-12-10", -4520, "PINE MARKET")] }] });
    L.execute({ type: "undoBatch", batchId: batch });
    expect(total(chk)).toBe(95480);
  });
});
