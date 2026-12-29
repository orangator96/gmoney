// Stores that sell all sorts (docs/specs/2026-12-28-store-category-guesses): their past says nothing about the next charge.
import { describe, expect, it } from "vitest";
import { categoryExamples, guessTestRows, importRetailOrders, Ledger, openDb, q, rowsForModel, compareGuesses, type RetailItem } from "../src/index.ts";
import { mixedStore } from "../src/retail-stores.ts";
import { categorize, mixedRow } from "../src/categorize.ts";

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
  return { l, account, bank, category, tx, file, item, order, proposal, oldGuess, events };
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

describe("what else is cleared, kept and redone", () => {
  const unpriced = (name: string, amount: number): RetailItem => ({ name, quantity: 1, amount, total: null });
  const teach = (l: Ledger, key: string, categoryId: string) =>
    q.run(l.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES (?, 'amazon', ?, ?, 'earlier', '2026-01-01')", key, key, categoryId);

  it("drops gmoney's own model guess on a store charge, not an assistant's or one on an ordinary row", () => {
    const { l, bank, category, tx } = setup();
    const home = category("Home things");
    const [own, outside, ordinary] = [bank(SHOP), bank(SHOP, -1100), bank("CORNER DELI")];
    const suggest = (kind: "feature" | "mcp", transactionId: string) =>
      l.execute({ type: "proposeSuggestions", origin: { kind, name: kind, model: "m" }, items: [{ kind: "category", transactionId, categoryId: home }] });
    suggest("feature", own);
    suggest("mcp", outside);
    suggest("feature", ordinary);
    l.refreshWaiting();
    expect([own, outside, ordinary].map((id) => tx(id).category_id)).toEqual([null, home, home]);
    expect(l.listProposals({ status: "open" }).map((p) => p.transactionId).sort()).toEqual([outside, ordinary].sort());
  });

  it("gives gas filed under the store's own payee none of that payee's history", () => {
    const { l, account, bank, category, tx, file } = setup();
    const food = category("Food");
    const shop = bank("COSTCO WHSE 12");
    file(shop, food);
    const costco = tx(shop).payee_id as string;
    expect(categorize(l, { description: "COSTCO GAS", key: "COSTCO GAS", payeeId: costco, amount: -1000, date: "2026-12-01", accountId: account }).categoryId).toBeNull();
  });

  it("judges a split description by the row's own payee", () => {
    const { l, bank, tx } = setup();
    const id = bank("CORNER DELI");
    const payeeId = tx(id).payee_id as string;
    const row = { description: SHOP, key: "SHARED", payeeId };
    expect(mixedRow(l.db, row)).toBe(true);
    q.run(l.db, "INSERT INTO payee_aliases (key, payee_id, split_at) VALUES ('SHARED', ?, '2026-01-01')", payeeId);
    expect(mixedRow(l.db, row)).toBe(false);
  });

  it("leaves split and transfer rows as they are", () => {
    const { l, bank, category, tx, oldGuess } = setup();
    const home = category("Home things");
    const split = bank(SHOP);
    l.execute({ type: "split", id: split, version: tx(split).version, splits: [{ categoryId: home, amount: -400 }, { categoryId: home, amount: -600 }] });
    const transfer = bank(SHOP, -1200);
    oldGuess(transfer, home);
    q.run(l.db, "UPDATE transactions SET transfer_state = 'before_history' WHERE id = ?", transfer);
    const before = [tx(split).splits, tx(transfer).category_id];
    l.refreshWaiting();
    expect([tx(split).splits, tx(transfer).category_id]).toEqual(before);
  });

  it("redoes a waiting order suggestion on a refresh, once", () => {
    const { l, bank, category, order, item, proposal, events } = setup();
    const home = category("Home things");
    teach(l, "lamp", home);
    const id = bank(SHOP, -3000);
    order("112-1", [item("Lamp", 2000), item("Ruler", 1000)]);
    expect(proposal(id)!.parts!.map((p) => p.categoryId)).toEqual([home, null]);
    q.run(l.db, "DELETE FROM retail_product_categories");
    l.refreshWaiting();
    expect(proposal(id)).toBeUndefined();
    const before = events();
    l.refreshWaiting();
    expect(events()).toBe(before);
  });

  it.each(["rule", "imported"])("keeps a %s category when every part of the split would be empty", (source) => {
    const { l, bank, category, tx, order, proposal, oldGuess } = setup();
    const home = category("Home things");
    const id = bank(SHOP, -3000);
    oldGuess(id, home, source);
    order("112-1", [unpriced("Lamp", 2000), unpriced("Ruler", 1000)]);
    expect(proposal(id)).toBeUndefined();
    expect(tx(id)).toMatchObject({ category_id: home, category_source: source });
  });

  it.each(["history", "similar"])("doesn't bring back a %s guess when an order's suggestion is dismissed", (source) => {
    const { l, bank, category, tx, order, item, proposal, oldGuess } = setup();
    const home = category("Home things");
    const clothing = category("Clothes");
    teach(l, "lamp", home);
    const id = bank(SHOP, -2000);
    oldGuess(id, clothing, source);
    order("112-1", [item("Lamp", 2000)]);
    expect(tx(id).category_id).toBe(home);
    l.execute({ type: "dismissProposals", ids: [proposal(id)!.id] });
    expect(tx(id).category_id).toBeNull();
  });
});

/** Every item of the row's match filed under one category. */
function pick(l: Ledger, txId: string, categoryId: string) {
  const c = q.get(l.db, "SELECT id, version FROM retail_charges WHERE transaction_id = ?", txId)!;
  const items = q.all(l.db, "SELECT item_id FROM retail_charge_items WHERE charge_id = ?", c.id);
  return { chargeId: c.id as string, chargeVersion: c.version as number, items: items.map((i) => ({ itemId: i.item_id as string, categoryId })) };
}
