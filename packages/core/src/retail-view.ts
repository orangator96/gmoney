import { q, type Db, type Row } from "./db.ts";
import { itemAmounts, itemCategory, itemRows, priced, suggestParts, totalled } from "./retail-match.ts";
import { itemAnswers } from "./item-answers.ts";
import { isRetailer, RETAILERS } from "./retail-stores.ts";
import { cardPartOf, chargeItemIds, chargesOfOrder, entriesOfOrder, giftCardOf, orderMatched, ordersOfCharge, paidByGiftCard, wholeTotal, canSayGiftCard } from "./retail-settle.ts";
import { isTracking } from "./txquery.ts";

/** Store orders as screens read them (docs/specs/2026-12-16-retail-orders). Read only; money is cents, as the store writes it. */

export interface RetailOrderItem {
  name: string;
  quantity: number;
  /** Price times quantity, before tax; null when no source has said yet */
  amount: number | null;
}

/** A charge that paid for part of an order: signed like a transaction. */
export interface RetailOrderCharge {
  /** What `dismissOrderMatch` takes */
  chargeId: string;
  version: number;
  transactionId: string;
  date: string;
  amount: number;
  state: "suggested" | "accepted";
  /** Set when the user matched it themselves: an order takes only one of those */
  byHand?: true;
  /** The account that paid, and its card's last four digits */
  account: string;
  accountLast4: string | null;
  /** The items it paid for; when `partial`, the whole order's, since which of them it paid for isn't known */
  items: RetailOrderItem[];
  partial: boolean;
}

export interface RetailOrderSummary {
  id: string;
  retailer: string;
  orderRef: string;
  /** The store's own page for the order; null when there is none to link to */
  url: string | null;
  /** A receipt, shown by its date: its `orderRef` means nothing to the user */
  receipt: boolean;
  date: string;
  /** The whole order across every way of paying; null when unknown */
  total: number | null;
  /** Sales tax, shown under a receipt's items, whose own prices are before it; null when unknown */
  tax: number | null;
}

/** One item of a suggested charge, for filing it item by item. */
export interface RetailItemShare {
  itemId: string;
  name: string;
  quantity: number;
  /** Its share of the transaction, signed like it; the shares add up to the amount */
  amount: number;
  /** What gmoney would file it under; null when it can't tell */
  categoryId: string | null;
}

/** The order (or orders) behind one transaction's charge. */
export interface TransactionOrder {
  /** What `dismissOrderMatch` and `attachOrder` take */
  chargeId: string;
  version: number;
  /** `candidate` only as a row's `possibleOrder` */
  state: "suggested" | "accepted" | "candidate";
  /** Present when the row can be filed item by item (`splitByItem`): a suggestion, with every item's total known */
  byItem?: RetailItemShare[];
  /** One, or several for a charge the store made for more than one order. `items`: as on a `RetailOrderCharge`. */
  orders: (RetailOrderSummary & { items: RetailOrderItem[]; partial: boolean; otherCharges: RetailOrderCharge[] })[];
}

export type RetailOrderStatus = "open" | "matched" | "ignored" | "cancelled";

export interface RetailClosestMatch {
  /** What `attachOrder` and `dismissOrderMatch` take */
  chargeId: string;
  version: number;
  transactionId: string;
  date: string;
  amount: number;
  approved: boolean;
  account: string;
  accountLast4: string | null;
}

export interface RetailOrderListing extends RetailOrderSummary {
  status: RetailOrderStatus;
  /** Why an open order can't be matched in the ordinary way */
  reason: "gift_card_unknown" | null;
  items: RetailOrderItem[];
  charges: RetailOrderCharge[];
  /** The one fit on a row already decided, offered to attach, by date. No match: the order stays open. */
  closest: RetailClosestMatch[];
  /** A suggested charge that the items' prices would let gmoney split */
  needsPrices: boolean;
  /** What `setOrderGiftCard` takes */
  version: number;
  /** What a gift card paid, the user's figure over the sources'; null when nothing says */
  giftCard: number | null;
  /** The user's own figure; null when they said nothing */
  giftCardByUser: number | null;
  /** What the card paid in all; null when nothing says */
  cardPart: number | null;
  /** A gift card paid it all: no card charge is looked for */
  paidByGiftCard: boolean;
  /** Whether `setOrderGiftCard` takes an amount for it */
  canSayGiftCard: boolean;
  /** The store's list of payments names this order */
  hasEntries: boolean;
}

