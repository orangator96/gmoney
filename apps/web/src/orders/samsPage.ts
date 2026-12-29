// Reads what the user copied of a Sam's Club order: its page with the items open, or the text of the receipt shared from
// the phone app (docs/specs/2026-12-23-sams-club). Read by shape and label, and only the fields matching needs: names,
// addresses, the club's location, card digits and link addresses are never sent. The copy never leaves the browser;
// `samsCsv` writes what was read as the rows the server takes (packages/fileimport: keep the two in step).

import { day, flatten, pasteRows, type Flat } from "./pageText.ts";

export interface SamsItem {
  name: string;
  quantity: number;
  /** What was paid for the line, in cents */
  price: number;
  /** Takes a share of what the items don't add up to: everything but the driver tip */
  shared: boolean;
}

export interface SamsCopy {
  date: string;
  /** The order's number without its dashes; empty for a purchase in the club */
  order: string;
  /** A purchase in the club's number, which the server only hashes; empty otherwise */
  tc: string;
  /** What was paid in all, the driver tip included */
  total: number;
  cardTotal: number;
  /** Sam's Cash */
  giftCard: number;
  tax: number;
  shipping: number | null;
  items: SamsItem[];
  /** What each card paid, when there were several; signed like a transaction */
  payments: number[];
}

export interface SamsProblem {
  problem: string;
}

const NOT_ADDED = "so nothing was added";
export const SAMS_PROBLEMS = {
  sums: `This receipt doesn't add up, ${NOT_ADDED}`,
  unreadable: "This receipt can't be read yet.",
  closed: "Open the order's items and copy it again.",
  history: "Open an order, show its items and copy that.",
  unnamed: "This receipt doesn't say which store it's from.",
  plain: "Copy the page itself, not just its text, and paste it again.",
  noTotal: "This copy has no total. Copy the whole page, down to the total, and paste it again.",
  drawn: "The receipt on that page is a picture, which gmoney can't read. Open the order's page with its items and copy that.",
};
const fail = (problem: keyof typeof SAMS_PROBLEMS): SamsProblem => ({ problem: SAMS_PROBLEMS[problem] });

const cents = (text: string) => Math.round(Number(text.replace(/[^\d.]/g, "")) * 100);
/** An amount written with its point, and its minus. */
const MONEY = /(-\s?)?\$\s?(\d[\d,]*\.\d\d)(?!\d)/g;
/** An item's price on the page: the amount written without a point, read as cents. */
const POINTLESS = /\$(\d[\d,]*)(?![\d,]|\.\d)/g;
const DASHED = /\bOrder\s+(\d{4}-\d{4}-\d{4}-\d{3}|\d{15})(?![\d-])/g;
const TC = /\bTC\s+(\d[\d ]{17,30}\d)/g;
/** An order's date, on the line before its number. */
const DATE = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2}),\s+(\d{4})\s*\|?\s*(?=(?:Order|TC)\s+\d)/g;
const RECEIPT_ITEMS = /\bitems\s*\(\d+\)/i;
const PAGE_MARKS = /Print receipt|Add to Cart|Start a return|Reorder all/i;

interface Amount {
  /** The text before it on its line, or on the line before */
  label: string;
  value: number;
}

function amounts(text: string): Amount[] {
  const out: Amount[] = [];
  let from = 0;
  for (const m of text.matchAll(MONEY)) {
    const label = text.slice(from, m.index).split("\n").map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
    out.push({ label: label.replace(/\s*:$/, ""), value: (m[1] ? -1 : 1) * cents(m[2]) });
    from = m.index + m[0].length;
  }
  return out;
}

/** The sentence about a temporary hold repeats the card's amount and isn't a payment. */
const isHold = (label: string) => /temporary hold|hold for$/i.test(label);

interface Money {
  subtotal: number;
  total: number;
  tip: number;
  promotion: number;
  tax: number;
  shipping: number | null;
  /** Every line between the subtotal and the total but the tip */
  lines: number;
}

