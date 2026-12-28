import { categoryVisible } from "./categories.ts";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { takesOrderSuggestion } from "./proposals.ts";
import { answerKey, itemAnswers } from "./item-answers.ts";
import { itemRows, matchRetail } from "./retail-match.ts";
import { chargeItemIds, learnedCategory, ordersOfCharge, productKey } from "./retail-settle.ts";

/**
 * A model's labels for order items (docs/specs/2026-12-28-store-category-guesses, phase 2). It only says which category
 * a product is; the order's suggestion is still made by the core. An answer is a `retail_item.guessed` event on each
 * item asked about, so it needs no table, and what the person teaches or has a rule for always comes first.
 */

/** A product to ask about, with the items that are it. */
export interface ModelItem {
  name: string;
  itemIds: string[];
}

const ruleNames = (db: Db, rules: Row[], name: string) => {
  const upper = name.toUpperCase();
  return rules.some((r) => {
    const pattern = String(r.pattern).toUpperCase();
    return (r.match_type === "equals" ? upper === pattern : upper.includes(pattern)) && categoryVisible(db, r.set_category_id);
  });
};

/**
 * The products on waiting order matches that nothing else gives a category, newest order first: ones the person never
 * taught and no rule names, on rows an order's suggestion would be taken for. With `notAsked`, a product that provider
 * and model already had no answer for is left out; a product any model answered always is.
 */
export function itemsForModel(ledger: Ledger, opts: { notAsked?: { providerId: string; model: string }; limit?: number } = {}): ModelItem[] {
  const db = ledger.db;
  const answers = itemAnswers(db);
  const rules = q.all(db, "SELECT * FROM rules WHERE set_category_id IS NOT NULL");
  const charges = q.all(
    db,
    `SELECT c.*, t.id AS tx FROM retail_charges c JOIN transactions t ON t.id = c.transaction_id LEFT JOIN retail_orders o ON o.id = c.order_id
     WHERE c.state = 'suggested' AND t.deleted = 0 ORDER BY COALESCE(o.date, c.date) DESC, c.rowid DESC`,
  );
  const out = new Map<string, ModelItem>();
  for (const c of charges) {
    if (!takesOrderSuggestion(ledger, q.get(db, "SELECT * FROM transactions WHERE id = ?", c.tx)!)) continue;
    let ids = chargeItemIds(db, c.id);
    const orders = ordersOfCharge(db, c);
    // A charge that names no items paid for part of its order, so the whole order's items decide (`suggest`).
    if (!ids.length && orders.length === 1) ids = q.all(db, "SELECT id FROM retail_items WHERE order_id = ?", orders[0]).map((r) => r.id as string);
    for (const item of ids.length ? itemRows(db, ids) : []) {
      const id = item.id as string;
      const key = answerKey(c.retailer as string, item);
      const same = out.get(key);
      if (same) {
        if (!same.itemIds.includes(id)) same.itemIds.push(id);
        continue;
      }
      const taught = learnedCategory(db, c.retailer as string, productKey(item));
      if ((taught && categoryVisible(db, taught)) || ruleNames(db, rules, String(item.name))) continue;
      const a = answers(c.retailer as string, item);
      if (a && (a.categoryId || (a.providerId === opts.notAsked?.providerId && a.model === opts.notAsked?.model))) continue;
      out.set(key, { name: String(item.name), itemIds: [id] });
    }
  }
  return [...out.values()].slice(0, opts.limit);
}

/** Products the person taught a category, newest first: examples for a model. */
export function itemExamples(ledger: Ledger, limit: number): { name: string; categoryId: string }[] {
  const db = ledger.db;
  const names = new Map<string, string>();
  for (const i of q.all(db, "SELECT i.product_ref, i.name, o.retailer FROM retail_items i JOIN retail_orders o ON o.id = i.order_id")) names.set(answerKey(i.retailer as string, i), i.name as string);
  const out = new Map<string, { name: string; categoryId: string }>();
  for (const r of q.all(db, "SELECT retailer, product_key FROM retail_product_categories ORDER BY taught_at DESC, rowid DESC")) {
    if (out.size >= limit) break;
    const key = `${r.retailer}\n${r.product_key}`;
    const name = names.get(key);
    const categoryId = learnedCategory(db, r.retailer as string, r.product_key as string);
    if (!out.has(key) && name && categoryId && categoryVisible(db, categoryId)) out.set(key, { name, categoryId });
  }
  return [...out.values()];
}

/** Keeps a model's answers and redoes the waiting order suggestions with them. */
export function recordItemGuesses(ledger: Ledger, answers: { itemIds: string[]; categoryId: string | null }[], by: { providerId: string; model: string; callId: string }) {
  ledger.transaction(
    () => {
      for (const a of answers) {
        for (const id of a.itemIds) {
          // An order undone while the model was thinking takes its items with it.
          if (q.get(ledger.db, "SELECT 1 AS x FROM retail_items WHERE id = ?", id)) {
            ledger.appendEvent("retail_item.guessed", "retail_items", id, { category_id: a.categoryId, provider_id: by.providerId, model: by.model, call_id: by.callId });
          }
        }
      }
      matchRetail(ledger);
    },
    { actor: "system" },
  );
}
