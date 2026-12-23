import { describe, expect, it } from "vitest";
import {
  ConflictError, importRetailOrders, learnedCategory, Ledger, listRetailOrders, openDb, orderMatched, q, transactionOrder,
  type RetailInput, type RetailItem, type RetailOrder,
} from "../src/index.ts";

// Costco receipts and online orders (docs/specs/2026-12-23-costco-receipts). Everything here is made up.

const item = (name: string, amount: number, spread = false): RetailItem => ({ productRef: `ref-${name}`, name, quantity: 1, amount, total: null, spread });
/** A receipt as the reader sends it: the tax is shared over the taxed items, and the card part is stated. */
const receipt = (ref: string, items: RetailItem[], tax = 0, over: Partial<RetailOrder> = {}): RetailOrder => {
  const total = items.reduce((s, i) => s + i.amount!, 0) + tax;
  return { orderRef: ref, date: "2026-03-02", total, cardTotal: total, tax, shipping: null, giftCard: 0, refunded: 0, digital: false, cancelled: false, items, spread: tax, raw: [{ "order id": ref }], ...over };
};

function setup() {
  const l = new Ledger(openDb(":memory:"));
  const { id: account } = l.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as { id: string };
  let n = 0;
  const bank = (amount: number, date = "2026-03-03", description = "COSTCO WHSE #0112") => {
    const externalId = String(++n);
    l.importBatch({ source: "test", accounts: [{ accountId: account, transactions: [{ externalId, date, amount, description, pending: false }] }] });
    return q.get(l.db, "SELECT t.id FROM transactions t JOIN imported_records r ON r.transaction_id = t.id WHERE r.external_id = ?", externalId)!.id as string;
  };
  const load = (orders: RetailOrder[], entries: RetailInput["entries"] = []) => importRetailOrders(l, { retailer: "costco", orders, refunds: [], entries });
  const category = (name: string) => (l.execute({ type: "createCategory", name, parentId: null }).result as { id: string }).id;
  return { l, bank, load, category };
}

const tx = (l: Ledger, id: string) => l.getTransaction(id)!;
const paid = (l: Ledger, id: string) =>
  q.all(l.db, "SELECT i.name FROM retail_charges c JOIN retail_charge_items x ON x.charge_id = c.id JOIN retail_items i ON i.id = x.item_id WHERE c.transaction_id = ? AND c.state != 'dismissed' ORDER BY i.name", id).map((r) => r.name);
const charges = (l: Ledger, id: string) => q.all(l.db, "SELECT * FROM retail_charges WHERE transaction_id = ? AND state != 'dismissed'", id);
const totals = (l: Ledger) => q.all(l.db, "SELECT name, total FROM retail_items ORDER BY rowid").map((i) => [i.name, i.total]);
const splits = (l: Ledger, id: string) => q.all(l.db, "SELECT category_id, amount FROM splits WHERE transaction_id = ? ORDER BY ABS(amount) DESC", id).map((s) => [s.category_id, s.amount]);
const proposal = (l: Ledger, id: string) => l.listProposals().find((p) => p.transactionId === id);
const undo = (l: Ledger, actionId: string) => l.execute({ type: "undoAction", actionId });
const detail = (l: Ledger, id: string) => transactionOrder(l.db, id)!;
/** `splitByItem` with a category for each item by name. */
const byItem = (l: Ledger, id: string, choose: (name: string) => string) => {
  const o = detail(l, id);
  return l.execute({ type: "splitByItem", id, version: tx(l, id).version, chargeId: o.chargeId, chargeVersion: o.version, items: o.byItem!.map((i) => ({ itemId: i.itemId, categoryId: choose(i.name) })) });
};

