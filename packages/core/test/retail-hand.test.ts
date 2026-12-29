import { describe, expect, it } from "vitest";
import { findOrderTransactions, importRetailOrders, Ledger, listRetailOrders, openDb, orderMatched, q, type RetailItem, type RetailOrder } from "../src/index.ts";

const item = (name: string, amount: number): RetailItem => ({ name, quantity: 1, amount, total: null });
const order = (orderRef: string, total: number, items: RetailItem[], over: Partial<RetailOrder> = {}): RetailOrder => ({
  orderRef, date: "2026-03-02", total, tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false, items, raw: [{ "order id": orderRef }], ...over,
});
const LAMP = [item("Lamp", 2000), item("Ruler", 1000)];

function setup() {
  const l = new Ledger(openDb(":memory:"));
  const { id: account } = l.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as { id: string };
  let n = 0;
  /** A bank row. Its payee isn't the store's, so the matcher never links it by itself. */
  const bank = (amount: number, over: { date?: string; description?: string; externalId?: string; pending?: boolean } = {}) => {
    const externalId = over.externalId ?? String(++n);
    l.importBatch({ source: "test", accounts: [{ accountId: account, transactions: [{ externalId, date: over.date ?? "2026-03-04", amount, description: over.description ?? "CORNER SHOP", pending: over.pending ?? false }] }] });
    return q.get(l.db, "SELECT t.id FROM transactions t JOIN imported_records r ON r.transaction_id = t.id WHERE r.external_id = ?", externalId)!.id as string;
  };
  const orders = (list: RetailOrder[]) => importRetailOrders(l, { retailer: "amazon", orders: list, refunds: [] });
  const category = (name: string) => (l.execute({ type: "createCategory", name, parentId: null }).result as { id: string }).id;
  const orderId = (ref = "112-1") => q.get(l.db, "SELECT id FROM retail_orders WHERE order_ref = ?", ref)!.id as string;
  const match = (txId: string, ref = "112-1", version = l.getTransaction(txId)!.version) => l.execute({ type: "matchOrder", orderId: orderId(ref), transactionId: txId, version });
  return { l, account, bank, orders, category, orderId, match };
}

const charges = (l: Ledger) => q.all(l.db, "SELECT c.kind, c.state, c.amount, c.transaction_id, (SELECT COUNT(*) FROM retail_charge_items i WHERE i.charge_id = c.id) AS items FROM retail_charges c WHERE state != 'dismissed' ORDER BY rowid");
const proposal = (l: Ledger, id: string) => l.listProposals().find((p) => p.transactionId === id);
const parts = (l: Ledger, id: string) => (proposal(l, id)!.parts ?? []).map((p) => p.amount).sort((a, b) => a - b);
const paidOrder = (s: ReturnType<typeof setup>, txId: string) =>
  q.get(s.l.db, "SELECT o.order_ref FROM retail_charges c JOIN retail_orders o ON o.id = c.order_id WHERE c.transaction_id = ? AND c.state != 'dismissed'", txId)!.order_ref;
