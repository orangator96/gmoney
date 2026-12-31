import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, type Command, type ImportTx } from "../src/index.ts";

let L: Ledger;
let id: string;
const run = (cmd: Command) => L.execute(cmd);
let n = 0;
const row = (date: string, amount: number, description: string, pending = false): ImportTx => ({ externalId: `r${++n}`, date, amount, description, pending });
/** A sync that reports these rows and what the bank says the account holds on a day. */
const sync = (transactions: ImportTx[], balance: number, balanceDate: string, source = "simplefin:x") =>
  L.importBatch({ source, accounts: [{ accountId: id, transactions, balance, balanceDate }] });
const type = (date: string, amount: number, payee: string, extra: Record<string, unknown> = {}) =>
  (run({ type: "addTransaction", accountId: id, date, amount, payee, ...extra } as Command).result as { id: string }).id;
const check = () => L.listAccounts()[0]!.bank_check as { agrees: boolean; through: string | null; difference: number };
const report = () => L.reconcileReport(id);
const rows = () => L.listTransactions({ accountId: id });
const find = (amount: number) => rows().find((t) => t.amount === amount)!;
const kinds = () => report().causes.map((c) => c.kind);
const reconcile = () => {
  const c = check();
  const total = rows().filter((t) => !t.pending && t.cleared !== "uncleared" && t.date <= c.through!).reduce((s, t) => s + t.amount, 0);
  return run({ type: "reconcile", accountId: id, throughDate: c.through!, balance: total });
};
const merge = (hand: string, bankAmount: number) => {
  const h = L.getTransaction(hand)!;
  const b = find(bankAmount);
  return run({ type: "useBankAmount", handId: h.id, handVersion: h.version, bankId: b.id, bankVersion: b.version });
};

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  id = (run({ type: "createAccount", name: "Everyday Checking" }).result as { id: string }).id;
  // 500.00 to start with.
  sync([row("2026-12-01", -2000, "HARDWARE"), row("2026-12-02", -3000, "GROCER")], 50000, "2026-12-02");
});

describe("agreeing with the bank", () => {
  it("agrees through the balance's date, and reconciling locks exactly those rows", () => {
    expect(check()).toEqual({ agrees: true, through: "2026-12-02", difference: 0 });
    reconcile();
    expect(rows().every((t) => t.cleared === "reconciled")).toBe(true);
  });

  it("agrees on all rows when the balance already holds rows dated after it", () => {
    sync([row("2026-12-05", -700, "CAFE")], 49300, "2026-12-04");
    expect(check()).toEqual({ agrees: true, through: "2026-12-05", difference: 0 });
  });

  it("locks only through the balance's date when later rows aren't in it", () => {
    sync([row("2026-12-05", -700, "CAFE")], 50000, "2026-12-04");
    expect(check().through).toBe("2026-12-04");
    reconcile();
    expect(find(-700).cleared).toBe("cleared");
  });

  it("refuses to lock a total that changed since it was shown", () => {
    expect(() => run({ type: "reconcile", accountId: id, throughDate: "2026-12-02", balance: 1 })).toThrow(/changed/);
    // The right sum of those rows, but the bank has since said something else.
    sync([], 40000, "2026-12-03");
    expect(() => run({ type: "reconcile", accountId: id, throughDate: "2026-12-02", balance: 50000 })).toThrow(/changed/);
    expect(rows().some((t) => t.cleared === "cleared")).toBe(true);
  });

  it("agrees while a hand-typed row waits for the bank", () => {
    type("2026-12-03", -450, "Kiosk");
    expect(check().agrees).toBe(true);
    expect(report().waiting.map((t) => t.amount)).toEqual([-450]);
  });

  it("asks to mark rows cleared when the bank's total already holds them", () => {
    type("2026-12-03", -450, "Kiosk");
    sync([], 49550, "2026-12-03");
    expect(check()).toEqual({ agrees: false, through: null, difference: 0 });
    expect(report().causes).toEqual([]);
  });

  it("says nothing for an account the bank gave no balance", () => {
    const cash = (run({ type: "createAccount", name: "Cash" }).result as { id: string }).id;
    expect(L.listAccounts().find((a) => a.id === cash)!.bank_check).toBeNull();
    expect(() => L.reconcileReport(cash)).toThrow(/balance/);
  });
});

