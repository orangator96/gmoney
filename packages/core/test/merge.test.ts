import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, Ledger, openDb, type Command } from "../src/index.ts";

let L: Ledger;
let acct: string;
let food: string;
let fuel: string;
const run = (c: Command) => L.execute(c, "user").result as any;
const rows = (accountId = acct) => L.listTransactions({ accountId }).filter((t) => !t.is_starting_balance);
const row = (id: string) => L.getTransaction(id)!;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = run({ type: "createAccount", name: "Checking" }).id;
  const top = run({ type: "createCategory", parentId: null, name: "Things" }).id;
  food = run({ type: "createCategory", parentId: top, name: "Meals" }).id;
  fuel = run({ type: "createCategory", parentId: top, name: "Fuel" }).id;
});

const bank = (externalId: string, over: { amount?: number; date?: string; description?: string; pending?: boolean; accountId?: string } = {}) => {
  const { accountId = acct, amount = -1500, date = "2026-11-05", description = "CARD PAYMENT", pending = false } = over;
  const before = new Set(rows(accountId).map((t) => t.id));
  L.importBatch({ source: `test:${externalId}`, accounts: [{ accountId, transactions: [{ externalId, amount, date, description, pending }] }] });
  return rows(accountId).find((t) => !before.has(t.id))!.id;
};
/** Two rows the bank sent far enough apart that gmoney asked nothing about them. */
const pair = () => [bank("a", { date: "2026-11-05" }), bank("b", { date: "2026-11-20" })] as const;
const merge = (keepId: string, dropId: string) => run({ type: "mergeTransactions", keepId, keepVersion: row(keepId).version, dropId, dropVersion: row(dropId).version });
const categorize = (id: string, categoryId: string) => run({ type: "categorize", id, version: row(id).version, categoryId });
const approve = (id: string) => run({ type: "approve", id, version: row(id).version });

