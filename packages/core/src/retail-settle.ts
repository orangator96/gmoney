import { categoryVisible, readyToAssignId } from "./categories.ts";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { dayDiff } from "./match.ts";

/**
 * What happens to an order's match after it's made: the user's choice accepts or dismisses it and teaches what the
 * products are, and a transaction or order that goes away releases it. Every write goes through the row helpers, so
 * the user's Undo takes it back with their own change. Imports no proposals.ts (which calls this), so no loop.
 *
 * A charge is `suggested` until the user decides, then `accepted`. A `dismissed` row only remembers that an order and
 * a transaction don't go together. A charge a file reported (`kind = 'reported'`) is the file's fact: releasing it
 * puts it back to `open`, never deletes it.
 */

/** The product a learned category belongs to: the store's own id, else the name with case and punctuation gone. */
export const productKey = (item: Row) => (item.product_ref as string | null) || String(item.name).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export const chargeItemIds = (db: Db, chargeId: string) => q.all(db, "SELECT item_id FROM retail_charge_items WHERE charge_id = ?", chargeId).map((r) => r.item_id as string);

/** The orders a charge pays: its own, or for one covering several, the orders of its items. */
export function ordersOfCharge(db: Db, charge: Row): string[] {
  if (charge.order_id) return [charge.order_id];
  return q.all(db, "SELECT DISTINCT i.order_id AS id FROM retail_charge_items c JOIN retail_items i ON i.id = c.item_id WHERE c.charge_id = ?", charge.id).map((r) => r.id as string);
}

/** Every charge tying an order to a transaction, not the dismissed ones. */
export const chargesOfOrder = (db: Db, orderId: string) =>
  q.all(
    db,
    `SELECT * FROM retail_charges WHERE transaction_id IS NOT NULL AND state != 'dismissed'
       AND (order_id = ? OR id IN (SELECT c.charge_id FROM retail_charge_items c JOIN retail_items i ON i.id = c.item_id WHERE i.order_id = ?))`,
    orderId,
    orderId,
  );

/** An order is `matched` once the user has accepted charges covering every item of it (or, with no items, any charge). */
function updateOrderStatus(ledger: Ledger, orderIds: Iterable<string>) {
  const db = ledger.db;
  for (const id of new Set(orderIds)) {
    const order = q.get(db, "SELECT * FROM retail_orders WHERE id = ?", id);
    if (!order || order.status === "ignored") continue;
    const paid = chargesOfOrder(db, id).filter((c) => c.state === "accepted" && c.amount < 0);
    const covered = new Set(paid.flatMap((c) => chargeItemIds(db, c.id)));
    const items = q.all(db, "SELECT id FROM retail_items WHERE order_id = ?", id);
    const status = paid.length && items.every((i) => covered.has(i.id)) ? "matched" : "open";
    if (order.status !== status) ledger.updateRow("retail_orders", id, { status }, "retail_order.updated");
  }
}

function dropChargeItems(ledger: Ledger, chargeId: string) {
  for (const r of q.all(ledger.db, "SELECT id FROM retail_charge_items WHERE charge_id = ?", chargeId)) ledger.deleteRow("retail_charge_items", r.id, "retail_charge_item.removed");
}

/** Whether an order's suggestion is waiting on the row, so gmoney's other guesses leave its category alone. */
export const hasOrderSuggestion = (db: Db, txId: string) =>
  !!q.get(db, "SELECT 1 FROM proposals WHERE transaction_id = ? AND status = 'open' AND origin_kind = 'order'", txId);