describe("when it went off and why", () => {
  it("shows the last day that matched and the first that didn't", () => {
    sync([row("2026-12-03", -900, "CAFE")], 49100, "2026-12-03");
    sync([row("2026-12-04", -100, "PARKING")], 48100, "2026-12-04");
    sync([], 48100, "2026-12-05");
    const r = report();
    expect([r.lastAgreed, r.firstOff]).toEqual(["2026-12-03", "2026-12-04"]);
    expect(r.check.difference).toBe(900);
    expect(r.days.map((d) => d.agrees)).toEqual([true, true, false, false]);
  });

  it("finds a row that is there twice", () => {
    type("2026-12-03", 900, "From a friend", { cleared: "cleared" });
    sync([row("2026-12-03", 900, "PAYMENT APP CREDIT 88213")], 50900, "2026-12-03");
    // However the matcher treated the two, force the case: both there.
    if (rows().filter((t) => t.amount === 900).length === 1) type("2026-12-03", 900, "From a friend", { cleared: "cleared" });
    expect(kinds()[0]).toBe("twice");
  });

  for (const cleared of ["uncleared", "cleared"] as const) {
    it(`finds a hand row typed with swapped digits, left ${cleared}, and takes the bank's amount`, () => {
      const hand = type("2026-12-03", -4530, "Fuel Stop", { cleared, memo: "road trip" });
      sync([row("2026-12-04", -5430, "FUEL STOP 0042")], 44570, "2026-12-04");
      const r = report();
      if (cleared === "uncleared") {
        expect(r.check.agrees).toBe(true);
        expect(r.typed).toMatchObject([{ swapped: true, hand: { id: hand }, bank: { amount: -5430 } }]);
      } else {
        expect(r.check.difference).toBe(-4530);
        expect(r.causes[0]).toMatchObject({ kind: "typed", swapped: true, hand: { id: hand } });
      }
      const before = find(-5430);
      const { actionId } = merge(hand, -5430);
      const kept = find(-5430);
      expect(kept).toMatchObject({ id: before.id, memo: "road trip", payee: "Fuel Stop", date: "2026-12-04" });
      expect(L.getTransaction(hand)!.deleted).toBe(true);
      expect(check().agrees).toBe(true);
      run({ type: "undoAction", actionId: actionId! });
      expect(L.getTransaction(hand)!.deleted).toBe(false);
      expect(find(-5430).memo).toBeNull();
    });
  }

  it("doesn't merge into or from a reconciled row", () => {
    const hand = type("2026-12-03", -4530, "Fuel Stop");
    sync([row("2026-12-03", -5430, "FUEL STOP 0042")], 44570, "2026-12-03");
    reconcile();
    expect(() => merge(hand, -5430)).toThrow(/locked/);
  });

  it("notices the bank counting pending charges", () => {
    sync([row("2026-12-03", -1234, "CAFE", true)], 48766, "2026-12-03");
    expect(kinds()).toEqual(["pending"]);
  });

  it("points at a bank change waiting on a reconciled row", () => {
    reconcile();
    const grocer = find(-3000);
    const record = L.db.prepare("SELECT external_id FROM imported_records WHERE transaction_id = ?").get(grocer.id)!.external_id as string;
    sync([{ externalId: record, date: "2026-12-02", amount: -3200, description: "GROCER", pending: false }], 49800, "2026-12-03");
    expect(kinds()[0]).toBe("changed");
  });

  it("names a row of exactly the difference", () => {
    type("2026-12-03", 250, "Refund", { cleared: "cleared" });
    sync([], 50000, "2026-12-03");
    expect(kinds()).toEqual(["size"]);
  });

  it("names a sign the wrong way round", () => {
    type("2026-12-03", 250, "Refund", { cleared: "cleared" });
    sync([], 49750, "2026-12-03");
    expect(kinds()).toEqual(["sign"]);
  });

  it("says a transaction of the opposite amount is missing when nothing explains it", () => {
    sync([], 49321, "2026-12-03");
    expect(report().causes).toEqual([{ kind: "missing", amount: -679 }]);
  });
});

describe("undoing a file import", () => {
  it("keeps a row that was reconciled", () => {
    const { batchId } = sync([row("2026-12-03", -800, "BOOKS")], 49200, "2026-12-03", "file:ofx");
    reconcile();
    run({ type: "undoBatch", batchId });
    expect(find(-800).cleared).toBe("reconciled");
  });
});

