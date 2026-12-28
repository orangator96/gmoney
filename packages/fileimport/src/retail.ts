// Order history from a store, as files the user exports (docs/specs/2026-12-16-retail-orders), and as the rows the
// browser reads from pasted pages (docs/specs/2026-12-23-paste-store-orders, and 2026-12-23-costco-receipts for Costco).
// The parser reports what one file says; joining files and earlier imports is the importer's job.
import { isRetailer, type RetailEntry, type RetailItem, type RetailOrder, type RetailRefund, type Retailer } from "@gmoney/core";
import { parseCsvRows } from "./csv.ts";
import { decodeText, parseAmount, parseDateAs, sha } from "./values.ts";
import { isRegisterEntry, YNAB_ZIP } from "./ynab.ts";
import { looksLikeZip, readZip } from "./zip.ts";

export type { RetailEntry, RetailItem, RetailOrder, RetailRefund };

/** What one file says, in the core's order types (`@gmoney/core`, retail-orders.ts). */
export interface RetailFile {
  retailer: Retailer;
  /** Which export it is, or `paste`. `amazon-zip` also covers one CSV taken out of the zip. */
  source: "extension-orders" | "extension-items" | "amazon-zip" | "paste";
  orders: RetailOrder[];
  refunds: RetailRefund[];
  /** Payments and refunds a pasted list of payments showed */
  entries: RetailEntry[];
  /** Whole Foods orders a pasted page held, which can't be read */
  wholeFoods: number;
  /** Orders listed as digital (the zip's own list), which may include ones not in `orders` */
  digitalRefs: string[];
  /** What was left out. `row` counts records of that file (the header is 1); an order with an unreadable row is left out whole. */
  skipped: { file?: string; row: number; reason: string }[];
}

export interface RetailOptions {
  /** IANA name: the zip writes times in UTC, and the day is taken here */
  timeZone: string;
}

type Kind = "extension-orders" | "extension-items" | "zip-orders" | "zip-refunds" | "zip-digital" | "paste";

/** Headers are compared without case, spaces or punctuation. */
const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

// The one CSV a preview of pasted pages sends (the browser writes it; keep the two in step). `gmoneypaste` says what a
// row is: `order` (one page's header for an order), `item` (its `page` says which), `entry` (one line of the list of
// payments) or `skipped` (something a page held that wasn't read; `reason` "wholefoods" is counted apart). An `order`
// row comes before its `item` rows. Money is decimal, days are YYYY-MM-DD, and a blank cell means the page didn't say.
// `price` is the line's (price times quantity, before tax). `cardtotal` is what the card paid; `total` includes the gift
// card part, `giftcard`, which is positive. An entry's `amount` is signed like a transaction.
//
// Costco's copies (docs/specs/2026-12-23-costco-receipts) add the columns `store`, `whse`, `trm`, `trn`, `subtotal` and
// `taxed`, and have `store` "costco" on every row; one CSV holds one store. An `order` row is an online order when it has a number in `order`, else a receipt,
// known by `date`, `whse`, `trm` and `trn` (which are only hashed, never kept). An item's `price` is after its discount,
// and `taxed` is "1" for a receipt's taxed items. `subtotal` is what the items add up to; `total` is the receipt's or the
// order's, `cardtotal` what the cards paid and `giftcard` what a shop card paid. A receipt paid with several cards has
// one `entry` row for each, with its `page`. The browser sends only what adds up; it is checked again here, so that
// nothing of a wrong copy is stored.
//
// Sam's Club (docs/specs/2026-12-23-sams-club) sends the same columns with `store` "sams_club", and `tc` for a purchase in
// the club, which has no order number (`tc` is only hashed, never kept). The driver tip is an item of its own with no
// `taxed` mark, `total` is what was paid in all (tip included), `cardtotal` the cards' part and `giftcard` the Sam's Cash.
// What the items don't add up to (tax and fees) is shared over the marked items.

const PASTE_COLUMNS = ["gmoneypaste", "page", "order", "date", "cardtotal", "total", "giftcard", "tax", "shipping", "cancelled", "product", "name", "quantity", "price", "shipment", "amount", "paidwith", "reason"];