/** Puts back the guess the order's suggestion replaced, if the row is still as the suggestion left it. */
export function restoreGuess(ledger: Ledger, p: Row) {
  const db = ledger.db;
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", p.transaction_id);
  if (!t || t.deleted || t.approved) return;
  const asLeft = p.kind === "category" ? t.category_id === p.category_id && t.category_source === "model" : t.category_id === null && t.category_source === null;
  if (!asLeft) return;
  const event = q.get(
    db,
    "SELECT data FROM events WHERE entity_id = ? AND type = 'transaction.suggested' AND json_extract(data, '$.proposal_id') = ? ORDER BY seq DESC LIMIT 1",
    t.id,
    p.id,
  );
  const before: Row = event?.data ? (JSON.parse(event.data as string).undo?.before ?? {}) : {};
  // An assistant's guess isn't brought back: its own suggestion was superseded. Nor a category deleted since.
  const keep = !!before.category_id && before.category_source !== "model" && categoryVisible(db, before.category_id);
  const patch = keep
    ? { category_id: before.category_id, category_source: before.category_source, category_confidence: before.category_confidence ?? null }
    : { category_id: null, category_source: null, category_confidence: null };
  if (patch.category_id !== t.category_id || patch.category_source !== t.category_source) {
    ledger.updateRow("transactions", t.id, patch, "transaction.guess_cleared", { extra: { proposal_id: p.id } });
  }
}

/** Takes back a match: its open suggestion is withdrawn, and the items are free to match again. */
export function releaseCharge(ledger: Ledger, charge: Row) {
  const db = ledger.db;
  const orders = ordersOfCharge(db, charge);
  const p = charge.proposal_id ? q.get(db, "SELECT * FROM proposals WHERE id = ?", charge.proposal_id) : undefined;
  if (p?.status === "open") {
    ledger.updateRow("proposals", p.id, { status: "superseded", resolved_at: ledger.now() }, "proposal.superseded", { extra: { by: "order" } });
    restoreGuess(ledger, p);
  }
  dropChargeItems(ledger, charge.id);
  if (charge.kind === "reported") {
    ledger.updateRow("retail_charges", charge.id, { transaction_id: null, state: "open", score: null, reasons: null, proposal_id: null }, "retail_charge.updated");
  } else {
    ledger.deleteRow("retail_charges", charge.id, "retail_charge.removed");
  }
  updateOrderStatus(ledger, orders);
}

/** The transaction is going away (merged, deleted, its import or account removed): nothing may point at it. */
export function releaseTransaction(ledger: Ledger, txId: string) {
  for (const c of q.all(ledger.db, "SELECT * FROM retail_charges WHERE transaction_id = ?", txId)) releaseCharge(ledger, c);
}

/** The orders' undecided matches, and with `forget` the remembered dismissals too (the orders are going away). */
export function releaseOrders(ledger: Ledger, orderIds: string[], opts: { forget?: boolean } = {}) {
  const db = ledger.db;
  for (const id of orderIds) {
    for (const c of chargesOfOrder(db, id)) if (c.state === "suggested") releaseCharge(ledger, c);
    if (opts.forget) {
      for (const c of q.all(db, "SELECT id FROM retail_charges WHERE order_id = ? AND state = 'dismissed'", id)) ledger.deleteRow("retail_charges", c.id, "retail_charge.removed");
    }
  }
}

/** The user dismissed an order's suggestion: unlink, and remember that these two don't go together. */
export function dismissOrderSuggestion(ledger: Ledger, p: Row) {
  const db = ledger.db;
  for (const c of q.all(db, "SELECT * FROM retail_charges WHERE proposal_id = ? AND state = 'suggested'", p.id)) {
    const orders = ordersOfCharge(db, c);
    dropChargeItems(ledger, c.id);
    if (c.order_id && c.kind === "inferred") {
      ledger.updateRow("retail_charges", c.id, { state: "dismissed" }, "retail.dismissed");
    } else {
      const now = ledger.now();
      for (const orderId of orders) {
        ledger.insertRow(
          "retail_charges",
          { id: ledger.id(), retailer: c.retailer, order_id: orderId, date: c.date, amount: c.amount, kind: "inferred", transaction_id: c.transaction_id, state: "dismissed", created_at: now, updated_at: now },
          "retail.dismissed",
        );
      }
      if (c.kind === "reported") ledger.updateRow("retail_charges", c.id, { transaction_id: null, state: "open", score: null, reasons: null, proposal_id: null }, "retail_charge.updated");
      else ledger.deleteRow("retail_charges", c.id, "retail_charge.removed");
    }
    updateOrderStatus(ledger, orders);
  }
  restoreGuess(ledger, p);
}