describe("merging two transactions the person picked", () => {
  it("keeps one, with both bank records, and undo brings both back", () => {
    const [a, b] = pair();
    const { actionId } = L.execute({ type: "mergeTransactions", keepId: a, keepVersion: row(a).version, dropId: b, dropVersion: row(b).version }, "user");
    expect(rows().map((t) => t.id)).toEqual([a]);
    expect(row(a)).toMatchObject({ date: "2026-11-05", amount: -1500 });
    expect(L.db.prepare("SELECT COUNT(*) AS n FROM imported_records WHERE transaction_id = ?").get(a)!.n).toBe(2);
    run({ type: "undoAction", actionId });
    expect(rows().map((t) => t.id).sort()).toEqual([a, b].sort());
  });

  it("stays merged when the same rows are sent again", () => {
    const [a, b] = pair();
    merge(a, b);
    for (const [id, date] of [["a", "2026-11-05"], ["b", "2026-11-20"]] as const) {
      L.importBatch({ source: `test:${id}`, accounts: [{ accountId: acct, transactions: [{ externalId: id, amount: -1500, date, description: "CARD PAYMENT", pending: false }] }] });
    }
    expect(rows()).toHaveLength(1);
  });

  it("copies over what only the removed row had", () => {
    const [a, b] = pair();
    categorize(b, food);
    run({ type: "setMemo", id: b, version: row(b).version, memo: "shared" });
    run({ type: "setPayee", id: b, version: row(b).version, payee: "Corner Shop" });
    approve(b);
    merge(a, b);
    expect(row(a)).toMatchObject({ category_id: food, category_source: "user", memo: "shared", payee: "Corner Shop", approved: true });
  });

  it("never replaces what the kept row already says, and takes no approval for something else", () => {
    const [a, b] = pair();
    categorize(a, food);
    run({ type: "setMemo", id: a, version: row(a).version, memo: "mine" });
    categorize(b, fuel);
    run({ type: "setMemo", id: b, version: row(b).version, memo: "theirs" });
    approve(b);
    merge(a, b);
    expect(row(a)).toMatchObject({ category_id: food, memo: "mine", approved: false });
  });

  it("brings a split along", () => {
    const [a, b] = pair();
    run({ type: "split", id: b, version: row(b).version, splits: [{ categoryId: food, amount: -1000 }, { categoryId: fuel, amount: -500 }] });
    merge(a, b);
    expect(row(a).splits.map((s) => s.amount).sort((x, y) => x - y)).toEqual([-1000, -500]);
  });

  it("takes the posted row's facts over a pending one kept", () => {
    const a = bank("a", { pending: true, date: "2026-11-05" });
    const b = bank("b", { date: "2026-11-20", description: "CARD PAYMENT POSTED" });
    merge(a, b);
    expect(row(a)).toMatchObject({ pending: false, date: "2026-11-20", cleared: "cleared" });
  });

  it("hands a transfer link to the kept row", () => {
    const other = run({ type: "createAccount", name: "Savings", accountType: "savings" }).id;
    const [a, b] = pair();
    const c = bank("c", { accountId: other, amount: 1500, date: "2026-12-01", description: "DEPOSIT" });
    run({ type: "linkTransfer", id: b, otherId: c });
    merge(a, b);
    expect(row(a).transfer_peer_id).toBe(c);
    expect(row(c).transfer_peer_id).toBe(a);
  });

  it("refuses what would lose money, a link or a reconciled row", () => {
    const [a, b] = pair();
    const other = run({ type: "createAccount", name: "Savings", accountType: "savings" }).id;
    expect(() => merge(a, a)).toThrow(/different/);
    expect(() => merge(a, bank("o", { accountId: other }))).toThrow(/same account/);
    expect(() => merge(a, bank("d", { amount: -1501, date: "2026-12-01" }))).toThrow(/amounts differ/);
    expect(() => merge(bank("p1", { pending: true, amount: -7 }), bank("p2", { pending: true, amount: -7, date: "2026-12-20" }))).toThrow(/pending/);
    expect(() => run({ type: "mergeTransactions", keepId: a, keepVersion: row(a).version - 1, dropId: b, dropVersion: row(b).version })).toThrow(ConflictError);
    L.db.prepare("UPDATE transactions SET cleared = 'reconciled' WHERE id = ?").run(b);
    expect(() => merge(a, b)).toThrow(/reconciled/);
    merge(b, a);
    expect(row(b).cleared).toBe("reconciled");
  });

  it("copies the same things over when a \"Same as…?\" question is answered with Merge", () => {
    const [a, b] = pair();
    categorize(b, food);
    run({ type: "setMemo", id: b, version: row(b).version, memo: "shared" });
    // The question as an import leaves it: the newer row, asked about against the older one.
    L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, reasons, status, created_at) VALUES ('s1', 'duplicate', ?, ?, 0.9, '[]', 'open', '2026-11-21')").run(b, a);
    run({ type: "acceptSuggestion", suggestionId: "s1" });
    expect(row(a)).toMatchObject({ category_id: food, memo: "shared" });
  });

  it("refuses to drop a transfer link, a filing on a transfer, or the bank's row for a typed one", () => {
    const other = run({ type: "createAccount", name: "Savings", accountType: "savings" }).id;
    const [a, b] = pair();
    const c = bank("c", { accountId: other, amount: 1500, date: "2026-12-01", description: "DEPOSIT" });
    approve(a);
    run({ type: "linkTransfer", id: b, otherId: c });
    expect(() => merge(a, b)).toThrow(/transfer/);
    categorize(a, food);
    expect(() => merge(b, a)).toThrow(/takes no category/);
    const typed = run({ type: "addTransaction", accountId: acct, date: "2026-11-06", amount: -1500, payee: "Typed" }).id;
    const d = bank("d", { date: "2026-12-10" });
    expect(() => merge(typed, d)).toThrow(/from your bank/);
  });

  it("stays pending when only a typed row says otherwise", () => {
    const a = bank("a", { pending: true });
    const typed = run({ type: "addTransaction", accountId: acct, date: "2026-11-20", amount: -1500, payee: "Typed" }).id;
    merge(a, typed);
    expect(row(a)).toMatchObject({ pending: true, date: "2026-11-05" });
  });

  it("copies a guess as a guess, which alone doesn't make the row the person's", () => {
    run({ type: "createRule", pattern: "SECOND", matchType: "contains", categoryId: food });
    const a = bank("a", { description: "ALPHA" });
    const b = bank("b", { date: "2026-11-20", description: "SECOND" });
    merge(a, b);
    expect(row(a)).toMatchObject({ category_id: food, category_source: "rule", user_touched: false });
  });

  it("puts no guess on a row the person said is from before its history", () => {
    run({ type: "createRule", pattern: "SECOND", matchType: "contains", categoryId: food });
    const a = bank("a", { description: "ONLINE TRANSFER TO SAVINGS" });
    const b = bank("b", { date: "2026-11-20", description: "SECOND" });
    run({ type: "createAccount", name: "Savings", accountType: "savings" });
    run({ type: "setTransferWait", id: a, version: row(a).version, until: "history" });
    merge(a, b);
    expect(row(a)).toMatchObject({ category_id: null, transfer_state: "before_history" });
  });

  it("keeps the payee the person chose through a later rule", () => {
    const [a, b] = pair();
    run({ type: "setPayee", id: b, version: row(b).version, payee: "Mine" });
    merge(a, b);
    run({ type: "createRule", pattern: "CARD", matchType: "contains", categoryId: food, payee: "Other" });
    L.reguessPayees([row(a).payee_id!]);
    expect(row(a).payee).toBe("Mine");
  });

  it("leaves no third row asked about once a transfer link moves over", () => {
    const other = run({ type: "createAccount", name: "Savings", accountType: "savings" }).id;
    const [a, b] = pair();
    const x = bank("x", { accountId: other, amount: 1500, date: "2026-11-07", description: "MISC CREDIT" });
    const c = bank("c", { accountId: other, amount: 1500, date: "2026-12-01", description: "DEPOSIT" });
    run({ type: "linkTransfer", id: b, otherId: c });
    L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, reasons, status, created_at) VALUES ('t1', 'transfer', ?, ?, 0.7, '[]', 'open', '2026-11-21')").run(a, x);
    L.db.prepare("UPDATE transactions SET transfer_state = 'suggested' WHERE id IN (?, ?)").run(a, x);
    merge(a, b);
    expect(row(a).transfer_peer_id).toBe(c);
    expect(row(x).transfer_state).not.toBe("suggested");
  });

  it("takes no approval over a split suggestion still open on the kept row", () => {
    const [a, b] = pair();
    approve(b);
    L.execute({ type: "proposeSuggestions", origin: { kind: "mcp", name: "Test" }, items: [{ kind: "split", transactionId: a, parts: [{ categoryId: food, amount: -1000 }, { categoryId: fuel, amount: -500 }], reason: "x" }] }, "user:u1/token:t1");
    merge(a, b);
    expect(row(a).approved).toBe(false);
  });

  it("keeps an approved row's payee, and takes no approval of another payee", () => {
    const name = (id: string, payee: string) => run({ type: "setPayee", id, version: row(id).version, payee });
    const [a, b] = pair();
    approve(a);
    const was = row(a).payee;
    name(b, "Mine");
    merge(a, b);
    expect(row(a)).toMatchObject({ payee: was, approved: true });

    const c = bank("c", { date: "2026-12-05", description: "ALPHA", amount: -7 });
    const d = bank("d", { date: "2026-12-25", description: "BETA", amount: -7 });
    name(c, "Kept Name");
    approve(d);
    merge(c, d);
    expect(row(c)).toMatchObject({ payee: "Kept Name", approved: false });
  });

  it("takes the approved payee along with the approval", () => {
    const c = bank("c", { description: "ALPHA" });
    const d = bank("d", { date: "2026-11-20", description: "BETA" });
    approve(d);
    merge(c, d);
    expect(row(c)).toMatchObject({ payee: row(d)?.payee ?? "Beta", approved: true });
  });

  it("won't keep a typed row over one the starting balance was worked out from, even once a file matched it", () => {
    const send = (source: string, externalId: string, date: string, extra: object = {}, amount = -1500, description = "SHOP") =>
      L.importBatch({ source, accounts: [{ accountId: acct, transactions: [{ externalId, date, amount, description, pending: false }], ...extra }] });
    send("file:csv:x", "f1", "2026-11-05");
    send("simplefin:1", "s9", "2026-12-03", { balance: 100000, balanceDate: "2026-12-05", window: { start: "2026-12-01", end: "2026-12-05" } }, -100);
    const counted = rows().find((t) => t.date === "2026-11-05")!.id;
    const typed = run({ type: "addTransaction", accountId: acct, date: "2026-11-20", amount: -1500, payee: "Zeta" }).id;
    send("file:ofx:y", "o1", "2026-11-20", {}, -1500, "ZETA");
    expect(() => merge(typed, counted)).toThrow(/starting balance/);
  });
});
