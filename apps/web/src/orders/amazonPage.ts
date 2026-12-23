// Reads a page of Amazon's that the user copied and pasted (docs/specs/2026-12-23-paste-store-orders). Everything is
// read by labels and the shapes of links, never class names, and only the fields matching needs: names of people,
// addresses and card digits are never read. The copied page never leaves the browser; `pasteCsv` writes what was read
// as the rows the server takes (packages/fileimport, `PASTE_COLUMNS`: keep the two in step).

import { csvFromClipboard } from "../pasteTable.ts";

export interface PasteItem {
  product: string;
  name: string;
  quantity: number;
  /** The line's price (times quantity), in cents; null when the page doesn't say */
  price: number | null;
  shipment: string;
}

export interface PasteOrder {
  order: string;
  date: string;
  cardTotal: number | null;
  total: number | null;
  giftCard: number | null;
  tax: number | null;
  shipping: number | null;
  cancelled: boolean;
  items: PasteItem[];
}

export interface PasteEntry {
  order: string;
  date: string;
  /** Signed like a transaction */
  amount: number;
  paidWith: "card" | "giftcard";
}

export interface PasteSkipped {
  order: string;
  reason: string;
}

export interface AmazonPage {
  kind: "orders" | "order" | "transactions";
  orders: PasteOrder[];
  entries: PasteEntry[];
  skipped: PasteSkipped[];
  /** One order's own page whose prices don't add up to its total, so they were left out */
  pricesOff: boolean;
}

/** What the paste was: a page, nothing to do with Amazon (null), or a page that can't be used, with why. */
export type PasteResult = AmazonPage | { problem: "plain" | "unreadable" } | null;

const ORDER = /\b(\d{3}-\d{7}-\d{7}|D\d\d-\d{7}-\d{7})\b/;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATE = "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.? +(\\d{1,2}), +(\\d{4})";
const MONEY = "[-+−]? ?\\$ ?[\\d,]+\\.\\d\\d";

const day = (month: string, d: string, year: string) => `${year}-${String(MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1).padStart(2, "0")}-${d.padStart(2, "0")}`;
const cents = (text: string) => {
  const value = Math.round(Number(text.replace(/[^\d.]/g, "")) * 100);
  return /[-−]/.test(text) ? -value : value;
};

// ---- the copied HTML as one run of text, with where each link is in it ----

interface Link {
  start: number;
  end: number;
  href: string;
  text: string;
}
interface Flat {
  text: string;
  links: Link[];
  /** Where the page's headings start */
  headings: number[];
}

const BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|DD|DIV|DL|DT|FIELDSET|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|SECTION|TABLE|TBODY|TD|TH|THEAD|TR|UL)$/;

function flatten(html: string): Flat {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const links: Link[] = [];
  const headings: number[] = [];
  let text = "";
  const line = () => {
    if (text && !text.endsWith("\n")) text = `${text.trimEnd()}\n`;
  };
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const piece = (node.textContent ?? "").replace(/\s+/g, " ");
      if (piece.trim()) text += text && !/\s$/.test(text) && /^\s/.test(piece) ? piece : piece.trimStart();
      else if (piece && text && !/\s$/.test(text)) text += " ";
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) return;
    const block = BLOCK.test(el.tagName);
    if (block) line();
    const start = text.length;
    if (/^H[1-6]$/.test(el.tagName)) headings.push(start);
    el.childNodes.forEach(walk);
    const href = el.tagName === "A" ? el.getAttribute("href") : null;
    if (href) links.push({ start, end: text.length, href, text: text.slice(start).replace(/\s+/g, " ").trim() });
    if (block) line();
    else if (el.tagName === "A" || el.tagName === "SPAN") {
      if (text && !/\s$/.test(text)) text += " ";
    }
  };
  if (doc.body) walk(doc.body);
  return { text: text.replace(/\u00a0/g, " "), links, headings };
}

const product = (href: string) => /\/(?:dp|gp\/product)\/([A-Z0-9]{10})\b/i.exec(href)?.[1].toUpperCase() ?? null;
/** Links to a product that are about it rather than the item bought. */
const NOT_ITEM = /^(buy it again|view your item|view item|(write|edit|see|view|read)\b.*\breviews?|ask .*|get product support|get help with order|share gift receipt|return .*|track package)$/i;

