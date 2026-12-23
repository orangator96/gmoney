import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { chargesOfOrder, releaseCharge, releaseOrders } from "./retail-settle.ts";
import { CommandError } from "./types.ts";

/**
 * Store orders (docs/specs/2026-12-16-retail-orders): what a store's export says was bought, kept beside the ledger
 * and never part of it. A file says only part of what's known about an order, so an import adds to what's stored:
 * a value the file doesn't have never replaces one it does. Money is whole cents, positive as the store writes it,
 * except in `retail_charges`, which is signed like transactions.
 */

export interface RetailItem {
  productRef?: string;
  name: string;
  quantity: number;
  /** Price times quantity, before tax */
  amount: number;
  /** With tax, shipping and discounts; null when the source doesn't say */
  total: number | null;
  shipDate?: string;
  /** Items with the same one were shipped, and charged, together */
  shipmentRef?: string;
}

export interface RetailOrder {
  orderRef: string;
  date: string;
  /**
   * The whole order across every way of paying; null when this file doesn't say. When the gift card amount is unknown
   * (`giftCard` null), it's what the items add up to.
   */
  total: number | null;
  tax: number | null;
  shipping: number | null;
  /** Paid from a gift card balance: 0 none, null used but the file doesn't say how much, or the file doesn't know */
  giftCard: number | null;
  refunded: number;
  digital: boolean;
  cancelled: boolean;
  /** The card's last four digits, when the file names exactly one */
  last4?: string;
  items: RetailItem[];
  /** The rows this came from, keeping only the columns read (no names or addresses) */
  raw: Record<string, string>[];
}

export interface RetailRefund {
  orderRef: string;
  date: string;
  amount: number;
}

export interface RetailInput {
  retailer: "amazon";
  /** May name an order twice, when two files were read together */
  orders: RetailOrder[];
  refunds: RetailRefund[];
}

export interface RetailImportResult {
  /** null when there was nothing to write */
  batchId: string | null;
  /** `cancelled`: the file's cancelled orders, which are stored but counted in none of the other three */
  orders: { added: number; updated: number; unchanged: number; cancelled: number };
  /** Items now on the added and updated orders */
  items: number;
  refunds: { added: number; unchanged: number };
  skipped: { orderRef: string; reason: string }[];
  /** Order dates the files cover */
  from: string | null;
  to: string | null;
}

export interface RetailImportOptions {
  actor?: string;
  /** The file's name, for history */
  label?: string;
}

