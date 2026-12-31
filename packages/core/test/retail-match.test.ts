import { describe, expect, it } from "vitest";
import { importRetailOrders, Ledger, listRetailOrders, matchRetail, openDb, learnedCategory, orderMatched, q, type RetailItem, type RetailOrder } from "../src/index.ts";

const item = (name: string, amount: number, over: Partial<RetailItem> = {}): RetailItem => ({ name, quantity: 1, amount, total: null, ...over });
const order = (orderRef: string, total: number, items: RetailItem[], over: Partial<RetailOrder> = {}): RetailOrder => ({
  orderRef, date: "2026-03-02", total, tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false, items, raw: [{ "order id": orderRef }], ...over,
});

function setup() {
  const l = new Ledger(openDb(":memory:"));
  const { id: account } = l.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as { id: string };
  let n = 0;
  const bank = (amount: number, over: { date?: string; description?: string; externalId?: string } = {}) => {
    const externalId = over.externalId ?? String(++n);
    l.importBatch({ source: "test", accounts: [{ accountId: account, transactions: [{ externalId, date: over.date ?? "2026-03-04", amount, description: over.description ?? "AMAZON MKTPL*AB12CD34", pending: false }] }] });
    return q.get(l.db, "SELECT t.id FROM transactions t JOIN imported_records r ON r.transaction_id = t.id WHERE r.external_id = ?", externalId)!.id as string;
  };
  const orders = (list: RetailOrder[], refunds: { orderRef: string; date: string; amount: number }[] = []) => importRetailOrders(l, { retailer: "amazon", orders: list, refunds });
  const category = (name: string) => (l.execute({ type: "createCategory", name, parentId: null }).result as { id: string }).id;
  return { l, account, bank, orders, category };
}

const tx = (l: Ledger, id: string) => l.getTransaction(id)!;
const charges = (l: Ledger) => q.all(l.db, "SELECT * FROM retail_charges WHERE state != 'dismissed' AND transaction_id IS NOT NULL ORDER BY amount");
const paid = (l: Ledger, id: string) =>
  q
    .all(l.db, "SELECT i.name FROM retail_charges c JOIN retail_charge_items x ON x.charge_id = c.id JOIN retail_items i ON i.id = x.item_id WHERE c.transaction_id = ? ORDER BY i.name", id)
    .map((r) => r.name);