const firstDate = (text: string, after: RegExp) => {
  const m = new RegExp(`${after.source}[^A-Za-z0-9]{0,40}?${DATE}`, "i").exec(text);
  return m ? day(m[m.length - 3], m[m.length - 2], m[m.length - 1]) : null;
};

/** Headings under which a page goes on to things that weren't bought. */
const SUGGESTIONS = /^(customers (who )?(also )?(bought|viewed)|recommended|related to|frequently bought|inspired by|buy it again|you might also like)/gim;

const within = (link: Link, at: number) => at >= link.start && at < link.end;
/** Whether the line at `at` is a real heading of the page. */
const isHeading = (headings: number[], at: number) => headings.some((h) => Math.abs(h - at) <= 1);

/** Where the suggestions begin, at or after `from`. "Buy it again" is also a button on each item, so only as a heading. */
function suggestionsAt({ text, links, headings }: Flat, from: number): number {
  for (const m of text.matchAll(SUGGESTIONS)) {
    if (m.index < from) continue;
    // A link's words are a button or a product's name, unless they are a heading that links somewhere else.
    const heading = isHeading(headings, m.index);
    if (links.some((l) => within(l, m.index) && (!heading || product(l.href)))) continue;
    if (/^buy it again/i.test(m[0]) && !heading) continue;
    return m.index;
  }
  return text.length;
}

// ---- the Orders page ----

/** A delivery's heading, known by its words. */
const STATUS = /^(delivered|arriving|now arriving|out for delivery|shipped|not yet shipped|preparing|on the way|cancelled|canceled|returned|return (complete|received|started|requested)|replacement (ordered|shipped|delivered|arriving)|your package|package was|undeliverable|running late)\b.*$/gim;
/** "Refund issued" or "Return window closed" is also a line inside a delivery: only as a heading does it start one. */
const AFTERWARDS = /^(refund|return|replacement)\b.*$/gim;

function ordersPage(page: Flat): PasteResult {
  const { text, links, headings } = page;
  const starts = [...text.matchAll(/order placed/gi)].map((m) => m.index);
  const orders: PasteOrder[] = [];
  const skipped: PasteSkipped[] = [];
  starts.forEach((start, n) => {
    const end = Math.min(starts[n + 1] ?? text.length, suggestionsAt(page, start));
    const block = text.slice(start, end);
    const mine = links.filter((l) => l.start >= start && l.start < end);
    const order =
      /Order ?#\s*((?:\d{3}|D\d\d)-\d{7}-\d{7})/i.exec(block)?.[1] ?? mine.map((l) => /[?&]orderID=([\w-]+)/i.exec(l.href)?.[1]).find((x) => x && ORDER.test(x)) ?? null;
    // Whole Foods orders are cut off with no names, so there is nothing to show for them.
    if (mine.some((l) => l.href.includes("/fopo/"))) return void skipped.push({ order: order ?? `wholefoods-${n}`, reason: "wholefoods" });
    if (!order) return void skipped.push({ order: "", reason: "Couldn't read an order's number" });
    const date = firstDate(block, /order placed/);
    const totalText = new RegExp(`\\bTotal\\b\\s*(${MONEY})`, "i").exec(block)?.[1];
    if (!date) return void skipped.push({ order, reason: "Couldn't read the order's date" });

    // The deliveries: each starts at its heading, and what is above the first belongs to none.
    // Without a heading element, "Refund issued" still starts a delivery when the one above has ended with its tracking
    // link and more products follow. After a cancelled one there is no telling, so its items stay left out.
    const tracked = (h: number) => {
      const above = [...block.matchAll(STATUS)].filter((s) => s.index < h).at(-1);
      const from = start + (above?.index ?? 0);
      return mine.some((l) => /[?&]shipmentId=/i.test(l.href) && l.start >= from && l.start < start + h) && mine.some((l) => product(l.href) && l.start > start + h);
    };
    const heads = [...block.matchAll(STATUS), ...[...block.matchAll(AFTERWARDS)].filter((h) => isHeading(headings, start + h.index) || tracked(h.index))]
      .filter((h, i, all) => all.findIndex((x) => x.index === h.index) === i && !links.some((l) => product(l.href) && within(l, start + h.index)))
      .sort((a, b) => a.index - b.index);
    const first = start + (heads[0]?.index ?? block.length);
    const parts = heads.map((h, i) => ({ from: start + h.index, to: start + (heads[i + 1]?.index ?? block.length), cancelled: /^cancell?ed/i.test(h[0]) }));
    // Items above the first heading this knows belong to a delivery of their own.
    if (!heads.length || mine.some((l) => product(l.href) && l.start < first)) parts.unshift({ from: start, to: first, cancelled: false });
    const cancelled = totalText === undefined && parts.every((p) => p.cancelled);
    if (totalText === undefined && !cancelled) return void skipped.push({ order, reason: "Couldn't read the order's total" });
    const items: PasteItem[] = [];
    for (const part of parts) {
      if (part.cancelled && !cancelled) continue;
      const within = mine.filter((l) => l.start >= part.from && l.start < part.to);
      const shipment = within.map((l) => /[?&]shipmentId=([\w-]+)/i.exec(l.href)?.[1]).find(Boolean) ?? "";
      // One product is linked from its picture and its name: the longest text is the name.
      const names = new Map<string, string>();
      for (const l of within) {
        const id = product(l.href);
        if (id && !NOT_ITEM.test(l.text) && l.text.length > (names.get(id)?.length ?? 0)) names.set(id, l.text);
      }
      for (const [id, name] of names) items.push({ product: id, name, quantity: 1, price: null, shipment });
    }
    if (!items.length && !cancelled) return void skipped.push({ order, reason: "Couldn't read the order's items" });
    const total = totalText === undefined ? null : cents(totalText);
    orders.push({ order, date, cardTotal: cancelled ? null : total, total: null, giftCard: null, tax: null, shipping: null, cancelled, items });
  });
  return { kind: "orders", orders, entries: [], skipped, pricesOff: false };
}

