import { describe, expect, it } from "vitest";
import {
  importRetailOrders, learnedCategory, Ledger, listRetailOrders, openDb, q, transactionOrder,
  type RetailEntry, type RetailItem, type RetailOrder,
} from "../src/index.ts";

// Sam's Club orders (docs/specs/2026-12-23-sams-club). Everything here is made up.

const item = (name: string, amount: number, spread = true): RetailItem => ({ name, quantity: 1, amount, total: null, spread });
const tip = item("Driver tip", 500, false);
/** An order as the parser sends it: what the items don't add up to is shared over all but the tip. */
const order = (over: Partial<RetailOrder> = {}, items = [item("Oil", 1000), item("Towel", 3000), tip]): RetailOrder => {
  const total = over.total ?? items.reduce((s, i) => s + i.amount!, 0) + 200;
  return { orderRef: "100000000000001", date: "2026-03-10", total, cardTotal: total, tax: 200, shipping: null, giftCard: 0, refunded: 0, digital: false, cancelled: false, items, spread: 200, raw: [{ "order id": "100000000000001" }], ...over };
};
const card = (amount: number, orderRef = "100000000000001"): RetailEntry => ({ orderRef, date: "2026-03-10", amount, paidWith: "card" });

function setup() {
  const l = new Ledger(openDb(":memory:"));
  const { id: account } = l.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as { id: string };
  let n = 0;
  const bank = (amount: number, date = "2026-03-10", description = "SAMSCLUB #0001") => {
    const externalId = String(++n);
    l.importBatch({ source: "test", accounts: [{ accountId: account, transactions: [{ externalId, date, amount, description, pending: false }] }] });
    return q.get(l.db, "SELECT t.id FROM transactions t JOIN imported_records r ON r.transaction_id = t.id WHERE r.external_id = ?", externalId)!.id as string;
  };
  const load = (orders: RetailOrder[], entries: RetailEntry[] = []) => importRetailOrders(l, { retailer: "sams_club", orders, refunds: [], entries });
  return { l, bank, load };
}

const linked = (l: Ledger, id: string) => q.all(l.db, "SELECT * FROM retail_charges WHERE transaction_id = ? AND state != 'dismissed'", id).length;
const entries = (l: Ledger) => q.all(l.db, "SELECT date, amount FROM retail_entries ORDER BY amount").map((e) => [e.date, e.amount]);
const stored = (l: Ledger) => q.get(l.db, "SELECT date, total, card_total, gift_card FROM retail_orders")!;

describe("matching", () => {
  it.each(["SAMS CLUB #0001", "SAM'S CLUB 0001", "SAMSCLUB.COM"])("knows %s", (description) => {
    const { l, bank, load } = setup();
    const t = bank(-4700, "2026-03-11", description);
    load([order()]);
    expect(linked(l, t)).toBe(1);
  });

  it("takes a charge up to 3 days before the order's date, for the order and for its payments", () => {
    const early = setup();
    const two = early.bank(-4700, "2026-03-08");
    early.load([order()]);
    expect(linked(early.l, two)).toBe(1);
    expect(transactionOrder(early.l.db, two)).toBeTruthy();

    const far = setup();
    const four = far.bank(-4700, "2026-03-06");
    far.load([order()]);
    expect(linked(far.l, four)).toBe(0);

    const split = setup();
    const a = split.bank(-3000, "2026-03-08");
    const b = split.bank(-1700, "2026-03-08");
    split.load([order()], [card(-3000), card(-1700)]);
    expect([linked(split.l, a), linked(split.l, b)]).toEqual([1, 1]);
  });

  it("gives payments that came with the order its 14 days", () => {
    const late = setup();
    const a = late.bank(-3000, "2026-03-24");
    const b = late.bank(-1700, "2026-03-16");
    late.load([order()], [card(-3000), card(-1700)]);
    expect([linked(late.l, a), linked(late.l, b)]).toEqual([1, 1]);
    const after = setup();
    const c = after.bank(-3000, "2026-03-25");
    after.load([order()], [card(-3000), card(-1700)]);
    expect(linked(after.l, c)).toBe(0);
  });

  it("links a changed final charge only once the new copy says so", () => {
    const { l, bank, load } = setup();
    const t = bank(-4900);
    load([order()]);
    expect(linked(l, t)).toBe(0);
    load([order({ total: 4900, spread: 400 })]);
    expect(linked(l, t)).toBe(1);
  });

  it.each(["amazon", "costco"] as const)("leaves %s without days before the order", (retailer) => {
    const { l, bank } = setup();
    const t = bank(-4700, "2026-03-09", retailer === "costco" ? "COSTCO WHSE #0112" : "AMAZON MKTPL*AB12");
    importRetailOrders(l, { retailer, orders: [order()], refunds: [] });
    expect(linked(l, t)).toBe(0);
  });

  it("never links some of the items, or another store's charge", () => {
    const { l, bank, load } = setup();
    // The towel's share of what the card paid, which a store charging in parts would take.
    const fuel = bank(-3133, "2026-03-10", "SAMSCLUB GAS");
    const other = bank(-4700, "2026-03-10", "COSTCO WHSE #0112");
    load([order()]);
    expect([linked(l, fuel), linked(l, other)]).toEqual([0, 0]);
  });
});