function summary(db: Db, o: Row): RetailOrderSummary {
  const store = isRetailer(o.retailer) ? RETAILERS[o.retailer] : undefined;
  return { id: o.id, retailer: o.retailer, orderRef: o.order_ref, url: store?.url(o.order_ref) ?? null, receipt: !!store?.receipt(o.order_ref), date: o.date, total: wholeTotal(db, o), tax: o.tax ?? null };
}

const itemView = (i: Row): RetailOrderItem => ({ name: i.name, quantity: i.quantity, amount: i.amount });

/**
 * A charge's item rows, only those of `orderId`, in the order the file listed them. A charge for part of an order that
 * names none has all of the order's, marked `partial`.
 */
function chargeRows(db: Db, chargeId: string, orderId: string): { rows: Row[]; partial: boolean } {
  const mine = new Set(chargeItemIds(db, chargeId));
  const all = q.all(db, "SELECT * FROM retail_items WHERE order_id = ? ORDER BY rowid", orderId);
  return mine.size ? { rows: all.filter((i) => mine.has(i.id as string)), partial: false } : { rows: all, partial: all.length > 0 };
}

function chargeItems(db: Db, chargeId: string, orderId: string) {
  const { rows, partial } = chargeRows(db, chargeId, orderId);
  return { items: rows.map(itemView), partial };
}

/** The account behind a charge's transaction, and whether the row is approved. */
function paidFrom(db: Db, txId: string): { account: string; accountLast4: string | null; approved: boolean } {
  const r = q.get(db, "SELECT a.name, a.last4, t.approved FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE t.id = ?", txId)!;
  return { account: r.name as string, accountLast4: (r.last4 as string | null) ?? null, approved: !!r.approved };
}

function chargeView(db: Db, c: Row, orderId: string): RetailOrderCharge {
  const { account, accountLast4 } = paidFrom(db, c.transaction_id);
  return { chargeId: c.id, version: c.version, transactionId: c.transaction_id, date: c.date, amount: c.amount, state: c.state, ...(c.kind === "hand" ? { byHand: true as const } : {}), account, accountLast4, ...chargeItems(db, c.id, orderId) };
}

const closestOf = (db: Db, orderId: string): RetailClosestMatch[] =>
  chargesOfOrder(db, orderId, { candidates: true })
    .filter((c) => c.state === "candidate")
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .map((c) => ({ chargeId: c.id, version: c.version, transactionId: c.transaction_id, date: c.date, amount: c.amount, ...paidFrom(db, c.transaction_id) }));

/** Whether a price would change what a waiting charge of this order suggests. */
function needsPrices(db: Db, o: Row): boolean {
  return chargesOfOrder(db, o.id).some((c) => {
    if (c.state !== "suggested" || c.amount > 0) return false;
    const { rows } = chargeRows(db, c.id, o.id);
    return rows.length > 1 && !priced(rows) && !suggestParts(db, o.retailer, rows, c.amount).length;
  });
}

