// Order history from a store, as files the user exports (docs/specs/2026-12-16-retail-orders). Amazon is the only
// store so far. The parser reports what one file says; joining files and earlier imports is the importer's job.
import type { RetailItem, RetailOrder, RetailRefund } from "@gmoney/core";
import { parseCsvRows } from "./csv.ts";
import { decodeText, parseAmount, parseDateAs, sha } from "./values.ts";
import { looksLikeZip, readZip } from "./zip.ts";

export type { RetailItem, RetailOrder, RetailRefund };

/** What one file says, in the core's order types (`@gmoney/core`, retail-orders.ts). */
export interface RetailFile {
  retailer: "amazon";
  /** Which export it is. `amazon-zip` also covers one CSV taken out of the zip. */
  source: "extension-orders" | "extension-items" | "amazon-zip";
  orders: RetailOrder[];
  refunds: RetailRefund[];
  /** Orders listed as digital (the zip's own list), which may include ones not in `orders` */
  digitalRefs: string[];
  /** What was left out. `row` counts records of that file (the header is 1); an order with an unreadable row is left out whole. */
  skipped: { file?: string; row: number; reason: string }[];
}

export interface RetailOptions {
  /** IANA name: the zip writes times in UTC, and the day is taken here */
  timeZone: string;
}

type Kind = "extension-orders" | "extension-items" | "zip-orders" | "zip-refunds" | "zip-digital";

/** Headers are compared without case, spaces or punctuation. */
const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

const SIGNATURES: [Kind, string[]][] = [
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
// An order file is read whole into memory, so its size and each cell's are held far below what a bank export may be.
const MAX_CHARS = 30 * 1024 * 1024;
const MAX_CELL = 20_000;
// Far past any real order, and each is stored with work that grows with the square of these.
const MAX_ORDER_ROWS = 1_000;
const MAX_ORDER_REFUNDS = 100;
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
 * Reads an Amazon export: the Request Your Data zip, one of its CSVs, or one of the Order History Reporter extension's
 * two CSVs. Returns null when the file is none of these, so it can be read as something else. Throws a plain Error for a
 * zip that can't be read or holds no order files.
 */
export function parseRetailFile(bytes: Uint8Array, opts: RetailOptions): RetailFile | null {
  const day = dayIn(opts.timeZone);
  const out: RetailFile = { retailer: "amazon", source: "amazon-zip", orders: [], refunds: [], digitalRefs: [], skipped: [] };
  const read = (kind: Kind, table: Table) => {
    if (kind === "extension-orders" || kind === "extension-items") out.source = kind;
    if (kind === "extension-orders") extensionOrders(table, out);
    else if (kind === "extension-items") extensionItems(table, out);
    else if (kind === "zip-orders") zipOrders(table, out, day);
    else if (kind === "zip-refunds") zipRefunds(table, out, day);
    else out.digitalRefs.push(...new Set(table.rows.map((r) => r.get("orderid")).filter(Boolean)));
  };

  if (looksLikeZip(bytes)) {
    const entries = readZip(bytes, (path) => ZIP_FILES.find(([, re]) => re.test(path))?.[0]);
    if (!entries.length) throw new Error("This zip has no Amazon order files in it. Add the zip from Amazon's \"Request Your Data\". If it's YNAB's export, unzip it and drop in the file that ends in “Register”.");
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
