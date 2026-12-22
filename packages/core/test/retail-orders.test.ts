import { describe, expect, it } from "vitest";
import { importRetailOrders, Ledger, openDb, previewRetailOrders, q, type RetailInput, type RetailItem, type RetailOrder } from "../src/index.ts";

const open = () => new Ledger(openDb(":memory:"));
const item = (name: string, amount: number, total: number | null = null): RetailItem => ({ name, quantity: 1, amount, total });
const order = (over: Partial<RetailOrder> = {}): RetailOrder => ({
  orderRef: "112-1", date: "2026-03-02", total: null, tax: null, shipping: null, giftCard: null, refunded: 0, digital: false, cancelled: false, items: [], raw: [{ "order id": "112-1" }], ...over,
});
const input = (orders: RetailOrder[], refunds: RetailInput["refunds"] = []): RetailInput => ({ retailer: "amazon", orders, refunds });

/** The extension's two files, then the zip's. */
const totals = order({ total: 3000, tax: 200, shipping: 0, giftCard: 500, raw: [{ total: "$25.00" }] });
const items = order({ items: [item("Lamp", 2000), item("Ruler", 800)], raw: [{ description: "Lamp" }] });
const zip = order({ total: 2900, tax: 200, shipping: 0, giftCard: null, items: [item("Lamp", 2000, 2150), item("Ruler", 800, 850)], raw: [{ "Product Name": "Lamp" }] });

const stored = (l: Ledger) => q.get(l.db, "SELECT * FROM retail_orders") as Record<string, unknown>;
const names = (l: Ledger) => q.all(l.db, "SELECT name, total FROM retail_items ORDER BY name");
const count = (l: Ledger, table: string) => (q.get(l.db, `SELECT COUNT(*) AS n FROM ${table}`) as { n: number }).n;

describe("importing store orders", () => {
  it("joins the two halves, however they arrive, and counts each order once", () => {
    for (const orders of [[totals, items], [items, totals]]) {
      const l = open();
      expect(importRetailOrders(l, input(orders))).toMatchObject({ orders: { added: 1, updated: 0, unchanged: 0 }, items: 2 });
      expect(stored(l)).toMatchObject({ order_ref: "112-1", total: 3000, gift_card: 500, tax: 200 });
      expect(names(l)).toHaveLength(2);
    }
  });

  it("writes nothing for a preview, and the preview says what the import then does", () => {
    const l = open();
    const before = l.latestSeq();
    const preview = previewRetailOrders(l, input([totals, items]));
    expect([l.latestSeq(), count(l, "retail_orders"), count(l, "import_batches")]).toEqual([before, 0, 0]);
    expect({ ...importRetailOrders(l, input([totals, items])), batchId: null }).toEqual(preview);
  });

  it("leaves no empty batch when a file is imported again", () => {
    const l = open();
    importRetailOrders(l, input([totals, items]));
    expect(importRetailOrders(l, input([totals, items]))).toMatchObject({ batchId: null, orders: { added: 0, updated: 0, unchanged: 1 } });
    expect(count(l, "import_batches")).toBe(1);
  });

  it("keeps the fuller items and a known gift card amount whichever source comes second", () => {
    const l = open();
    importRetailOrders(l, input([zip]));
    importRetailOrders(l, input([totals, items]));
    expect(stored(l)).toMatchObject({ total: 2900, gift_card: 500 });
    expect(names(l).map((i) => i.total)).toEqual([2150, 850]);

    const other = open();
    importRetailOrders(other, input([totals, items]));
    importRetailOrders(other, input([{ ...zip, giftCard: 0 }]));
    expect(stored(other)).toMatchObject({ gift_card: 500 });
    expect(names(other).map((i) => i.total)).toEqual([2150, 850]);
  });

  it("keeps a cancellation, in whatever order the files come", () => {
    const cancelled = order({ cancelled: true });
    for (const files of [[[cancelled], [items], [zip]], [[items, cancelled]], [[cancelled, items]], [[zip], [cancelled], [zip]]]) {
      const l = open();
      for (const file of files) importRetailOrders(l, input(file));
      expect(stored(l)).toMatchObject({ cancelled: 1, total: null, gift_card: 0 });
    }
  });

  it("keeps the items of an order a charge is matched to", () => {
    const l = open();
    importRetailOrders(l, input([items]));
    const { id: accountId } = l.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as { id: string };
    l.importBatch({ source: "test", accounts: [{ accountId, transactions: [{ externalId: "1", date: "2026-03-04", amount: -3000, description: "AMAZON", pending: false }] }] });
    const tx = q.get(l.db, "SELECT id FROM transactions") as { id: string };
    q.run(
      l.db,
      "INSERT INTO retail_charges (id, retailer, order_id, date, amount, kind, transaction_id, state, created_at, updated_at) VALUES ('c', 'amazon', ?, '2026-03-04', -3000, 'inferred', ?, 'suggested', '', '')",
      stored(l).id as string,
      tx.id,
    );
    importRetailOrders(l, input([zip]));
    expect(names(l).map((i) => i.total)).toEqual([null, null]);
  });

  it("keeps a repeated row twice, and once more adds nothing", () => {
    const l = open();
    const twice = order({ items: [item("Pen", 100), item("Pen", 100)], raw: [{ description: "Pen" }, { description: "Pen" }] });
    importRetailOrders(l, input([twice]));
    expect(importRetailOrders(l, input([twice])).batchId).toBeNull();
    expect(JSON.parse(stored(l).source_rows as string)).toHaveLength(2);
  });

  it("skips what isn't whole cents or a real date", () => {
    const l = open();
    const result = importRetailOrders(l, input([order({ total: 1.5 }), order({ orderRef: "112-2", date: "2026-02-30" })]));
    expect(result.skipped).toHaveLength(2);
    expect(count(l, "retail_orders")).toBe(0);
  });

  it("stores each refund once, two alike included", () => {
    const l = open();
    const refund = { orderRef: "112-1", date: "2026-03-10", amount: 400 };
    importRetailOrders(l, input([totals], [refund, refund, { ...refund, orderRef: "none" }]));
    expect(importRetailOrders(l, input([], [refund, refund])).refunds).toEqual({ added: 0, unchanged: 2 });
    expect(count(l, "retail_charges")).toBe(2);
    expect(stored(l)).toMatchObject({ refunded: 800 });
  });

  it("is undone like any import, newest first", () => {
    const l = open();
    const first = importRetailOrders(l, input([totals, items], [{ orderRef: "112-1", date: "2026-03-10", amount: 400 }])).batchId!;
    const second = importRetailOrders(l, input([zip])).batchId!;
    expect(() => l.execute({ type: "undoBatch", batchId: first })).toThrow(/newer order import/);
    l.execute({ type: "undoBatch", batchId: second });
    expect(names(l).map((i) => i.total)).toEqual([null, null]);
    l.execute({ type: "undoBatch", batchId: first });
    expect([count(l, "retail_orders"), count(l, "retail_items"), count(l, "retail_charges")]).toEqual([0, 0, 0]);
  });
});
