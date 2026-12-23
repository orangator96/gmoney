// What the stores' readers need: a copied page as one run of text, its dates, and the rows the server takes.

// ---- the copied HTML as one run of text, with where each link is in it ----

export interface Link {
  start: number;
  end: number;
  href: string;
  text: string;
}
export interface Flat {
  text: string;
  links: Link[];
  /** Where the page's headings start */
  headings: number[];
}

const BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|DD|DIV|DL|DT|FIELDSET|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|SECTION|TABLE|TBODY|TD|TH|THEAD|TR|UL)$/;

export function flatten(html: string): Flat {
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

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** YYYY-MM-DD from a month's name, a day and a year. */
export const day = (month: string, d: string, year: string) => `${year}-${String(MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1).padStart(2, "0")}-${d.padStart(2, "0")}`;

const COLUMNS = ["gmoneypaste", "store", "page", "order", "date", "whse", "trm", "trn", "tc", "subtotal", "cardtotal", "total", "giftcard", "tax", "shipping", "cancelled", "product", "name", "quantity", "price", "taxed", "shipment", "amount", "paidwith", "reason"];

/** One store's copy as the CSV the server takes (packages/fileimport, `PASTE_COLUMNS`). */
export function pasteRows(store: "costco" | "sams_club", rows: Record<string, string>[]): string {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const all = rows.map((r): Record<string, string> => ({ ...r, store, page: "1" }));
  return [COLUMNS, ...all.map((r) => COLUMNS.map((k) => r[k] ?? ""))].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}
