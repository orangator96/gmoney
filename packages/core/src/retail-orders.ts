import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { nameAcceptedCharges, shares } from "./retail-match.ts";
import { isRetailer, RETAILERS, type Retailer } from "./retail-stores.ts";
import { chargesOfOrder, isUndecided, releaseCharge, releaseOrders } from "./retail-settle.ts";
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
  /** Price times quantity, before tax; null when the source doesn't say (0 is free) */
  amount: number | null;
  /** With tax, shipping and discounts; null when the source doesn't say */
  total: number | null;
  shipDate?: string;
  /** Items with the same one were shipped, and charged, together */
  shipmentRef?: string;
  /** Takes a share of the order's `spread` (a taxed item, say); not stored */
  spread?: boolean;
}

export interface RetailOrder {
  orderRef: string;
  date: string;
  /**
   * The whole order across every way of paying; null when this file doesn't say. When the gift card amount is unknown
   * (`giftCard` null), it's what the items add up to.
   */
  total: number | null;
  /** What the card paid, when the source says only that. With `total` and `giftCard` both known it's worked out. */
  cardTotal?: number | null;
  tax: number | null;
  shipping: number | null;
  /** Paid from a gift card balance: 0 none, null used but the file doesn't say how much, or the file doesn't know */
  giftCard: number | null;
  refunded: number;
  digital: boolean;
  cancelled: boolean;
  /** The card's last four digits, when the file names exactly one */
  last4?: string;
  /**
   * An amount, signed, to share over the items marked `spread`, by their amounts and to the cent: a receipt's tax, or
   * an online order's tax, shipping and discounts. Each item's `total` is then its amount plus its share. Not stored.
   */
  spread?: number;
  items: RetailItem[];
  /** The rows this came from, keeping only the columns read (no names or addresses) */
  raw: Record<string, string>[];
}

export interface RetailRefund {
  orderRef: string;
  date: string;
  amount: number;
}

/** One line of a store's list of payments. It links nothing: matching reads it (retail-match.ts). */
export interface RetailEntry {
  orderRef: string;
  date: string;
  /** Signed like a transaction: negative paid, positive given back */
  amount: number;
  paidWith: "card" | "gift_card";
}

export interface RetailInput {
  retailer: Retailer;
  /** May name an order twice, when two files were read together */
  orders: RetailOrder[];
  refunds: RetailRefund[];
  entries?: RetailEntry[];
}