/** Two things the user has taught, so a match suggests a split between them. */
function taught(s: ReturnType<typeof setup>) {
  for (const [key, name] of [["lamp", "Home"], ["ruler", "School"]]) {
    q.run(s.l.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES (?, 'amazon', ?, ?, 'earlier', '2026-01-01')", key, key, s.category(name));
  }
}

describe("matching an order by hand", () => {
  it("shares any amount over the items to the cent, above and below the order's", () => {
    for (const amount of [-3101, -2899]) {
      const s = setup();
      taught(s);
      s.orders([order("112-1", 3000, LAMP)]);
      const id = s.bank(amount);
      expect(charges(s.l)).toEqual([]);
      s.match(id);
      expect(charges(s.l)).toEqual([{ kind: "hand", state: "suggested", amount, transaction_id: id, items: 2 }]);
      expect(parts(s.l, id).reduce((a, b) => a + b, 0)).toBe(amount);
      expect(parts(s.l, id)).toHaveLength(2);
      // Waits for review: not matched until approved.
      expect(orderMatched(s.l.db, s.orderId())).toBe(false);
      s.l.execute({ type: "approve", id, version: s.l.getTransaction(id)!.version });
    }
  });

  it("refuses a row the bank changed since it was shown", () => {
    const s = setup();
    s.orders([order("112-1", 3000, LAMP)]);
    const id = s.bank(-2500, { externalId: "a", pending: true });
    const seen = s.l.getTransaction(id)!.version;
    s.bank(-3200, { externalId: "a" });
    expect(() => s.match(id, "112-1", seen)).toThrow("changed since you loaded it");
    expect(charges(s.l)).toEqual([]);
  });

  it("follows a tip that arrives while the match waits", () => {
    const s = setup();
    taught(s);
    s.orders([order("112-1", 3000, LAMP)]);
    const id = s.bank(-3000, { externalId: "a", pending: true, description: "CORNER SHOP" });
    s.match(id);
    s.bank(-3600, { externalId: "a" });
    expect(charges(s.l)).toEqual([{ kind: "hand", state: "suggested", amount: -3600, transaction_id: id, items: 2 }]);
    expect(parts(s.l, id)).toEqual([-2400, -1200]);
  });

  it("releases only a guess on the order, and one undo brings it back", () => {
    const s = setup();
    taught(s);
    const guessed = s.bank(-3000, { description: "AMAZON MKTPL" });
    const right = s.bank(-3050);
    s.orders([order("112-1", 3000, LAMP)]);
    expect(charges(s.l)).toEqual([expect.objectContaining({ kind: "inferred", state: "suggested", transaction_id: guessed })]);
    const before = { parts: parts(s.l, guessed) };
    const { actionId } = s.match(right);
    expect(charges(s.l)).toEqual([expect.objectContaining({ kind: "hand", transaction_id: right })]);
    expect(proposal(s.l, guessed)).toBeUndefined();
    s.l.execute({ type: "undoAction", actionId });
    expect(charges(s.l)).toEqual([expect.objectContaining({ kind: "inferred", state: "suggested", transaction_id: guessed })]);
    expect(parts(s.l, guessed)).toEqual(before.parts);
    expect(proposal(s.l, right)).toBeUndefined();
    expect(s.l.getTransaction(right)!.category_id).toBeNull();
  });

  it("releases a guess on the row for another order", () => {
    const s = setup();
    const id = s.bank(-1500, { description: "AMAZON MKTPL" });
    s.orders([order("112-1", 3000, LAMP), order("112-2", 1500, [item("Pen", 1500)])]);
    s.match(id);
    expect(charges(s.l)).toEqual([expect.objectContaining({ kind: "hand", transaction_id: id, items: 2 })]);
  });

  it("leaves an approved or reconciled row as it is, and accepts at once", () => {
    for (const reconciled of [false, true]) {
      const s = setup();
      s.orders([order("112-1", 3000, LAMP)]);
      const id = s.bank(-3200);
      const cat = s.category("Home");
      s.l.execute({ type: "categorize", id, categoryId: cat, version: s.l.getTransaction(id)!.version });
      s.l.execute({ type: "approve", id, version: s.l.getTransaction(id)!.version });
      if (reconciled) q.run(s.l.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", id);
      const before = s.l.getTransaction(id)!;
      s.match(id);
      expect(s.l.getTransaction(id)).toMatchObject({ version: before.version, category_id: cat });
      expect(charges(s.l)).toEqual([expect.objectContaining({ kind: "hand", state: "accepted", amount: -3200 })]);
      expect(orderMatched(s.l.db, s.orderId())).toBe(true);
      expect(q.all(s.l.db, "SELECT product_key FROM retail_product_categories ORDER BY product_key")).toEqual([{ product_key: "lamp" }, { product_key: "ruler" }]);
    }
  });

  it("refuses a second charge, a transfer, a refund and a starting balance", () => {
    const s = setup();
    s.orders([order("112-1", 3000, LAMP)]);
    const first = s.bank(-2000);
    const second = s.bank(-1000);
    const refund = s.bank(500);
    s.match(first);
    expect(() => s.match(second)).toThrow("already has a charge");
    expect(() => s.match(refund, "112-1")).toThrow();
    const t = setup();
    t.orders([order("112-1", 3000, LAMP)]);
    expect(() => t.match(t.bank(500))).toThrow("only be attached to spending");
    const { id: other } = t.l.execute({ type: "createAccount", name: "Checking", accountType: "checking", startingBalance: -500 }).result as { id: string };
    const start = q.get(t.l.db, "SELECT id FROM transactions WHERE account_id = ? AND is_starting_balance = 1", other)!.id as string;
    expect(() => t.match(start)).toThrow("only be attached to spending");
    const moved = t.bank(-700);
    q.run(t.l.db, "UPDATE transactions SET transfer_state = 'suggested' WHERE id = ?", moved);
    expect(() => t.match(moved)).toThrow("transfer");
  });

  it("is kept when a new copy of the order replaces its items, and let go when the order is cancelled", () => {
    const s = setup();
    taught(s);
    s.orders([order("112-1", 3000, LAMP)]);
    const id = s.bank(-3100);
    s.match(id);
    const done = s.orders([order("112-1", 3000, [item("Lamp", 1500), item("Ruler", 1000), item("Tape", 500)])]);
    expect(charges(s.l)).toEqual([expect.objectContaining({ kind: "hand", state: "suggested", items: 3 })]);
    expect(parts(s.l, id).reduce((a, b) => a + b, 0)).toBe(-3100);
    s.l.execute({ type: "undoBatch", batchId: done.batchId! });
    expect(charges(s.l)).toEqual([expect.objectContaining({ kind: "hand", state: "suggested", items: 2 })]);
    s.orders([order("112-1", 3000, LAMP, { cancelled: true })]);
    expect(charges(s.l)).toEqual([]);
    expect(proposal(s.l, id)).toBeUndefined();
  });

  it("goes with its order's import when that is undone", () => {
    const s = setup();
    const added = s.orders([order("112-1", 3000, LAMP)]);
    s.match(s.bank(-3100));
    s.l.execute({ type: "undoBatch", batchId: added.batchId! });
    expect(charges(s.l)).toEqual([]);
  });

  it("is taken off with Not this order, and can be attached again", () => {
    const s = setup();
    s.orders([order("112-1", 3000, LAMP)]);
    const id = s.bank(-3100);
    s.match(id);
    const [c] = listRetailOrders(s.l.db)[0].charges;
    s.l.execute({ type: "dismissOrderMatch", chargeId: c.chargeId, version: c.version });
    expect(charges(s.l)).toEqual([]);
    s.match(id);
    expect(charges(s.l)).toHaveLength(1);
  });

  const act = (s: ReturnType<typeof setup>, command: Parameters<Ledger["execute"]>[0]) => s.l.execute(command).actionId;
  const undo = (s: ReturnType<typeof setup>, actionId: string) => act(s, { type: "undoAction", actionId });
  const version = (s: ReturnType<typeof setup>, id: string) => s.l.getTransaction(id)!.version;
  const notThis = (s: ReturnType<typeof setup>) => {
    const [c] = listRetailOrders(s.l.db).find((o) => o.id === s.orderId())!.charges;
    return act(s, { type: "dismissOrderMatch", chargeId: c.chargeId, version: c.version });
  };
  const on = (s: ReturnType<typeof setup>) => charges(s.l).map((c) => [c.transaction_id, c.state]);
  /** An order and two rows either could be. */
  const two = () => {
    const s = setup();
    s.orders([order("112-1", 3000, LAMP), order("112-2", 900, [item("Pen", 900)])]);
    return { s, a: s.bank(-3100), b: s.bank(-3200) };
  };

  it("keeps one charge to an order when an undo or redo brings an earlier one back", () => {
    for (const release of ["delete", "dismiss", "redo"]) {
      const { s, a, b } = two();
      const first = s.match(a).actionId;
      const gone = release === "delete" ? act(s, { type: "deleteTransactions", rows: [{ id: a, version: version(s, a) }] }) : release === "dismiss" ? notThis(s) : undo(s, first);
      expect(on(s)).toEqual([]);
      s.match(b);
      undo(s, gone);
      expect(on(s)).toEqual([[b, "suggested"]]);
      expect(proposal(s.l, a)).toBeUndefined();
    }
  });

  it("lets an accepted charge that an undo brings back stand, for its order and for its row", () => {
    const { s, a, b } = two();
    act(s, { type: "approve", id: a, version: version(s, a) });
    s.match(a);
    const gone = notThis(s);
    s.match(b);
    undo(s, gone);
    expect(on(s)).toEqual([[a, "accepted"]]);

    const t = two();
    act(t.s, { type: "approve", id: t.a, version: version(t.s, t.a) });
    t.s.match(t.a);
    const taken = notThis(t.s);
    act(t.s, { type: "unapprove", id: t.a, version: version(t.s, t.a) });
    t.s.match(t.a, "112-2");
    undo(t.s, taken);
    expect(on(t.s)).toEqual([[t.a, "accepted"]]);
    expect(paidOrder(t.s, t.a)).toBe("112-1");
  });

  it("drops the automatic guess an undo brings back beside a match by hand", () => {
    for (const release of ["delete", "dismiss"]) {
      const s = setup();
      s.orders([order("112-1", 3000, LAMP)]);
      const guessed = s.bank(-3000, { description: "AMAZON MKTPL" });
      const right = s.bank(-3050);
      const gone = release === "delete" ? act(s, { type: "deleteTransactions", rows: [{ id: guessed, version: version(s, guessed) }] }) : notThis(s);
      s.match(right);
      undo(s, gone);
      expect(on(s)).toEqual([[right, "suggested"]]);
      expect(proposal(s.l, guessed)).toBeUndefined();
    }
  });

  it("keeps a refund the user accepted, through an undo and redo too", () => {
    const s = setup();
    const refund = s.bank(500, { description: "AMAZON MKTPL" });
    importRetailOrders(s.l, { retailer: "amazon", orders: [order("112-1", 3000, LAMP)], refunds: [{ orderRef: "112-1", date: "2026-03-04", amount: 500 }] });
    act(s, { type: "categorize", id: refund, version: version(s, refund), categoryId: s.category("Home") });
    act(s, { type: "approve", id: refund, version: version(s, refund) });
    const accepted = () => q.all(s.l.db, "SELECT transaction_id FROM retail_charges WHERE state = 'accepted' AND amount > 0").map((c) => c.transaction_id);
    expect(accepted()).toEqual([refund]);
    const id = s.bank(-3100);
    const matched = s.match(id).actionId;
    expect(accepted()).toEqual([refund]);
    const back = undo(s, matched);
    expect(accepted()).toEqual([refund]);
    undo(s, back);
    expect(accepted()).toEqual([refund]);
  });

  it("lets go of a match whose account leaves the budget, also by a redo, and undo brings it back", () => {
    const s = setup();
    s.orders([order("112-1", 3000, LAMP)]);
    const id = s.bank(-3100);
    const card = () => q.get(s.l.db, "SELECT version FROM accounts WHERE id = ?", s.account)!.version as number;
    const tracking = () => act(s, { type: "updateAccount", id: s.account, version: card(), onBudget: false });
    const off = tracking();
    const back = undo(s, off);
    s.match(id);
    const redone = undo(s, back);
    expect(on(s)).toEqual([]);
    undo(s, redone);
    expect(on(s)).toEqual([[id, "suggested"]]);
    tracking();
    expect(on(s)).toEqual([]);
  });

  it("accepts a waiting match when a redo leaves its row approved", () => {
    const { s, a } = two();
    const approved = act(s, { type: "approve", id: a, version: version(s, a) });
    const back = undo(s, approved);
    s.match(a);
    undo(s, back);
    expect(s.l.getTransaction(a)!.approved).toBe(true);
    expect(on(s)).toEqual([[a, "accepted"]]);
  });

  it("comes back when a delete or a redo is undone, and when the match itself is redone", () => {
    const { s, a } = two();
    const matched = s.match(a).actionId;
    undo(s, undo(s, matched));
    expect(on(s)).toEqual([[a, "suggested"]]);
    const deleted = act(s, { type: "deleteTransactions", rows: [{ id: a, version: version(s, a) }] });
    expect(on(s)).toEqual([]);
    undo(s, deleted);
    expect(on(s)).toEqual([[a, "suggested"]]);
    const b = s.bank(-3100, { date: "2026-03-05" });
    const merged = act(s, { type: "mergeTransactions", keepId: b, keepVersion: version(s, b), dropId: a, dropVersion: version(s, a) });
    expect(on(s)).toEqual([]);
    undo(s, merged);
    expect(on(s)).toEqual([[a, "suggested"]]);
  });

  it("comes back when the import that made its row a transfer is undone", () => {
    const { s, a } = two();
    s.match(a);
    const { id: other } = s.l.execute({ type: "createAccount", name: "Checking", accountType: "checking" }).result as { id: string };
    const side = (amount: number, to: number) => ({ date: "2026-03-04", amount, payee: "Transfer", memo: null, cleared: "cleared" as const, transferTo: to, raw: { account: "Card", lines: [] as string[] } });
    const done = s.l.importHistory({
      origin: "ynab",
      leftovers: "leave",
      accounts: [{ accountId: s.account, rows: [side(-3100, 1)] }, { accountId: other, rows: [side(3100, 0)] }],
    });
    expect(s.l.getTransaction(a)!.transfer_peer_id).not.toBeNull();
    expect(on(s)).toEqual([]);
    act(s, { type: "undoBatch", batchId: done.batchId! });
    expect(on(s)).toEqual([[a, "suggested"]]);
  });

  it("offers the same amount first, then the nearest, and searches by payee or amount", () => {
    const s = setup();
    s.orders([order("112-1", 3000, LAMP)]);
    const far = s.bank(-3000, { date: "2026-03-20" });
    const near = s.bank(-3400, { date: "2026-03-03" });
    const old = s.bank(-1234, { date: "2025-11-01", description: "HARBOR STORE" });
    s.bank(900);
    const found = (text?: string) => findOrderTransactions(s.l.db, s.orderId(), text).map((x) => x.transactionId);
    expect(found()).toEqual([far, near]);
    expect(found("harbor")).toEqual([old]);
    expect(found("12")).toEqual([old]);
    expect(found("$34.00")).toEqual([near]);
  });
});
