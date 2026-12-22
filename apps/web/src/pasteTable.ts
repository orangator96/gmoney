// A table copied from a web page (a brokerage's activity list, a bank site with no export) becomes a CSV file
// for the regular importer, which then asks for the account and columns the first time and remembers them.

/** The file name a pasted table is imported under. */
export const PASTED_TABLE_NAME = "Pasted table.csv";

/** Quote cells the way the CSV importer reads them. */
export function rowsToCsv(rows: string[][]): string {
  const cell = (c: string) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
  return rows.map((r) => r.map(cell).join(",")).join("\n") + "\n";
}

const clean = (s: string) => s.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();

/** The rows of the biggest table in copied HTML, one string per cell. Null when there is no table. */
export function rowsFromHtml(html: string, parse: (html: string) => Document = (h) => new DOMParser().parseFromString(h, "text/html")): string[][] | null {
  if (!/<t[dhr][\s>]/i.test(html)) return null;
  const doc = parse(html);
  let best: string[][] = [];
  for (const table of Array.from(doc.querySelectorAll("table"))) {
    // Only this table's own rows, not those of a table nested in one of its cells.
    const rows = Array.from(table.querySelectorAll("tr"))
      .filter((tr) => tr.closest("table") === table)
      .map((tr) => Array.from(tr.children).filter((c) => /^(TD|TH)$/.test(c.tagName)).map((c) => clean(c.textContent ?? "")))
      .filter((r) => r.some(Boolean));
    if (rows.length > best.length) best = rows;
  }
  // A copy of part of a table often arrives as bare rows with no <table> around them.
  if (!best.length) {
    best = Array.from(doc.querySelectorAll("tr"))
      .map((tr) => Array.from(tr.children).filter((c) => /^(TD|TH)$/.test(c.tagName)).map((c) => clean(c.textContent ?? "")))
      .filter((r) => r.some(Boolean));
  }
  return best.length >= 2 ? best : null;
}

/**
 * Tab-separated text (what browsers and spreadsheets put on the clipboard for a table). Lines without tabs
 * around the table (a page title, a footer) are left out, except that a site which lays out its column
 * headings one per line just above the rows gets them back as the header.
 */
export function rowsFromText(text: string): string[][] | null {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim());
  const tabbed = lines.map((l, i) => ({ l, i })).filter((x) => x.l.includes("\t"));
  if (tabbed.length < 2) return null;
  // The rows sit together; a few stray tabs in ordinary text don't make a table.
  const span = tabbed[tabbed.length - 1].i - tabbed[0].i + 1;
  if (span - tabbed.length > tabbed.length * 0.2) return null;
  const rows = tabbed.map((x) => x.l.split("\t").map(clean));
  const width = Math.max(...rows.map((r) => r.length));
  const first = tabbed[0].i;
  const above = lines.slice(Math.max(0, first - width), first);
  const headingsAbove = above.length === width && above.every((l) => !l.includes("\t") && clean(l).length <= 40);
  return headingsAbove ? [above.map(clean), ...rows] : rows;
}

const isDateOrAmount = (c: string) => /^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}$/.test(c) || /^[-+(]?\$?-?[\d,]+\.\d{2}\)?$/.test(c) || /^[A-Za-z]{3,9}\.? \d{1,2},? \d{4}$/.test(c);

/**
 * A list laid out as cards, where every value sits under (or right after) its column's label: a phone-style
 * layout that some card sites copy as text. The column headings appear once on a tabbed line, then each record
 * repeats them as labels:
 *
 *     Type	Date	Description	Status	Amount
 *     Type
 *     Purchase
 *     DateMar 19, 2026	Description
 *     EXAMPLE STORE 0042 SPRINGFIELD
 *     ITEM ONE, ITEM TWO
 *     Status
 *     Completed
 *     Amount
 *     $19.88
 *
 * A label can be glued to its value ("DateMar 19, 2026"). A value's first line is the value; further lines
 * go in a Memo column (item lists, store notes). A record ends once
 * the last column has its value, so section titles ("Pending", "Completed") and the page's footer are left out.
 */
