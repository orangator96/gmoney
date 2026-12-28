import { gunzipSync } from "node:zlib";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Ledger, importRetailOrders, openDb, openDbRaw, q, recordItemGuesses } from "@gmoney/core";
import { makeDebugBundle } from "../src/index.ts";

// A model's answer for an order item is kept in the event log: its links survive a bundle, the model's name doesn't.
it("keeps which item and category an item guess names, and none of its words", () => {
  const L = new Ledger(openDb(":memory:"));
  importRetailOrders(L, {
    retailer: "amazon",
    orders: [{ orderRef: "112-1", date: "2026-03-02", total: 500, tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false, items: [{ name: "Quizzical lantern", quantity: 1, amount: 500, total: 500 }], raw: [{}] }],
    refunds: [],
  });
  const item = q.get(L.db, "SELECT id FROM retail_items")!.id as string;
  const category = L.listCategories().find((c) => c.name === "Dining Out")!.id;
  recordItemGuesses(L, [{ itemIds: [item], categoryId: category }], { providerId: "p1", model: "zorblat-private", callId: "c1" });
  const path = join(mkdtempSync(join(tmpdir(), "bundle-")), "b.db");
  writeFileSync(path, gunzipSync(makeDebugBundle(L, { seed: "s" }).bytes));
  const db = openDbRaw(path);
  const event = q.get(db, "SELECT entity_id, data FROM events WHERE type = 'retail_item.guessed'")!;
  expect(event.entity_id).toBe(item);
  expect(JSON.parse(event.data as string).category_id).toBe(category);
  expect(JSON.stringify(q.all(db, "SELECT data FROM events"))).not.toMatch(/zorblat|Quizzical|lantern/i);
});