describe("receipts", () => {
  it("shares the tax over the taxed items to the cent, and the totals add up to the receipt", () => {
    const { l, load } = setup();
    load([receipt("W1", [item("Oil", 1599), item("Towel", 1999, true), item("Battery", 1499, true)], 287)]);
    expect(totals(l)).toEqual([["Oil", 1599], ["Towel", 2163], ["Battery", 1622]]);
    expect(listRetailOrders(l.db)[0]).toMatchObject({ total: 5384, url: null, receipt: true, tax: 287 });
  });

  it("shares a negative amount, and refuses items that don't add up to the total", () => {
    const { l, load } = setup();
    expect(load([receipt("W1", [item("Oil", 1000, true), item("Pan", 3000, true)], -101, { tax: 0 })]).orders.added).toBe(1);
    expect(totals(l)).toEqual([["Oil", 975], ["Pan", 2924]]);
    const r = load([receipt("W2", [item("Oil", 1000, true)], 0, { total: 999 }), receipt("W3", [item("Oil", 1000)], 5)]);
    expect(r.orders.added).toBe(0);
    expect(r.skipped.map((s) => s.orderRef)).toEqual(["W2", "W3"]);
  });

  it("adds nothing for the same receipt twice, and reads an online order number as a number", () => {
    const { l, load } = setup();
    load([receipt("W1", [item("Oil", 1599)])]);
    expect(load([receipt("W1", [item("Oil", 1599)])]).batchId).toBeNull();
    load([receipt("1100000001", [item("Stand", 6000)])]);
    expect(listRetailOrders(l.db).map((o) => o.receipt).sort()).toEqual([false, true]);
  });
});

describe("matching", () => {
  it("links the whole card amount only, never some of the items", () => {
    const { l, bank, load } = setup();
    // A fuel charge that one of the items happens to equal.
    const fuel = bank(-3000, "2026-03-03", "COSTCO GAS #0112");
    load([receipt("W1", [item("Stand", 6000), item("Cushion", 3000)])]);
    expect(charges(l, fuel)).toEqual([]);
    const whole = bank(-9000);
    expect(paid(l, whole)).toEqual(["Cushion", "Stand"]);
  });

  it("links what the card paid when cash or a shop card paid the rest, and nothing for cash alone", () => {
    const { l, bank, load } = setup();
    const mixed = bank(-4000);
    const zero = bank(-1000);
    load([receipt("W1", [item("Oil", 5000), item("Pan", 1000)], 0, { cardTotal: 4000 }), receipt("W2", [item("Pen", 1000)], 0, { cardTotal: 0 })]);
    expect([paid(l, mixed), paid(l, zero)]).toEqual([["Oil", "Pan"], []]);
    // Each item's part of the card charge is its share.
    expect(detail(l, mixed).byItem!.map((i) => i.amount)).toEqual([-3333, -667]);
  });

  it("finds each card's own charge when a receipt was paid with two", () => {
    const { l, bank, load } = setup();
    const a = bank(-4000);
    const b = bank(-2000);
    load([receipt("W1", [item("Oil", 5000), item("Pan", 1000)])], [
      { orderRef: "W1", date: "2026-03-02", amount: -4000, paidWith: "card" },
      { orderRef: "W1", date: "2026-03-02", amount: -2000, paidWith: "card" },
    ]);
    expect([charges(l, a).length, charges(l, b).length]).toEqual([1, 1]);
    // Which items each card paid for isn't known, so there is no item-by-item filing.
    expect(detail(l, a).byItem).toBeUndefined();
    l.execute({ type: "categorize", id: a, version: tx(l, a).version, categoryId: setupCategory(l) });
    l.execute({ type: "categorize", id: b, version: tx(l, b).version, categoryId: setupCategory(l) });
    expect(orderMatched(l.db, listRetailOrders(l.db)[0].id)).toBe(true);
  });

  it("links neither of two receipts of one amount", () => {
    const { l, bank, load } = setup();
    const id = bank(-1000);
    load([receipt("W1", [item("Oil", 1000)]), receipt("W2", [item("Pan", 1000)])]);
    expect(charges(l, id)).toEqual([]);
  });

  it("never pairs a Costco order with an Amazon charge, or the other way round", () => {
    const { l, bank, load } = setup();
    const amazon = bank(-1000, "2026-03-03", "AMAZON MKTPL*AB12CD34");
    load([receipt("W1", [item("Oil", 1000)])]);
    importRetailOrders(l, { retailer: "amazon", orders: [receipt("111-1", [item("Pan", 2000)])], refunds: [] });
    const costco = bank(-2000);
    expect([charges(l, amazon), charges(l, costco)]).toEqual([[], []]);
  });

  it("keeps a product's category to its own store", () => {
    const { l, bank, load, category } = setup();
    const home = category("Home");
    const id = bank(-1000);
    load([receipt("W1", [item("Oil", 1000)])]);
    l.execute({ type: "categorize", id, version: tx(l, id).version, categoryId: home });
    expect([learnedCategory(l.db, "costco", "ref-Oil"), learnedCategory(l.db, "amazon", "ref-Oil")]).toEqual([home, null]);
  });

  it("names the store's suggestion and its events", () => {
    const { l, bank, load, category } = setup();
    const home = category("Home");
    const id = bank(-1000);
    load([receipt("W1", [item("Oil", 1000)])]);
    l.execute({ type: "categorize", id, version: tx(l, id).version, categoryId: home });
    const second = bank(-1000, "2026-03-04");
    load([receipt("W2", [item("Oil", 1000)], 0, { date: "2026-03-04" })]);
    expect(proposal(l, second)).toMatchObject({ origin: { name: "Store order" } });
    const history = l.transactionDetail(second)!.history;
    expect(history).toContainEqual(expect.objectContaining({ kind: "order_matched", retailer: "costco", orders: [], receipts: ["2026-03-04"] }));
    expect(history).toContainEqual(expect.objectContaining({ kind: "category_guessed", suggestedBy: { name: "Store order", retailer: "costco" } }));
  });
});

