// Reads what the user copied of an in-warehouse Costco receipt
// (docs/specs/2026-12-23-costco-receipts). Read by shape and label, and only the fields matching needs: the member
// number, the barcode, card digits, approval lines, names and addresses are never read. The copy never leaves the
// browser; `costcoCsv` writes what was read as the rows the server takes (packages/fileimport: keep the two in step).

import { flatten } from "./pageText.ts";

export interface CostcoItem {
  product: string;
  name: string;
  quantity: number;
  /** The line's price after any discount, in cents */
  price: number;
  taxed: boolean;
}

export interface CostcoCopy {
  date: string;
  /** With the two below, what tells this receipt from another */
  whse: string;
  trm: string;
  trn: string;
  subtotal: number;
  total: number;
  cardTotal: number;
  giftCard: number;
  tax: number;
  items: CostcoItem[];
  /** What each card paid, when a receipt was paid with several; signed like a transaction */
  payments: number[];
}

/** A copy that can't be used, with what to tell the user. */
export interface CostcoProblem {
  problem: string;
}

const NOT_ADDED = "so nothing was added";
export const COSTCO_PROBLEMS = {
  receipt: `This receipt doesn't add up, ${NOT_ADDED}`,
  zero: `This receipt's total isn't above zero, ${NOT_ADDED}`,
  online: `Costco.com orders aren't supported yet, ${NOT_ADDED}`,
};

const AMOUNT = "\\$?\\s?(\\d[\\d,]*\\.\\d\\d)";
const cents = (text: string) => Math.round(Number(text.replace(/[^\d.]/g, "")) * 100);
const fail = (problem: keyof typeof COSTCO_PROBLEMS): CostcoProblem => ({ problem: COSTCO_PROBLEMS[problem] });

// ---- an in-warehouse receipt ----

const ITEM = new RegExp(`^(?:E\\s+)?(\\d{3,14})\\s+(.+?)\\s+${AMOUNT}\\s*([YN])$`);
const QUANTITY = /^(\d{1,3})\s*@\s*\$?\s?\d[\d,]*\.\d\d$/;
const DISCOUNT = new RegExp(`^(?:E\\s+)?\\d+\\s*/\\s*(\\S.*?)\\s+${AMOUNT}\\s*-\\s*[YN]?$`);
const SUBTOTAL = new RegExp(`^SUBTOTAL\\s+${AMOUNT}(\\s*-)?$`, "i");
const TAX = new RegExp(`^TAX\\s+${AMOUNT}(\\s*-)?$`, "i");
const TOTAL = new RegExp(`^\\**\\s*TOTAL\\s+${AMOUNT}(\\s*-)?$`, "i");
const PAID = new RegExp(`^([^:$]*?)\\s+${AMOUNT}(\\s*-)?$`);
const CARD = /visa|master ?card|debit|credit|amex|american express|discover/i;
/** Named like a card, but no card paid it. */
const NOT_CARD = /store credit|reward|rebate/i;
const SHOP_CARD = /shop ?card|costco cash|gift ?card/i;
/** Something that looks like money: a line with one that isn't understood means the receipt wasn't. */
const HOLDS_AMOUNT = /\d\.\d\d(?!\d)/;