describe("taking the bank's amount", () => {
  const type4530 = (extra: Record<string, unknown> = {}) => type("2026-12-03", -4530, "Fuel Stop", { cleared: "cleared", ...extra });
  const bankRow = () => sync([row("2026-12-04", -5430, "FUEL STOP 0042")], 44570, "2026-12-04");
  const postedTotal = () => L.listAccounts()[0]!.posted_balance;

  it("doesn't merge a row typed before the first import, but still shows the pair", () => {
    L = new Ledger(openDb(":memory:"));
    id = (run({ type: "createAccount", name: "Everyday Checking" }).result as { id: string }).id;
    const hand = type4530();
    sync([row("2026-12-02", -3000, "GROCER")], 50000, "2026-12-03");
    bankRow();
    expect(report().typed).toMatchObject([{ hand: { id: hand }, canMerge: false }]);
    expect(() => merge(hand, -5430)).toThrow(/starting balance/);
    expect(postedTotal()).toBe(44570);
  });

  it("offers the merge for a row typed before the first import but dated after its balance", () => {
    L = new Ledger(openDb(":memory:"));
    id = (run({ type: "createAccount", name: "Everyday Checking" }).result as { id: string }).id;
    const hand = type4530();
    sync([row("2026-12-02", -3000, "GROCER")], 50000, "2026-12-02");
    bankRow();
    merge(hand, -5430);
    expect([postedTotal(), check().agrees]).toEqual([44570, true]);
  });

  it("offers the merge for a row typed after it, and the total comes out right", () => {
    const hand = type4530();
    bankRow();
    expect(report().causes[0]).toMatchObject({ kind: "typed", canMerge: true });
    merge(hand, -5430);
    expect([postedTotal(), check().agrees]).toEqual([44570, true]);
  });

  it("carries the category to the bank's row and leaves its record alone", () => {
    L.db.prepare("INSERT INTO categories (id, name, sort, hidden, created_at, updated_at) VALUES ('fuel', 'Fuel', 99, 0, '2026-12-01', '2026-12-01')").run();
    const hand = type4530({ categoryId: "fuel" });
    bankRow();
    const before = L.db.prepare("SELECT amount, description, date FROM imported_records WHERE amount = -5430").get();
    merge(hand, -5430);
    expect(find(-5430).category_id).toBe("fuel");
    expect(L.db.prepare("SELECT amount, description, date FROM imported_records WHERE amount = -5430").get()).toEqual(before);
  });

  it("doesn't replace what the user approved on the bank's row", () => {
    const hand = type4530({ memo: "typed" });
    bankRow();
    const b = find(-5430);
    run({ type: "setPayee", id: b.id, version: b.version, payee: "Their Choice" });
    merge(hand, -5430);
    expect(find(-5430)).toMatchObject({ payee: "Their Choice", memo: "typed" });
  });

  it("brings splits over and asks about them, without approving", () => {
    const hand = type4530();
    const h = L.getTransaction(hand)!;
    run({ type: "split", id: hand, version: h.version, splits: [{ categoryId: null, amount: -4000 }, { categoryId: null, amount: -530 }] });
    bankRow();
    merge(hand, -5430);
    expect(find(-5430)).toMatchObject({ needs_review: "split_mismatch", approved: false });
    expect(find(-5430).splits).toHaveLength(2);
  });

  it("keeps what was only approved on the bank's row, and fills the rest", () => {
    const hand = type4530({ memo: "typed" });
    bankRow();
    const b = find(-5430);
    run({ type: "approve", id: b.id, version: b.version });
    expect(find(-5430).user_touched).toBe(false);
    merge(hand, -5430);
    expect(find(-5430).payee).toBe(b.payee);
  });

  it("closes the question about the bank row's category once one is filled in", () => {
    L.db.prepare("INSERT INTO categories (id, name, sort, hidden, created_at, updated_at) VALUES ('fuel', 'Fuel', 99, 0, '2026-12-01', '2026-12-01')").run();
    const hand = type4530({ categoryId: "fuel" });
    bankRow();
    const b = find(-5430);
    L.db.prepare("INSERT INTO proposals (id, kind, status, transaction_id, category_id, origin_kind, origin_name, dedupe_key, created_at, updated_at) VALUES ('p1', 'category', 'open', ?, 'fuel', 'assistant', 'Helper', 'k', '2026-12-04', '2026-12-04')").run(b.id);
    merge(hand, -5430);
    expect(L.db.prepare("SELECT status FROM proposals WHERE id = 'p1'").get()).toEqual({ status: "accepted" });
  });

  it("doesn't approve a bank row that still has a question", () => {
    const hand = type4530();
    bankRow();
    L.db.prepare("UPDATE transactions SET needs_review = 'pending_disappeared', approved = 0 WHERE amount = -5430").run();
    merge(hand, -5430);
    expect(find(-5430).approved).toBe(false);
  });

  it("gives a linked transfer no category", () => {
    L.db.prepare("INSERT INTO categories (id, name, sort, hidden, created_at, updated_at) VALUES ('fuel', 'Fuel', 99, 0, '2026-12-01', '2026-12-01')").run();
    const hand = type4530({ categoryId: "fuel" });
    bankRow();
    const other = (run({ type: "createAccount", name: "Savings" }).result as { id: string }).id;
    const b = find(-5430);
    run({ type: "markTransfer", id: b.id, version: b.version, accountId: other });
    merge(hand, -5430);
    expect(find(-5430).category_id).toBeNull();
  });

  it("refuses a row that changed since it was read", () => {
    const hand = type4530();
    bankRow();
    const b = find(-5430);
    expect(() => run({ type: "useBankAmount", handId: hand, handVersion: 0, bankId: b.id, bankVersion: b.version })).toThrow(/changed/);
  });

  it("doesn't offer two different purchases of a close amount", () => {
    type("2026-12-03", -4500, "Book Shop");
    sync([row("2026-12-03", -4700, "CITY WATER")], 45300, "2026-12-03");
    expect(report().typed).toEqual([]);
  });

  it("finds the wrong row while another only waits for the bank", () => {
    type("2026-12-03", -450, "Kiosk");
    type("2026-12-03", 250, "Refund", { cleared: "cleared" });
    sync([], 50000, "2026-12-03");
    expect(kinds()).toEqual(["size"]);
  });
});