export interface RetailImportResult {
  /** null when there was nothing to write */
  batchId: string | null;
  /** `cancelled`: the file's cancelled orders, which are stored but counted in none of the other three */
  orders: { added: number; updated: number; unchanged: number; cancelled: number };
  /** Items now on the added and updated orders */
  items: number;
  refunds: { added: number; unchanged: number };
  entries: { added: number; unchanged: number };
  /** Items of orders already here that this gives a price */
  priced: number;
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
const isEntry = (e: RetailEntry) =>
  !!e.orderRef && isDay(e.date) && Number.isInteger(e.amount) && !!e.amount && isCents(Math.abs(e.amount)) && (e.paidWith === "card" || e.paidWith === "gift_card");
const isDay = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T12:00:00Z`).toJSON()?.startsWith(v) === true;

function problemWith(o: RetailOrder): string | null {
  if (!o.orderRef) return "No order number";
  if (!isDay(o.date)) return "The order date isn't a date";
  if (![o.total, o.cardTotal ?? null, o.tax, o.shipping, o.giftCard].every(isCentsOrNull) || !isCents(o.refunded)) return "An amount isn't a whole number of cents";
  const bad = o.items.some((i) => !i.name || !Number.isInteger(i.quantity) || i.quantity < 1 || !isCentsOrNull(i.amount) || !isCentsOrNull(i.total));
  return bad ? "An item can't be read" : null;
}

/** The order with each item's total worked out from `spread`, or why it can't be. */
function spreadOut(o: RetailOrder): RetailOrder | string {
  if (o.spread === undefined) return o;
  if (!Number.isInteger(o.spread) || Math.abs(o.spread) > MAX_CENTS || o.items.some((i) => i.amount == null)) return "An amount isn't a whole number of cents";
  const marked = o.items.filter((i) => i.spread);
  if (o.spread && !marked.length) return "The order has tax or fees but no item they apply to";
  const each = shares(marked.map((i) => i.amount as number), o.spread);
  const items = o.items.map((i) => ({ ...i, total: (i.amount as number) + (i.spread ? each[marked.indexOf(i)] : 0) }));
  if (items.some((i) => i.total < 0) || (o.total != null && items.reduce((s, i) => s + i.total, 0) !== o.total)) return "The items don't add up to the order's total";
  return { ...o, items };
}

/** Items that carry their own totals come from the fuller source (Amazon's zip). */
const detailed = (items: { total: number | null }[]) => items.length > 0 && items.every((i) => i.total != null);
/** How much a list of items says: totals (4), every price (3), some (2), names only (1). A thinner one never replaces a fuller one. */
const fullness = (items: Row[]) =>
  !items.length ? 0 : items.every((i) => i.total != null) ? 4 : items.every((i) => i.amount != null) ? 3 : items.some((i) => i.amount != null) ? 2 : 1;

/** Pairs of stored and incoming items that are the only one of their product on both sides. */
function pairs(stored: Row[], incoming: Row[]): [Row, Row][] {
  const only = (list: Row[], ref: string) => list.filter((i) => i.product_ref === ref).length === 1;
  return stored.flatMap((s) => (s.product_ref && only(stored, s.product_ref) && only(incoming, s.product_ref) ? [[s, incoming.find((i) => i.product_ref === s.product_ref)!] as [Row, Row]] : []));
}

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

/**
 * For a store where the latest copy wins: its amounts and payments are the order's, 0 included, and of the two dates
 * the later is kept, since the card is charged near it.
 */
function latest(cur: Row | undefined, o: RetailOrder): Row {
  const stored: string[] = JSON.parse(cur?.source_rows ?? "[]").map((r: unknown) => JSON.stringify(r));
  return {
    date: cur && cur.date > o.date ? cur.date : o.date,
    total: o.total,
    card_total: o.cardTotal ?? null,
    tax: o.tax,
    shipping: o.shipping,
    gift_card: o.giftCard,
    cancelled: o.cancelled ? 1 : 0,
    refunded: Math.max(cur?.refunded ?? 0, o.refunded),
    digital: cur?.digital || o.digital ? 1 : 0,
    last4: o.last4 ?? cur?.last4 ?? null,
    source_rows: `[${withRows(stored, o.raw.map((r) => JSON.stringify(r))).join(",")}]`,
  };
}

/**
 * Makes an order's stored payments the latest copy's, dated as the order is. Returns what it wrote, or null when they're
 * the same already.
 */
function replaceEntries(ledger: Ledger, retailer: string, ref: string, date: string, entries: RetailEntry[], batchId: string, start: () => void) {
  const db = ledger.db;
  const stored = q.all(db, "SELECT id, date, amount, paid_with FROM retail_entries WHERE retailer = ? AND order_ref = ?", retailer, ref);
  const key = (e: { date: unknown; amount: unknown; paid: unknown }) => JSON.stringify([e.date, e.amount, e.paid]);
  const have = stored.map((e) => key({ date: e.date, amount: e.amount, paid: e.paid_with })).sort().join();
  const want = entries.map((e) => key({ date, amount: e.amount, paid: e.paidWith })).sort().join();
  if (have === want) return null;
  start();
  for (const e of stored) ledger.deleteRow("retail_entries", e.id as string, "retail_entry.removed");
  for (const e of entries) {
    ledger.insertRow("retail_entries", { id: ledger.id(), retailer, order_ref: ref, date, amount: e.amount, paid_with: e.paidWith, batch_id: batchId, created_at: ledger.now() }, "retail_entry.added");
  }
  return entries.length;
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
  const total = (cancelled ? null : pick(cur?.total, o.total)) as number | null;
  const gift = (cancelled ? 0 : giftCard) as number | null;
  // A source that knows the total and the gift card part sets the card's part from them, over one only pasted. A source
  // that states the card's part beside the total (a receipt part paid in cash) is taken at its word.
  const stated = o.total != null && o.cardTotal != null;
  let cardTotal = cancelled ? null : stated ? o.cardTotal! : total != null && gift != null ? Math.max(0, total - gift) : (o.cardTotal ?? cur?.card_total ?? null);
  // Not stored when it says nothing new, so importing a file again changes nothing.
  if (cur && cur.card_total == null && cur.total != null && cur.gift_card != null && cardTotal === cur.total - cur.gift_card) cardTotal = null;
  return {
    date: keepFuller ? cur!.date : o.date,
    total,
    card_total: cardTotal,
    tax: pick(cur?.tax, o.tax),
    shipping: pick(cur?.shipping, o.shipping),
    gift_card: gift,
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
const MATCHED_ON = ["date", "total", "card_total", "gift_card", "cancelled", "last4"];

function run(ledger: Ledger, input: RetailInput, opts: RetailImportOptions, dryRun: boolean): RetailImportResult {
  if (!isRetailer(input?.retailer) || !Array.isArray(input.orders) || !Array.isArray(input.refunds)) throw new CommandError("That isn't an order import");
  const db = ledger.db;
  const { retailer } = input;
  const batchId = ledger.id();
  const source = `retail:${retailer}`;
  const { latestWins } = RETAILERS[retailer];
  const result: RetailImportResult = { batchId: null, orders: { added: 0, updated: 0, unchanged: 0, cancelled: 0 }, items: 0, refunds: { added: 0, unchanged: 0 }, entries: { added: 0, unchanged: 0 }, priced: 0, skipped: [], from: null, to: null };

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
      /** Orders whose items or payments are new, so a charge that named no items may name some now. */
      const fresh = new Set<string>();
      /**
       * Orders whose payments come with the order itself, so the list below leaves them alone: a rejected copy's mustn't be
       * added to the stored ones either.
       */
      const paidWithOrder = new Set(latestWins ? input.orders.map((o) => o.orderRef) : []);
      for (const given of input.orders) {
        const problem = problemWith(given);
        const out = problem ?? spreadOut(given);
        if (typeof out === "string") {
          result.skipped.push({ orderRef: String(given.orderRef ?? ""), reason: out });
          continue;
        }
        const o = out;
        if (!result.from || o.date < result.from) result.from = o.date;
        if (!result.to || o.date > result.to) result.to = o.date;
        const cur = orderByRef(db, retailer, o.orderRef);
        const curItems = cur ? itemsOf(db, cur.id) : [];
        const entries = latestWins ? (input.entries ?? []).filter((e) => e.orderRef === o.orderRef && isEntry(e)) : [];
        // Once a match is accepted, the order is what the user agreed to: another copy of it changes nothing.
        if (latestWins && cur && isAccepted(db, cur.id)) {
          if (!touched.has(o.orderRef)) touched.set(o.orderRef, "unchanged");
          continue;
        }
        const next = latestWins ? latest(cur, o) : merged(cur, curItems, o);
        const now = ledger.now();
        if (!cur) {
          start();
          const id = ledger.id();
          ledger.insertRow("retail_orders", { id, retailer, order_ref: o.orderRef, ...next, batch_id: batchId, created_at: now, updated_at: now }, "retail_order.added");
          for (const i of o.items) ledger.insertRow("retail_items", { id: ledger.id(), order_id: id, ...itemColumns(i) }, "retail_item.added");
          if (latestWins) result.entries.added += replaceEntries(ledger, retailer, o.orderRef, next.date, entries, batchId, start) ?? 0;
          touched.set(o.orderRef, "added");
          continue;
        }
        const items = o.items.map(itemColumns) as Row[];
        const accepted = isAccepted(db, cur.id);
        const thinner = fullness(items) < fullness(curItems);
        // Only the Orders page says how an order was shipped, so that stays whichever source has the fuller items.
        const carried = pairs(curItems, items);
        if (!thinner) for (const [s, i] of carried) i.shipment_ref ??= s.shipment_ref ?? null;
        // A charge matched to the order rests on its items, so they stay.
        const replace = items.length > 0 && !thinner && !accepted && !sameItems(curItems, items);
        const filled = replace
          ? []
          : carried.flatMap(([s, i]) => {
              const fields: Row = {};
              if (accepted && s.amount == null && i.amount != null) Object.assign(fields, { amount: i.amount, quantity: i.quantity, total: s.total ?? i.total });
              if (thinner && !s.shipment_ref && i.shipment_ref) fields.shipment_ref = i.shipment_ref;
              const change = Object.fromEntries(Object.entries(fields).filter(([k, v]) => (s[k] ?? null) !== v));
              return Object.keys(change).length ? [[s.id as string, change] as const] : [];
            });
        const patch = Object.fromEntries(Object.entries(next).filter(([k, v]) => (cur[k] ?? null) !== v));
        const paid = latestWins ? replaceEntries(ledger, retailer, o.orderRef, next.date, entries, batchId, start) : null;
        if (paid != null) {
          result.entries.added += paid;
          releaseOrders(ledger, [cur.id]);
        }
        if (!replace && !filled.length && !Object.keys(patch).length && paid == null) {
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
        for (const [id, change] of filled) ledger.updateRow("retail_items", id, change, "retail_item.updated");
        const unknown = (list: Row[]) => list.filter((i) => i.amount == null).length;
        if (touched.get(o.orderRef) !== "added") {
          result.priced += Math.max(0, unknown(curItems) - unknown(itemsOf(db, cur.id)));
          touched.set(o.orderRef, "updated");
        }
        fresh.add(cur.id);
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

      // Entries are counted per order, day, amount and way of paying, so overlapping copies add none twice and two
      // equal refunds stay two. An entry for an order that isn't here waits for it.
      const counted = new Map<string, number>();
      for (const e of input.entries ?? []) {
        if (!isEntry(e)) {
          result.skipped.push({ orderRef: String(e.orderRef ?? ""), reason: "A payment that can't be read" });
          continue;
        }
        if (paidWithOrder.has(e.orderRef)) continue;
        const key = JSON.stringify([e.orderRef, e.date, e.amount, e.paidWith]);
        const nth = (counted.get(key) ?? 0) + 1;
        counted.set(key, nth);
        const stored = q.get(db, "SELECT COUNT(*) AS n FROM retail_entries WHERE retailer = ? AND order_ref = ? AND date = ? AND amount = ? AND paid_with = ?", retailer, e.orderRef, e.date, e.amount, e.paidWith) as Row;
        if (nth <= stored.n) {
          result.entries.unchanged++;
          continue;
        }
        start();
        ledger.insertRow(
          "retail_entries",
          { id: ledger.id(), retailer, order_ref: e.orderRef, date: e.date, amount: e.amount, paid_with: e.paidWith, batch_id: batchId, created_at: ledger.now() },
          "retail_entry.added",
        );
        result.entries.added++;
        const order = orderByRef(db, retailer, e.orderRef);
        if (order) fresh.add(order.id);
      }
      for (const id of fresh) nameAcceptedCharges(ledger, id);

      for (const [ref, how] of touched) {
        result.orders[orderByRef(db, retailer, ref)!.cancelled ? "cancelled" : how]++;
        if (how !== "unchanged") result.items += itemsOf(db, orderByRef(db, retailer, ref)!.id).length;
      }
      if (!result.batchId) return;
      const summary = { orders: result.orders, items: result.items, refunds: result.refunds, entries: result.entries, skipped: result.skipped.length };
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
 * The orders an import wrote to, by store and number (a payment can name one that isn't here yet), and the ids of the
 * ones it added, changed or wrote at all.
 */
function touchedBy(db: Db, batchId: string) {
  const added = new Set<string>();
  const touched = new Set<string>();
  const written = new Set<string>();
  const keys = new Set<string>();
  let first = Number.MAX_SAFE_INTEGER;
  for (const e of q.all(db, "SELECT seq, type, entity_id, data FROM events WHERE batch_id = ?", batchId)) {
    const data = e.data ? JSON.parse(e.data as string) : null;
    const id = e.entity_id as string;
    first = Math.min(first, e.seq as number);
    written.add(id);
    if (e.type === "retail_order.added") added.add(id);
    if (e.type === "retail_order.added" || e.type === "retail_order.updated") touched.add(id);
    let orderId = data?.undo?.row?.order_id as string | undefined;
    if (e.type === "retail_item.added" || e.type === "retail_item.updated") orderId ??= q.get(db, "SELECT order_id FROM retail_items WHERE id = ?", id)?.order_id as string;
    if (e.type === "retail_charge.added") orderId ??= q.get(db, "SELECT order_id FROM retail_charges WHERE id = ?", id)?.order_id as string;
    if (e.type === "retail_entry.added" || e.type === "retail_entry.removed") {
      const entry = data?.undo?.row ?? q.get(db, "SELECT retailer, order_ref FROM retail_entries WHERE id = ?", id);
      if (entry) {
        keys.add(`${entry.retailer}|${entry.order_ref}`);
        orderId ??= q.get(db, "SELECT id FROM retail_orders WHERE retailer = ? AND order_ref = ?", entry.retailer, entry.order_ref)?.id as string;
      }
    }
    if (e.type === "retail_charge_item.added") orderId ??= q.get(db, "SELECT i.order_id FROM retail_charge_items c JOIN retail_items i ON i.id = c.item_id WHERE c.id = ?", id)?.order_id as string;
    if (orderId) touched.add(orderId);
  }
  for (const orderId of touched) {
    const o = q.get(db, "SELECT retailer, order_ref FROM retail_orders WHERE id = ?", orderId);
    if (o) keys.add(`${o.retailer}|${o.order_ref}`);
  }
  return { added, touched, written, keys, first };
}

/**
 * Before an order import is undone. A later order import can add to the orders an earlier one made, and undoing the
 * earlier one alone would leave that half behind, so orders a later import touched are undone newest first. A match the user accepted keeps
 * the import only when it rests on it: it was accepted afterwards, or the import added its order or changed the
 * charge itself. Filling in prices, totals, refunds and payments leaves an earlier match standing. Undecided matches
 * of the import's orders are released, and made again from what's left.
 */
export function prepareRetailUndo(ledger: Ledger, batchId: string) {
  const db = ledger.db;
  if (!q.get(db, "SELECT 1 FROM import_batches WHERE id = ? AND source LIKE 'retail:%'", batchId)) return;
  const mine = touchedBy(db, batchId);
  const later = q.all(
    db,
    "SELECT id FROM import_batches WHERE source LIKE 'retail:%' AND undone = 0 AND rowid > (SELECT rowid FROM import_batches WHERE id = ?)",
    batchId,
  );
  if (later.some((b) => [...touchedBy(db, b.id as string).keys].some((k) => mine.keys.has(k)))) throw new CommandError("A newer order import builds on this one. Undo that one first.");
  const { added, touched, written, first } = mine;
  const refused = () => new CommandError("You've accepted a match with one of these orders. Undo that first.");
  for (const orderId of touched) {
    for (const c of chargesOfOrder(db, orderId)) {
      if (c.state !== "accepted") continue;
      // Accepting, or redoing an acceptance that was undone.
      const at = q.get(
        db,
        `SELECT MAX(seq) AS seq FROM events WHERE entity_id = ? AND (type = 'retail.accepted'
           OR (type = 'undo.applied' AND json_extract(data, '$.of') = 'retail.accepted' AND json_extract(data, '$.redo') = 1))`,
        c.id,
      )?.seq as number | null | undefined;
      if (added.has(orderId) || written.has(c.id as string) || at == null || at > first) throw refused();
    }
  }
  // A refund row the batch added goes with it, whether or not its order changed.
  for (const e of q.all(db, "SELECT entity_id FROM events WHERE batch_id = ? AND type = 'retail_charge.added'", batchId)) {
    const c = q.get(db, "SELECT * FROM retail_charges WHERE id = ?", e.entity_id);
    if (c?.state === "accepted") throw refused();
    if (c && isUndecided(c)) releaseCharge(ledger, c);
  }
  releaseOrders(ledger, [...touched].filter((id) => !added.has(id)));
  releaseOrders(ledger, [...added], { forget: true });
}