const SIGNATURES: [Kind, string[]][] = [
  ["paste", PASTE_COLUMNS],
  ["extension-items", ["orderid", "orderdate", "quantity", "description", "unitprice", "totalprice", "asin"]],
  ["extension-orders", ["orderid", "to", "date", "total", "shipping", "gift", "tax", "refund", "payments"]],
  // Every column that money, quantities, gift cards or shipments come from: without one, amounts would be wrong.
  ["zip-orders", [
    "orderid", "orderdate", "shipdate", "unitprice", "unitpricetax", "shipmentitemsubtotal", "shippingcharge", "totalamount",
    "paymentmethodtype", "orderstatus", "website", "productname",
  ]],
  ["zip-refunds", ["orderid", "refundamount", "refunddate"]],
  ["zip-digital", ["orderid", "orderdate", "productname"]],
];

// The columns each reader looks at, and so all that `raw` keeps.
const KEPT: Record<"extension-orders" | "extension-items" | "zip-orders", string[]> = {
  "extension-orders": ["orderid", "date", "total", "shipping", "gift", "tax", "refund"],
  "extension-items": ["orderid", "orderdate", "quantity", "description", "unitprice", "totalprice", "asin"],
  "zip-orders": [
    "orderid", "orderdate", "shipdate", "unitprice", "unitpricetax", "originalquantity", "quantity", "shipmentitemsubtotal",
    "shippingcharge", "totaldiscounts", "totalamount", "paymentmethodtype", "orderstatus", "website", "asin", "productname",
  ],
};

const ZIP_FILES: [Kind, RegExp][] = [
  ["zip-orders", /(^|\/)Your Amazon Orders\/Order History\.csv$/i],
  ["zip-refunds", /(^|\/)Your Returns & Refunds\/Refund Details\.csv$/i],
  ["zip-digital", /(^|\/)Digital Content Orders\.csv$/i],
];

const ZIP_NAMES: Record<string, string> = {
  "zip-orders": "Order History.csv",
  "zip-refunds": "Refund Details.csv",
  "zip-digital": "Digital Content Orders.csv",
};

interface Table {
  headers: string[];
  rows: { row: number; get: (column: string) => string; kept: (columns: string[]) => Record<string, string> }[];
}

// Far past any real export. A file is counted before it's split, since millions of tiny cells would exhaust memory.
const MAX_LINES = 200_000;
const MAX_CELLS = 3_000_000;
const MAX_SKIPPED = 100;
/** The core's limit on an amount. */
const MAX_CENTS = 100_000_000_000;
// An order file is read whole into memory, so its size and each cell's are held far below what a bank export may be.
const MAX_CHARS = 30 * 1024 * 1024;
const MAX_CELL = 20_000;
// Far past any real order, and each is stored with work that grows with the square of these.
const MAX_ORDER_ROWS = 1_000;
const MAX_ORDER_REFUNDS = 100;
// A preview has a few pages of one order, and each is stored over the one before.
const MAX_ORDER_PAGES = 20;
const TOO_LARGE = "This order file is far larger than any order history, so it wasn't read.";

const headersOf = (text: string) => (parseCsvRows(text.slice(0, 10_000), ",")[0] ?? []).map(norm);

function readTable(text: string): Table | null {
  if (text.length > MAX_CHARS) throw new Error(TOO_LARGE);
  let lines = 0;
  let cells = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n" || c === "\r") lines++;
    else if (c !== ",") continue;
    if (++cells > MAX_CELLS || lines > 2 * MAX_LINES) throw new Error(TOO_LARGE);
  }
  const [head, ...rest] = parseCsvRows(text, ",");
  if (!head) return null;
  if ([head, ...rest].some((cells) => cells.some((c) => c.length > MAX_CELL))) throw new Error(TOO_LARGE);
  const headers = head.map(norm);
  const index = new Map(headers.map((h, i) => [h, i]));
  const rows = rest.flatMap((cells, i) => {
    // The extension repeats the header part way down.
    if (cells.length === head.length && cells.every((c, j) => norm(c) === headers[j])) return [];
    const get = (column: string) => cells[index.get(column) ?? -1] ?? "";
    const kept = (columns: string[]) => Object.fromEntries(columns.filter((c) => index.has(c)).map((c) => [head[index.get(c)!], get(c)]));
    return [{ row: i + 2, get, kept }];
  });
  return { headers, rows };
}

