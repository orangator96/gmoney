// Order history from a store, as files the user exports (docs/specs/2026-12-16-retail-orders). Amazon is the only
// store so far. The parser reports what one file says; joining files and earlier imports is the importer's job.
import { parseCsvRows } from "./csv.ts";
import { decodeText, parseAmount, parseDateAs, sha } from "./values.ts";
import { looksLikeZip, readZip } from "./zip.ts";

/** All money is whole cents, positive as the store writes it. */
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
  /** The rows this came from, keeping only the columns read here (no names or addresses) */
  raw: Record<string, string>[];
}

export interface RetailRefund {
  orderRef: string;
  date: string;
  amount: number;
}

export interface RetailFile {
  retailer: "amazon";
  /** Which export it is. `amazon-zip` also covers one CSV taken out of the zip. */
  source: "extension-orders" | "extension-items" | "amazon-zip";
  orders: RetailOrder[];
  refunds: RetailRefund[];
  /** Orders listed as digital (the zip's own list), which may include ones not in `orders` */
  digitalRefs: string[];
  skipped: { line: number; reason: string }[];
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
  ["extension-orders", ["orderid", "date", "total", "shipping", "gift", "tax", "refund", "payments"]],
  ["zip-orders", ["orderid", "orderdate", "unitprice", "totalamount", "orderstatus", "website", "productname"]],
  ["zip-refunds", ["orderid", "refundamount", "refunddate"]],
];

// The columns each reader looks at, and so all that `raw` keeps.
const KEPT: Record<"extension-orders" | "extension-items" | "zip-orders", string[]> = {
  "extension-orders": ["orderid", "date", "total", "shipping", "shippingrefund", "gift", "tax", "refund", "payments"],
  "extension-items": ["orderid", "orderdate", "quantity", "description", "unitprice", "totalprice", "asin"],
  "zip-orders": [
    "orderid", "orderdate", "shipdate", "unitprice", "unitpricetax", "originalquantity", "quantity", "shipmentitemsubtotal",
    "shipmentitemsubtotaltax", "shippingcharge", "totaldiscounts", "totalamount", "paymentmethodtype", "orderstatus", "website", "asin", "productname",
  ],
};

const ZIP_FILES: [Kind, RegExp][] = [
  ["zip-orders", /(^|\/)Your Amazon Orders\/Order History\.csv$/i],
  ["zip-refunds", /(^|\/)Your Returns & Refunds\/Refund Details\.csv$/i],
  ["zip-digital", /(^|\/)Digital Content Orders\.csv$/i],
];

interface Table {
  headers: string[];
  rows: { line: number; get: (column: string) => string; kept: (columns: string[]) => Record<string, string> }[];
}

function readTable(bytes: Uint8Array): Table | null {
  const [head, ...rest] = parseCsvRows(decodeText(bytes), ",");
  if (!head) return null;
  const headers = head.map(norm);
  const index = new Map(headers.map((h, i) => [h, i]));
  const rows = rest.flatMap((cells, i) => {
    // The extension repeats the header part way down.
    if (cells.length === head.length && cells.every((c, j) => norm(c) === headers[j])) return [];
    const get = (column: string) => cells[index.get(column) ?? -1] ?? "";
    const kept = (columns: string[]) => Object.fromEntries(columns.filter((c) => index.has(c)).map((c) => [head[index.get(c)!], get(c)]));
    return [{ line: i + 2, get, kept }];
  });
  return { headers, rows };
}

const kindOf = (headers: string[]): Kind | undefined => SIGNATURES.find(([, needed]) => needed.every((n) => headers.includes(n)))?.[0];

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

/** Runs `read` on each row, listing the ones it can't read instead of failing the file. */
function eachRow(table: Table, out: RetailFile, read: (row: Table["rows"][number]) => void) {
  for (const row of table.rows) {
    try {
      required(row.get("orderid") || null, "order number");
      read(row);
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      out.skipped.push({ line: row.line, reason: e.message });
    }
  }
}

const emptyOrder = (orderRef: string, date: string): RetailOrder => ({
  orderRef, date, total: null, tax: null, shipping: null, giftCard: null, refunded: 0, digital: false, cancelled: false, items: [], raw: [],
});

const wholeNumber = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : null);

function extensionOrders(table: Table, out: RetailFile) {
  eachRow(table, out, ({ get, kept }) => {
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
    order.raw = [kept(KEPT["extension-orders"])];
    out.orders.push(order);
  });
}

function extensionItems(table: Table, out: RetailFile) {
  const orders = new Map<string, RetailOrder>();
  eachRow(table, out, ({ get, kept }) => {
    const ref = get("orderid");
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
  out.orders.push(...orders.values());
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
  eachRow(table, out, ({ get, kept }) => {
    // Cancelled rows, other countries' sites and Whole Foods aren't orders to match.
    if (/^cancel/i.test(get("orderstatus"))) return;
    if (!/^amazon\.com$/i.test(get("website"))) return;
    const ref = get("orderid");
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
  });
  for (const [ref, order] of orders) {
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
  eachRow(table, out, ({ get }) => {
    const amount = Math.abs(required(money(get("refundamount")), "refund amount"));
    const date = required(day(get("refunddate")), "refund date");
    if (amount) out.refunds.push({ orderRef: get("orderid"), date, amount });
  });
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
    const entries = readZip(bytes, (path) => ZIP_FILES.some(([, re]) => re.test(path)));
    if (!entries.length) throw new Error("This zip has no Amazon order files in it. Add the zip from Amazon's \"Request Your Data\".");
    for (const entry of entries) {
      const table = readTable(entry.data);
      if (table) read(ZIP_FILES.find(([, re]) => re.test(entry.path))![0], table);
    }
  } else {
    const table = readTable(bytes);
    const kind = table && kindOf(table.headers);
    if (!table || !kind) return null;
    read(kind, table);
  }

  const digital = new Set(out.digitalRefs);
  for (const order of out.orders) if (digital.has(order.orderRef)) order.digital = true;
  return out;
}
