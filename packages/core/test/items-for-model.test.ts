// A model's labels for order items (docs/specs/2026-12-28-store-category-guesses, phase 2).
import { describe, expect, it } from "vitest";
import { importRetailOrders, itemExamples, itemsForModel, Ledger, openDb, q, recordItemGuesses, type RetailItem } from "../src/index.ts";

const BY = { providerId: "p", model: "tiny", callId: "c" };

function setup() {
  const l = new Ledger(openDb(":memory:"));
  const { id: account } = l.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as { id: string };
  let n = 0;
  const bank = (amount: number) => {
    const externalId = String(++n);
    l.importBatch({ source: "test", accounts: [{ accountId: account, transactions: [{ externalId, date: "2026-03-04", amount, description: "AMAZON MKTPL*AB12CD34", pending: false }] }] });
    return q.get(l.db, "SELECT transaction_id AS id FROM imported_records WHERE external_id = ?", externalId)!.id as string;
  };
  const category = (name: string) => (l.execute({ type: "createCategory", name, parentId: null }).result as { id: string }).id;
  const item = (name: string, amount: number): RetailItem => ({ name, quantity: 1, amount, total: amount });
  const order = (orderRef: string, items: RetailItem[]) =>
    importRetailOrders(l, {
      retailer: "amazon",
      orders: [{ orderRef, date: "2026-03-02", total: items.reduce((s, i) => s + i.amount!, 0), tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false, items, raw: [{ id: orderRef }] }],
      refunds: [],
    });
  const proposal = (id: string) => l.listProposals().find((p) => p.transactionId === id);
  const asked = (model = "tiny") => itemsForModel(l, { notAsked: { providerId: "p", model } });
  return { l, bank, category, item, order, proposal, asked };
}

/** The same answer for each of these products. */
const answer = (l: Ledger, items: { itemIds: string[] }[], ids: (string | null)[]) => recordItemGuesses(l, items.map((i, n) => ({ itemIds: i.itemIds, categoryId: ids[n] })), BY);

describe("order items for a model", () => {
  it("become a split that adds up to the charge, marked with the model", () => {
    const { l, bank, category, item, order, proposal, asked } = setup();
    const [home, desk] = [category("Home things"), category("Desk things")];
    const id = bank(-3001);
    order("112-1", [item("Lamp", 2000), item("Ruler", 1001)]);
    const items = asked();
    expect(items.map((i) => i.name)).toEqual(["Lamp", "Ruler"]);
    answer(l, items, [home, desk]);
    const p = proposal(id)!;
    expect(p.parts!.map((x) => [x.categoryId, x.amount])).toEqual([[home, -2000], [desk, -1001]]);
    expect(l.db.prepare("SELECT origin_model AS m FROM proposals WHERE id = ?").get(p.id)).toMatchObject({ m: "tiny" });
    expect(asked()).toEqual([]);
  });

  it("aren't asked again by the model that had no answer, but are by another", () => {
    const { l, bank, item, order, proposal, asked } = setup();
    const id = bank(-3000);
    order("112-1", [item("Lamp", 2000), item("Ruler", 1000)]);
    answer(l, asked(), [null, null]);
    expect(proposal(id)).toBeUndefined();
    expect(asked()).toEqual([]);
    expect(asked("bigger")).toHaveLength(2);
  });

  it("leaves out what the person taught or has a rule for, and gives the taught ones as examples", () => {
    const { l, bank, category, item, order, asked } = setup();
    const home = category("Home things");
    q.run(l.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES ('x', 'amazon', 'lamp', ?, 'earlier', '2026-01-01')", home);
    l.execute({ type: "createRule", pattern: "RULER", categoryId: home });
    bank(-3500);
    order("112-1", [item("Lamp", 2000), item("Ruler", 1000), item("Glue", 500)]);
    expect(asked().map((i) => i.name)).toEqual(["Glue"]);
    expect(itemExamples(l, 40)).toEqual([{ name: "Lamp", categoryId: home }]);
  });

  it("asks one product once, and nothing about a row the person decided", () => {
    const { l, bank, category, item, order, asked } = setup();
    const home = category("Home things");
    const decided = bank(-700);
    order("112-0", [item("Tape", 700)]);
    l.execute({ type: "categorize", id: decided, version: l.getTransaction(decided)!.version, categoryId: home });
    bank(-3000);
    order("112-1", [item("Lamp", 2000), item("Ruler", 1000)]);
    bank(-2500);
    order("112-2", [item("Lamp", 2000), item("Glue", 500)]);
    const items = asked();
    expect(items.map((i) => i.name).sort()).toEqual(["Glue", "Lamp", "Ruler"]);
    expect(items.find((i) => i.name === "Lamp")!.itemIds).toHaveLength(2);
  });

  it("asks again when the category it named is gone", () => {
    const { l, bank, category, item, order, proposal, asked } = setup();
    const home = category("Home things");
    const id = bank(-2000);
    order("112-1", [item("Lamp", 2000)]);
    answer(l, asked(), [home]);
    expect(proposal(id)!.categoryId).toBe(home);
    l.execute({ type: "setCategoryHidden", id: home, version: l.listCategories().find((c) => c.id === home)!.version, hidden: true });
    expect(asked()).toHaveLength(1);
  });
});