describe("a gap while a row waits for the bank", () => {
  it("leaves the waiting row out of what is missing", () => {
    type("2026-12-03", -450, "Kiosk");
    sync([], 49321, "2026-12-03");
    expect(report().causes).toEqual([{ kind: "missing", amount: -679 }]);
  });
});

describe("undoing an import with a question on a reconciled row", () => {
  it("takes the question back and leaves the row reconciled", () => {
    reconcile();
    const grocer = find(-3000);
    const record = L.db.prepare("SELECT external_id FROM imported_records WHERE transaction_id = ?").get(grocer.id)!.external_id as string;
    const { batchId } = sync([{ externalId: record, date: "2026-12-02", amount: -3200, description: "GROCER", pending: false }], 49800, "2026-12-03", "file:ofx");
    run({ type: "undoBatch", batchId });
    expect(L.getTransaction(grocer.id)).toMatchObject({ amount: -3000, cleared: "reconciled", needs_review: null, bank_conflict: null });
  });
});

describe("a bank change to a reconciled split that already didn't add up", () => {
  let grocer: string;
  const answer = (acceptBank: boolean) => run({ type: "resolveConflict", id: grocer, version: L.getTransaction(grocer)!.version, acceptBank });

  beforeEach(() => {
    const part = (name: string, amount: number) => ({ categoryId: (run({ type: "createCategory", name, parentId: null }).result as { id: string }).id, amount });
    const row = find(-3000);
    grocer = row.id;
    const externalId = L.db.prepare("SELECT external_id FROM imported_records WHERE transaction_id = ?").get(grocer)!.external_id as string;
    const bankSays = (amount: number, balance: number) => sync([{ externalId, date: "2026-12-02", amount, description: "GROCER", pending: false }], balance, "2026-12-03");
    run({ type: "split", id: grocer, version: row.version, splits: [part("Food", -2000), part("Home", -1000)] });
    bankSays(-3200, 49800);
    reconcile();
    bankSays(-3400, 49600);
    expect(L.getTransaction(grocer)!.needs_review).toBe("reconciled_changed");
  });

  it("is flagged again when the person keeps theirs", () => {
    answer(false);
    expect(L.getTransaction(grocer)).toMatchObject({ amount: -3200, needs_review: "split_mismatch", approved: false, bank_conflict: null });
  });

  it("can have the answer undone", () => {
    const { actionId } = answer(true);
    run({ type: "undoAction", actionId });
    expect(L.getTransaction(grocer)).toMatchObject({ amount: -3200, needs_review: "reconciled_changed" });
  });
});