const has = (headers: string[], kind: Kind) =>
  SIGNATURES.find(([k]) => k === kind)![1].every((n) => headers.includes(n)) &&
  (kind !== "zip-orders" || headers.includes("originalquantity") || headers.includes("quantity"));

/** What a lone CSV is, by its headers. */
function kindOf(headers: string[]): Kind | undefined {
  const kind = SIGNATURES.find(([k]) => has(headers, k))?.[0];
  // The order history with a column renamed must not pass for the list of digital orders.
  return kind === "zip-digital" && ["shipmentitemsubtotal", "shippingcharge", "totalamount"].some((c) => headers.includes(c)) ? undefined : kind;
}

/** A money cell: "" is null, anything unreadable is undefined. */
function money(text: string): number | null | undefined {
  let s = text.trim().replace(/^'/, "").replace(/'$/, "");
  s = s.replace(/^.*:\s*/, ""); // "Gift Card: $5.00"
  if (!s || /^not (available|applicable)$/i.test(s)) return null;
  return parseAmount(s) ?? undefined;
}

class Unreadable extends Error {}

function required<T>(value: T | null | undefined, what: string): T {
  if (value == null) throw new Unreadable(`Couldn't read the ${what}`);
  return value;
}

function optional(text: string, what: string): number | null {
  const v = money(text);
  if (v === undefined) throw new Unreadable(`Couldn't read the ${what}`);
  return v;
}

const orZero = (text: string, what: string) => Math.abs(optional(text, what) ?? 0);

/**
 * Runs `read` on each row, listing the ones it can't read instead of failing the file. Returns the orders those rows
 * belong to: what was read of them would add up to less than was charged.
 */
function eachRow(table: Table, out: RetailFile, read: (row: Table["rows"][number]) => void, file?: string): Set<string> {
  const short = new Set<string>();
  for (const row of table.rows) {
    try {
      required(row.get("orderid") || null, "order number");
      read(row);
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      const ref = row.get("orderid");
      if (ref) short.add(ref);
      // Enough to show what's wrong; `short` still covers every bad row.
      if (out.skipped.length < MAX_SKIPPED) out.skipped.push({ ...(file ? { file } : {}), row: row.row, reason: ref ? `${e.message} (order ${ref})` : e.message });
    }
  }
  return short;
}

const emptyOrder = (orderRef: string, date: string): RetailOrder => ({
  orderRef, date, total: null, tax: null, shipping: null, giftCard: null, refunded: 0, digital: false, cancelled: false, items: [], raw: [],
});

const wholeNumber = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : null);

/** Counts rows by order number, refusing a file with more for one order than any order has. */
function counter(max: number) {
  const n = new Map<string, number>();
  return (ref: string) => {
    const next = (n.get(ref) ?? 0) + 1;
    if (next > max) throw new Error(TOO_LARGE);
    n.set(ref, next);
  };
}

function extensionOrders(table: Table, out: RetailFile) {
  const count = counter(MAX_ORDER_ROWS);
  const orders = new Map<string, RetailOrder>();
  eachRow(table, out, ({ get, kept }) => {
    count(get("orderid"));
    const order = emptyOrder(get("orderid"), required(parseDateAs(get("date"), "YMD"), "order date"));
    const paid = optional(get("total"), "total");
    const gift = orZero(get("gift"), "gift card amount");
    order.tax = optional(get("tax"), "tax");
    order.shipping = optional(get("shipping"), "shipping");
    order.refunded = orZero(get("refund"), "refund");
    order.giftCard = gift;
    order.cancelled = paid == null;
    // `total` is the card's part only.
    order.total = paid == null ? null : paid + gift;
    // Kindle and other digital orders have no tax, shipping or recipient.
    order.digital = !order.cancelled && !order.tax && !order.shipping && !get("to");
    // An order listed again is one order: the later row's amounts, and both rows kept.
    order.raw = orders.get(order.orderRef)?.raw ?? [];
    order.raw.push(kept(KEPT["extension-orders"]));
    orders.set(order.orderRef, order);
  });
  out.orders.push(...orders.values());
}