const matched = (l: Ledger) => q.all(l.db, "SELECT id FROM retail_orders ORDER BY order_ref").map((o) => orderMatched(l.db, o.id as string));
const proposal = (l: Ledger, id: string) => l.listProposals().find((p) => p.transactionId === id);
const learned = (l: Ledger) => q.all(l.db, "SELECT product_key, category_id, COUNT(*) AS count FROM retail_product_categories GROUP BY product_key, category_id ORDER BY product_key, category_id");
const teach = (l: Ledger, key: string, categoryId: string) =>
  q.run(l.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES (?, 'amazon', ?, ?, 'earlier', '2026-01-01')", key, key, categoryId);

describe("matching store orders", () => {
  it("pairs a whole order with its charge, whichever arrives first", () => {
    for (const orderFirst of [true, false]) {
      const { l, bank, orders } = setup();
      const o = () => orders([order("112-1", 3000, [item("Lamp", 2000), item("Ruler", 1000)])]);
      if (orderFirst) o();
      const id = bank(-3000);
      if (!orderFirst) o();
      expect(paid(l, id)).toEqual(["Lamp", "Ruler"]);
      expect(JSON.parse(charges(l)[0].reasons as string)).toEqual(["same amount", "2 days after the order"]);
    }
  });

  it("links nothing when two orders fit one charge, or one order fits two", () => {
    const twins = setup();
    twins.orders([order("112-1", 1500, [item("Pen", 1500)]), order("112-2", 1500, [item("Cup", 1500)])]);
    const only = twins.bank(-1500);
    expect(charges(twins.l)).toEqual([]);
    expect(matchRetail(twins.l).ambiguous).toEqual([{ transactionId: only, orderIds: expect.arrayContaining([expect.any(String), expect.any(String)]) }]);
    expect(tx(twins.l, only).category_id).toBeNull();

    const two = setup();
    two.bank(-1500);
    two.bank(-1500, { date: "2026-03-05" });
    two.orders([order("112-1", 1500, [item("Pen", 1500)])]);
    expect(charges(two.l)).toEqual([]);
    expect(matchRetail(two.l).ambiguous).toHaveLength(2);
  });

  it("takes a suggestion back when a second charge turns out to fit as well", () => {
    const { l, bank, orders, category } = setup();
    teach(l, "pen", category("Home"));
    const first = bank(-1500);
    orders([order("112-1", 1500, [item("Pen", 1500)])]);
    expect(tx(l, first).category_source).toBe("model");
    const events = () => q.get(l.db, "SELECT COUNT(*) AS n FROM events WHERE type LIKE 'retail%'")!.n;
    const before = events();
    matchRetail(l);
    expect(events()).toBe(before);
    bank(-1500, { date: "2026-03-05" });
    expect([charges(l), proposal(l, first), tx(l, first).category_id]).toEqual([[], undefined, null]);
  });

  it("splits one order over two shipments, and three items over two charges", () => {
    const zip = setup();
    const first = zip.bank(-2150);
    const second = zip.bank(-850, { date: "2026-03-06" });
    zip.orders([order("112-1", 3000, [item("Lamp", 2000, { total: 2150, shipmentRef: "a" }), item("Ruler", 800, { total: 850, shipmentRef: "b" })])]);
    expect([paid(zip.l, first), paid(zip.l, second)]).toEqual([["Lamp"], ["Ruler"]]);

    const ext = setup();
    const a = ext.bank(-3300);
    const b = ext.bank(-550);
    // 10% on top of the item prices.
    ext.orders([order("112-2", 3850, [item("Lamp", 2000), item("Desk", 1000), item("Ruler", 500)])]);
    expect([paid(ext.l, a), paid(ext.l, b)]).toEqual([["Desk", "Lamp"], ["Ruler"]]);
  });

  it("uses only the items' own totals when a gift card paid an unknown part", () => {
    const { l, bank, orders } = setup();
    const part = bank(-850);
    orders([order("112-1", 3000, [item("Lamp", 2000, { total: 2150 }), item("Ruler", 800, { total: 850 })], { giftCard: null })]);
    expect(paid(l, part)).toEqual(["Ruler"]);
  });

  it("finds several digital orders billed as one charge", () => {
    const { l, bank, orders, category } = setup();
    const id = bank(-1598, { description: "KINDLE SVCS*XY99", date: "2026-03-03" });
    orders([order("D01-1", 999, [item("Book one", 999)], { digital: true }), order("D01-2", 599, [item("Book two", 599)], { digital: true, date: "2026-03-01" })]);
    expect(paid(l, id)).toEqual(["Book one", "Book two"]);
    expect(charges(l)[0].order_id).toBeNull();
    // A newer, fuller file must not swap out items a charge like this rests on once it's accepted.
    l.execute({ type: "categorize", id, version: tx(l, id).version, categoryId: category("Books") });
    orders([order("D01-1", 999, [item("Book one", 999, { total: 999 })], { digital: true })]);
    expect(paid(l, id)).toEqual(["Book one", "Book two"]);
  });

  it("leaves out another card, a gift-card-only order, a cancelled one and an approved row", () => {
    const { l, bank, orders, account } = setup();
    q.run(l.db, "UPDATE accounts SET last4 = '1111' WHERE id = ?", account);
    const other = (l.execute({ type: "createAccount", name: "Other", accountType: "credit" }).result as { id: string }).id;
    q.run(l.db, "UPDATE accounts SET last4 = '2222' WHERE id = ?", other);
    const a = bank(-1000);
    const b = bank(-2000);
    l.execute({ type: "approve", id: b, version: tx(l, b).version });
    orders([
      order("112-1", 1000, [item("Pen", 1000)], { last4: "2222" }),
      order("112-2", 2000, [item("Cup", 2000)]),
      order("112-3", 500, [item("Gift", 500)], { giftCard: 500 }),
      order("112-4", 1000, [item("Gone", 1000)], { cancelled: true }),
    ]);
    // The approved row is only offered (retail-closest.test.ts).
    expect(charges(l)).toMatchObject([{ state: "candidate", transaction_id: b }]);
    expect(tx(l, a).category_id).toBeNull();
  });

  it("matches a reported refund, and one the file only totals", () => {
    const reported = setup();
    reported.orders([order("112-1", 3000, [item("Lamp", 2000), item("Ruler", 1000)])], [{ orderRef: "112-1", date: "2026-03-10", amount: 1000 }]);
    const id = reported.bank(1000, { date: "2026-03-12" });
    expect(paid(reported.l, id)).toEqual(["Ruler"]);

    const totalled = setup();
    totalled.orders([order("112-2", 3000, [item("Lamp", 3000)], { refunded: 1200 })]);
    const back = totalled.bank(1200, { date: "2026-04-01" });
    expect(paid(totalled.l, back)).toEqual(["Lamp"]);
  });
});

describe("suggestions from orders", () => {
  it("replaces gmoney's guess with a split to the cent, and dismissing brings the guess back for good", () => {
    const { l, bank, orders, category } = setup();
    const home = category("Home");
    const school = category("School");
    teach(l, "lamp", home);
    teach(l, "ruler", school);
    l.execute({ type: "createRule", pattern: "AMAZON", categoryId: school });
    const id = bank(-1000);
    expect(tx(l, id).category_id).toBe(school);
    orders([order("112-1", 1000, [item("Lamp", 200), item("Ruler", 100)])]);
    const p = proposal(l, id)!;
    expect(p.origin.kind).toBe("order");
    expect(p.parts!.map((x) => [x.categoryId, x.amount, x.memo])).toEqual([[home, -667, "Lamp"], [school, -333, "Ruler"]]);
    expect(tx(l, id).category_id).toBeNull();

    l.execute({ type: "dismissProposals", ids: [p.id] });
    expect(tx(l, id)).toMatchObject({ category_id: school, category_source: "rule" });
    expect(charges(l)).toEqual([]);
    bank(-77, { description: "OTHER" });
    expect(charges(l)).toEqual([]);
  });

  it("undoing a dismissal brings the suggestion back", () => {
    const { l, bank, orders, category } = setup();
    teach(l, "lamp", category("Home"));
    const id = bank(-1000);
    orders([order("112-1", 1000, [item("Lamp", 1000)])]);
    const { actionId } = l.execute({ type: "dismissProposals", ids: [proposal(l, id)!.id] });
    l.execute({ type: "undoAction", actionId });
    expect(proposal(l, id)).toBeDefined();
    expect(charges(l)).toMatchObject([{ state: "suggested" }]);
  });

  it("refuses to accept a part with no category, then learns what the user picked", () => {
    const { l, bank, orders, category } = setup();
    const home = category("Home");
    const school = category("School");
    teach(l, "lamp", home);
    const id = bank(-1000);
    orders([order("112-1", 1000, [item("Lamp", 600), item("Ruler", 400)])]);
    expect(() => l.execute({ type: "approve", id, version: tx(l, id).version })).toThrow(/category for each part/);
    expect(() => l.execute({ type: "acceptProposal", id: proposal(l, id)!.id, version: 1 })).toThrow(/category for each part/);

    const { actionId } = l.execute({ type: "split", id, version: tx(l, id).version, splits: [{ categoryId: home, amount: -600 }, { categoryId: school, amount: -400 }] });
    expect(learned(l)).toEqual([{ product_key: "lamp", category_id: home, count: 2 }, { product_key: "ruler", category_id: school, count: 1 }]);
    expect(matched(l)).toEqual([true]);
    expect(l.listProposals({ status: "accepted" })).toHaveLength(1);
    expect(l.transactionDetail(id)!.history.map((h) => h.kind)).toEqual(expect.arrayContaining(["order_matched", "order_accepted"]));

    l.execute({ type: "undoAction", actionId });
    expect(learned(l)).toEqual([{ product_key: "lamp", category_id: home, count: 1 }]);
    expect(charges(l)).toMatchObject([{ state: "suggested" }]);
    expect(matched(l)).toEqual([false]);
  });

  it("teaches the product from one approval, so the next one is suggested", () => {
    const { l, bank, orders, category } = setup();
    const home = category("Home");
    const first = bank(-1000);
    orders([order("112-1", 1000, [item("Filter", 1000, { productRef: "B01" })])]);
    expect(proposal(l, first)).toBeUndefined();
    l.execute({ type: "categorize", id: first, version: tx(l, first).version, categoryId: home });
    const next = bank(-1100, { date: "2026-04-04" });
    orders([order("112-2", 1100, [item("Filter", 1100, { productRef: "B01" })], { date: "2026-04-02" })]);
    expect(tx(l, next)).toMatchObject({ category_id: home, category_source: "model", approved: false });
  });

  it("is not set aside by a later guess or bank update, and an assistant can't make or replace one", () => {
    const { l, bank, orders, category } = setup();
    const home = category("Home");
    teach(l, "lamp", home);
    const id = bank(-1000, { externalId: "x" });
    orders([order("112-1", 1000, [item("Lamp", 1000)])]);
    l.execute({ type: "createRule", pattern: "AMAZON", categoryId: category("Misc") });
    bank(-1000, { externalId: "x", description: "AMAZON MKTPL*ZZ" });
    expect(tx(l, id).category_id).toBe(home);
    const origin = { kind: "order", name: "Amazon order" } as never;
    l.execute({ type: "proposeSuggestions", origin, items: [{ kind: "category", transactionId: id, categoryId: home }] });
    expect(l.listProposals().map((p) => p.origin.kind)).toEqual(["order"]);
  });

  it("releases the match when the bank changes the amount, the import is undone or the account deleted", () => {
    const changed = setup();
    changed.orders([order("112-1", 1000, [item("Lamp", 1000)])]);
    const id = changed.bank(-1000, { externalId: "x" });
    changed.bank(-1200, { externalId: "x" });
    expect(charges(changed.l)).toEqual([]);
    expect(proposal(changed.l, id)).toBeUndefined();

    const undone = setup();
    teach(undone.l, "lamp", undone.category("Home"));
    const tid = undone.bank(-1000);
    const batch = undone.orders([order("112-1", 1000, [item("Lamp", 1000)])]).batchId!;
    undone.l.execute({ type: "undoBatch", batchId: batch });
    expect([charges(undone.l), proposal(undone.l, tid), tx(undone.l, tid).category_id]).toEqual([[], undefined, null]);

    const gone = setup();
    const aid = gone.bank(-1000);
    const kept = gone.orders([order("112-1", 1000, [item("Lamp", 1000)])]).batchId!;
    gone.l.execute({ type: "approve", id: aid, version: tx(gone.l, aid).version });
    expect(() => gone.l.execute({ type: "undoBatch", batchId: kept })).toThrow(/accepted a match/);
    const account = gone.l.getAccount(gone.account)!;
    const { actionId } = gone.l.execute({ type: "deleteAccount", id: gone.account, version: account.version, confirm: "Card" });
    expect(charges(gone.l)).toEqual([]);
    gone.l.execute({ type: "undoAction", actionId });
    expect(charges(gone.l)).toMatchObject([{ state: "accepted" }]);
  });

  it("undoes a file that only added a refund already matched", () => {
    const { l, bank, orders } = setup();
    orders([order("112-1", 3000, [item("Lamp", 3000)], { refunded: 1000 })]);
    const batch = orders([], [{ orderRef: "112-1", date: "2026-03-10", amount: 1000 }]).batchId!;
    const id = bank(1000, { date: "2026-03-12" });
    expect(paid(l, id)).toEqual(["Lamp"]);
    l.execute({ type: "undoBatch", batchId: batch });
    // The order still says something was refunded, so the row is found again from that.
    expect(q.all(l.db, "SELECT kind, state FROM retail_charges")).toEqual([{ kind: "inferred", state: "suggested" }]);
  });

  it("says why a bulk approval leaves a half-filled split alone", () => {
    const { l, bank, orders } = setup();
    const id = bank(-1000);
    orders([order("112-1", 1000, [item("Lamp", 600), item("Ruler", 400)])]);
    const r = l.execute({ type: "applyChanges", changes: [{ id, approve: true }] }).result as { skipped: { reason: string }[] };
    expect(r.skipped).toEqual([{ id, reason: "Its split from an order needs categories first." }]);
    expect(tx(l, id).approved).toBe(false);
  });

  it("links nothing when a shipment, some items or a combination explain a charge as well as a whole order", () => {
    const whole = () => order("112-1", 1500, [item("Pen", 1500)]);
    const shipment = order("112-2", 2500, [item("Cup", 1500, { total: 1500, shipmentRef: "a" }), item("Mug", 1000, { total: 1000, shipmentRef: "b" })]);
    const subset = order("112-3", 2500, [item("Cup", 1500), item("Mug", 1000)]);
    const digital = [order("D-1", 1000, [item("A", 1000)], { digital: true }), order("D-2", 500, [item("B", 500)], { digital: true })];
    for (const others of [[shipment], [subset], digital]) {
      const { l, bank, orders } = setup();
      const id = bank(-1500);
      orders([whole(), ...others]);
      expect(paid(l, id)).toEqual([]);
      expect(matchRetail(l).ambiguous.map((a) => a.transactionId)).toContain(id);
    }
  });

  it("releases an accepted pending row the bank drops, so the posted charge can match", () => {
    const { l, orders, account, category } = setup();
    teach(l, "lamp", category("Home"));
    const sync = (rows: { externalId: string; pending: boolean; description: string }[]) =>
      l.importBatch({ source: "test", accounts: [{ accountId: account, window: { start: "2026-03-01", end: "2026-03-31" }, transactions: rows.map((r) => ({ date: "2026-03-04", amount: -1000, ...r })) }] });
    orders([order("112-1", 1000, [item("Lamp", 1000)])]);
    sync([{ externalId: "p", pending: true, description: "AMAZON PENDING" }]);
    const first = q.get(l.db, "SELECT id FROM transactions")!.id as string;
    l.execute({ type: "approve", id: first, version: tx(l, first).version });
    sync([]);
    expect(tx(l, first).deleted).toBe(true);
    expect([charges(l), matched(l)]).toEqual([[], [false]]);
    sync([{ externalId: "q", pending: false, description: "AMAZON MKTPL" }]);
    expect(charges(l)).toMatchObject([{ state: "suggested" }]);
  });

  it("never accepts the same items twice", () => {
    const { l, bank, orders, category } = setup();
    teach(l, "lamp", category("Home"));
    const first = bank(-1000);
    orders([order("112-1", 1000, [item("Lamp", 1000)])]);
    const { actionId } = l.execute({ type: "dismissProposals", ids: [proposal(l, first)!.id] });
    const second = bank(-1000, { date: "2026-03-05" });
    l.execute({ type: "undoAction", actionId });
    expect(charges(l)).toHaveLength(2);
    l.execute({ type: "approve", id: first, version: tx(l, first).version });
    expect(charges(l)).toMatchObject([{ transaction_id: first, state: "accepted" }]);
    expect([proposal(l, second), tx(l, second).category_id]).toEqual([undefined, null]);
  });

  it("undoes two approvals of one product in either order, and redoes them", () => {
    for (const newestFirst of [false, true]) {
      const { l, bank, orders, category } = setup();
      const home = category("Home");
      const a = bank(-1000);
      const b = bank(-1100, { date: "2026-04-04" });
      orders([order("112-1", 1000, [item("Lamp", 1000)]), order("112-2", 1100, [item("Lamp", 1100)], { date: "2026-04-02" })]);
      const actions = [a, b].map((id) => l.execute({ type: "categorize", id, version: tx(l, id).version, categoryId: home }).actionId);
      if (newestFirst) actions.reverse();
      const count = () => learned(l).map((r) => r.count);
      const first = l.execute({ type: "undoAction", actionId: actions[0] });
      expect(count()).toEqual([1]);
      expect(l.transactionDetail(newestFirst ? b : a)!.history.map((h) => h.kind)).not.toContain("order_accepted");
      const second = l.execute({ type: "undoAction", actionId: actions[1] });
      expect(count()).toEqual([]);
      l.execute({ type: "undoAction", actionId: second.actionId });
      l.execute({ type: "undoAction", actionId: first.actionId });
      expect([count(), matched(l)]).toEqual([[2], [true, true]]);
    }
  });

  it("takes the category taught most often, the latest on a tie", () => {
    const { l, category } = setup();
    const [a, b] = [category("A"), category("B")];
    const row = (id: string, categoryId: string, at: string) =>
      q.run(l.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES (?, 'amazon', 'lamp', ?, ?, ?)", id, categoryId, id, at);
    row("1", a, "2026-01-01");
    row("2", b, "2026-02-01");
    expect(learnedCategory(l.db, "amazon", "lamp")).toBe(b);
    row("3", a, "2025-12-01");
    expect(learnedCategory(l.db, "amazon", "lamp")).toBe(a);
  });

  it("after the learned category is merged away, refuses that approval's undo as for any transaction", () => {
    const { l, bank, orders, category } = setup();
    const home = category("Home");
    const other = category("Other");
    const id = bank(-1000);
    orders([order("112-1", 1000, [item("Lamp", 1000)])]);
    const { actionId } = l.execute({ type: "categorize", id, version: tx(l, id).version, categoryId: home });
    l.execute({ type: "deleteCategory", id: home, version: 1, mergeInto: other });
    expect(learnedCategory(l.db, "amazon", "lamp")).toBe(other);
    expect(() => l.execute({ type: "undoAction", actionId })).toThrow();
  });

  it("works out an order's status again after its charges are undone out of order", () => {
    const { l, bank, orders, category } = setup();
    const home = category("Home");
    const a = bank(-2150);
    const b = bank(-850, { date: "2026-03-06" });
    orders([order("112-1", 3000, [item("Lamp", 2000, { total: 2150, shipmentRef: "a" }), item("Ruler", 800, { total: 850, shipmentRef: "b" })])]);
    const first = l.execute({ type: "categorize", id: a, version: tx(l, a).version, categoryId: home });
    l.execute({ type: "categorize", id: b, version: tx(l, b).version, categoryId: home });
    expect(matched(l)).toEqual([true]);
    l.execute({ type: "undoAction", actionId: first.actionId });
    expect(matched(l)).toEqual([false]);
  });

  it("never accepts an order match on a transfer", () => {
    const { l, bank, orders } = setup();
    const id = bank(-1000);
    orders([order("112-1", 1000, [item("Lamp", 1000)])]);
    const other = (l.execute({ type: "createAccount", name: "Savings", accountType: "savings" }).result as { id: string }).id;
    l.execute({ type: "markTransfer", id, version: tx(l, id).version, accountId: other });
    expect(charges(l)).toEqual([]);
  });

  it("releases the match when the user links two rows as a transfer", () => {
    const { l, bank, orders } = setup();
    const id = bank(-1000);
    orders([order("112-1", 1000, [item("Lamp", 1000)])]);
    const other = (l.execute({ type: "createAccount", name: "Savings", accountType: "savings" }).result as { id: string }).id;
    l.importBatch({ source: "test", accounts: [{ accountId: other, transactions: [{ externalId: "s", date: "2026-03-04", amount: 1000, description: "DEPOSIT", pending: false }] }] });
    const peer = q.get(l.db, "SELECT id FROM transactions WHERE account_id = ?", other)!.id as string;
    l.execute({ type: "linkTransfer", id, otherId: peer });
    expect(charges(l)).toEqual([]);
  });

  it("never ends up with two accepted charges for the same items through undo or redo", () => {
    const accepted = (l: Ledger) => charges(l).filter((c) => c.state === "accepted").map((c) => c.transaction_id);
    const start = () => {
      const s = setup();
      const home = s.category("Home");
      teach(s.l, "lamp", home);
      const first = s.bank(-1000);
      s.orders([order("112-1", 1000, [item("Lamp", 1000)])]);
      const file = (id: string) => s.l.execute({ type: "categorize", id, version: tx(s.l, id).version, categoryId: home }).actionId;
      const undo = (actionId: string) => s.l.execute({ type: "undoAction", actionId }).actionId;
      return { ...s, first, file, undo };
    };

    const transfer = start();
    transfer.file(transfer.first);
    const savings = (transfer.l.execute({ type: "createAccount", name: "Savings", accountType: "savings" }).result as { id: string }).id;
    const marked = transfer.l.execute({ type: "markTransfer", id: transfer.first, version: tx(transfer.l, transfer.first).version, accountId: savings }).actionId;
    const b = transfer.bank(-1000, { date: "2026-03-05" });
    transfer.file(b);
    transfer.undo(marked);
    expect(accepted(transfer.l)).toEqual([b]);

    const redo = start();
    const approval = redo.file(redo.first);
    const undone = redo.undo(approval);
    const dismissed = redo.l.execute({ type: "dismissProposals", ids: redo.l.listProposals().map((p) => p.id) }).actionId;
    const second = redo.bank(-1000, { date: "2026-03-05" });
    redo.file(second);
    redo.undo(dismissed);
    redo.undo(undone);
    expect(accepted(redo.l)).toEqual([second]);
  });

  it("brings an order's suggestion back when a category change is undone", () => {
    const hidden = setup();
    const home = hidden.category("Home");
    teach(hidden.l, "lamp", home);
    const id = hidden.bank(-1000);
    hidden.orders([order("112-1", 1000, [item("Lamp", 1000)])]);
    const hide = hidden.l.execute({ type: "setCategoryHidden", id: home, hidden: true, version: 1 }).actionId;
    expect(proposal(hidden.l, id)).toBeUndefined();
    hidden.l.execute({ type: "undoAction", actionId: hide });
    expect([proposal(hidden.l, id)?.categoryId, tx(hidden.l, id).category_id]).toEqual([home, home]);

    const merged = setup();
    const [a, b, c] = [merged.category("A"), merged.category("B"), merged.category("C")];
    teach(merged.l, "lamp", a);
    teach(merged.l, "ruler", b);
    const split = merged.bank(-1000);
    merged.orders([order("112-1", 1000, [item("Lamp", 600), item("Ruler", 400)])]);
    const del = merged.l.execute({ type: "deleteCategory", id: b, version: 1, mergeInto: c }).actionId;
    merged.l.execute({ type: "undoAction", actionId: del });
    expect(proposal(merged.l, split)!.parts!.map((x) => x.categoryId)).toEqual([a, b]);
  });

  it("gives back an acceptance when the import that dropped the pending row is undone", () => {
    const { l, orders, account, category } = setup();
    teach(l, "lamp", category("Home"));
    const sync = (rows: { externalId: string; pending: boolean; description: string }[]) =>
      l.importBatch({ source: "test", accounts: [{ accountId: account, window: { start: "2026-03-01", end: "2026-03-31" }, transactions: rows.map((r) => ({ date: "2026-03-04", amount: -1000, ...r })) }] });
    orders([order("112-1", 1000, [item("Lamp", 1000)])]);
    sync([{ externalId: "p", pending: true, description: "AMAZON PENDING" }]);
    const id = q.get(l.db, "SELECT id FROM transactions")!.id as string;
    const approval = l.execute({ type: "approve", id, version: tx(l, id).version }).actionId;
    sync([]);
    l.undoLastImport();
    expect([charges(l).map((c) => c.state), matched(l)]).toEqual([["accepted"], [true]]);
    l.execute({ type: "undoAction", actionId: approval });
    expect(charges(l)).toMatchObject([{ state: "suggested" }]);
  });

  /** A pending row an accepted match rests on, which the bank then drops. */
  const dropped = (amount: number, list: RetailOrder[], refunds: { orderRef: string; date: string; amount: number }[] = []) => {
    const s = setup();
    const home = s.category("Home");
    teach(s.l, "lamp", home);
    teach(s.l, "b", home);
    const sync = (rows: { externalId: string; pending: boolean; description: string; date?: string }[]) =>
      s.l.importBatch({ source: "test", accounts: [{ accountId: s.account, window: { start: "2026-03-01", end: "2026-03-31" }, transactions: rows.map((r) => ({ date: "2026-03-12", amount, ...r })) }] });
    s.orders(list, refunds);
    sync([{ externalId: "p", pending: true, description: "AMAZON PENDING", date: amount < 0 ? "2026-03-04" : "2026-03-12" }]);
    const id = q.get(s.l.db, "SELECT id FROM transactions")!.id as string;
    s.l.execute({ type: "approve", id, version: tx(s.l, id).version });
    const drop = sync([]).batchId;
    return { ...s, id, sync, drop };
  };

  it("keeps the later choice when an import that released a reported refund is undone", () => {
    for (const approve of [false, true]) {
      const s = dropped(1000, [order("112-1", 1000, [item("Lamp", 1000)])], [{ orderRef: "112-1", date: "2026-03-10", amount: 1000 }]);
      s.sync([{ externalId: "q", pending: false, description: "AMAZON MKTPL" }]);
      const next = q.get(s.l.db, "SELECT transaction_id AS id FROM retail_charges")!.id as string;
      expect(next).not.toBe(s.id);
      if (approve) s.l.execute({ type: "approve", id: next, version: tx(s.l, next).version });
      s.l.execute({ type: "undoBatch", batchId: s.drop });
      expect(charges(s.l).filter((c) => c.state === "accepted").map((c) => c.transaction_id)).toEqual([approve ? next : s.id]);
    }
  });

  it("can still undo that import after the account was deleted", () => {
    const s = dropped(-1000, [order("112-1", 1000, [item("Lamp", 1000)])]);
    const { version } = s.l.getAccount(s.account)!;
    s.l.execute({ type: "deleteAccount", id: s.account, version, confirm: "Card" });
    s.l.execute({ type: "undoBatch", batchId: s.drop });
    expect(charges(s.l)).toEqual([]);
  });

  it("can still undo it after the order import that fed a combined match was undone", () => {
    const list = [order("D-1", 600, [item("Lamp", 600)], { digital: true }), order("D-2", 400, [item("B", 400)], { digital: true })];
    const s = dropped(-1000, list);
    const file = q.get(s.l.db, "SELECT id FROM import_batches WHERE source LIKE 'retail:%'")!.id as string;
    s.l.execute({ type: "undoBatch", batchId: file });
    s.l.execute({ type: "undoBatch", batchId: s.drop });
    expect(q.all(s.l.db, "SELECT * FROM retail_charges")).toEqual([]);
  });

  it("makes an outdated split again when its category is merged away", () => {
    const { l, bank, orders, category } = setup();
    const home = category("Home");
    const school = category("School");
    const other = category("Other");
    teach(l, "lamp", home);
    teach(l, "ruler", school);
    const id = bank(-1000);
    orders([order("112-1", 1000, [item("Lamp", 600), item("Ruler", 400)])]);
    l.execute({ type: "deleteCategory", id: school, version: 1, mergeInto: other });
    const p = proposal(l, id)!;
    expect([p.stale, p.parts!.map((x) => x.categoryId)]).toEqual([null, [home, other]]);
  });

  it("releases a match when a bank import is undone", () => {
    const { l, bank, orders } = setup();
    orders([order("112-1", 1000, [item("Lamp", 1000)])]);
    bank(-1000);
    l.undoLastImport();
    expect(charges(l)).toEqual([]);
  });

  it("forgets or moves what it learned when a category is deleted", () => {
    const { l, category } = setup();
    const a = category("A");
    teach(l, "lamp", a);
    l.execute({ type: "deleteCategory", id: a, version: 1 });
    expect(learned(l)).toEqual([]);
  });
});

describe("dismissOrderMatch", () => {
  const dismiss = (l: Ledger, id: string) => {
    const { order: o } = l.transactionDetail(id)!;
    return l.execute({ type: "dismissOrderMatch", chargeId: o!.chargeId, version: o!.version });
  };

  it("takes back a suggestion, restores the guess, and never offers that order again", () => {
    const { l, bank, orders, category } = setup();
    const home = category("Home");
    teach(l, "B1", home);
    const id = bank(-2000);
    orders([order("112-1", 2000, [item("Lamp", 2000, { productRef: "B1" })])]);
    expect(tx(l, id).category_id).toBe(home);
    dismiss(l, id);
    expect(tx(l, id).category_id).toBeNull();
    expect(l.transactionDetail(id)!.order).toBeNull();
    expect(proposal(l, id)).toBeUndefined();
    matchRetail(l);
    expect(l.transactionDetail(id)!.order).toBeNull();
    // Another order can still explain the charge, but now two would: the dismissed one doesn't count.
    orders([order("112-2", 2000, [item("Kettle", 2000)])]);
    expect(paid(l, id)).toEqual(["Kettle"]);
  });

  it("works on a suggestion of one item with no category, which has no proposal", () => {
    const { l, bank, orders } = setup();
    const id = bank(-2000);
    orders([order("112-1", 2000, [item("Lamp", 2000)])]);
    expect(proposal(l, id)).toBeUndefined();
    dismiss(l, id);
    matchRetail(l);
    expect(paid(l, id)).toEqual([]);
  });

  it("after approval, forgets what that taught and leaves the user's category", () => {
    const { l, bank, orders, category } = setup();
    const home = category("Home");
    const id = bank(-2000);
    orders([order("112-1", 2000, [item("Lamp", 2000, { productRef: "B1" })])]);
    l.execute({ type: "categorize", id, version: tx(l, id).version, categoryId: home });
    expect(learnedCategory(l.db, "amazon", "B1")).toBe(home);
    const { actionId } = dismiss(l, id);
    expect(learnedCategory(l.db, "amazon", "B1")).toBeNull();
    expect(matched(l)).toEqual([false]);
    expect(tx(l, id).category_id).toBe(home);
    l.execute({ type: "undoAction", actionId });
    expect(learnedCategory(l.db, "amazon", "B1")).toBe(home);
    expect(matched(l)).toEqual([true]);
  });
});

describe("one charge, one order", () => {
  const dismiss = (l: Ledger, id: string) => {
    const { order: o } = l.transactionDetail(id)!;
    return l.execute({ type: "dismissOrderMatch", chargeId: o!.chargeId, version: o!.version });
  };
  const live = (l: Ledger, id: string) => q.all(l.db, "SELECT state FROM retail_charges WHERE transaction_id = ? AND state != 'dismissed'", id).map((c) => c.state);

  it("gives the dismissed order to another charge of the same amount, in the same action", () => {
    const { l, bank, orders, category } = setup();
    const first = bank(-2000);
    orders([order("112-1", 2000, [item("Lamp", 2000)])]);
    l.execute({ type: "categorize", id: first, version: tx(l, first).version, categoryId: category("Home") });
    const second = bank(-2000, { date: "2026-03-05" });
    expect(paid(l, second)).toEqual([]);
    dismiss(l, first);
    expect(paid(l, second)).toEqual(["Lamp"]);
  });

  it("does the same when the suggestion is dismissed as a proposal", () => {
    const { l, bank, orders, category } = setup();
    teach(l, "B1", category("Home"));
    const first = bank(-2000);
    orders([order("112-1", 2000, [item("Lamp", 2000, { productRef: "B1" })])]);
    // A second look-alike charge would make the match ambiguous at the next run, so it arrives without one.
    q.run(l.db, "INSERT INTO transactions (id, account_id, date, amount, bank_description, pending, approved, created_at, updated_at) SELECT 'second', account_id, date, amount, bank_description, 0, 0, created_at, updated_at FROM transactions WHERE id = ?", first);
    l.execute({ type: "dismissProposals", ids: [proposal(l, first)!.id] });
    expect(paid(l, "second")).toEqual(["Lamp"]);
  });

  it("suggests neither when Undo brings a dismissed suggestion back beside another", () => {
    const { l, bank, orders } = setup();
    const id = bank(-2000);
    orders([order("112-1", 2000, [item("Lamp", 2000)])]);
    const { actionId } = dismiss(l, id);
    orders([order("112-2", 2000, [item("Kettle", 2000)])]);
    expect(paid(l, id)).toEqual(["Kettle"]);
    l.execute({ type: "undoAction", actionId });
    expect(live(l, id)).toEqual([]);
  });

  it("keeps the later approval when Undo brings back one dismissed before it", () => {
    const { l, bank, orders, category } = setup();
    const home = category("Home");
    const id = bank(-2000);
    const approve = (to: string | null) => l.execute({ type: "categorize", id, version: tx(l, id).version, categoryId: to });
    orders([order("112-1", 2000, [item("Lamp", 2000, { productRef: "B1" })])]);
    approve(home);
    const { actionId } = dismiss(l, id);
    approve(null);
    orders([order("112-2", 2000, [item("Kettle", 2000, { productRef: "B2" })])]);
    approve(home);
    l.execute({ type: "undoAction", actionId });
    expect(live(l, id)).toEqual(["accepted"]);
    expect(paid(l, id)).toEqual(["Kettle"]);
    expect(learnedCategory(l.db, "amazon", "B1")).toBeNull();
    expect(learnedCategory(l.db, "amazon", "B2")).toBe(home);
  });

  it("remembers a dismissed pair through the row being a transfer for a while", () => {
    const { l, bank, orders } = setup();
    const { id: other } = l.execute({ type: "createAccount", name: "Checking" }).result as { id: string };
    const id = bank(-2000);
    orders([order("112-1", 2000, [item("Lamp", 2000)])]);
    dismiss(l, id);
    l.execute({ type: "markTransfer", id, version: tx(l, id).version, accountId: other });
    l.execute({ type: "unlinkTransfer", id });
    bank(-500);
    matchRetail(l);
    expect(paid(l, id)).toEqual([]);
  });

  it("doesn't put a charge back on a row that became a transfer since, when Undo takes back a dismissal", () => {
    const { l, bank, orders } = setup();
    const { id: other } = l.execute({ type: "createAccount", name: "Checking" }).result as { id: string };
    const id = bank(-2000);
    orders([order("112-1", 2000, [item("Lamp", 2000)])]);
    const { actionId } = dismiss(l, id);
    l.execute({ type: "markTransfer", id, version: tx(l, id).version, accountId: other });
    l.execute({ type: "undoAction", actionId });
    expect(live(l, id)).toEqual([]);
  });

  it("doesn't bring back a suggestion for another amount than the row has now, when Undo takes back a dismissal", () => {
    const { l, bank, orders } = setup();
    const id = bank(-2000, { externalId: "lamp" });
    orders([order("112-1", 2000, [item("Lamp", 2000)])]);
    const { actionId } = dismiss(l, id);
    bank(-2100, { externalId: "lamp" });
    l.execute({ type: "undoAction", actionId });
    expect(live(l, id)).toEqual([]);
  });

  it("doesn't reopen an order's category suggestion once its charge is gone, when Undo takes back a category choice", () => {
    const { l, bank, orders, category } = setup();
    teach(l, "lamp", category("Home"));
    const id = bank(-2000);
    orders([order("112-1", 2000, [item("Lamp", 2000)])]);
    const { actionId } = l.execute({ type: "categorize", id, version: tx(l, id).version, categoryId: null });
    // A second charge fits as well, so neither is suggested any more.
    bank(-2000, { date: "2026-03-05" });
    l.execute({ type: "undoAction", actionId });
    expect([live(l, id), proposal(l, id), tx(l, id).category_id]).toEqual([[], undefined, null]);
  });

  it("takes a suggestion off a row whose amount an undone merge puts back, until that is redone", () => {
    const { l, account, bank, orders, category } = setup();
    teach(l, "lamp", category("Home"));
    l.importBatch({ source: "file:csv:card", accounts: [{ accountId: account, transactions: [{ externalId: null, date: "2026-03-04", amount: -2000, description: "AMAZON MKTPL*AB12CD34", pending: false }] }] });
    const kept = l.listTransactions({ accountId: account })[0]!.id;
    const other = bank(-2300, { date: "2026-03-12" });
    // Asked about as one purchase.
    q.run(l.db, "INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, reasons, status, created_at) VALUES ('d', 'duplicate', ?, ?, 1, '[]', 'open', '2026-03-12')", other, kept);
    const { actionId } = l.execute({ type: "acceptSuggestion", suggestionId: "d" });
    orders([order("112-1", 2300, [item("Lamp", 2300)], { date: "2026-03-10" })]);
    expect(live(l, kept)).toEqual(["suggested"]);

    const undone = l.execute({ type: "undoAction", actionId });
    expect(tx(l, kept).amount).toBe(-2000);
    expect([live(l, kept), proposal(l, kept), tx(l, kept).category_id]).toEqual([[], undefined, null]);

    l.execute({ type: "undoAction", actionId: undone.actionId });
    expect(live(l, kept)).toEqual(["suggested"]);
    expect(proposal(l, kept)).toBeDefined();
  });

  it("takes a suggestion off a reconciled row when the bank's changed amount is taken", () => {
    const { l, account, bank, orders, category } = setup();
    teach(l, "lamp", category("Home"));
    const id = bank(-2000, { externalId: "x" });
    orders([order("112-1", 2000, [item("Lamp", 2000)])]);
    l.execute({ type: "reconcile", accountId: account, throughDate: "2026-03-31", balance: -2000 });
    bank(-2300, { externalId: "x" });
    const { actionId } = l.execute({ type: "resolveConflict", id, version: tx(l, id).version, acceptBank: true });
    expect([tx(l, id).amount, live(l, id), proposal(l, id), tx(l, id).category_id]).toEqual([-2300, [], undefined, null]);
    const undone = l.execute({ type: "undoAction", actionId });
    l.execute({ type: "undoAction", actionId: undone.actionId });
    expect([tx(l, id).amount, live(l, id)]).toEqual([-2300, []]);
  });

  it("keeps the split and its memos when an approved order is taken off", () => {
    const { l, bank, orders, category } = setup();
    const home = category("Home");
    const pets = category("Pets");
    const id = bank(-3000);
    orders([order("112-1", 3000, [item("Lamp", 2000), item("Treats", 1000)])]);
    l.execute({ type: "split", id, version: tx(l, id).version, splits: [{ categoryId: home, amount: -2000, memo: "Lamp" }, { categoryId: pets, amount: -1000, memo: "Treats" }] });
    dismiss(l, id);
    expect(tx(l, id).splits.map((s) => [s.category_id, s.amount, s.memo])).toEqual([[home, -2000, "Lamp"], [pets, -1000, "Treats"]]);
  });
});

describe("the list of orders", () => {
  it("says a gift card amount is unknown only for an order whose total is known", () => {
    const { l, orders } = setup();
    orders([
      order("112-1", 2000, [item("Lamp", 2000)], { giftCard: null }),
      order("112-2", 500, [item("Pen", 500)], { total: null, giftCard: null }),
    ]);
    expect(listRetailOrders(l.db).map((o) => [o.orderRef, o.reason])).toEqual([["112-2", null], ["112-1", "gift_card_unknown"]]);
  });
});

describe("an order filed as income", () => {
  it("teaches nothing about its products, unlike one filed as spending", () => {
    for (const income of [false, true]) {
      const { l, bank, orders, category } = setup();
      const rta = q.get(l.db, "SELECT id FROM categories WHERE role = 'ready_to_assign'")!.id as string;
      const under = (l.execute({ type: "createCategory", name: "Resold", parentId: rta }).result as { id: string }).id;
      const id = bank(-1500);
      orders([order("112-1", 1500, [item("Pen", 1500)])]);
      const run = (type: "categorize" | "approve", more: object = {}) => l.execute({ type, id, version: tx(l, id).version, ...more } as never);
      run("categorize", { categoryId: income ? under : category("Office") });
      if (!tx(l, id).approved) run("approve");
      expect(learned(l)).toHaveLength(income ? 0 : 1);
    }
  });
});