const MAX_CENTS = 100_000_000_000;
const isCents = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_CENTS;
const isCentsOrNull = (v: unknown) => v === null || isCents(v);
const isDay = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T12:00:00Z`).toJSON()?.startsWith(v) === true;

function problemWith(o: RetailOrder): string | null {
  if (!o.orderRef) return "No order number";
  if (!isDay(o.date)) return "The order date isn't a date";
  if (![o.total, o.tax, o.shipping, o.giftCard].every(isCentsOrNull) || !isCents(o.refunded)) return "An amount isn't a whole number of cents";
  const bad = o.items.some((i) => !i.name || !Number.isInteger(i.quantity) || i.quantity < 1 || !isCents(i.amount) || !isCentsOrNull(i.total));
  return bad ? "An item can't be read" : null;
}

/** Items that carry their own totals come from the fuller source (Amazon's zip), which a thinner one never replaces. */
const detailed = (items: { total: number | null }[]) => items.length > 0 && items.every((i) => i.total != null);

const itemColumns = (i: RetailItem) => ({
  product_ref: i.productRef ?? null,
  name: i.name,
  quantity: i.quantity,
  amount: i.amount,
  total: i.total,
  ship_date: i.shipDate ?? null,
  shipment_ref: i.shipmentRef ?? null,
});
const itemKey = (i: Row) => JSON.stringify([i.product_ref, i.name, i.quantity, i.amount, i.total, i.ship_date, i.shipment_ref]);
const sameItems = (a: Row[], b: Row[]) => a.map(itemKey).sort().join("\n") === b.map(itemKey).sort().join("\n");

/** The stored rows and any new ones. A file that repeats a row keeps it twice; importing it again adds nothing. */
function withRows(stored: string[], incoming: string[]) {
  const left = new Map<string, number>();
  for (const r of stored) left.set(r, (left.get(r) ?? 0) + 1);
  return [...stored, ...incoming.filter((r) => !(left.get(r)! > 0 && left.set(r, left.get(r)! - 1)))];
}

/** The order's columns once `o` is added to what's stored (`cur`, with its items). */
function merged(cur: Row | undefined, curItems: Row[], o: RetailOrder): Row {
  const fuller = detailed(o.items);
  const keepFuller = detailed(curItems as { total: number | null }[]) && !fuller;
  const pick = (stored: unknown, incoming: unknown) => (keepFuller ? (stored ?? incoming ?? null) : (incoming ?? stored ?? null));
  // The zip can't tell how much a gift card paid, so its "none" never replaces an amount that is known.
  const giftCard = o.giftCard == null || (fuller && o.giftCard === 0 && cur?.gift_card != null) ? (cur?.gift_card ?? null) : o.giftCard;
  // A cancellation stays: the other files don't mention it, and nothing was charged.
  const cancelled = !!cur?.cancelled || o.cancelled;
  const stored: string[] = JSON.parse(cur?.source_rows ?? "[]").map((r: unknown) => JSON.stringify(r));
  return {
    date: keepFuller ? cur!.date : o.date,
    total: cancelled ? null : pick(cur?.total, o.total),
    tax: pick(cur?.tax, o.tax),
    shipping: pick(cur?.shipping, o.shipping),
    gift_card: cancelled ? 0 : giftCard,
    cancelled: cancelled ? 1 : 0,
    refunded: Math.max(cur?.refunded ?? 0, o.refunded),
    digital: cur?.digital || o.digital ? 1 : 0,
    last4: o.last4 ?? cur?.last4 ?? null,
    source_rows: `[${withRows(stored, o.raw.map((r) => JSON.stringify(r))).join(",")}]`,
  };
}

const orderByRef = (db: Db, retailer: string, ref: string) => q.get(db, "SELECT * FROM retail_orders WHERE retailer = ? AND order_ref = ?", retailer, ref);
const itemsOf = (db: Db, orderId: string) => q.all(db, "SELECT * FROM retail_items WHERE order_id = ?", orderId);
/** A match the user accepted keeps the order's items as they were; an undecided one is redone from the newer file. */
const isAccepted = (db: Db, orderId: string) => chargesOfOrder(db, orderId).some((c) => c.state === "accepted");
/** The order's columns that a match rests on. */
const MATCHED_ON = ["date", "total", "gift_card", "cancelled", "last4"];

function run(ledger: Ledger, input: RetailInput, opts: RetailImportOptions, dryRun: boolean): RetailImportResult {
  if (input?.retailer !== "amazon" || !Array.isArray(input.orders) || !Array.isArray(input.refunds)) throw new CommandError("That isn't an order import");
  const db = ledger.db;
  const { retailer } = input;
  const batchId = ledger.id();
  const source = `retail:${retailer}`;
  const result: RetailImportResult = { batchId: null, orders: { added: 0, updated: 0, unchanged: 0, cancelled: 0 }, items: 0, refunds: { added: 0, unchanged: 0 }, skipped: [], from: null, to: null };

  /** The batch is made at the first write, so a file with nothing new leaves no empty import behind. */
  const start = () => {
    if (result.batchId) return;
    result.batchId = batchId;
    q.run(db, "INSERT INTO import_batches (id, source, started_at) VALUES (?, ?, ?)", batchId, source, ledger.now());
    ledger.appendEvent("batch.started", "import_batches", batchId, { source, ...(opts.label ? { file_name: opts.label } : {}), ...(opts.actor ? { started_by: opts.actor } : {}) });
  };

  ledger.transaction(
    () => {
      // Per order, so one named in two files counts once.
      const touched = new Map<string, "added" | "updated" | "unchanged">();
      for (const o of input.orders) {
        const problem = problemWith(o);
        if (problem) {
          result.skipped.push({ orderRef: String(o.orderRef ?? ""), reason: problem });
          continue;
        }
        if (!result.from || o.date < result.from) result.from = o.date;
        if (!result.to || o.date > result.to) result.to = o.date;
        const cur = orderByRef(db, retailer, o.orderRef);
        const curItems = cur ? itemsOf(db, cur.id) : [];
        const next = merged(cur, curItems, o);
        const now = ledger.now();
        if (!cur) {
          start();
          const id = ledger.id();
          ledger.insertRow("retail_orders", { id, retailer, order_ref: o.orderRef, ...next, batch_id: batchId, created_at: now, updated_at: now }, "retail_order.added");
          for (const i of o.items) ledger.insertRow("retail_items", { id: ledger.id(), order_id: id, ...itemColumns(i) }, "retail_item.added");
          touched.set(o.orderRef, "added");
          continue;
        }
        const items = o.items.map(itemColumns);
        // A charge matched to the order rests on its items, so they stay.
        const replace =
          items.length > 0 && !(detailed(curItems as { total: number | null }[]) && !detailed(o.items)) && !isAccepted(db, cur.id) && !sameItems(curItems, items);
        const patch = Object.fromEntries(Object.entries(next).filter(([k, v]) => (cur[k] ?? null) !== v));
        if (!replace && !Object.keys(patch).length) {
          if (!touched.has(o.orderRef)) touched.set(o.orderRef, "unchanged");
          continue;
        }
        start();
        if (replace || MATCHED_ON.some((c) => c in patch)) {
          releaseOrders(ledger, [cur.id]);
        }
        if (Object.keys(patch).length) ledger.updateRow("retail_orders", cur.id, patch, "retail_order.updated");
        if (replace) {
          for (const i of curItems) ledger.deleteRow("retail_items", i.id, "retail_item.removed");
          for (const i of items) ledger.insertRow("retail_items", { id: ledger.id(), order_id: cur.id, ...i }, "retail_item.added");
        }
        if (touched.get(o.orderRef) !== "added") touched.set(o.orderRef, "updated");
      }

      // A file can list the same refund twice when two items come back at once, so they're counted, not looked up.
      const seen = new Map<string, number>();
      for (const r of input.refunds) {
        const order = isDay(r.date) && isCents(r.amount) && r.amount > 0 ? orderByRef(db, retailer, r.orderRef) : undefined;
        if (!order) {
          result.skipped.push({ orderRef: String(r.orderRef ?? ""), reason: "A refund for an order that wasn't imported, or that can't be read" });
          continue;
        }
        const key = `${order.id}|${r.date}|${r.amount}`;
        const nth = (seen.get(key) ?? 0) + 1;
        seen.set(key, nth);
        const stored = q.get(db, "SELECT COUNT(*) AS n FROM retail_charges WHERE order_id = ? AND kind = 'reported' AND date = ? AND amount = ?", order.id, r.date, r.amount) as Row;
        if (nth <= stored.n) {
          result.refunds.unchanged++;
          continue;
        }
        start();
        const now = ledger.now();
        ledger.insertRow(
          "retail_charges",
          { id: ledger.id(), retailer, order_id: order.id, date: r.date, amount: r.amount, kind: "reported", batch_id: batchId, created_at: now, updated_at: now },
          "retail_charge.added",
        );
        const sum = (q.get(db, "SELECT SUM(amount) AS n FROM retail_charges WHERE order_id = ? AND kind = 'reported' AND amount > 0", order.id) as Row).n as number;
        if (sum > order.refunded) ledger.updateRow("retail_orders", order.id, { refunded: sum }, "retail_order.updated");
        result.refunds.added++;
      }

      for (const [ref, how] of touched) {
        result.orders[orderByRef(db, retailer, ref)!.cancelled ? "cancelled" : how]++;
        if (how !== "unchanged") result.items += itemsOf(db, orderByRef(db, retailer, ref)!.id).length;
      }
      if (!result.batchId) return;
      const summary = { orders: result.orders, items: result.items, refunds: result.refunds, skipped: result.skipped.length };
      q.run(db, "UPDATE import_batches SET finished_at = ?, summary = ? WHERE id = ?", ledger.now(), JSON.stringify(summary), batchId);
      ledger.appendEvent("retail.imported", "import_batches", batchId, summary);
    },
    { actor: opts.actor, batchId, dryRun },
  );
  if (dryRun) result.batchId = null;
  return result;
}

/** What importing would do. Writes nothing: it is the import, rolled back. */
export const previewRetailOrders = (ledger: Ledger, input: RetailInput) => run(ledger, input, {}, true);

/** One import batch, undone like any other import. */
export const importRetailOrders = (ledger: Ledger, input: RetailInput, opts: RetailImportOptions = {}) => run(ledger, input, opts, false);

/**
 * Before an order import is undone. A later order import can add to the orders an earlier one made, and undoing the
 * earlier one alone would leave that half behind, so they are undone newest first. A match the user accepted keeps
 * the import. Undecided matches of its orders are released, and made again from what's left.
 */
export function prepareRetailUndo(ledger: Ledger, batchId: string) {
  const db = ledger.db;
  if (!q.get(db, "SELECT 1 FROM import_batches WHERE id = ? AND source LIKE 'retail:%'", batchId)) return;
  const later = q.get(
    db,
    "SELECT 1 FROM import_batches WHERE source LIKE 'retail:%' AND undone = 0 AND rowid > (SELECT rowid FROM import_batches WHERE id = ?)",
    batchId,
  );
  if (later) throw new CommandError("A newer order import builds on this one. Undo that one first.");
  const added = new Set<string>();
  const touched = new Set<string>();
  for (const e of q.all(db, "SELECT type, entity_id, data FROM events WHERE batch_id = ?", batchId)) {
    const data = e.data ? JSON.parse(e.data as string) : null;
    if (e.type === "retail_order.added") added.add(e.entity_id as string);
    if (e.type === "retail_order.added" || e.type === "retail_order.updated") touched.add(e.entity_id as string);
    const orderId = data?.undo?.row?.order_id ?? (e.type === "retail_item.added" ? q.get(db, "SELECT order_id FROM retail_items WHERE id = ?", e.entity_id)?.order_id : null);
    if (orderId) touched.add(orderId);
  }
  for (const id of touched) {
    if (chargesOfOrder(db, id).some((c) => c.state === "accepted")) throw new CommandError("You've accepted a match with one of these orders. Undo that first.");
  }
  // A refund row the batch added goes with it, whether or not its order changed.
  for (const e of q.all(db, "SELECT entity_id FROM events WHERE batch_id = ? AND type = 'retail_charge.added'", batchId)) {
    const c = q.get(db, "SELECT * FROM retail_charges WHERE id = ?", e.entity_id);
    if (c?.state === "accepted") throw new CommandError("You've accepted a match with one of these orders. Undo that first.");
    if (c?.state === "suggested") releaseCharge(ledger, c);
  }
  releaseOrders(ledger, [...touched].filter((id) => !added.has(id)));
  releaseOrders(ledger, [...added], { forget: true });
}