function setupCategory(l: Ledger) {
  return (l.execute({ type: "createCategory", name: `Things ${q.get(l.db, "SELECT COUNT(*) AS n FROM categories")!.n}`, parentId: null }).result as { id: string }).id;
}

describe("item by item", () => {
  const items = () => [item("Sock", 1390), item("Food", 3530, true), item("Oil", 1599), item("Bean", 1499)];
  const big = () => {
    const s = setup();
    const id = s.bank(-8300);
    s.load([receipt("W1", items(), 282)]);
    return { ...s, id };
  };

  it("shares one Uncategorized part among the items with no category", () => {
    const { l, bank, load, category } = setup();
    const home = category("Home");
    q.run(l.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES ('x', 'costco', 'ref-Oil', ?, 'x', '2026-01-01')", home);
    const id = bank(-3000);
    load([receipt("W1", [item("Oil", 1000), item("Pan", 1500), item("Pen", 500)])]);
    expect(proposal(l, id)!.parts!.map((p) => [p.categoryId, p.amount])).toEqual([[null, -2000], [home, -1000]]);
  });

  it("offers the items with what each is of the charge", () => {
    const { l, id } = big();
    expect(detail(l, id).byItem!.map((i) => i.amount)).toEqual([-1390, -3812, -1599, -1499]);
  });

  it("files one split per category, accepts the match, teaches each product, and undoes as one", () => {
    const { l, id, category } = big();
    const [pets, food] = [category("Pets"), category("Groceries")];
    const { actionId } = byItem(l, id, (name) => (name === "Food" || name === "Sock" ? pets : food));
    expect(splits(l, id)).toEqual([[pets, -5202], [food, -3098]]);
    expect(charges(l, id)[0].state).toBe("accepted");
    expect(["Food", "Oil"].map((n) => learnedCategory(l.db, "costco", `ref-${n}`))).toEqual([pets, food]);
    expect(detail(l, id).byItem).toBeUndefined();
    expect(l.transactionDetail(id)!.history).toContainEqual(expect.objectContaining({ kind: "order_accepted", byItem: 4 }));

    undo(l, actionId!);
    expect([splits(l, id), charges(l, id)[0].state, learnedCategory(l.db, "costco", "ref-Oil")]).toEqual([[], "suggested", null]);
  });

  it("files the whole row under one category when every item has it", () => {
    const { l, id, category } = big();
    const food = category("Groceries");
    byItem(l, id, () => food);
    expect([splits(l, id), tx(l, id).category_id, charges(l, id)[0].state]).toEqual([[], food, "accepted"]);
  });

  it("takes more than twenty items", () => {
    const { l, bank, load, category } = setup();
    const [a, b] = [category("A"), category("B")];
    const many = Array.from({ length: 30 }, (_, i) => item(`Thing number ${i}`, 100 + i, i % 2 === 0));
    const total = many.reduce((s, i) => s + i.amount!, 0) + 77;
    const id = bank(-total);
    load([receipt("W1", many, 77)]);
    byItem(l, id, (name) => (Number(name.split(" ").pop()) < 15 ? a : b));
    expect(splits(l, id).reduce((s, [, x]) => s + (x as number), 0)).toBe(-total);
    expect(splits(l, id)).toHaveLength(2);
  });

  it("refuses a stale row, a stale charge, a missing item or a missing category", () => {
    const { l, id, category } = big();
    const food = category("Groceries");
    const o = detail(l, id);
    const version = tx(l, id).version;
    const all = o.byItem!.map((i) => ({ itemId: i.itemId, categoryId: food }));
    const cmd = { type: "splitByItem" as const, id, version, chargeId: o.chargeId, chargeVersion: o.version, items: all };
    expect(() => l.execute({ ...cmd, version: version - 1 })).toThrow(ConflictError);
    expect(() => l.execute({ ...cmd, chargeVersion: o.version + 1 })).toThrow(ConflictError);
    expect(() => l.execute({ ...cmd, chargeId: "gone" })).toThrow(ConflictError);
    expect(() => l.execute({ ...cmd, items: all.slice(1) })).toThrow("Those aren't");
    expect(() => l.execute({ ...cmd, items: [...all, all[0]] })).toThrow("Those aren't");
    expect(() => l.execute({ ...cmd, items: all.map((x, n) => (n ? x : { ...x, categoryId: "" })) })).toThrow("Pick a category");
    expect([splits(l, id), charges(l, id)[0].state]).toEqual([[], "suggested"]);
  });
});

it("shows the same cents it stores for a charge over two orders", () => {
  // Ids are random, so anything that lists by them is only sometimes wrong: try enough ledgers to catch it.
  for (let n = 0; n < 20; n++) {
    const { l, bank, category } = setup();
    const [a, b] = [category("A"), category("B")];
    const digital = (ref: string, name: string, giftCard: number) => receipt(ref, [item(name, 1000)], 0, { digital: true, giftCard, cardTotal: 1000 - giftCard });
    importRetailOrders(l, { retailer: "amazon", orders: [digital("D01-1", "Early", 500), digital("D01-2", "Late", 499)], refunds: [] });
    const id = bank(-1001, "2026-03-03", "AMAZON MKTPL*AB12CD34");
    const shown = new Map(detail(l, id).byItem!.map((i) => [i.name, i.amount]));
    byItem(l, id, (name) => (name === "Early" ? a : b));
    expect(new Map(splits(l, id).map(([c, x]) => [c === a ? "Early" : "Late", x]))).toEqual(shown);
  }
});

describe("undoing an import", () => {
  it("takes back the first of two receipts, and refuses one a later import built on", () => {
    const { l, bank, load } = setup();
    const first = load([receipt("W1", [item("Oil", 1000)])]);
    load([receipt("W2", [item("Pan", 2000)])]);
    const id = bank(-1000);
    expect(charges(l, id)).toHaveLength(1);
    l.execute({ type: "undoBatch", batchId: first.batchId! });
    expect(listRetailOrders(l.db).map((o) => o.orderRef)).toEqual(["W2"]);
    expect(charges(l, id)).toEqual([]);

    const again = load([receipt("W3", [item("Pen", 300)])]);
    load([receipt("W3", [item("Pen", 300)])], [{ orderRef: "W3", date: "2026-03-02", amount: -300, paidWith: "card" }]);
    expect(() => l.execute({ type: "undoBatch", batchId: again.batchId! })).toThrow("A newer order import");
  });
});
