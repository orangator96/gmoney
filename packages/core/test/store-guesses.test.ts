// Stores that sell all sorts (docs/specs/2026-12-28-store-category-guesses): their past says nothing about the next charge.
import { describe, expect, it } from "vitest";
import { categoryExamples, guessTestRows, importRetailOrders, Ledger, openDb, q, rowsForModel, compareGuesses, type RetailItem } from "../src/index.ts";
import { mixedStore } from "../src/retail-stores.ts";

function setup() {
  const l = new Ledger(openDb(":memory:"));
  const { id: account } = l.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as { id: string };
  let n = 0;
  const bank = (description: string, amount = -1000) => {
    const externalId = String(++n);
    l.importBatch({ source: "test", accounts: [{ accountId: account, transactions: [{ externalId, date: "2026-03-04", amount, description, pending: false }] }] });
    return q.get(l.db, "SELECT transaction_id AS id FROM imported_records WHERE external_id = ?", externalId)!.id as string;
  };
  const category = (name: string) => (l.execute({ type: "createCategory", name, parentId: null }).result as { id: string }).id;
  const tx = (id: string) => l.getTransaction(id)!;
  const file = (id: string, categoryId: string) => {
    l.execute({ type: "categorize", id, version: tx(id).version, categoryId });
    l.execute({ type: "approve", id, version: tx(id).version });
  };
  const item = (name: string, amount: number): RetailItem => ({ name, quantity: 1, amount, total: amount });
  const order = (orderRef: string, items: RetailItem[]) =>
    importRetailOrders(l, {
      retailer: "amazon",
      orders: [{ orderRef, date: "2026-03-02", total: items.reduce((s, i) => s + i.amount!, 0), tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false, items, raw: [{ id: orderRef }] }],
      refunds: [],
    });
  const proposal = (id: string) => l.listProposals().find((p) => p.transactionId === id);
  /** What an older version left: the payee's past put on a waiting row. */
  const oldGuess = (id: string, categoryId: string, source = "history") => q.run(l.db, "UPDATE transactions SET category_id = ?, category_source = ? WHERE id = ?", categoryId, source, id);
  const events = () => q.get(l.db, "SELECT COUNT(*) AS n FROM events")!.n;
  return { l, bank, category, tx, file, item, order, proposal, oldGuess, events };
}

const SHOP = "AMAZON MKTPL*AB12CD34";

describe("which charges could be anything", () => {
  it("is a store's charge without one of its one-thing words, matched whole", () => {
    expect(mixedStore(SHOP)).toBe("amazon");
    expect(mixedStore("COSTCO WHSE LAS VEGAS")).toBe("costco");
    expect(mixedStore("COSTCO GAS #0123")).toBeNull();
    expect(mixedStore("SAMSCLUB MEMBERSHIP")).toBeNull();
    expect(mixedStore("AMAZON PRIME*AB12")).toBeNull();
    expect(mixedStore("Corner Deli")).toBeNull();
  });
});

describe("guesses for a store that sells all sorts", () => {
  it("never come from what the store's earlier charges were filed as", () => {
    const { l, bank, category, tx, file } = setup();
    const clothing = category("Clothes");
    const waiting = bank(SHOP);
    for (let i = 0; i < 3; i++) file(bank(SHOP), clothing);
    l.refreshWaiting();
    expect(tx(waiting).category_id).toBeNull();
    expect(tx(bank(SHOP)).category_id).toBeNull();
    expect(rowsForModel(l)).toEqual([]);
    expect(categoryExamples(l)).toEqual([]);
    expect(guessTestRows(l)).toEqual([]);
    const ways = compareGuesses(l, waiting)!;
    for (const way of ["history", "similar"]) expect(ways.find((w) => w.way === way)).toMatchObject({ categoryId: null, why: "mixed_store" });
  });

  it("leaves other payees and one-thing charges their history", () => {
    const { bank, category, tx, file } = setup();
    const eat = category("Lunches");
    const fuel = category("Fill-ups");
    file(bank("CORNER DELI"), eat);
    expect(tx(bank("CORNER DELI")).category_source).toBe("history");
    file(bank("COSTCO GAS"), fuel);
    expect(tx(bank("COSTCO GAS")).category_id).toBe(fuel);
  });

  it("clears the old ones that are waiting, and only those", () => {
    const { l, bank, category, tx, file, oldGuess, events } = setup();
    const clothing = category("Clothes");
    const approved = bank(SHOP);
    file(approved, clothing);
    const history = bank(SHOP);
    const similar = bank(SHOP);
    const mine = bank(SHOP);
    l.execute({ type: "categorize", id: mine, version: tx(mine).version, categoryId: clothing });
    oldGuess(history, clothing);
    oldGuess(similar, clothing, "similar");
    l.refreshWaiting();
    expect([tx(history).category_id, tx(similar).category_id]).toEqual([null, null]);
    expect([tx(approved).category_id, tx(mine).category_id]).toEqual([clothing, clothing]);
    const before = events();
    l.refreshWaiting();
    expect(events()).toBe(before);
  });

  it("keeps a rule's category when nothing is known about the items", () => {
    const { l, bank, category, tx, order, item, proposal } = setup();
    const home = category("Home things");
    l.execute({ type: "createRule", pattern: "AMAZON", categoryId: home });
    const id = bank(SHOP, -3000);
    order("112-1", [item("Lamp", 2000), item("Ruler", 1000)]);
    expect(proposal(id)).toBeUndefined();
    expect(tx(id).category_id).toBe(home);
  });
});

describe("guesses from a linked order's items", () => {
  it("never fills an unknown item with the store's usual category, and a newly taught one spreads without an import", () => {
    const { l, bank, category, tx, file, order, item, proposal } = setup();
    const clothing = category("Clothes");
    const home = category("Home things");
    file(bank(SHOP), clothing);
    const first = bank(SHOP, -3000);
    order("112-1", [item("Lamp", 2000), item("Ruler", 1000)]);
    // Nothing known about either item: no suggestion, and not the store's usual category.
    expect([proposal(first), tx(first).category_id]).toEqual([undefined, null]);
    const second = bank(SHOP, -2500);
    order("112-2", [item("Lamp", 2000), item("Glue", 500)]);
    l.execute({ type: "splitByItem", id: first, version: tx(first).version, ...pick(l, first, home) });
    l.reguessPayees([tx(first).payee_id!]);
    expect(proposal(second)!.parts!.map((p) => p.categoryId)).toEqual([home, null]);
  });
});

/** Every item of the row's match filed under one category. */
function pick(l: Ledger, txId: string, categoryId: string) {
  const c = q.get(l.db, "SELECT id, version FROM retail_charges WHERE transaction_id = ?", txId)!;
  const items = q.all(l.db, "SELECT item_id FROM retail_charge_items WHERE charge_id = ?", c.id);
  return { chargeId: c.id as string, chargeVersion: c.version as number, items: items.map((i) => ({ itemId: i.item_id as string, categoryId })) };
}