function readReceipt(plain: string): CostcoCopy | CostcoProblem {
  const lines = plain.split(/\r?\n/).map((l) => l.replace(/[\s\u00a0]+/g, " ").trim()).filter(Boolean);
  const all = lines.join("\n");
  const items: CostcoItem[] = [];
  const discounts: { target: string; amount: number }[] = [];
  let subtotal: number | null = null;
  let tax = 0;
  let total: number | null = null;
  let quantity: number | null = null;
  const paid: { how: string; amount: number }[] = [];
  let change = 0;

  for (const line of lines) {
    if (total !== null) {
      // What follows the total: the ways of paying, up to "Change".
      const m = PAID.exec(line);
      if (/^change\b/i.test(line)) {
        change = m ? cents(m[2]) : 0;
        break;
      }
      if (m && !/^amount\b/i.test(m[1]) && !/\btax\b|\btotal\b/i.test(m[1])) paid.push({ how: m[1], amount: (m[3] ? -1 : 1) * cents(m[2]) });
      continue;
    }
    let m: RegExpExecArray | null;
    if (subtotal === null && (m = DISCOUNT.exec(line))) discounts.push({ target: m[1].replace(/^\/\s*/, "").trim(), amount: cents(m[2]) });
    else if (subtotal === null && (m = ITEM.exec(line))) {
      items.push({ product: m[1], name: m[2], quantity: quantity ?? 1, price: cents(m[3]), taxed: m[4] === "Y" });
      quantity = null;
    } else if (subtotal === null && (m = QUANTITY.exec(line))) quantity = Number(m[1]);
    else if (subtotal === null && (m = SUBTOTAL.exec(line))) {
      if (m[2]) return fail("zero");
      subtotal = cents(m[1]);
    } else if (subtotal !== null && (m = TAX.exec(line))) tax = (m[2] ? -1 : 1) * cents(m[1]);
    else if (subtotal !== null && (m = TOTAL.exec(line))) {
      if (m[2]) return fail("zero");
      total = cents(m[1]);
    } else if (HOLDS_AMOUNT.test(line) && (items.length > 0 || subtotal !== null)) return fail("receipt");
  }

  const whse = /Whse\s*:?\s*(\d+)/i.exec(all)?.[1];
  const trm = /Trm\s*:?\s*(\d+)/i.exec(all)?.[1];
  const trn = /Trn\s*:?\s*(\d+)/i.exec(all)?.[1];
  // A second receipt in the same copy would be dropped without a word.
  const second = lines.filter((l) => SUBTOTAL.test(l)).length > 1 || new Set([...all.matchAll(/Trn\s*:?\s*(\d+)/gi)].map((m) => m[1])).size > 1;
  // Only the dates on the receipt itself, from its first item to just under its register line: a page around it can
  // show others. They must agree.
  const first = lines.findIndex((l) => ITEM.test(l));
  const register = lines.findIndex((l) => /Trn\s*:?\s*\d/i.test(l));
  const dates = new Set(lines.slice(Math.max(first, 0), register + 3).flatMap((l) => l.match(/\b\d\d\/\d\d\/\d{4}\b/g) ?? []));
  const date = dates.size === 1 ? /(\d\d)\/(\d\d)\/(\d{4})/.exec([...dates][0]) : null;
  if (total === 0) return fail("zero");
  if (second || subtotal === null || total === null || !date || !whse || !trm || !trn) return fail("receipt");

  // Lines of one item number are one item, and only then are discounts taken off.
  const merged = new Map<string, CostcoItem>();
  for (const i of items) {
    const same = merged.get(i.product);
    if (same) Object.assign(same, { quantity: same.quantity + i.quantity, price: same.price + i.price, taxed: same.taxed || i.taxed });
    else merged.set(i.product, { ...i });
  }
  const list = [...merged.values()];
  const words = (name: string) => name.toUpperCase().split(/[^A-Z0-9]+/);
  for (const d of discounts) {
    const named = /^\d+$/.test(d.target) ? list.filter((i) => i.product === d.target) : list.filter((i) => words(i.name).includes(d.target.toUpperCase()));
    if (named.length !== 1 || d.amount > named[0].price) return fail("receipt");
    named[0].price -= d.amount;
  }
  const sum = paid.reduce((s, p) => s + p.amount, 0) - change;
  if (!list.length || list.reduce((s, i) => s + i.price, 0) !== subtotal || subtotal + tax !== total || sum !== total || (tax !== 0 && !list.some((i) => i.taxed))) return fail("receipt");

  const cards = paid.filter((p) => CARD.test(p.how) && !SHOP_CARD.test(p.how) && !NOT_CARD.test(p.how) && p.amount > 0);
  return {
    date: `${date[3]}-${date[1]}-${date[2]}`,
    whse,
    trm,
    trn,
    subtotal,
    total,
    cardTotal: cards.reduce((s, p) => s + p.amount, 0),
    giftCard: paid.filter((p) => SHOP_CARD.test(p.how)).reduce((s, p) => s + p.amount, 0),
    tax,
    items: list,
    payments: cards.length > 1 ? cards.map((p) => -p.amount) : [],
  };
}

// ---- what was pasted ----

/** A Costco.com order's page isn't read yet (spec): it is only told apart, to say so. */
function isOrderPage(html: string, plain: string): boolean {
  const flat = html ? flatten(html) : null;
  const all = `${flat?.text ?? ""}\n${plain}`;
  if (!/Order Number/i.test(all)) return false;
  return !!flat?.links.some((l) => /\.product\./i.test(l.href) && /costco\./i.test(l.href)) || (/costco/i.test(all) && /\bItem\b\s*#?\s*\d+/i.test(all) && /\bQuantity\b/i.test(all));
}

/** What was on the clipboard, if it is one of Costco's; null when it isn't. */
export function readCostcoPage(html: string, plain: string): CostcoCopy | CostcoProblem | null {
  if (isOrderPage(html, plain)) return fail("online");
  const copy = plain || (html ? flatten(html).text : "");
  if (!/^\s*SUBTOTAL\s+\$?\d/im.test(copy) || !/\b(Whse|Trm|Trn)\s*:?\s*\d/i.test(copy)) return null;
  return readReceipt(copy);
}

export const PASTED_COSTCO_NAME = "Pasted from Costco.csv";

const COLUMNS = ["gmoneypaste", "store", "page", "order", "date", "whse", "trm", "trn", "subtotal", "cardtotal", "total", "giftcard", "tax", "shipping", "cancelled", "product", "name", "quantity", "price", "taxed", "shipment", "amount", "paidwith", "reason"];
const decimal = (value: number | null) => (value === null ? "" : (value / 100).toFixed(2));

export function costcoCsv(c: CostcoCopy): string {
  const rows: Record<string, string>[] = [
    {
      gmoneypaste: "order", date: c.date, whse: c.whse, trm: c.trm, trn: c.trn, subtotal: decimal(c.subtotal), cardtotal: decimal(c.cardTotal),
      total: decimal(c.total), giftcard: decimal(c.giftCard), tax: decimal(c.tax),
    },
    ...c.items.map((i) => ({ gmoneypaste: "item", product: i.product, name: i.name, quantity: String(i.quantity), price: decimal(i.price), taxed: i.taxed ? "1" : "" })),
    ...c.payments.map((amount) => ({ gmoneypaste: "entry", amount: decimal(amount) })),
  ].map((r) => ({ ...r, store: "costco", page: "1" }));
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [COLUMNS, ...rows.map((r) => COLUMNS.map((k) => (r as Record<string, string>)[k] ?? ""))].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}
