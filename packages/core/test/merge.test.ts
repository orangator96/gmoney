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
});