describe("checking against a statement", () => {
  const make = (name: string, extra: Record<string, unknown> = {}) => (run({ type: "createAccount", name, ...extra } as Command).result as { id: string }).id;
  const add = (accountId: string, date: string, amount: number) =>
    (run({ type: "addTransaction", accountId, date, amount, payee: "Kiosk" }).result as { id: string }).id;

  it("adds up a hand-kept account's uncleared rows, leaving out later and pending ones", () => {
    const cash = make("Cash");
    add(cash, "2026-11-10", 10000);
    add(cash, "2026-11-30", -2500);
    add(cash, "2026-12-01", -100);
    expect(L.statementCheck(cash, "2026-11-30", 7500)).toMatchObject({ status: "adds_up", total: 7500, difference: 0, notCounted: [], startsOn: "2026-11-10" });
  });

  it("leaves out pending rows", () => {
    sync([row("2026-12-03", -999, "PENDING", true)], 50000, "2026-12-03");
    expect(L.statementCheck(id, "2026-12-31", 50000)).toMatchObject({ status: "adds_up", total: 50000, notCounted: [] });
  });

  it("leaves out removed rows", () => {
    const hand = type("2026-12-03", -450, "Kiosk");
    run({ type: "deleteManualTransaction", id: hand, version: L.getTransaction(hand)!.version });
    expect(L.statementCheck(id, "2026-12-31", 50000)).toMatchObject({ status: "adds_up", total: 50000, notCounted: [] });
  });

  it("adds up without an uncleared row the bank hasn't seen, and lists it", () => {
    type("2026-12-02", -450, "Kiosk");
    const r = L.statementCheck(id, "2026-12-02", 50000);
    expect(r).toMatchObject({ status: "adds_up", total: 50000 });
    expect(r.notCounted.map((t) => t.amount)).toEqual([-450]);
  });

  it("says by how much a card is off", () => {
    const card = make("Card", { accountType: "credit" });
    add(card, "2026-11-20", -125000);
    expect(L.statementCheck(card, "2026-11-30", -124100)).toMatchObject({ status: "off", total: -125000, difference: -900 });
  });

  it("answers for an older day whatever the bank says now", () => {
    sync([row("2026-12-20", -700, "CAFE")], 49300, "2026-12-20");
    expect(L.statementCheck(id, "2026-12-02", 50000).status).toBe("adds_up");
  });

  it("says where the history starts for a day before it", () => {
    // The sync worked out a starting balance of 550.00, dated the day before its first row.
    expect(L.statementCheck(id, "2026-11-30", 55000).status).toBe("adds_up");
    expect(L.statementCheck(id, "2026-11-29", 55000)).toMatchObject({ status: "too_early", total: 0, difference: 0, startsOn: "2026-11-30" });
    type("2026-11-15", -100, "Kiosk");
    expect(L.statementCheck(id, "2026-11-20", -100)).toMatchObject({ status: "too_early", startsOn: "2026-11-30" });
    const cash = make("Cash");
    expect(L.statementCheck(cash, "2026-11-30", 0)).toMatchObject({ status: "too_early", startsOn: null });
    add(cash, "2026-12-05", 500);
    expect(L.statementCheck(cash, "2026-12-04", 0).status).toBe("too_early");
    expect(L.statementCheck(cash, "2026-12-05", 500).status).toBe("adds_up");
  });

  it("refuses an investment, a bad date, a fraction of a cent and an unknown account", () => {
    const stocks = make("Stocks", { accountType: "investment" });
    expect(() => L.statementCheck(stocks, "2026-12-02", 0)).toThrow(/market/);
    expect(() => L.statementCheck(id, "2026-02-30", 0)).toThrow(/date/);
    expect(() => L.statementCheck(id, "2026-12-02", 0.5)).toThrow(/whole/);
    expect(() => L.statementCheck("nope", "2026-12-02", 0)).toThrow(/account/);
  });

  it("writes nothing", () => {
    const before = { seq: L.latestSeq(), rows: rows().map((t) => [t.id, t.version]) };
    L.statementCheck(id, "2026-12-31", 1);
    expect({ seq: L.latestSeq(), rows: rows().map((t) => [t.id, t.version]) }).toEqual(before);
  });
});