/** The lines from `Subtotal` to `Total`, and where the total ended. The same line twice counts once. */
function readTotals(list: Amount[]): { money: Money; used: number } | null {
  const money: Money = { subtotal: 0, total: 0, tip: 0, promotion: 0, tax: 0, shipping: null, lines: 0 };
  const seen = new Set<string>();
  if (!/subtotal$/i.test(list[0]?.label ?? "")) return null;
  money.subtotal = list[0].value;
  for (let i = 1; i < list.length; i++) {
    const { label, value } = list[i];
    if (/^total$/i.test(label)) {
      money.total = value;
      return { money, used: i + 1 };
    }
    if (!label) return null;
    const key = `${label.toLowerCase()}|${value}`;
    if (seen.has(key) || /subtotal$/i.test(label)) continue;
    seen.add(key);
    if (/^driver tip$/i.test(label)) money.tip += value;
    else {
      money.lines += value;
      if (/^promotion/i.test(label)) money.promotion += value;
      else if (/\btax\b/i.test(label)) money.tax += value;
      else if (/delivery|shipping|\bfee\b/i.test(label)) money.shipping = (money.shipping ?? 0) + value;
    }
  }
  return null;
}

interface Read {
  date: string;
  order: string;
  tc: string;
  items: Omit<SamsItem, "shared">[];
  money: Money;
  paid: Amount[];
}

/** Accepted only when it adds up to the cent. */
function accept({ date, order, tc, items, money, paid }: Read): SamsCopy | SamsProblem {
  const { subtotal, total, tip, promotion, tax, shipping, lines } = money;
  const bought = items.reduce((s, i) => s + i.price, 0);
  const sum = paid.reduce((s, p) => s + p.value, 0);
  const due = subtotal + lines + tip;
  if (!items.length || bought !== subtotal + promotion || (total !== due && total !== due - tip) || sum !== due || due <= 0 || tip < 0 || tax < 0 || (shipping ?? 0) < 0 || paid.some((p) => p.value <= 0)) return fail("sums");
  const cards = paid.filter((p) => /ending in\s*\d{4}|\*\s?\d{4}$/i.test(p.label));
  return {
    date,
    order,
    tc,
    total: sum,
    cardTotal: cards.reduce((s, p) => s + p.value, 0),
    giftCard: paid.filter((p) => /sam.?s cash/i.test(p.label)).reduce((s, p) => s + p.value, 0),
    tax,
    shipping,
    items: [...items.map((i) => ({ ...i, shared: true })), ...(tip ? [{ name: "Driver tip", quantity: 1, price: tip, shared: false }] : [])],
    payments: cards.length > 1 ? cards.map((p) => -p.value) : [],
  };
}

/** A name wrapped over lines is one, and a hyphen it was broken after doesn't keep its space: both copies give the same. */
const itemName = (text: string) => text.replace(/\s+/g, " ").replace(/([\p{L}\d])- (?=\p{L})/gu, "$1-").trim();

/** The order's number and date, when the copy has exactly one of each. */
function heading(text: string): { date: string; order: string; tc: string } | null {
  const orders = new Set([...text.matchAll(DASHED)].map((m) => m[1].replace(/-/g, "")));
  const tcs = new Set([...text.matchAll(TC)].map((m) => m[1].replace(/ /g, "")));
  const dates = new Set([...text.matchAll(DATE)].map((m) => day(m[1], m[2], m[3])));
  if (orders.size + tcs.size !== 1 || dates.size !== 1) return null;
  const tc = [...tcs][0] ?? "";
  if (tc && tc.length < 19) return null;
  return { date: [...dates][0], order: [...orders][0] ?? "", tc };
}

// ---- the text of a receipt shared from the phone app ----

const QTY = /^(.*?)\s*\bQty\s*(\d{1,3})(?:\s+\$\s?(\d[\d,]*\.\d\d))?$/;
const LONE_AMOUNT = /^\$\s?(\d[\d,]*\.\d\d)$/;