// ---- one order's own page: "Order Details" or the invoice ----

function orderPage(page: Flat): PasteResult {
  const { text: full, links } = page;
  const cut = suggestionsAt(page, 0);
  const text = full.slice(0, cut);
  const order = /Order ?#\s*:?\s*((?:\d{3}|D\d\d)-\d{7}-\d{7})/i.exec(text)?.[1] ?? ORDER.exec(text)?.[1];
  const date = firstDate(text, /order(?:ed)? (?:placed|on)/);
  const from = text.search(/Item(?:\(s\))? Subtotal/i);
  const grand = new RegExp(`Grand Total:?\\s*(${MONEY})`, "i").exec(text);
  if (!order || !date || from < 0 || !grand || grand.index < from) return { problem: "unreadable" };

  const lines = [...text.slice(from, grand.index).matchAll(new RegExp(`([^$]*?)\\s*(${MONEY})`, "g"))].map((m) => ({ label: m[1].replace(/\s+/g, " ").replace(/^\W+|[\s:]+$/g, "").toLowerCase(), amount: cents(m[2]) }));
  const subtotal = lines[0]?.amount;
  const signed = lines.slice(1).filter((l) => !l.label.includes("total before tax"));
  const paid = cents(grand[1]);
  const summed = subtotal !== undefined && subtotal + signed.reduce((s, l) => s + l.amount, 0) === paid;
  const named = (re: RegExp) => signed.filter((l) => re.test(l.label)).reduce((s, l) => s + l.amount, 0);
  const gift = Math.abs(named(/gift card/));

  // Each item is its link and then its price; a product's picture and name link it twice.
  const found: { product: string; name: string; at: number; price: number | null }[] = [];
  const products = links.filter((l) => l.start < cut && product(l.href) && !NOT_ITEM.test(l.text));
  products.forEach((l, i) => {
    const id = product(l.href)!;
    const last = found[found.length - 1];
    if (last && last.product === id && last.price === null) {
      if (l.text.length > last.name.length) last.name = l.text;
    } else found.push({ product: id, name: l.text, at: l.end, price: null });
    const cur = found[found.length - 1];
    let next = products.slice(i + 1).find((x) => x.start >= l.end)?.start ?? text.length;
    if (from >= l.end && from < next) next = from;
    const price = new RegExp(MONEY).exec(text.slice(l.end, next));
    if (price) cur.price = cents(price[0]);
  });
  const items = found.filter((f) => f.name);
  if (!items.length) return { problem: "unreadable" };

  const quantities = items.map(() => 1);
  let sum = items.reduce((s, i) => s + (i.price ?? Number.NaN), 0);
  // With one item, a subtotal that is a whole multiple of its price says how many were bought. Not when another price
  // stands among the items: that may be an item this couldn't see.
  const among = (products[0]?.start ?? 0) < from ? text.slice(0, from).replace(new RegExp(`^Order Total:?\\s*${MONEY}`, "gim"), "") : text.slice(grand.index + grand[0].length);
  const alone = (among.match(new RegExp(MONEY, "g"))?.length ?? 0) === 1;
  if (alone && items.length === 1 && subtotal !== undefined && items[0].price && sum !== subtotal && subtotal % items[0].price === 0) {
    quantities[0] = subtotal / items[0].price;
    sum = subtotal;
  }
  const adds = summed && sum === subtotal;
  const shipment = (at: number) => /[?&]shipmentId=([\w-]+)/i.exec(links.find((l) => l.start >= at && l.start < cut && /shipmentId=/i.test(l.href))?.href ?? "")?.[1] ?? "";
  const shipments = links.filter((l) => /shipmentId=/i.test(l.href)).length;
  return {
    kind: "order",
    pricesOff: !adds,
    orders: [
      {
        order,
        date,
        cardTotal: summed ? null : paid,
        total: summed ? paid + gift : null,
        giftCard: summed ? gift : null,
        tax: summed ? named(/\btax\b/) : null,
        shipping: summed ? named(/shipping|delivery/) : null,
        cancelled: false,
        items: items.map((i, n) => ({
          product: i.product,
          name: i.name,
          quantity: quantities[n],
          price: adds ? i.price! * quantities[n] : null,
          shipment: shipments ? shipment(i.at) : "",
        })),
      },
    ],
    entries: [],
    skipped: [],
  };
}