describe("reconciling against a statement, with no bank balance", () => {
  let cash: string;
  const add = (date: string, amount: number, extra: Record<string, unknown> = {}) =>
    (run({ type: "addTransaction", accountId: cash, date, amount, payee: "Kiosk", ...extra } as Command).result as { id: string }).id;
  const get = (rowId: string) => L.getTransaction(rowId)!;
  const ask = (balance: number, notCounted?: string[], date = "2026-11-30") => L.statementCheck(cash, date, balance, notCounted);
  const ticked = (c: ReturnType<typeof ask>) => c.counted.map(({ id, version }) => ({ id, version }));
  const lock = (balance: number, counted = ticked(ask(balance))) => run({ type: "reconcileStatement", accountId: cash, date: "2026-11-30", balance, counted });
  const adjust = (balance: number, amount: number, counted = ticked(ask(balance)), extra: Record<string, unknown> = {}) =>
    run({ type: "adjustToStatement", accountId: cash, date: "2026-11-30", balance, amount, counted, ...extra } as Command);
  const account = (accountType: string, startingBalance: number) =>
    (run({ type: "createAccount", name: `Kept ${accountType}`, accountType, startingBalance, startingDate: "2026-11-01" } as Command).result as { id: string }).id;
  const seq = () => L.latestSeq();

  beforeEach(() => {
    cash = account("savings", 100000);
  });

  it("locks cleared and ticked rows in one action that one undo takes back", () => {
    const seen = add("2026-11-05", -1000, { cleared: "cleared" });
    const typed = add("2026-11-06", 500);
    const answer = ask(99500);
    expect(answer).toMatchObject({ status: "adds_up", toLock: 2, canReconcile: true, adjustment: null });
    const done = lock(99500);
    expect([get(seen).cleared, get(typed).cleared]).toEqual(["reconciled", "reconciled"]);
    expect(ask(99500)).toMatchObject({ canReconcile: true, toLock: 0 });
    const undone = run({ type: "undoAction", actionId: done.actionId });
    expect([get(seen).cleared, get(typed).cleared]).toEqual(["cleared", "uncleared"]);
    run({ type: "undoAction", actionId: undone.actionId });
    expect([get(seen).cleared, get(typed).cleared]).toEqual(["reconciled", "reconciled"]);
  });

  it("leaves unticked, later and other accounts' rows alone", () => {
    add("2026-11-05", -1000, { cleared: "cleared" });
    const outstanding = add("2026-11-29", -6420);
    const later = add("2026-12-01", -100, { cleared: "cleared" });
    const before = get(outstanding).version;
    L.importBatch({ source: "ofx:x", accounts: [{ accountId: cash, transactions: [row("2026-11-28", -75, "HELD", true)] }] });
    const pending = L.listTransactions({ accountId: cash }).find((t) => t.pending)!;
    const elsewhere = rows().map((t) => [t.id, t.cleared, t.version]);
    const answer = ask(99000);
    expect(answer.notCounted.map((t) => t.id)).toEqual([outstanding]);
    lock(99000);
    expect(get(outstanding)).toMatchObject({ cleared: "uncleared", version: before });
    expect(get(later).cleared).toBe("cleared");
    expect(rows().map((t) => [t.id, t.cleared, t.version])).toEqual(elsewhere);
    expect(get(pending.id)).toMatchObject({ cleared: pending.cleared, version: pending.version });
    expect(() => lock(99000, [{ id: pending.id, version: pending.version }])).toThrow(/changed since/);
  });

  it("works out the adjustment without an outstanding row that is unticked", () => {
    const outstanding = add("2026-11-29", -6420);
    expect(ask(100900, [outstanding]).adjustment).toEqual({ date: "2026-11-30", amount: 900 });
    adjust(100900, 900, []);
    expect(ask(100900, [outstanding])).toMatchObject({ status: "adds_up", canReconcile: true });
    expect(get(outstanding).cleared).toBe("uncleared");
  });

  it("adds an editable adjustment that undo removes until it is locked", () => {
    const done = adjust(100900, 900);
    const row = done.result as { id: string; version: number };
    expect(get(row.id)).toMatchObject({ amount: 900, date: "2026-11-30", cleared: "cleared", approved: true, payee: "Balance adjustment" });
    run({ type: "editManualTransaction", id: row.id, version: row.version, amount: 800 });
    run({ type: "editManualTransaction", id: row.id, version: get(row.id).version, amount: 900 });
    const locked = lock(100900);
    expect(() => run({ type: "undoAction", actionId: done.actionId })).toThrow();
    run({ type: "undoAction", actionId: locked.actionId });
    expect(get(row.id).cleared).toBe("cleared");
  });

  it("removes the adjustment with undo", () => {
    const done = adjust(100900, 900);
    run({ type: "undoAction", actionId: done.actionId });
    expect(ask(100900).status).toBe("off");
  });

  it("signs a card's adjustment as the ledger does and takes a category, which a tracking account can't have", () => {
    const category = L.listCategories().find((c) => c.role == null)!.id;
    cash = account("credit", -5000);
    const row = adjust(-5900, -900, [], { categoryId: category }).result as { amount: number; category_id: string };
    expect([row.amount, row.category_id]).toEqual([-900, category]);
    cash = account("loan", 5000);
    expect(() => adjust(5900, 900, [], { categoryId: category })).toThrow();
    expect((adjust(5900, 900).result as { amount: number }).amount).toBe(900);
  });

  it("writes nothing when what was shown has moved on", () => {
    const typed = add("2026-11-06", 500);
    const shown = ticked(ask(100500));
    const refused = (work: () => unknown, message: RegExp) => {
      const at = seq();
      expect(work).toThrow(message);
      expect(seq()).toBe(at);
    };
    refused(() => lock(100500, [{ id: typed, version: shown[0]!.version + 1 }]), /changed since/);
    refused(() => lock(100500, [...shown, ...shown]), /once/);
    refused(() => lock(1, shown), /changed/);
    refused(() => adjust(100900, 900, shown), /changed/);
    refused(() => adjust(100500, 0, shown), /changed/);
    run({ type: "setCleared", id: typed, version: shown[0]!.version, cleared: "cleared" });
    refused(() => lock(100500, shown), /changed since/);
    const now = get(typed);
    run({ type: "deleteManualTransaction", id: typed, version: now.version });
    refused(() => lock(100500, [{ id: typed, version: now.version }]), /changed since/);
  });

  it("is refused for an investment, a date too early and an unknown account", () => {
    expect(() => run({ type: "reconcileStatement", accountId: cash, date: "2026-10-01", balance: 0, counted: [] })).toThrow(/starts after/);
    expect(() => run({ type: "reconcileStatement", accountId: "nope", date: "2026-11-30", balance: 0, counted: [] })).toThrow(/no account/);
    cash = account("investment", 5000);
    expect(() => run({ type: "reconcileStatement", accountId: cash, date: "2026-11-30", balance: 5000, counted: [] })).toThrow(/market/);
  });

  it("agrees with the bank when a later file brings the account's first balance", () => {
    adjust(100900, 900);
    lock(100900);
    L.importBatch({ source: "ofx:x", accounts: [{ accountId: cash, transactions: [row("2026-12-03", -400, "CAFE")], balance: 100500, balanceDate: "2026-12-03" }] });
    expect(L.listAccounts().find((a) => a.id === cash)!.bank_check).toMatchObject({ agrees: true });
  });
});