function extensionItems(table: Table, out: RetailFile) {
  const orders = new Map<string, RetailOrder>();
  const count = counter(MAX_ORDER_ROWS);
  const short = eachRow(table, out, ({ get, kept }) => {
    const ref = get("orderid");
    count(ref);
    const date = required(parseDateAs(get("orderdate"), "YMD"), "order date");
    const quantity = required(wholeNumber(get("quantity") || "1"), "quantity");
    const unit = optional(get("unitprice"), "unit price");
    const amount = optional(get("totalprice"), "total price") ?? required(unit == null ? null : unit * quantity, "price");
    const name = required(get("description") || null, "item description");
    let order = orders.get(ref);
    if (!order) orders.set(ref, (order = emptyOrder(ref, date)));
    order.items.push({ ...(get("asin") ? { productRef: get("asin") } : {}), name, quantity, amount, total: null });
    order.raw.push(kept(KEPT["extension-items"]));
  });
  out.orders.push(...[...orders.values()].filter((o) => !short.has(o.orderRef)));
}

const ORDER_COLUMNS = ["order", "date", "cardtotal", "total", "giftcard", "tax", "shipping", "cancelled"];
/** Not the register's numbers: with the date they may be what the receipt's barcode holds. */
const PAGE_ITEM_COLUMNS = ["product", "name", "quantity", "price", "taxed"];
const ITEM_COLUMNS = ["order", "product", "name", "quantity", "price", "shipment"];

function pasted(table: Table, out: RetailFile) {
  const count = counter(MAX_ORDER_ROWS);
  const countPages = counter(MAX_ORDER_PAGES);
  const orders = new Map<string, RetailOrder>();
  const bad = new Set<string>();
  const wholeFoods = new Set<string>();
  const day = (text: string, what: string) => required(parseDateAs(text, "YMD"), what);
  for (const { row, get, kept } of table.rows) {
    const what = get("gmoneypaste");
    const ref = get("order");
    const page = `${get("page")}|${ref}`;
    try {
      if (what === "skipped") {
        if (get("reason") === "wholefoods") wholeFoods.add(ref || String(row));
        else if (out.skipped.length < MAX_SKIPPED) out.skipped.push({ row, reason: `${get("reason").slice(0, 200)}${ref ? ` (order ${ref.slice(0, 40)})` : ""}` });
        continue;
      }
      required(ref || null, "order number");
      count(ref);
      if (what === "order") {
        countPages(ref);
        const order = emptyOrder(ref, day(get("date"), "order date"));
        order.cardTotal = optional(get("cardtotal"), "card total");
        order.total = optional(get("total"), "total");
        order.giftCard = optional(get("giftcard"), "gift card amount");
        order.tax = optional(get("tax"), "tax");
        order.shipping = optional(get("shipping"), "shipping");
        order.cancelled = get("cancelled") === "1";
        order.digital = /^D\d\d-/i.test(ref);
        order.raw.push({ ...kept(ORDER_COLUMNS), cancelled: order.cancelled ? "1" : "" });
        orders.set(page, order);
      } else if (what === "item") {
        // Its order row was already listed.
        if (bad.has(page)) continue;
        const order = required(orders.get(page), "order of an item");
        const quantity = required(wholeNumber(get("quantity") || "1"), "quantity");
        const name = required(get("name") || null, "item name");
        const item: RetailItem = { ...(get("product") ? { productRef: get("product") } : {}), name, quantity, amount: optional(get("price"), "price"), total: null, ...(get("shipment") ? { shipmentRef: get("shipment") } : {}) };
        order.items.push(item);
        order.raw.push(kept(ITEM_COLUMNS));
      } else if (what === "entry") {
        const amount = required(money(get("amount")) || null, "amount");
        const paidWith = required(get("paidwith") === "card" ? "card" : get("paidwith") === "giftcard" ? "gift_card" : null, "way of paying");
        out.entries.push({ orderRef: ref, date: day(get("date"), "payment date"), amount, paidWith });
      } else throw new Unreadable("Couldn't read the row");
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      if (what !== "entry") bad.add(page);
      if (out.skipped.length < MAX_SKIPPED) out.skipped.push({ row, reason: ref ? `${e.message} (order ${ref.slice(0, 40)})` : e.message });
    }
  }
  // An order with an item that can't be read is left out whole: its prices would not add up.
  out.orders.push(...[...orders].filter(([page]) => !bad.has(page)).map(([, o]) => o));
  out.wholeFoods = wholeFoods.size;
}