function readReceipt(plain: string): SamsCopy | SamsProblem {
  const lines = plain.split(/\r?\n/).map((l) => l.replace(/[\s\u00a0]+/g, " ").trim()).filter(Boolean);
  const head = heading(lines.join("\n"));
  const from = lines.findIndex((l) => RECEIPT_ITEMS.test(l));
  const to = lines.findIndex((l) => /^Subtotal\b/i.test(l));
  // The shared receipt of a purchase in the club hasn't been seen, so only its page is read.
  if (!head || head.tc || from < 0 || to <= from) return fail("unreadable");

  const items: Read["items"] = [];
  let name: string[] = [];
  let quantity: number | null = null;
  let priced = false;
  const add = (qty: number, price: string) => {
    items.push({ name: itemName(name.join(" ")), quantity: qty, price: cents(price) });
    name = [];
    quantity = null;
    priced = true;
  };
  for (const line of lines.slice(from + 1, to)) {
    if (/from promo code/i.test(line)) continue;
    const q = QTY.exec(line);
    const lone = LONE_AMOUNT.exec(line);
    if (q && quantity === null) {
      if (q[1]) name.push(q[1]);
      if (!name.length) return fail("unreadable");
      if (q[3]) add(Number(q[2]), q[3]);
      else quantity = Number(q[2]);
    } else if (lone && quantity !== null) add(quantity, lone[1]);
    // Alone under an item: its price before a discount.
    else if (lone && priced) priced = false;
    else if (/\$\s?\d[\d,]*\.\d\d/.test(line) || quantity !== null) return fail("unreadable");
    else {
      name.push(line);
      priced = false;
    }
  }
  if (name.length || quantity !== null || items.some((i) => !i.name || i.quantity < 1)) return fail("unreadable");

  const rest = lines.slice(to);
  const end = rest.findIndex((l) => /^Credit cards/i.test(l));
  const list = amounts(rest.slice(0, end < 0 ? undefined : end).join("\n"));
  const totals = readTotals(list);
  if (!totals) return fail("unreadable");
  const after = list.slice(totals.used).filter((a) => !isHold(a.label));
  totals.money.tip += after.filter((a) => /^driver tip$/i.test(a.label)).reduce((s, a) => s + a.value, 0);
  return accept({ ...head, items, money: totals.money, paid: after.filter((a) => !/^driver tip$/i.test(a.label)) });
}

// ---- an order's page ----

/** A line that ends in the item's price, which closes it: an amount written without its point. */
const LINE_PRICE = /\$(\d[\d,]*)$/;
/** Sold by weight: stored as one, since quantities are whole. */
const WEIGHED = /\blb\s*\d+(?:\.\d+)?\s*lb\b/;
/** What stands around an item that is no part of its name. */
const NOT_NAME = /^(Add to Cart|Reorder|Start a return|Discount price|Was\b)|from promo code/i;

/**
 * The items where names aren't links, as for a purchase in the club: the name's line, then its unit price and `Qty` or
 * weight, then what was paid. Null when one of them can't be read.
 */
function textItems(section: string): Read["items"] | null {
  const items: Read["items"] = [];
  let name: string[] = [];
  let details: string[] = [];
  for (const line of section.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean)) {
    const price = LINE_PRICE.exec(line);
    if (price) {
      const about = [...details, line].join("\n");
      const qty = /\bQty\s*(\d{1,3})(?!\d)/.exec(about);
      const quantity = qty ? Number(qty[1]) : WEIGHED.test(about) ? 1 : 0;
      if (!quantity || !name.length) return null;
      items.push({ name: itemName(name.join(" ")), quantity, price: Number(price[1].replace(/,/g, "")) });
      name = [];
      details = [];
    } else if (NOT_NAME.test(line)) continue;
    else if (/[$¢]|\bQty\b/.test(line) || WEIGHED.test(line)) {
      // Before a name, it is the price a discounted item had.
      if (name.length) details.push(line);
    }
    // The name is the one line right before the unit price or quantity: anything further up (a heading, a badge, a
    // status, an address) isn't part of it.
    else if (!details.length) name = [line];
  }
  return details.length ? null : items;
}

/** Item names are links: to the product, or for a purchase in the club to the order's page. Not on every page. */
const ITEM_LINK = /\/ip\/|\/orders\/\d/;