describe("unlocking", () => {
  const unlock = (txId: string) => run({ type: "unlockTransaction", id: txId, version: L.getTransaction(txId)!.version });
  const locked = () => {
    reconcile();
    return find(-3000).id;
  };

  it("puts the row back to cleared, changes no figure, and Reconcile locks it again", () => {
    const t = locked();
    const before = check();
    unlock(t);
    expect(L.getTransaction(t)!.cleared).toBe("cleared");
    expect(check()).toEqual(before);
    expect(L.transactionDetail(t)!.history.at(-1)).toMatchObject({ kind: "unlocked" });
    reconcile();
    expect(L.getTransaction(t)!.cleared).toBe("reconciled");
  });

  it("lets the row be changed again, and undo locks it", () => {
    const t = locked();
    const { actionId } = unlock(t);
    run({ type: "undoAction", actionId: actionId! });
    expect(L.getTransaction(t)!.cleared).toBe("reconciled");
    unlock(t);
    run({ type: "setCleared", id: t, version: L.getTransaction(t)!.version, cleared: "uncleared" });
    expect(L.getTransaction(t)!.cleared).toBe("uncleared");
  });

  it("won't lock an amount changed since", () => {
    reconcile();
    const hand = type("2026-12-02", -100, "Kiosk", { cleared: "cleared" });
    L.db.prepare("UPDATE transactions SET cleared = 'reconciled' WHERE id = ?").run(hand);
    const { actionId } = unlock(hand);
    run({ type: "editManualTransaction", id: hand, version: L.getTransaction(hand)!.version, amount: -900 });
    expect(() => run({ type: "undoAction", actionId: actionId! })).toThrow(/Reconcile again/);
  });

  it("refuses a row with a bank change waiting", () => {
    const t = locked();
    L.db.prepare("UPDATE transactions SET needs_review = 'reconciled_changed' WHERE id = ?").run(t);
    expect(() => unlock(t)).toThrow(/Resolve the bank change/);
    expect(L.getTransaction(t)!.cleared).toBe("reconciled");
  });

  it("still holds a row that only the lock kept when its import was undone", () => {
    const { batchId } = L.importBatch({ source: "file:ofx:x", accounts: [{ accountId: id, transactions: [row("2026-12-03", -900, "BAKERY")] }] });
    const t = find(-900).id;
    L.db.prepare("UPDATE transactions SET cleared = 'reconciled' WHERE id = ?").run(t);
    run({ type: "undoBatch", batchId });
    expect(L.getTransaction(t)).toMatchObject({ deleted: false, cleared: "reconciled" });
    const { actionId } = unlock(t);
    expect(L.getTransaction(t)).toMatchObject({ cleared: "cleared", user_touched: true });
    const undone = run({ type: "undoAction", actionId: actionId! });
    run({ type: "undoAction", actionId: undone.actionId! });
    expect(L.getTransaction(t)).toMatchObject({ deleted: false, cleared: "cleared" });
  });

  it("won't lock a row again in an account it was moved to", () => {
    L.importBatch({ source: "file:ofx:x", accounts: [{ accountId: id, transactions: [row("2026-12-03", -900, "BAKERY")] }] });
    const t = find(-900).id;
    L.db.prepare("UPDATE transactions SET cleared = 'reconciled' WHERE id = ?").run(t);
    const other = (run({ type: "createAccount", name: "Cash Box" }).result as { id: string }).id;
    const { actionId } = unlock(t);
    run({ type: "moveTransactions", rows: [{ id: t, version: L.getTransaction(t)!.version }], accountId: other });
    expect(() => run({ type: "undoAction", actionId: actionId! })).toThrow(/account changed since/);
  });

  it("refuses a starting balance and a stale version", () => {
    reconcile();
    const start = L.listTransactions({ accountId: id }).find((t) => t.is_starting_balance)!;
    expect(() => unlock(start.id)).toThrow(/always reconciled/);
    expect(() => run({ type: "unlockTransaction", id: find(-3000).id, version: 0 })).toThrow(/changed|stale|conflict/i);
  });
});

