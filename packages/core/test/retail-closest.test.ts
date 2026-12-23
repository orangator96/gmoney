import { describe, expect, it } from "vitest";
import { ConflictError, importRetailOrders, Ledger, listRetailOrders, matchRetail, openDb, orderMatched, q, retailChargesToReview, type RetailItem, type RetailOrder } from "../src/index.ts";

// The closest match: an order offered for a row already decided (docs/specs/2026-12-23-closest-match).

const item = (name: string, amount: number, over: Partial<RetailItem> = {}): RetailItem => ({ name, quantity: 1, amount, total: null, ...over });
const order = (orderRef: string, total: number, items: RetailItem[], over: Partial<RetailOrder> = {}): RetailOrder => ({
  orderRef, date: "2026-03-02", total, tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false, items, raw: [{ "order id": orderRef }], ...over,
});
const lamp = () => order("112-1", 3000, [item("Lamp", 2000), item("Ruler", 1000)]);

function setup() {
  const l = new Ledger(openDb(":memory:"));
  const { id: account } = l.execute({ type: "createAccount", name: "Blue Card", accountType: "credit" }).result as { id: string };
  q.run(l.db, "UPDATE accounts SET last4 = '1111' WHERE id = ?", account);
  let n = 0;
  const bank = (amount: number, date = "2026-03-04") => {
    const externalId = String(++n);
    l.importBatch({ source: "test", accounts: [{ accountId: account, transactions: [{ externalId, date, amount, description: "AMAZON MKTPL*AB12CD34", pending: false }] }] });
    return q.get(l.db, "SELECT t.id FROM transactions t JOIN imported_records r ON r.transaction_id = t.id WHERE r.external_id = ?", externalId)!.id as string;
  };
  const orders = (list: RetailOrder[], refunds: { orderRef: string; date: string; amount: number }[] = []) => importRetailOrders(l, { retailer: "amazon", orders: list, refunds });
  const category = (name: string) => (l.execute({ type: "createCategory", name, parentId: null }).result as { id: string }).id;
  const tx = (id: string) => l.getTransaction(id)!;
  /** A purchase the user has filed and approved before its order arrives. */
  const approved = (amount: number, categoryId = category("Home"), date?: string) => {
    const id = bank(amount, date);
    l.execute({ type: "categorize", id, version: tx(id).version, categoryId });
    l.execute({ type: "approve", id, version: tx(id).version });
    return id;
  };
  return { l, account, bank, orders, category, tx, approved };
}

const charges = (l: Ledger) => q.all(l.db, "SELECT * FROM retail_charges WHERE state != 'dismissed' AND transaction_id IS NOT NULL ORDER BY amount, rowid");
const learned = (l: Ledger) => q.all(l.db, "SELECT product_key, category_id FROM retail_product_categories ORDER BY product_key");
const listing = (l: Ledger, ref = "112-1") => listRetailOrders(l.db).find((o) => o.orderRef === ref)!;
const offered = (l: Ledger, id: string) => l.transactionDetail(id)!.possibleOrder!;
const events = (l: Ledger) => q.get(l.db, "SELECT COUNT(*) AS n FROM events")!.n as number;
const attach = (l: Ledger, id: string) => l.execute({ type: "attachOrder", chargeId: offered(l, id).chargeId, version: offered(l, id).version });
const status = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ConflictError ? "conflict" : (e as { code?: string }).code;
  }
  return "ok";
};