function readPage(flat: Flat): SamsCopy | SamsProblem {
  const { text } = flat;
  const head = heading(text);
  if (!head) return fail("unreadable");
  const number = [DASHED, TC].map((re) => new RegExp(re.source).exec(text)?.index).find((i) => i !== undefined)!;
  const count = /\b\d+ items?\b/i.exec(text.slice(number));
  if (!count) return fail("unreadable");
  const from = number + count.index + count[0].length;
  if (!/\bSubtotal\b/.test(text.slice(from))) return fail("noTotal");
  const after = /Start a return|Reorder all|Store location|Delivery address|Payment method|\bSubtotal\b/i.exec(text.slice(from));
  if (!after) return fail("unreadable");
  const to = from + after.index;

  const links = flat.links.filter((l) => l.start >= from && l.end <= to && l.text && ITEM_LINK.test(l.href));
  const unlinked = links.length ? [] : textItems(text.slice(from, to));
  if (!unlinked) return fail("unreadable");
  if (!links.length && !unlinked.length) return fail("closed");
  const items: Read["items"] = unlinked;
  for (const [n, link] of links.entries()) {
    const part = text.slice(link.end, links[n + 1]?.start ?? to);
    const qty = /\bQty\s*(\d{1,3})(?!\d)/.exec(part);
    const weighed = WEIGHED.test(part);
    const prices = new Set([...part.replace(/Was\s*\$\s?[\d,.]+/g, " ").matchAll(POINTLESS)].map((m) => Number(m[1].replace(/,/g, ""))));
    const quantity = qty ? Number(qty[1]) : weighed ? 1 : 0;
    if (!quantity || prices.size !== 1) return fail("unreadable");
    items.push({ name: itemName(link.text), quantity, price: [...prices][0] });
  }

  const rest = text.slice(to);
  const pay = /Payment method/i.exec(rest);
  const sub = /\bSubtotal\b/.exec(rest);
  if (!pay || !sub || sub.index < pay.index) return fail("unreadable");
  const paid = amounts(rest.slice(pay.index + pay[0].length, sub.index)).filter((a) => !isHold(a.label));
  const totals = readTotals(amounts(rest.slice(sub.index)));
  if (!totals) return fail("unreadable");
  return accept({ ...head, items, money: totals.money, paid });
}

// ---- what was pasted ----

/** What was on the clipboard, if it is one of Sam's Club's; null when it isn't. */
export function readSamsPage(html: string, plain: string): SamsCopy | SamsProblem | null {
  const flat = html ? flatten(html) : null;
  const all = `${flat?.text ?? ""}\n${plain}`;
  const numbered = new RegExp(DASHED.source).test(all) || new RegExp(TC.source).test(all);
  const linked = !!flat?.links.some((l) => /^https?:\/\/([\w-]+\.)*samsclub\.com\//i.test(l.href));
  const named = linked || /from club|Sam['’]s Cash|Scan & Go/i.test(all);
  // The "Print receipt" view draws the receipt as a picture, so a copy of it holds only the site's menus. An order's page
  // has the same button, so anything of an order in the copy means it isn't that view.
  const menusOnly = linked && /Print Receipt/i.test(all) && !/\bQty\s*\d|\bSubtotal\b/i.test(all);
  if (!numbered) return menusOnly ? fail("drawn") : named && /Purchase history/i.test(all) ? fail("history") : null;
  const receipt = RECEIPT_ITEMS.test(plain);
  if (!receipt && !PAGE_MARKS.test(all)) return named ? fail("unreadable") : null;
  // Walmart is the same company and may print the same layout, so a copy that doesn't name the club isn't guessed at.
  if (!named) return /Subtotal/i.test(all) ? fail("unnamed") : null;
  if (receipt) return readReceipt(plain);
  if (!flat) return fail("plain");
  const page = readPage(flat);
  if (!("problem" in page)) return page;
  // The plain text has its own lines, which serve when the HTML's don't come apart the same way.
  const fromText = readPage({ text: plain.replace(/\r/g, "").replace(/\u00a0/g, " "), links: [], headings: [] });
  return "problem" in fromText ? page : fromText;
}

export const PASTED_SAMS_NAME = "Pasted from Sam's Club.csv";

const decimal = (value: number | null) => (value === null ? "" : (value / 100).toFixed(2));

export function samsCsv(c: SamsCopy): string {
  return pasteRows("sams_club", [
    {
      gmoneypaste: "order", order: c.order, tc: c.tc, date: c.date, subtotal: decimal(c.items.reduce((s, i) => s + i.price, 0)), cardtotal: decimal(c.cardTotal),
      total: decimal(c.total), giftcard: decimal(c.giftCard), tax: decimal(c.tax), shipping: decimal(c.shipping),
    },
    ...c.items.map((i) => ({ gmoneypaste: "item", name: i.name, quantity: String(i.quantity), price: decimal(i.price), taxed: i.shared ? "1" : "" })),
    ...c.payments.map((amount) => ({ gmoneypaste: "entry", amount: decimal(amount) })),
  ]);
}