interface StoreCopy {
  row: number;
  order: RetailOrder;
  receipt: boolean;
  subtotal: number;
  /** What each card paid, when the receipt was paid with several */
  payments: number[];
  unreadable: boolean;
}

/** Why a copy doesn't add up, or null. The core shares what's left over its items, so a missing line would go unseen. */
function wrongSums({ order, receipt, subtotal, payments }: StoreCopy): string | null {
  const total = order.total!;
  const items = order.items.reduce((s, i) => s + i.amount!, 0);
  if (total <= 0) return "This copy's total isn't above zero";
  // Everything the core would refuse has to be refused here, since it keeps the payments of an order it doesn't have.
  const amounts = [total, subtotal, order.cardTotal!, order.giftCard!, order.tax!, order.shipping ?? 0, ...order.items.map((i) => i.amount!)];
  if (amounts.some((a) => a < 0 || a > MAX_CENTS) || order.items.some((i) => !Number.isInteger(i.quantity) || i.quantity < 1) || payments.some((p) => p >= 0)) return "This copy has an amount that can't be right, so nothing was added";
  if (items !== subtotal || (receipt && subtotal + order.tax! !== total) || order.cardTotal! + order.giftCard! > total) return "This copy doesn't add up, so nothing was added";
  if (receipt && order.tax && !order.items.some((i) => i.spread)) return "This receipt has tax but no taxed item";
  // What the core would refuse, since it keeps payments it can't place: a share with no item to take it, or too large.
  const spread = receipt ? order.tax! : total - subtotal;
  const marked = order.items.filter((i) => i.spread).reduce((s, i) => s + i.amount!, 0);
  if (spread && (!order.items.some((i) => i.spread) || marked + spread < 0)) return "This copy doesn't add up, so nothing was added";
  if (payments.length && payments.reduce((s, p) => s - p, 0) !== order.cardTotal) return "This receipt's card payments don't add up, so nothing was added";
  return null;
}

