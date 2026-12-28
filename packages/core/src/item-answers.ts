import { categoryVisible } from "./categories.ts";
import { q, type Db, type Row } from "./db.ts";
import { productKey } from "./retail-settle.ts";

/**
 * What a model has said order items are (`items-for-model.ts` asks and records), read apart so the matcher that uses
 * the answers isn't in an import loop with the module that redoes matches when new ones arrive.
 */

export interface ModelAnswer {
  /** null when the model had none */
  categoryId: string | null;
  providerId: string;
  model: string;
}

export const answerKey = (retailer: string, item: Row) => `${retailer}\n${productKey(item)}`;

/**
 * The newest answer for an item's product, if it still holds: one naming a category that is gone or hidden counts as
 * never asked. The log is read once, at the first question.
 */
export function itemAnswers(db: Db): (retailer: string, item: Row) => ModelAnswer | null {
  let found: Map<string, ModelAnswer | null> | undefined;
  return (retailer, item) => {
    if (!found) {
      found = new Map();
      const rows = q.all(
        db,
        `SELECT i.product_ref, i.name, o.retailer, e.data FROM retail_items i CROSS JOIN events e ON e.entity_id = i.id AND e.type = 'retail_item.guessed'
         JOIN retail_orders o ON o.id = i.order_id ORDER BY e.seq`,
      );
      for (const r of rows) {
        const d = JSON.parse(r.data as string);
        const gone = d.category_id && !categoryVisible(db, d.category_id);
        found.set(answerKey(r.retailer as string, r), gone ? null : { categoryId: d.category_id, providerId: d.provider_id, model: d.model });
      }
    }
    return found.get(answerKey(retailer, item)) ?? null;
  };
}
