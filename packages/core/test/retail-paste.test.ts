import { describe, expect, it } from "vitest";
import {
  importRetailOrders, learnedCategory, Ledger, listRetailOrders, openDb, orderMatched, q, transactionOrder,
  type RetailEntry, type RetailInput, type RetailItem, type RetailOrder,
} from "../src/index.ts";

// Pasted store pages (docs/specs/2026-12-23-paste-store-orders): an Orders page gives names and what the card paid, an
// order's own page the prices, the Transactions page each payment. Everything here is made up.

const names = (...list: string[]): RetailItem[] => list.map((name, i) => ({ productRef: `B0${name.toUpperCase()}${i}`, name, quantity: 1, amount: null, total: null }));
const priced = (list: RetailItem[], ...amounts: number[]): RetailItem[] => list.map((i, n) => ({ ...i, amount: amounts[n] }));
const bare = (orderRef: string, over: Partial<RetailOrder>): RetailOrder => ({
  orderRef, date: "2026-03-02", total: null, tax: null, shipping: null, giftCard: null, refunded: 0, digital: false, cancelled: false, items: [], raw: [{ "order id": orderRef }], ...over,
});
/** What the Orders page says. */
const listed = (orderRef: string, cardTotal: number, items: RetailItem[]) => bare(orderRef, { cardTotal, items });
/** What an order's own page says. */
const page = (orderRef: string, total: number, items: RetailItem[], giftCard = 0) => bare(orderRef, { total, giftCard, tax: 0, shipping: 0, items });
const paidBy = (orderRef: string, amount: number, over: Partial<RetailEntry> = {}): RetailEntry => ({ orderRef, date: "2026-03-03", amount, paidWith: "card", ...over });