/** Costco's and Sam's Club's copies: each is a whole order, checked here again before any of it is stored. */
function storePasted(table: Table, out: RetailFile) {
  const sams = out.retailer === "sams_club";
  const count = counter(MAX_ORDER_ROWS);
  const copies = new Map<string, StoreCopy>();
  const refs = new Set<string>();
  const day = (text: string, what: string) => required(parseDateAs(text, "YMD"), what);
  const skip = (row: number, reason: string) => {
    if (out.skipped.length < MAX_SKIPPED) out.skipped.push({ row, reason });
  };
  for (const { row, get, kept } of table.rows) {
    const what = get("gmoneypaste");
    const page = get("page");
    try {
      if (what === "order") {
        if (copies.has(page)) throw new Unreadable("Two orders came as one, so neither was added");
        const date = day(get("date"), "date");
        const number = get("order").trim();
        // A Costco receipt is told by the columns it has in place of a number. Every copy of Sam's states what the card
        // paid, and its purchases in the club are known only by a number that isn't kept.
        const receipt = !sams && !number;
        const ref = receipt
          ? `W${sha([date, ...["whse", "trm", "trn"].map((c) => required(get(c).trim() || null, "receipt's number"))].join("|"))}`
          : sams && !number
            ? `T${sha(required(/^\d{19,}$/.test(get("tc")) ? get("tc") : null, "receipt's number"))}`
            : required(/^\d{6,20}$/.test(number) ? number : null, "order number");
        const order = emptyOrder(ref, date);
        order.total = required(money(get("total")), "total");
        order.cardTotal = receipt || sams ? required(money(get("cardtotal")), "card total") : order.total;
        order.giftCard = receipt || sams ? orZero(get("giftcard"), "shop card amount") : 0;
        order.tax = optional(get("tax"), "tax") ?? 0;
        order.shipping = optional(get("shipping"), "shipping");
        order.raw.push(kept(receipt || (sams && !number) ? ORDER_COLUMNS.filter((c) => c !== "order") : ORDER_COLUMNS));
        copies.set(page, { row, order, receipt, subtotal: required(money(get("subtotal")), "subtotal"), payments: [], unreadable: false });
      } else if (what === "item") {
        const copy = required(copies.get(page), "order of an item");
        if (copy.unreadable) continue;
        count(copy.order.orderRef);
        const quantity = required(wholeNumber(get("quantity") || "1"), "quantity");
        const name = required(get("name") || null, "item name");
        const amount = required(money(get("price")), "price");
        copy.order.items.push({ ...(get("product") ? { productRef: get("product") } : {}), name, quantity, amount, total: null, spread: !(copy.receipt || sams) || get("taxed") === "1" });
        copy.order.raw.push(kept(PAGE_ITEM_COLUMNS));
      } else if (what === "entry") {
        const copy = required(copies.get(page), "order of a payment");
        count(copy.order.orderRef);
        copy.payments.push(required(money(get("amount")) || null, "amount"));
      } else throw new Unreadable("Couldn't read the row");
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      // An order with a line that can't be read is left out whole: it would not add up.
      const copy = copies.get(page);
      if (copy) copy.unreadable = true;
      skip(row, e.message);
    }
  }
  for (const copy of copies.values()) {
    if (copy.unreadable) continue;
    const { row, order, receipt } = copy;
    const problem = order.items.length ? wrongSums(copy) : "Couldn't read the order's items";
    if (problem) {
      skip(row, problem);
      continue;
    }
    // A receipt's tax is shared over its taxed items; what else an order adds, over all its items (at Sam's Club, all but the tip).
    order.spread = receipt ? order.tax! : order.total! - copy.subtotal;
    // The same one twice would count its payments twice.
    if (refs.has(order.orderRef)) {
      skip(row, "This copy holds one order twice");
      continue;
    }
    refs.add(order.orderRef);
    out.orders.push(order);
    for (const amount of copy.payments) out.entries.push({ orderRef: order.orderRef, date: order.date, amount, paidWith: "card" });
  }
}

function dayIn(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  return (text: string): string | null => {
    const s = text.trim();
    // A bare date stays that day; a time is moved to the user's zone.
    if (!/\dT\d/.test(s)) return parseDateAs(s, "YMD") ?? parseDateAs(s, "MDY");
    const at = new Date(s);
    return Number.isNaN(at.getTime()) ? null : format.format(at);
  };
}

function zipOrders(table: Table, out: RetailFile, day: (s: string) => string | null) {
  const orders = new Map<string, RetailOrder>();
  const giftCard = new Map<string, Set<string>>();
  const count = counter(MAX_ORDER_ROWS);
  const short = eachRow(table, out, ({ get, kept }) => {
    // Cancelled rows, other countries' sites and Whole Foods aren't orders to match.
    if (/^cancel/i.test(get("orderstatus"))) return;
    if (!/^amazon\.com$/i.test(get("website"))) return;
    const ref = get("orderid");
    count(ref);
    const date = required(day(get("orderdate")), "order date");
    const quantity = required(wholeNumber(get("originalquantity") || get("quantity") || "1"), "quantity");
    if (quantity === 0) return;
    const unit = required(money(get("unitprice")), "unit price");
    const unitTax = orZero(get("unitpricetax"), "unit price tax");
    const total = required(money(get("totalamount")), "total amount");
    const shipping = orZero(get("shippingcharge"), "shipping charge");
    const name = required(get("productname") || null, "product name");
    // "Not Available" until it ships
    const shipDate = day(get("shipdate")) ?? undefined;
    let order = orders.get(ref);
    if (!order) orders.set(ref, (order = { ...emptyOrder(ref, date), total: 0, tax: 0, shipping: 0 }));
    order.items.push({
      ...(get("asin") ? { productRef: get("asin") } : {}),
      name,
      quantity,
      amount: unit * quantity,
      total,
      ...(shipDate ? { shipDate, shipmentRef: sha([ref, get("shipdate"), get("shipmentitemsubtotal")].join("|")) } : {}),
    });
    order.total! += total;
    order.tax! += unitTax * quantity;
    order.shipping! += shipping;
    order.raw.push(kept(KEPT["zip-orders"]));
    giftCard.set(ref, (giftCard.get(ref) ?? new Set()).add(get("paymentmethodtype")));
  }, "Order History.csv");
  for (const [ref, order] of orders) {
    if (short.has(ref)) continue;
    const methods = [...giftCard.get(ref)!].join(" and ");
    const cards = new Set([...methods.matchAll(/-\s*(\d{4})\b/g)].map((m) => m[1]));
    const usedGift = /gift\s*(certificate|card)/i.test(methods);
    // Paid by gift card alone: all of it. Beside a card, the file doesn't say how the two split.
    order.giftCard = !usedGift ? 0 : /^gift\s*(certificate\/card|card|certificate)$/i.test(methods) ? order.total : null;
    if (cards.size === 1) order.last4 = [...cards][0];
    out.orders.push(order);
  }
}