/** One more purchase of these products in this category. A different category than last time starts the count again. */
function learn(ledger: Ledger, retailer: string, itemIds: string[], categoryId: string) {
  const db = ledger.db;
  if (categoryId === readyToAssignId(db)) return;
  const today = ledger.now().slice(0, 10);
  const keys = new Set(
    itemIds
      .map((id) => q.get(db, "SELECT product_ref, name FROM retail_items WHERE id = ?", id))
      .filter((i): i is Row => !!i)
      .map(productKey)
      .filter(Boolean),
  );
  for (const key of keys) {
    const cur = q.get(db, "SELECT * FROM retail_product_categories WHERE retailer = ? AND product_key = ?", retailer, key);
    if (!cur) ledger.insertRow("retail_product_categories", { id: ledger.id(), retailer, product_key: key, category_id: categoryId, count: 1, last_used: today }, "retail_product.learned");
    else {
      const count = cur.category_id === categoryId ? cur.count + 1 : 1;
      ledger.updateRow("retail_product_categories", cur.id, { category_id: categoryId, count, last_used: today }, "retail_product.updated");
    }
  }
}

export type RetailDecision =
  | { how: "approve" }
  | { how: "categorize"; categoryId: string | null }
  | { how: "split"; parts: { categoryId: string | null; amount: number }[] }
  | { how: "gone" }
  | { how: "payee" };

/**
 * Called in the user's own action, before the row's proposals are settled. A choice of category accepts the match and
 * teaches only what is certain: every item when the whole charge has one category, or the items of a suggested part
 * whose amount the user kept. A refund teaches nothing.
 */
export function settleRetail(ledger: Ledger, txId: string, what: RetailDecision) {
  if (what.how === "gone") return releaseTransaction(ledger, txId);
  if (what.how === "payee" || (what.how === "categorize" && !what.categoryId)) return;
  const db = ledger.db;
  for (const c of q.all(db, "SELECT * FROM retail_charges WHERE transaction_id = ? AND state = 'suggested'", txId)) {
    const items = chargeItemIds(db, c.id);
    const t = q.get(db, "SELECT category_id FROM transactions WHERE id = ?", txId)!;
    if (c.amount < 0) {
      if (what.how === "categorize") learn(ledger, c.retailer, items, what.categoryId!);
      else if (what.how === "approve") {
        if (t.category_id) learn(ledger, c.retailer, items, t.category_id);
      } else {
        const p = c.proposal_id ? q.get(db, "SELECT parts FROM proposals WHERE id = ?", c.proposal_id) : undefined;
        const proposed: { amount: number; items?: string[] }[] = p?.parts ? JSON.parse(p.parts as string) : [];
        for (const part of proposed) {
          const mine = what.parts.filter((x) => x.amount === part.amount);
          if (part.items && mine.length === 1 && mine[0].categoryId && proposed.filter((x) => x.amount === part.amount).length === 1) learn(ledger, c.retailer, part.items, mine[0].categoryId);
        }
      }
    }
    ledger.updateRow("retail_charges", c.id, { state: "accepted" }, "retail.accepted");
    updateOrderStatus(ledger, ordersOfCharge(db, c));
  }
}

/** Days from an order to a bank row, for reasons the user reads. */
export function daysAfter(from: string, to: string): string {
  const n = dayDiff(from, to);
  return n === 0 ? "same day" : `${n} day${n === 1 ? "" : "s"} after`;
}