describe("closest match", () => {
  it("offers an approved row without matching it", () => {
    const { l, orders, approved, tx } = setup();
    const id = approved(-3000);
    orders([lamp()]);
    expect(charges(l)).toMatchObject([{ state: "candidate", proposal_id: null, transaction_id: id }]);
    expect(listing(l)).toMatchObject({ status: "open", charges: [], needsPrices: false });
    expect(listing(l).closest).toMatchObject([{ transactionId: id, date: "2026-03-04", amount: -3000, approved: true, account: "Blue Card", accountLast4: "1111" }]);
    expect(tx(id)).toMatchObject({ possible_order: true, store_order: null });
    expect(l.transactionDetail(id)).toMatchObject({ order: null, possibleOrder: { state: "candidate", orders: [{ orderRef: "112-1", items: [{ name: "Lamp" }, { name: "Ruler" }] }] } });
    expect(orderMatched(l.db, listing(l).id)).toBe(false);
    expect(retailChargesToReview(l.db)).toBe(0);
    expect(l.listProposals()).toEqual([]);
    expect(l.transactionDetail(id)!.history.filter((h) => h.kind.startsWith("order"))).toEqual([]);
    const before = events(l);
    matchRetail(l);
    expect(events(l)).toBe(before);
  });

  it("gives the account on a matched charge, and no offer for a row not decided", () => {
    const { l, bank, orders, tx } = setup();
    const id = bank(-3000);
    orders([lamp()]);
    expect(listing(l)).toMatchObject({ closest: [], charges: [{ state: "suggested", account: "Blue Card", accountLast4: "1111" }] });
    expect(tx(id).possible_order).toBe(false);
    expect(l.transactionDetail(id)!.possibleOrder).toBeNull();
  });

  it("attaches without writing the row, teaches its category, and undo and redo go with it", () => {
    const { l, orders, approved, category, tx } = setup();
    const home = category("Home");
    const id = approved(-3000, home);
    l.execute({ type: "setMemo", id, version: tx(id).version, memo: "for the desk" });
    orders([lamp()]);
    const row = () => q.get(l.db, "SELECT * FROM transactions WHERE id = ?", id);
    const before = row();
    const { actionId } = attach(l, id);
    expect(row()).toEqual(before);
    expect(listing(l)).toMatchObject({ status: "matched", closest: [], charges: [{ transactionId: id, state: "accepted" }] });
    expect(tx(id)).toMatchObject({ possible_order: false, store_order: { suggested: false, items: ["Lamp", "Ruler"] } });
    expect(learned(l)).toEqual([{ product_key: "lamp", category_id: home }, { product_key: "ruler", category_id: home }]);
    expect(l.transactionDetail(id)!.history.at(-1)).toMatchObject({ kind: "order_accepted", orders: ["112-1"], attached: true });

    const undo = l.execute({ type: "undoAction", actionId });
    expect(row()).toEqual(before);
    expect(charges(l)).toMatchObject([{ state: "candidate" }]);
    expect(learned(l)).toEqual([]);

    l.execute({ type: "undoAction", actionId: undo.actionId });
    expect(charges(l)).toMatchObject([{ state: "accepted" }]);
    expect(learned(l)).toHaveLength(2);
  });

  it("teaches nothing from a row that isn't approved, or is split", () => {
    const unapproved = setup();
    const a = unapproved.bank(-3000);
    unapproved.l.execute({ type: "categorize", id: a, version: unapproved.tx(a).version, categoryId: unapproved.category("Home") });
    unapproved.orders([lamp()]);
    expect(listing(unapproved.l).closest).toMatchObject([{ approved: false }]);
    attach(unapproved.l, a);
    expect([charges(unapproved.l)[0].state, learned(unapproved.l)]).toEqual(["accepted", []]);

    const split = setup();
    const b = split.bank(-3000);
    split.l.execute({ type: "split", id: b, version: split.tx(b).version, splits: [{ categoryId: split.category("Home"), amount: -2000 }, { categoryId: split.category("School"), amount: -1000 }] });
    split.l.execute({ type: "approve", id: b, version: split.tx(b).version });
    split.orders([lamp()]);
    attach(split.l, b);
    expect([charges(split.l)[0].state, learned(split.l)]).toEqual(["accepted", []]);
  });

  it("refuses a stale, changed, already paid or gone offer", () => {
    const { l, orders, approved, category } = setup();
    const id = approved(-3000);
    orders([lamp()]);
    const { chargeId, version } = offered(l, id);
    const run = (v = version) => status(() => l.execute({ type: "attachOrder", chargeId, version: v }));
    expect(run(version + 1)).toBe("conflict");
    q.run(l.db, "UPDATE transactions SET amount = -3100 WHERE id = ?", id);
    expect(run()).toBe("conflict");
    q.run(l.db, "UPDATE transactions SET amount = -3000 WHERE id = ?", id);
    q.run(l.db, "INSERT INTO retail_charges (id, retailer, order_id, date, amount, kind, transaction_id, state, created_at, updated_at) SELECT 'other', retailer, order_id, date, amount, kind, ?, 'accepted', created_at, updated_at FROM retail_charges WHERE id = ?", approved(-3000, category("Other"), "2026-07-01"), chargeId);
    expect(run()).toBe("conflict");
    q.run(l.db, "DELETE FROM retail_charges WHERE id = 'other'");
    expect(run()).toBe("ok");
    expect(run()).toBe("not_found");
  });

  it("remembers Not this one, through the next run, and Undo brings the offer back", () => {
    const { l, orders, approved, tx } = setup();
    const id = approved(-3000);
    orders([lamp()]);
    const { chargeId, version } = offered(l, id);
    const { actionId } = l.execute({ type: "dismissOrderMatch", chargeId, version });
    matchRetail(l);
    expect([charges(l), tx(id).possible_order, listing(l).closest]).toEqual([[], false, []]);
    l.execute({ type: "undoAction", actionId });
    expect(charges(l)).toMatchObject([{ state: "candidate" }]);
  });

  it("is released by approving a rival suggestion, and that Undo brings it back", () => {
    const { l, bank, orders, approved, category, tx } = setup();
    q.run(l.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES ('seed', 'amazon', 'lamp', ?, 'earlier', '2026-01-01')", category("Home"));
    const id = bank(-3000);
    orders([order("112-1", 3000, [item("Lamp", 3000)])]);
    // The matcher never plans two payments of one thing, so the rival is written here.
    const other = approved(-3000, category("School"), "2026-07-01");
    q.run(l.db, "INSERT INTO retail_charges (id, retailer, order_id, date, amount, kind, transaction_id, state, created_at, updated_at) SELECT 'rival', retailer, order_id, date, amount, kind, ?, 'candidate', created_at, updated_at FROM retail_charges", other);
    const { actionId } = l.execute({ type: "approve", id, version: tx(id).version });
    expect(charges(l)).toMatchObject([{ state: "accepted", transaction_id: id }]);
    l.execute({ type: "undoAction", actionId });
    expect(charges(l).map((c) => [c.transaction_id, c.state]).sort()).toEqual([[id, "suggested"], [other, "candidate"]].sort());
  });

  it("offers nothing when two things fit", () => {
    const { l, orders, approved, category } = setup();
    const home = category("Home");
    approved(-3000, home);
    approved(-3000, home, "2026-03-05");
    orders([lamp()]);
    expect(charges(l)).toEqual([]);
  });

  it("swaps with a suggestion when the row becomes decided or stops being so", () => {
    const { l, bank, orders, category } = setup();
    q.run(l.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES ('seed', 'amazon', 'lamp', ?, 'earlier', '2026-01-01')", category("Home"));
    const id = bank(-3000);
    orders([order("112-1", 3000, [item("Lamp", 3000)])]);
    expect(charges(l)).toMatchObject([{ state: "suggested" }]);
    q.run(l.db, "UPDATE transactions SET approved = 1 WHERE id = ?", id);
    matchRetail(l);
    expect(charges(l)).toMatchObject([{ state: "candidate", proposal_id: null }]);
    expect(l.listProposals()).toEqual([]);
    q.run(l.db, "UPDATE transactions SET approved = 0 WHERE id = ?", id);
    matchRetail(l);
    expect(charges(l)).toMatchObject([{ state: "suggested" }]);
    expect(l.listProposals()).toHaveLength(1);
  });

  it("is planned again when the order changes, and goes with the order import", () => {
    const { l, orders, approved } = setup();
    const id = approved(-3000);
    const first = orders([lamp()]);
    const changed = orders([order("112-1", 3000, [item("Lamp", 3000, { total: 3000 })])]);
    expect(offered(l, id).orders[0].items.map((i) => i.name)).toEqual(["Lamp"]);
    l.execute({ type: "undoBatch", batchId: changed.batchId! });
    l.execute({ type: "undoBatch", batchId: first.batchId! });
    expect(charges(l)).toEqual([]);
  });

  it("goes when the row becomes a transfer, the account is deleted or the bank import undone", () => {
    const transfer = setup();
    const out = transfer.approved(-3000);
    const savings = (transfer.l.execute({ type: "createAccount", name: "Savings", accountType: "savings" }).result as { id: string }).id;
    transfer.orders([lamp()]);
    transfer.l.execute({ type: "markTransfer", id: out, version: transfer.tx(out).version, accountId: savings });
    expect(charges(transfer.l)).toEqual([]);

    const account = setup();
    account.approved(-3000);
    account.orders([lamp()]);
    account.l.execute({ type: "deleteAccount", id: account.account, version: account.l.getAccount(account.account)!.version, confirm: "Blue Card" });
    expect(charges(account.l)).toEqual([]);

    const undone = setup();
    const id = undone.bank(-3000);
    q.run(undone.l.db, "UPDATE transactions SET approved = 1 WHERE id = ?", id);
    undone.orders([lamp()]);
    expect(charges(undone.l)).toMatchObject([{ state: "candidate" }]);
    const batch = q.get(undone.l.db, "SELECT id FROM import_batches WHERE source = 'test'")!.id as string;
    undone.l.execute({ type: "undoBatch", batchId: batch });
    expect(charges(undone.l)).toEqual([]);
  });

  it("offers refunds too, both the file's and the ones it only totals", () => {
    const reported = setup();
    reported.orders([lamp()], [{ orderRef: "112-1", date: "2026-03-10", amount: 1000 }]);
    const id = reported.bank(1000, "2026-03-12");
    q.run(reported.l.db, "UPDATE transactions SET approved = 1 WHERE id = ?", id);
    matchRetail(reported.l);
    expect(charges(reported.l)).toMatchObject([{ state: "candidate", kind: "reported" }]);
    const { chargeId, version } = offered(reported.l, id);
    reported.l.execute({ type: "dismissOrderMatch", chargeId, version });
    expect(q.get(reported.l.db, "SELECT state, transaction_id FROM retail_charges WHERE id = ?", chargeId)).toEqual({ state: "open", transaction_id: null });

    const totalled = setup();
    const back = totalled.bank(1200, "2026-04-01");
    q.run(totalled.l.db, "UPDATE transactions SET approved = 1 WHERE id = ?", back);
    totalled.orders([order("112-2", 3000, [item("Lamp", 3000)], { refunded: 1200 })]);
    expect(charges(totalled.l)).toMatchObject([{ state: "candidate", kind: "inferred" }]);
    attach(totalled.l, back);
    expect([charges(totalled.l)[0].state, learned(totalled.l)]).toEqual(["accepted", []]);
  });
});