describe("the same order again", () => {
  it("takes the latest copy's amounts, 0 included, and keeps the later date", () => {
    const { l, load } = setup();
    load([order({ cardTotal: 3700, giftCard: 1000 })]);
    load([order({ date: "2026-03-09", cardTotal: 4700, giftCard: 0 })]);
    expect(stored(l)).toMatchObject({ date: "2026-03-10", total: 4700, card_total: 4700, gift_card: 0 });
    expect(load([order({ date: "2026-03-09" })]).batchId).toBeNull();
    load([order({ date: "2026-03-12" })]);
    expect(stored(l).date).toBe("2026-03-12");
  });

  it("replaces the payments rather than adding to them, and an undecided match is redone", () => {
    const { l, bank, load } = setup();
    const a = bank(-3000);
    const b = bank(-1700);
    load([order()], [card(-3000), card(-1700)]);
    expect(entries(l)).toEqual([["2026-03-10", -3000], ["2026-03-10", -1700]]);
    const later = load([order({ date: "2026-03-11" })], [card(-2500), card(-2200)]);
    expect(later.orders.updated).toBe(1);
    expect(entries(l)).toEqual([["2026-03-11", -2500], ["2026-03-11", -2200]]);
    expect([linked(l, a), linked(l, b)]).toEqual([0, 0]);
    // One card now: no payments are listed at all.
    const c = bank(-4700, "2026-03-11");
    load([order({ date: "2026-03-11" })]);
    expect(entries(l)).toEqual([]);
    expect(linked(l, c)).toBe(1);
  });

  it("adds none of a rejected copy's payments to the stored ones", () => {
    const { l, load } = setup();
    load([order()], [card(-3000), card(-1700)]);
    expect(load([order({ total: 9999 })], [card(-9999)]).skipped).toHaveLength(1);
    expect(entries(l)).toEqual([["2026-03-10", -3000], ["2026-03-10", -1700]]);
  });

  it("undoes newest first, and undoing brings the earlier payments back", () => {
    const { l, load } = setup();
    const first = load([order()], [card(-3000), card(-1700)]);
    const second = load([order()]);
    expect(() => l.execute({ type: "undoBatch", batchId: first.batchId! })).toThrow(/newer order import/);
    l.execute({ type: "undoBatch", batchId: second.batchId! });
    expect(entries(l)).toEqual([["2026-03-10", -3000], ["2026-03-10", -1700]]);
  });

  it("changes nothing once the match is accepted", () => {
    const { l, bank, load } = setup();
    const t = bank(-4700);
    load([order()]);
    const { id: categoryId } = l.execute({ type: "createCategory", name: "Home", parentId: null }).result as { id: string };
    const found = transactionOrder(l.db, t)!;
    l.execute({ type: "splitByItem", id: t, version: l.getTransaction(t)!.version, chargeId: found.chargeId, chargeVersion: found.version, items: found.byItem!.map((i) => ({ itemId: i.itemId, categoryId })) });
    const again = load([order({ date: "2026-03-12", total: 4900, spread: 400 })], [card(-4900)]);
    expect(again.batchId).toBeNull();
    expect(again.orders.unchanged).toBe(1);
    expect(stored(l)).toMatchObject({ date: "2026-03-10", total: 4700 });
    expect(entries(l)).toEqual([]);
    expect(learnedCategory(l.db, "sams_club", "driver tip")).toBe(categoryId);
  });
});

describe("shown and linked", () => {
  it("links an order to the store's page, and not a purchase in the club", () => {
    const { l, load } = setup();
    load([order(), order({ orderRef: "Tabc", date: "2026-03-01" })]);
    expect(listRetailOrders(l.db).map((o) => [o.url, o.receipt]).sort()).toEqual([[null, true], ["https://www.samsclub.com/orders/100000000000001", false]].sort());
  });
});