/** The items of a suggested match with what each is of the row, when there is more than one to choose a category for. */
function itemShares(db: Db, charge: Row, txId: string): RetailItemShare[] | undefined {
  if (charge.state !== "suggested") return;
  const t = q.get(db, "SELECT amount, approved, account_id FROM transactions WHERE id = ?", txId);
  if (!t || t.approved || isTracking(db, t.account_id) || q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", txId)) return;
  const ids = chargeItemIds(db, charge.id);
  const rows = ids.length ? itemRows(db, ids) : [];
  if (rows.length < 2 || !totalled(rows)) return;
  const rules = q.all(db, "SELECT * FROM rules WHERE set_category_id IS NOT NULL ORDER BY priority DESC, created_at");
  const each = itemAmounts(rows, t.amount as number);
  const answers = itemAnswers(db);
  return rows.map((i, n) => ({ itemId: i.id as string, name: i.name as string, quantity: i.quantity as number, amount: each[n], categoryId: itemCategory(db, charge.retailer as string, i, rules, answers).categoryId }));
}

/** The row's match, or with `possible` the order only offered for it (its `candidate`). */
export function transactionOrder(db: Db, txId: string, opts: { possible?: boolean } = {}): TransactionOrder | null {
  const states = opts.possible ? "'candidate'" : "'suggested', 'accepted'";
  const c = q.get(db, `SELECT * FROM retail_charges WHERE transaction_id = ? AND state IN (${states}) ORDER BY state = 'accepted' DESC, rowid LIMIT 1`, txId);
  if (!c) return null;
  const orders = ordersOfCharge(db, c)
    .map((id) => q.get(db, "SELECT * FROM retail_orders WHERE id = ?", id)!)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.order_ref).localeCompare(String(b.order_ref)))
    .map((o) => ({
      ...summary(db, o),
      ...chargeItems(db, c.id, o.id),
      otherCharges: chargesOfOrder(db, o.id)
        .filter((x) => x.id !== c.id)
        .sort((a, b) => String(a.date).localeCompare(String(b.date)))
        .map((x) => chargeView(db, x, o.id)),
    }));
  const byItem = itemShares(db, c, txId);
  return { chargeId: c.id, version: c.version, state: c.state, ...(byItem ? { byItem } : {}), orders };
}

function statusOf(db: Db, o: Row): RetailOrderStatus {
  if (o.cancelled) return "cancelled";
  if (orderMatched(db, o.id)) return "matched";
  // Paid in full by gift card: nothing is left to match.
  if (paidByGiftCard(db, o) && !chargesOfOrder(db, o.id).some((c) => c.amount < 0)) return "matched";
  return o.status === "ignored" ? "ignored" : "open";
}

/** Whether an order is offered for the row: what a list marks. */
export const hasPossibleOrder = (db: Db, txId: string) => !!q.get(db, "SELECT 1 FROM retail_charges WHERE transaction_id = ? AND state = 'candidate' LIMIT 1", txId);

/** What a list row shows of the order behind it: the names bought, and whether the match is still a suggestion. */
export function rowOrder(db: Db, txId: string): { suggested: boolean; items: string[] } | null {
  const c = q.get(db, "SELECT id, state FROM retail_charges WHERE transaction_id = ? AND state IN ('suggested', 'accepted') ORDER BY state = 'accepted' DESC, rowid LIMIT 1", txId);
  if (!c) return null;
  const items = ordersOfCharge(db, q.get(db, "SELECT * FROM retail_charges WHERE id = ?", c.id)!).flatMap((id) => chargeRows(db, c.id as string, id).rows);
  return { suggested: c.state === "suggested", items: items.map((i) => i.name as string) };
}

/** Orders newest first, of one status or all of them. */
export function listRetailOrders(db: Db, opts: { status?: RetailOrderStatus } = {}): RetailOrderListing[] {
  return q.all(db, "SELECT * FROM retail_orders ORDER BY date DESC, order_ref DESC").flatMap((o) => {
    const status = statusOf(db, o);
    if (opts.status && status !== opts.status) return [];
    return [
      {
        ...summary(db, o),
        status,
        reason: status === "open" && o.total != null && cardPartOf(db, o) == null ? ("gift_card_unknown" as const) : null,
        needsPrices: status === "open" && needsPrices(db, o),
        version: o.version as number,
        giftCard: giftCardOf(db, o),
        giftCardByUser: (o.gift_card_user as number | null) ?? null,
        cardPart: cardPartOf(db, o),
        paidByGiftCard: paidByGiftCard(db, o),
        // Also wherever a figure is saved, so it can always be removed.
        canSayGiftCard: canSayGiftCard(o) || o.gift_card_user != null,
        hasEntries: entriesOfOrder(db, o).length > 0,
        items: q.all(db, "SELECT * FROM retail_items WHERE order_id = ? ORDER BY rowid", o.id).map(itemView),
        charges: chargesOfOrder(db, o.id)
          .sort((a, b) => String(a.date).localeCompare(String(b.date)))
          .map((c) => chargeView(db, c, o.id)),
        closest: closestOf(db, o.id),
      },
    ];
  });
}

/** Charges waiting for the user's yes. */
export const retailChargesToReview = (db: Db) => q.get(db, "SELECT COUNT(*) AS n FROM retail_charges WHERE state = 'suggested'")!.n as number;