function setup() {
  const l = new Ledger(openDb(":memory:"));
  const { id: account } = l.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as { id: string };
  let n = 0;
  const bank = (amount: number, date = "2026-03-04") => {
    const externalId = String(++n);
    l.importBatch({ source: "test", accounts: [{ accountId: account, transactions: [{ externalId, date, amount, description: "AMAZON MKTPL*AB12CD34", pending: false }] }] });
    return q.get(l.db, "SELECT t.id FROM transactions t JOIN imported_records r ON r.transaction_id = t.id WHERE r.external_id = ?", externalId)!.id as string;
  };
  const load = (orders: RetailOrder[], entries: RetailEntry[] = [], refunds: RetailInput["refunds"] = []) => importRetailOrders(l, { retailer: "amazon", orders, entries, refunds });
  const category = (name: string) => (l.execute({ type: "createCategory", name, parentId: null }).result as { id: string }).id;
  const teach = (name: string, categoryId: string, ref: string) =>
    q.run(l.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES (?, 'amazon', ?, ?, ?, '2026-01-01')", name, ref, categoryId, name);
  return { l, bank, load, category, teach };
}

const tx = (l: Ledger, id: string) => l.getTransaction(id)!;
const live = (l: Ledger) => q.all(l.db, "SELECT * FROM retail_charges WHERE state != 'dismissed' AND transaction_id IS NOT NULL ORDER BY date, rowid");
const paid = (l: Ledger, id: string) =>
  q.all(l.db, "SELECT i.name FROM retail_charges c JOIN retail_charge_items x ON x.charge_id = c.id JOIN retail_items i ON i.id = x.item_id WHERE c.transaction_id = ? ORDER BY i.name", id).map((r) => r.name);
const items = (l: Ledger) => q.all(l.db, "SELECT name, amount FROM retail_items ORDER BY rowid").map((i) => [i.name, i.amount]);
const proposal = (l: Ledger, id: string) => l.listProposals().find((p) => p.transactionId === id);
const count = (l: Ledger, table: string) => q.get(l.db, `SELECT COUNT(*) AS n FROM ${table}`)!.n as number;
const approve = (l: Ledger, id: string) => l.execute({ type: "approve", id, version: tx(l, id).version });
const undoImport = (l: Ledger, batchId: string) => l.execute({ type: "undoBatch", batchId });

describe("the Orders page", () => {
  it("links a whole order by what the card paid, and never an order a gift card paid in full", () => {
    const { l, bank, load } = setup();
    const id = bank(-3000);
    const free = bank(-500);
    load([listed("111-1", 3000, names("Lamp", "Ruler")), listed("111-2", 0, names("Pen"))]);
    expect([paid(l, id), paid(l, free)]).toEqual([["Lamp", "Ruler"], []]);
    expect(listRetailOrders(l.db).map((o) => o.total)).toEqual([null, 3000]);
  });

  it("never counts an unknown price as 0: no estimate, no split", () => {
    const { l, bank, load, category, teach } = setup();
    const part = bank(-1000);
    load([listed("111-1", 3000, names("Lamp", "Ruler"))]);
    expect([live(l), paid(l, part)]).toEqual([[], []]);

    teach("Lamp", category("Home"), "B0LAMP0");
    teach("Ruler", category("School"), "B0RULER1");
    const whole = bank(-3000);
    expect(paid(l, whole)).toEqual(["Lamp", "Ruler"]);
    expect(proposal(l, whole)).toBeUndefined();
    expect(tx(l, whole).category_id).toBeNull();
    expect(listRetailOrders(l.db)[0].needsPrices).toBe(true);
  });

  it("suggests the one category several unpriced items share, and needs no prices then", () => {
    const { l, bank, load, category, teach } = setup();
    const home = category("Home");
    teach("Lamp", home, "B0LAMP0");
    teach("Ruler", home, "B0RULER1");
    const id = bank(-3000);
    load([listed("111-1", 3000, names("Lamp", "Ruler"))]);
    expect(tx(l, id)).toMatchObject({ category_id: home, category_source: "model" });
    expect(listRetailOrders(l.db)[0].needsPrices).toBe(false);
  });
});

describe("filling in prices", () => {
  const list = names("Lamp", "Ruler");

  it("redoes an undecided match as a split", () => {
    const { l, bank, load, category, teach } = setup();
    teach("Lamp", category("Home"), "B0LAMP0");
    teach("Ruler", category("School"), "B0RULER1");
    const id = bank(-3000);
    load([listed("111-1", 3000, list)]);
    const result = load([page("111-1", 3000, priced(list, 2000, 1000))]);
    expect(result).toMatchObject({ orders: { updated: 1 }, priced: 2 });
    expect(proposal(l, id)!.parts!.map((p) => p.amount)).toEqual([-2000, -1000]);
  });

  it("gives an accepted order its prices without touching the transaction, and undo takes them back", () => {
    const { l, bank, load, category } = setup();
    const id = bank(-3000);
    load([listed("111-1", 3000, list)]);
    l.execute({ type: "categorize", id, version: tx(l, id).version, categoryId: category("Home") });
    const before = tx(l, id);
    const result = load([page("111-1", 3000, priced(list, 2000, 1000))]);
    expect(items(l)).toEqual([["Lamp", 2000], ["Ruler", 1000]]);
    expect(tx(l, id)).toEqual(before);
    undoImport(l, result.batchId!);
    expect(items(l)).toEqual([["Lamp", null], ["Ruler", null]]);
    expect(live(l).map((c) => c.state)).toEqual(["accepted"]);
  });

  it("keeps an import whose match was accepted afterwards", () => {
    const { l, bank, load, category } = setup();
    const id = bank(-3000);
    load([listed("111-1", 3000, list)]);
    const result = load([page("111-1", 3000, priced(list, 2000, 1000))]);
    l.execute({ type: "categorize", id, version: tx(l, id).version, categoryId: category("Home") });
    expect(() => undoImport(l, result.batchId!)).toThrow(/accepted a match/);
  });

  it("never replaces fuller items with thinner ones, whatever the order", () => {
    const full = page("111-1", 3000, priced(list, 2000, 1000));
    const thin = listed("111-1", 3000, [{ ...list[0], shipmentRef: "s1" }, { ...list[1], shipmentRef: "s2" }]);
    for (const order of [[thin, full], [full, thin]]) {
      const { l, load } = setup();
      for (const o of order) load([o]);
      expect(items(l)).toEqual([["Lamp", 2000], ["Ruler", 1000]]);
      expect(q.all(l.db, "SELECT shipment_ref FROM retail_items ORDER BY rowid").map((r) => r.shipment_ref)).toEqual(["s1", "s2"]);
      expect(q.get(l.db, "SELECT total, gift_card, card_total FROM retail_orders")).toMatchObject({ total: 3000, gift_card: 0 });
    }
  });
});

describe("the Transactions page", () => {
  const list = names("Lamp", "Ruler");

  it("counts each payment once over overlapping pastes, and two equal refunds stay two", () => {
    const { l, load } = setup();
    const two = [paidBy("111-1", 500, { date: "2026-03-09" }), paidBy("111-1", 500, { date: "2026-03-09" })];
    expect(load([], [two[0]]).entries).toEqual({ added: 1, unchanged: 0 });
    expect(load([], two).entries).toEqual({ added: 1, unchanged: 1 });
    expect(load([], two)).toMatchObject({ batchId: null, entries: { added: 0, unchanged: 2 } });
    expect([count(l, "retail_entries"), count(l, "retail_orders")]).toEqual([2, 0]);
  });

  it("links each part charge, and accepting one keeps the other", () => {
    const { l, bank, load } = setup();
    const a = bank(-2000);
    const b = bank(-1000, "2026-03-06");
    load([listed("111-1", 3000, list)], [paidBy("111-1", -2000), paidBy("111-1", -1000, { date: "2026-03-05" })]);
    expect(live(l).map((c) => c.transaction_id)).toEqual([a, b]);
    expect(transactionOrder(l.db, a)!.orders[0]).toMatchObject({ partial: true, items: [{ name: "Lamp" }, { name: "Ruler" }] });
    approve(l, a);
    approve(l, b);
    expect(live(l).map((c) => c.state)).toEqual(["accepted", "accepted"]);
    expect(orderMatched(l.db, q.get(l.db, "SELECT id FROM retail_orders")!.id as string)).toBe(true);
    expect(count(l, "retail_product_categories")).toBe(0);
  });

  it("undoes and redoes one approval, and Not this order on one keeps the other", () => {
    const { l, bank, load } = setup();
    const a = bank(-1500);
    const b = bank(-1500, "2026-03-05");
    load([listed("111-1", 3000, list)], [paidBy("111-1", -1500), paidBy("111-1", -1500)]);
    expect(live(l).map((c) => c.transaction_id)).toEqual([a, b]);
    l.execute({ type: "approve", id: a, version: tx(l, a).version }, "user", "first");
    l.execute({ type: "undoAction", actionId: "first" }, "user", "undo");
    expect(live(l).map((c) => c.state)).toEqual(["suggested", "suggested"]);
    l.execute({ type: "undoAction", actionId: "undo" }, "user", "redo");
    approve(l, b);
    expect(live(l).map((c) => c.state)).toEqual(["accepted", "accepted"]);
    const c = live(l)[0];
    l.execute({ type: "dismissOrderMatch", chargeId: c.id as string, version: c.version as number });
    expect(live(l).map((x) => [x.transaction_id, x.state])).toEqual([[b, "accepted"]]);
  });

  it("links nothing else while the listed payment's bank row hasn't arrived", () => {
    const { l, bank, load } = setup();
    bank(-3000);
    load([listed("111-1", 3000, list)], [paidBy("111-1", -2000), paidBy("111-1", -1000)]);
    expect(live(l)).toEqual([]);
  });

  it("gives the same links whether payments come before or after the match, and never a second charge", () => {
    for (const accept of [false, true]) {
      const { l, bank, load } = setup();
      const id = bank(-3000);
      load([listed("111-1", 3000, list)]);
      if (accept) approve(l, id);
      load([], [paidBy("111-1", -3000)]);
      expect([live(l).length, paid(l, id)]).toEqual([1, ["Lamp", "Ruler"]]);
    }
  });

  it("names a part charge's items once prices are known, also after it's accepted", () => {
    const { l, bank, load } = setup();
    const a = bank(-2000);
    load([listed("111-1", 3000, list)], [paidBy("111-1", -2000), paidBy("111-1", -1000, { date: "2026-03-20" })]);
    approve(l, a);
    const result = load([page("111-1", 3000, priced(list, 2000, 1000))]);
    expect(paid(l, a)).toEqual(["Lamp"]);
    undoImport(l, result.batchId!);
    expect([paid(l, a), live(l).map((c) => c.state)]).toEqual([[], ["accepted"]]);
  });

  it("never looks for a bank row for a gift card, also when the export lists the same refund", () => {
    const { l, bank, load } = setup();
    const deposit = bank(1000, "2026-03-11");
    const charge = bank(-2000);
    load(
      [page("111-1", 3000, priced(list, 2000, 1000), 1000)],
      [paidBy("111-1", -1000, { paidWith: "gift_card" }), paidBy("111-1", -2000), paidBy("111-1", 1000, { paidWith: "gift_card", date: "2026-03-10" })],
      [{ orderRef: "111-1", date: "2026-03-10", amount: 1000 }],
    );
    expect([paid(l, deposit), live(l).map((c) => c.transaction_id)]).toEqual([[], [charge]]);
  });

  it("links a card refund once when the export lists it too, and two equal ones both", () => {
    const { l, bank, load } = setup();
    const a = bank(1000, "2026-03-11");
    load([page("111-1", 3000, priced(list, 2000, 1000))], [paidBy("111-1", 1000, { date: "2026-03-10" })], [{ orderRef: "111-1", date: "2026-03-09", amount: 1000 }]);
    expect([live(l).map((c) => [c.transaction_id, c.kind]), paid(l, a)]).toEqual([[[a, "reported"]], ["Ruler"]]);

    const two = setup();
    const x = two.bank(500, "2026-03-11");
    const y = two.bank(500, "2026-03-12");
    const refund = paidBy("111-2", 500, { date: "2026-03-10" });
    two.load([listed("111-2", 3000, list)], [refund, refund]);
    approve(two.l, x);
    approve(two.l, y);
    expect(live(two.l).map((c) => c.state)).toEqual(["accepted", "accepted"]);
  });

  it("works out a gift card part the export didn't say from the listed payments", () => {
    const { l, bank, load } = setup();
    const id = bank(-2000);
    load([bare("111-1", { total: 3000, items: priced(list, 2000, 1000) })], [paidBy("111-1", -1000, { paidWith: "gift_card" })]);
    expect(paid(l, id)).toEqual(["Lamp", "Ruler"]);
  });

  it("gives the same orders and links whatever order the pages and the export arrive in", () => {
    const exported = page("111-1", 3000, priced(list, 2000, 1000).map((i) => ({ ...i, total: i.amount })));
    const steps = [
      (s: ReturnType<typeof setup>) => s.load([listed("111-1", 3000, list)]),
      (s: ReturnType<typeof setup>) => s.load([page("111-1", 3000, priced(list, 2000, 1000))]),
      (s: ReturnType<typeof setup>) => s.load([], [paidBy("111-1", -2000), paidBy("111-1", -1000)]),
      (s: ReturnType<typeof setup>) => s.load([exported]),
    ];
    const perms = (l: number[]): number[][] => (l.length < 2 ? [l] : l.flatMap((x) => perms(l.filter((y) => y !== x)).map((p) => [x, ...p])));
    const seen = new Set<string>();
    for (const order of perms([0, 1, 2, 3])) {
      const s = setup();
      const a = s.bank(-2000);
      const b = s.bank(-1000);
      for (const i of order) steps[i](s);
      for (const i of order) steps[i](s);
      seen.add(JSON.stringify([paid(s.l, a), paid(s.l, b), live(s.l).length, items(s.l), count(s.l, "retail_entries")]));
    }
    expect([...seen]).toEqual([JSON.stringify([["Lamp"], ["Ruler"], 2, [["Lamp", 2000], ["Ruler", 1000]], 2])]);
  });

  it("an order with one item and no price is filed by that item", () => {
    const { l, bank, load, category, teach } = setup();
    const home = category("Home");
    teach("Lamp", home, "B0LAMP0");
    const id = bank(-3000);
    load([listed("111-1", 3000, names("Lamp"))]);
    expect(tx(l, id).category_id).toBe(home);
    approve(l, id);
    expect(learnedCategory(l.db, "amazon", "B0LAMP0")).toBe(home);
  });

  it("keeps a refund that names no items through undo and redo of its acceptance", () => {
    const { l, bank, load } = setup();
    const twice = [list[0], { ...list[0] }];
    const charge = bank(-3000);
    load([listed("111-1", 3000, twice)]);
    approve(l, charge);
    const back = bank(450, "2026-03-11");
    load([page("111-1", 3000, priced(twice, 2000, 1000))], [], [{ orderRef: "111-1", date: "2026-03-10", amount: 450 }]);
    expect(paid(l, back)).toEqual([]);
    l.execute({ type: "approve", id: back, version: tx(l, back).version }, "user", "first");
    l.execute({ type: "undoAction", actionId: "first" }, "user", "undo");
    l.execute({ type: "undoAction", actionId: "undo" }, "user", "redo");
    expect(live(l).filter((c) => c.amount > 0).map((c) => [c.transaction_id, c.state])).toEqual([[back, "accepted"]]);
  });

  it("names the same item with or without the listed payments when a gift card paid part", () => {
    const withTotals = priced(list, 2000, 1000).map((i) => ({ ...i, total: i.amount }));
    const both = setup();
    const ten = both.bank(-1000);
    const five = both.bank(-500, "2026-03-05");
    both.load([page("111-1", 3000, withTotals, 1500)], [paidBy("111-1", -1000), paidBy("111-1", -500)]);
    expect([paid(both.l, ten), paid(both.l, five)]).toEqual([["Lamp"], ["Ruler"]]);

    const none = setup();
    const a = none.bank(-1000);
    none.load([page("111-1", 3000, withTotals, 1000)], [paidBy("111-1", -1000), paidBy("111-1", -1000)]);
    none.bank(-1000, "2026-03-05");
    expect(paid(none.l, a)).toEqual([]);
  });

  it("goes by the bank row's date when an accepted refund explains one of two", () => {
    const { l, bank, load } = setup();
    const early = bank(500, "2026-03-11");
    const late = bank(500, "2026-03-31");
    load(
      [page("111-1", 3000, priced(list, 2000, 1000))],
      [paidBy("111-1", 500, { date: "2026-03-10" }), paidBy("111-1", 500, { date: "2026-03-30" })],
      [{ orderRef: "111-1", date: "2026-03-09", amount: 500 }, { orderRef: "111-1", date: "2026-03-29", amount: 500 }],
    );
    approve(l, late);
    load([listed("111-2", 700, names("Pen"))]);
    expect(live(l).map((c) => c.transaction_id).sort()).toEqual([early, late].sort());
  });

  it("links the second payment of an order with no items, and it isn't matched until both are accepted", () => {
    const { l, bank, load } = setup();
    const a = bank(-2000);
    load([page("111-1", 3000, [])], [paidBy("111-1", -2000), paidBy("111-1", -1000, { date: "2026-03-05" })]);
    approve(l, a);
    const id = q.get(l.db, "SELECT id FROM retail_orders")!.id as string;
    expect(orderMatched(l.db, id)).toBe(false);
    const b = bank(-1000, "2026-03-06");
    expect(live(l).map((c) => c.transaction_id)).toEqual([a, b]);
    approve(l, b);
    expect(orderMatched(l.db, id)).toBe(true);
  });

  it("keeps an accepted refund through redo after the order's items were replaced under an earlier suggestion", () => {
    const { l, bank, load, category } = setup();
    const refund = [{ orderRef: "111-1", date: "2026-03-10", amount: 450 }];
    load([page("111-1", 3000, priced(list, 2000, 1000))], [], refund);
    const first = bank(450, "2026-03-11");
    const full = priced(list, 2000, 1000).map((i) => ({ ...i, total: i.amount! + 100 }));
    load([page("111-1", 3200, full)], [paidBy("111-1", 450, { date: "2026-03-10" })], refund);
    l.execute({ type: "categorize", id: first, version: tx(l, first).version, categoryId: category("Home") }, "user", "first");
    l.execute({ type: "undoAction", actionId: "first" }, "user", "undo");
    l.execute({ type: "undoAction", actionId: "undo" }, "user", "redo");
    expect(live(l).map((c) => [c.transaction_id, c.state])).toEqual([[first, "accepted"]]);
  });

  it("names no item for a refund that could be an item's full price or the card's share of it", () => {
    const { l, bank, load } = setup();
    const back = bank(1000, "2026-03-11");
    load([page("111-1", 3000, priced(list, 2000, 1000).map((i) => ({ ...i, total: i.amount })), 1500)], [paidBy("111-1", 1000, { date: "2026-03-10" })]);
    expect([live(l).map((c) => c.transaction_id), paid(l, back)]).toEqual([[back], []]);
  });

  it("leaves the other of two equal refunds its suggestion when the first is accepted", () => {
    const { l, bank, load } = setup();
    const a = bank(500, "2026-03-20");
    const b = bank(500, "2026-03-22");
    load([page("111-1", 3000, priced(list, 2000, 1000))], [paidBy("111-1", 500, { date: "2026-03-10" }), paidBy("111-1", 500, { date: "2026-03-20" })]);
    expect(live(l)).toHaveLength(2);
    approve(l, a);
    load([listed("111-2", 700, names("Pen"))]);
    expect(live(l).map((c) => c.transaction_id).sort()).toEqual([a, b].sort());
  });
});