// ---- the list of payments ----

/** One payment or refund is five lines: date and merchant, what paid, order number, amount, status. */
function transactionsPage(plain: string): PasteResult {
  const lines = plain.split(/\r?\n/).map((l) => l.replace(/\u00a0/g, " ").trim()).filter(Boolean);
  const dated = new RegExp(`^${DATE}`, "i");
  const starts = lines.flatMap((l, i) => (dated.test(l) ? [i] : []));
  const entries: PasteEntry[] = [];
  const skipped: PasteSkipped[] = [];
  let found = 0;
  starts.forEach((start, n) => {
    const rows = lines.slice(start, Math.min(starts[n + 1] ?? lines.length, start + 8));
    const at = rows.findIndex((l) => /^Order ?#/i.test(l));
    const amount = rows.find((l) => new RegExp(`^${MONEY}$`).test(l));
    if (at < 0 || !amount) return;
    found++;
    const refs = rows.filter((l) => /^Order ?#/i.test(l)).flatMap((l) => l.replace(/^Order ?#/i, "").split(",").map((x) => x.trim()));
    const order = refs[0];
    if (refs.length > 1) return void skipped.push({ order: "", reason: "A payment for several orders" });
    // A Whole Foods purchase has another kind of number.
    if (!new RegExp(`^${ORDER.source}$`).test(order)) return void skipped.push({ order, reason: "wholefoods" });
    const status = rows[rows.indexOf(amount) + 1] ?? "";
    if (!/^(charged|refunded)$/i.test(status)) return void skipped.push({ order, reason: "A payment that hasn't gone through yet" });
    const [, month, d, year] = dated.exec(rows[0])!;
    const value = Math.abs(cents(amount));
    // Only the line that says what paid: the merchant, and whatever follows the status, can name gift cards too.
    const giftCard = rows.slice(1, at).some((l) => /gift card/i.test(l));
    entries.push({ order, date: day(month, d, year), amount: /^refunded$/i.test(status) ? value : -value, paidWith: giftCard ? "giftcard" : "card" });
  });
  if (found) return { kind: "transactions", orders: [], entries, skipped, pricesOff: false };
  // An order number on a line of its own is Amazon's list, not a bank's table: its layout changed.
  return lines.some((l) => new RegExp(`^Order ?#\\s*${ORDER.source}$`, "i").test(l)) ? { problem: "unreadable" } : null;
}

/** What was on the clipboard, if it is one of Amazon's pages. */
export function readAmazonPage(html: string, plain: string): PasteResult {
  const flat = html ? flatten(html) : null;
  const all = `${flat?.text ?? ""}\n${plain}`;
  const own = /Item(?:\(s\))? Subtotal/i.test(all) && /Grand Total/i.test(all);
  const list = /order placed/i.test(all) && /Order ?#\s*(?:\d{3}|D\d\d)-\d{7}-\d{7}/i.test(all);
  const hasLinks = !!flat?.links.some((l) => product(l.href) || /[?&]orderID=|\/fopo\//i.test(l.href));
  if (own || list) {
    // Plain text has lost every link, so neither the products nor the shipments can be told.
    if (!flat || !hasLinks) return { problem: "plain" };
    const page = own ? orderPage(flat) : ordersPage(flat);
    const nothing = page && "kind" in page && !page.orders.length && !page.skipped.some((s) => s.reason === "wholefoods");
    return nothing ? { problem: "unreadable" } : page;
  }
  // The list of payments needs no links.
  if (!/Order ?#/i.test(all) || !/^(Charged|Refunded|Pending)$/im.test(all)) return null;
  const payments = transactionsPage(plain || flat!.text);
  // A bank's table can have order numbers and "Pending" on their own lines too: it is left to the table reader.
  const read = !!payments && "entries" in payments && payments.entries.length > 0;
  return payments && !read && csvFromClipboard(html, plain) ? null : payments;
}

export const PASTED_ORDERS_NAME = "Pasted from Amazon.csv";

const COLUMNS = ["gmoneypaste", "page", "order", "date", "cardtotal", "total", "giftcard", "tax", "shipping", "cancelled", "product", "name", "quantity", "price", "shipment", "amount", "paidwith", "reason"];
const decimal = (value: number | null) => (value === null ? "" : (value / 100).toFixed(2));

/**
 * Every page of one preview as one CSV. Pages can overlap, so an order's page that repeats is written once, and each
 * line of the list of payments as often as the page that shows it most often does.
 */
export function pasteCsv(pages: AmazonPage[]): string {
  const rows: Record<string, string>[] = [];
  const orders = new Set<string>();
  const entries = new Map<string, PasteEntry[]>();
  const skipped = new Set<string>();
  pages.forEach((page) => {
    for (const o of page.orders) {
      const key = JSON.stringify(o);
      if (orders.has(key)) continue;
      orders.add(key);
      const n = String(orders.size);
      rows.push({
        gmoneypaste: "order", page: n, order: o.order, date: o.date, cardtotal: decimal(o.cardTotal), total: decimal(o.total), giftcard: decimal(o.giftCard),
        tax: decimal(o.tax), shipping: decimal(o.shipping), cancelled: o.cancelled ? "1" : "",
      });
      for (const i of o.items) rows.push({ gmoneypaste: "item", page: n, order: o.order, product: i.product, name: i.name, quantity: String(i.quantity), price: decimal(i.price), shipment: i.shipment });
    }
    const mine = new Map<string, PasteEntry[]>();
    for (const e of page.entries) {
      const key = `${e.order}|${e.date}|${e.amount}|${e.paidWith}`;
      mine.set(key, [...(mine.get(key) ?? []), e]);
    }
    for (const [key, list] of mine) if (list.length > (entries.get(key)?.length ?? 0)) entries.set(key, list);
    for (const s of page.skipped) skipped.add(JSON.stringify(s));
  });
  for (const e of [...entries.values()].flat()) rows.push({ gmoneypaste: "entry", order: e.order, date: e.date, amount: decimal(e.amount), paidwith: e.paidWith });
  for (const s of skipped) {
    const { order, reason } = JSON.parse(s) as PasteSkipped;
    rows.push({ gmoneypaste: "skipped", order, reason });
  }
  const cell = (c: string) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
  return [COLUMNS, ...rows.map((r) => COLUMNS.map((c) => r[c] ?? ""))].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}