function zipRefunds(table: Table, out: RetailFile, day: (s: string) => string | null) {
  const count = counter(MAX_ORDER_REFUNDS);
  eachRow(table, out, ({ get }) => {
    count(get("orderid"));
    const amount = Math.abs(required(money(get("refundamount")), "refund amount"));
    const date = required(day(get("refunddate")), "refund date");
    if (amount) out.refunds.push({ orderRef: get("orderid"), date, amount });
  }, "Refund Details.csv");
}

/**
 * Reads an Amazon export (the Request Your Data zip, one of its CSVs, or one of the Order History Reporter extension's
 * two CSVs) or the CSV of pasted pages. Returns null when the file is none of these (YNAB's zip included), so it can be read as something else.
 * Throws a plain Error for a zip that can't be read or holds neither.
 */
export function parseRetailFile(bytes: Uint8Array, opts: RetailOptions): RetailFile | null {
  const day = dayIn(opts.timeZone);
  const out: RetailFile = { retailer: "amazon", source: "amazon-zip", orders: [], refunds: [], entries: [], wholeFoods: 0, digitalRefs: [], skipped: [] };
  const read = (kind: Kind, table: Table) => {
    if (kind === "extension-orders" || kind === "extension-items" || kind === "paste") out.source = kind;
    if (kind === "extension-orders") extensionOrders(table, out);
    else if (kind === "extension-items") extensionItems(table, out);
    else if (kind === "paste") {
      const stores = new Set(table.rows.map((r) => r.get("store") || "amazon"));
      const [store = "amazon"] = stores;
      if (stores.size > 1 || !isRetailer(store)) throw new Error("This copy couldn't be read: it isn't from one store gmoney knows.");
      out.retailer = store;
      if (store === "amazon") pasted(table, out);
      else storePasted(table, out);
    }
    else if (kind === "zip-orders") zipOrders(table, out, day);
    else if (kind === "zip-refunds") zipRefunds(table, out, day);
    else out.digitalRefs.push(...new Set(table.rows.map((r) => r.get("orderid")).filter(Boolean)));
  };

  if (looksLikeZip(bytes)) {
    const entries = readZip(bytes, (path) => ZIP_FILES.find(([, re]) => re.test(path))?.[0]);
    if (!entries.length) {
      // YNAB's export isn't an order file: it goes on to be read as one (`FileImports.stage`).
      if (readZip(bytes, (path) => (isRegisterEntry(path) ? "register" : undefined)).length) return null;
      throw new Error(YNAB_ZIP);
    }
    for (const { kind, data } of entries) {
      const table = readTable(decodeText(data));
      // The digital list is only read for its order numbers.
      if (!table || !(kind === "zip-digital" ? table.headers.includes("orderid") : has(table.headers, kind)))
        throw new Error(`"${ZIP_NAMES[kind]}" in this zip doesn't have the columns gmoney knows. Amazon may have changed its export.`);
      read(kind, table);
    }
  } else {
    // The header decides first, so a large bank file is never held to the order files' limits.
    const text = decodeText(bytes);
    const kind = kindOf(headersOf(text));
    const table = kind && readTable(text);
    if (!kind || !table) return null;
    read(kind, table);
  }

  const digital = new Set(out.digitalRefs);
  for (const order of out.orders) if (digital.has(order.orderRef)) order.digital = true;
  return out;
}