export function rowsFromLabelledText(text: string): string[][] | null {
  const lines = text.split(/\r?\n/);
  // The headings: the first tabbed line of short labels that aren't values.
  let headings: string[] | null = null;
  let start = 0;
  for (let i = 0; i < lines.length && !headings; i++) {
    if (!lines[i].includes("\t")) continue;
    const cells = lines[i].split("\t").map(clean).filter(Boolean);
    if (cells.length >= 3 && cells.every((c) => c.length <= 30 && /[A-Za-z]/.test(c) && !isDateOrAmount(c)) && new Set(cells.map((c) => c.toLowerCase())).size === cells.length) {
      headings = cells;
      start = i + 1;
    }
  }
  if (!headings) return null;
  const lower = headings.map((h) => h.toLowerCase());
  const byLength = lower.map((h, i) => ({ h, i })).sort((a, b) => b.h.length - a.h.length);
  /** A token as a label (with any value glued to it), or null when it's a value. */
  const labelOf = (token: string): { col: number; rest: string } | null => {
    const t = token.toLowerCase();
    for (const { h, i } of byLength) {
      if (t === h) return { col: i, rest: "" };
      // Glued: the label exactly as in the headings, then a value that starts with a capital, a digit or a sign
      // ("DateMar 19, 2026", "Amount-$4.10"). Only for mixed-case headings, so "DATEMART" stays a value.
      const heading = headings![i];
      if (/[a-z]/.test(heading) && token.startsWith(heading) && /^[A-Z0-9$(+-]/.test(token.slice(heading.length))) return { col: i, rest: token.slice(heading.length).trim() };
    }
    return null;
  };

  const last = headings.length - 1;
  const records: { values: string[][] }[] = [];
  let rec: { values: string[][] } | null = null;
  let col = -1;
  let closed = true;
  for (const line of lines.slice(start)) {
    const tokens = line.split("\t").map(clean).filter(Boolean);
    // The headings line again (one per section) ends whatever came before.
    if (tokens.length === headings.length && tokens.every((t, i) => t.toLowerCase() === lower[i])) {
      closed = true;
      col = -1;
      continue;
    }
    for (const token of tokens) {
      const label = labelOf(token);
      if (label) {
        // A label already filled in this record, or any label after the record closed, starts the next one.
        if (!rec || closed || rec.values[label.col].length) {
          rec = { values: headings.map(() => []) };
          records.push(rec);
          closed = false;
        }
        col = label.col;
        if (label.rest) rec.values[col].push(label.rest);
      } else if (rec && !closed && col >= 0) {
        rec.values[col].push(token);
      }
      if (rec && col === last && rec.values[last].length) closed = true;
    }
  }
  const full = records.filter((r) => r.values.filter((v) => v.length).length >= headings!.length - 1);
  if (full.length < 2 || full.length < records.length * 0.8) return null;
  const memos = full.map((r) => r.values.flatMap((v) => v.slice(1)).join(" · "));
  const withMemo = memos.some(Boolean) && !lower.includes("memo");
  return [
    withMemo ? [...headings, "Memo"] : headings,
    ...full.map((r, k) => {
      const cells = r.values.map((v) => v[0] ?? "");
      return withMemo ? [...cells, memos[k]] : cells;
    }),
  ];
}

const looksLikeData = (row: string[]) => row.some((c) => /^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}$/.test(c) || /^[-+(]?\$?-?[\d,]+\.\d{2}\)?$/.test(c));

/**
 * Which rows to import, given what the HTML and the text versions of the clipboard held. The HTML keeps a
 * wrapped cell whole, so it wins, except that a site whose headings sit outside its table copies a table with
 * no header row: then the headings the text found above the rows go in front.
 */
export function chooseRows(htmlRows: string[][] | null, textRows: string[][] | null): string[][] | null {
  if (!htmlRows) return textRows;
  if (textRows && looksLikeData(htmlRows[0]) && !looksLikeData(textRows[0])) {
    const width = Math.max(...htmlRows.map((r) => r.length));
    if (textRows[0].length === width) return [textRows[0], ...htmlRows];
  }
  return htmlRows;
}

/**
 * A CSV for the importer from what was pasted, or null when it isn't a table.
 */
export function csvFromClipboard(html: string, text: string, parse?: (html: string) => Document): string | null {
  // Cards with their labels repeated are only recognizable in the text; their HTML is not a usable table.
  const rows = rowsFromLabelledText(text) ?? chooseRows(html ? rowsFromHtml(html, parse) : null, rowsFromText(text));
  if (!rows) return null;
  const width = Math.max(...rows.map((r) => r.length));
  if (width < 2) return null;
  return rowsToCsv(rows);
}
