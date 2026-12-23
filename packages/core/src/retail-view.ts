import { q, type Db, type Row } from "./db.ts";
import { chargeItemIds, chargesOfOrder, orderMatched, ordersOfCharge } from "./retail-settle.ts";

/** Store orders as screens read them (docs/specs/2026-12-16-retail-orders). Read only; money is cents, as the store writes it. */

export interface RetailOrderItem {
  name: string;
  quantity: number;
  /** Price times quantity, before tax */
  amount: number;
}

/** A charge that paid for part of an order: signed like a transaction. */
export interface RetailOrderCharge {
  transactionId: string;
  date: string;
  amount: number;
  state: "suggested" | "accepted";
  /** The items it paid for */
  items: RetailOrderItem[];
}

export interface RetailOrderSummary {
  id: string;
  retailer: string;
  orderRef: string;
  /** The store's own page for the order */
  url: string;
  date: string;
  /** The whole order across every way of paying; null when unknown */
  total: number | null;
}

/** The order (or orders) behind one transaction's charge. */
export interface TransactionOrder {
  /** What `dismissOrderMatch` takes */
  chargeId: string;
  version: number;
  state: "suggested" | "accepted";
  /** One, or several for a charge the store made for more than one order. `items`: the ones this charge paid for. */
  orders: (RetailOrderSummary & { items: RetailOrderItem[]; otherCharges: RetailOrderCharge[] })[];
}

export type RetailOrderStatus = "open" | "matched" | "ignored" | "cancelled";

export interface RetailOrderListing extends RetailOrderSummary {
  status: RetailOrderStatus;
  /** Why an open order can't be matched in the ordinary way */
  reason: "gift_card_unknown" | null;
  items: RetailOrderItem[];
  charges: RetailOrderCharge[];
}

const orderUrl = (_retailer: string, ref: string) => `https://www.amazon.com/gp/your-account/order-details?orderID=${encodeURIComponent(ref)}`;

const summary = (o: Row): RetailOrderSummary => ({ id: o.id, retailer: o.retailer, orderRef: o.order_ref, url: orderUrl(o.retailer, o.order_ref), date: o.date, total: o.total ?? null });

const itemView = (i: Row): RetailOrderItem => ({ name: i.name, quantity: i.quantity, amount: i.amount });

/** A charge's items, only those of `orderId`, in the order the file listed them. */
function chargeItems(db: Db, chargeId: string, orderId: string): RetailOrderItem[] {
  const mine = new Set(chargeItemIds(db, chargeId));
  return q
    .all(db, "SELECT * FROM retail_items WHERE order_id = ? ORDER BY rowid", orderId)
    .filter((i) => mine.has(i.id as string))
    .map(itemView);
}

const chargeView = (db: Db, c: Row, orderId: string): RetailOrderCharge => ({ transactionId: c.transaction_id, date: c.date, amount: c.amount, state: c.state, items: chargeItems(db, c.id, orderId) });

export function transactionOrder(db: Db, txId: string): TransactionOrder | null {
  const c = q.get(db, "SELECT * FROM retail_charges WHERE transaction_id = ? AND state IN ('suggested', 'accepted') ORDER BY state = 'accepted' DESC, rowid LIMIT 1", txId);
  if (!c) return null;
  const orders = ordersOfCharge(db, c)
    .map((id) => q.get(db, "SELECT * FROM retail_orders WHERE id = ?", id)!)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.order_ref).localeCompare(String(b.order_ref)))
    .map((o) => ({
      ...summary(o),
      items: chargeItems(db, c.id, o.id),
      otherCharges: chargesOfOrder(db, o.id)
        .filter((x) => x.id !== c.id)
        .sort((a, b) => String(a.date).localeCompare(String(b.date)))
        .map((x) => chargeView(db, x, o.id)),
    }));
  return { chargeId: c.id, version: c.version, state: c.state, orders };
}

function statusOf(db: Db, o: Row): RetailOrderStatus {
  if (o.cancelled) return "cancelled";
  if (orderMatched(db, o.id)) return "matched";
  return o.status === "ignored" ? "ignored" : "open";
}

/** What a list row shows of the order behind it: the names bought, and whether the match is still a suggestion. */
export function rowOrder(db: Db, txId: string): { suggested: boolean; items: string[] } | null {
  const c = q.get(db, "SELECT id, state FROM retail_charges WHERE transaction_id = ? AND state IN ('suggested', 'accepted') ORDER BY state = 'accepted' DESC, rowid LIMIT 1", txId);
  if (!c) return null;
  const items = q.all(db, "SELECT i.name FROM retail_charge_items x JOIN retail_items i ON i.id = x.item_id WHERE x.charge_id = ? ORDER BY i.rowid", c.id);
  return { suggested: c.state === "suggested", items: items.map((i) => i.name as string) };
}

/** Orders newest first, of one status or all of them. */
export function listRetailOrders(db: Db, opts: { status?: RetailOrderStatus } = {}): RetailOrderListing[] {
  return q.all(db, "SELECT * FROM retail_orders ORDER BY date DESC, order_ref DESC").flatMap((o) => {
    const status = statusOf(db, o);
    if (opts.status && status !== opts.status) return [];
    return [
      {
        ...summary(o),
        status,
        reason: status === "open" && o.gift_card == null && o.total != null ? ("gift_card_unknown" as const) : null,
        items: q.all(db, "SELECT * FROM retail_items WHERE order_id = ? ORDER BY rowid", o.id).map(itemView),
        charges: chargesOfOrder(db, o.id)
          .sort((a, b) => String(a.date).localeCompare(String(b.date)))
          .map((c) => chargeView(db, c, o.id)),
      },
    ];
  });
}

/** Charges waiting for the user's yes. */
export const retailChargesToReview = (db: Db) => q.get(db, "SELECT COUNT(*) AS n FROM retail_charges WHERE state = 'suggested'")!.n as number;