describe("a past statement on an account with a bank balance", () => {
  // The bank says 500.00 on 12-02: 550.00 before the 20.00 on 12-01 and the 30.00 on 12-02.
  const ask = (date: string, balance: number, notCounted?: string[]) => L.statementCheck(id, date, balance, notCounted);
  const ticked = (rowId: string) => [{ id: rowId, version: L.getTransaction(rowId)!.version }];
  const lock = (date: string, balance: number, counted: { id: string; version: number }[] = []) => run({ type: "reconcileStatement", accountId: id, date, balance, counted });
  const adjust = (date: string, balance: number, amount: number, counted: { id: string; version: number }[] = []) =>
    run({ type: "adjustToStatement", accountId: id, date, balance, amount, counted });

  it("locks an earlier date while the account agrees with the bank", () => {
    expect(ask("2026-12-01", 53000)).toMatchObject({ status: "adds_up", canReconcile: true });
    lock("2026-12-01", 53000);
    expect([find(-2000).cleared, find(-3000).cleared]).toEqual(["reconciled", "cleared"]);
    expect(check().agrees).toBe(true);
  });

  it("refuses to lock while the account is off", () => {
    sync([], 40000, "2026-12-03");
    expect(ask("2026-12-01", 53000)).toMatchObject({ status: "adds_up", canReconcile: false });
    expect(() => lock("2026-12-01", 53000)).toThrow(/off from the bank/);
  });

  it("refuses to clear a ticked row that would put the account off", () => {
    const typed = type("2026-12-01", -450, "Kiosk");
    expect(ask("2026-12-01", 52550, [])).toMatchObject({ status: "adds_up", canReconcile: false });
    expect(() => lock("2026-12-01", 52550, ticked(typed))).toThrow(/off from the bank/);
    lock("2026-12-01", 53000);
    expect(L.getTransaction(typed)!.cleared).toBe("uncleared");
  });

  it("offers an adjustment that also settles the bank's difference", () => {
    sync([], 49100, "2026-12-02");
    expect(ask("2026-12-02", 49100).adjustment).toEqual({ date: "2026-12-02", amount: -900 });
    adjust("2026-12-02", 49100, -900);
    expect(check().agrees).toBe(true);
    lock("2026-12-02", 49100);
  });

  it("offers none that would put an agreeing account off, or leave one off", () => {
    expect(ask("2026-12-01", 52100).adjustment).toBeNull();
    expect(() => adjust("2026-12-01", 52100, -900)).toThrow(/off from the bank/);
    sync([], 49100, "2026-12-02");
    expect(ask("2026-12-02", 48000).adjustment).toBeNull();
  });

  it("offers none dated after the bank's balance, which can't vouch for it", () => {
    sync([], 49100, "2026-12-02");
    expect(ask("2026-12-05", 49100).adjustment).toBeNull();
  });

  it("offers none on an agreeing account whose later row happens to equal the difference", () => {
    // Pay on 12-01 and again on 12-05, after the date of the bank's balance.
    type("2026-12-01", 900, "Pay", { cleared: "cleared" });
    sync([], 50900, "2026-12-02");
    type("2026-12-05", 900, "Pay", { cleared: "cleared" });
    expect(check().agrees).toBe(true);
    expect(ask("2026-12-01", 53000)).toMatchObject({ status: "off", adjustment: null });
    expect(() => adjust("2026-12-01", 53000, -900)).toThrow(/off from the bank/);
  });

  it("offers none that would be off on its own until the ticked rows are locked", () => {
    const typed = type("2026-12-01", -450, "Kiosk");
    expect(ask("2026-12-01", 53000, [])).toMatchObject({ status: "off", adjustment: null });
    expect(() => adjust("2026-12-01", 53000, 450, ticked(typed))).toThrow(/off from the bank/);
  });
});
