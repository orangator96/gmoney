/** How an import batch reads in the Imports table: where it came from and what it counted. */
export interface Batch {
  id: string;
  source: string;
  started_at: string;
  undone: number;
  /** A sync or a bank file counts rows; an order import counts orders; either can be missing. */
  summary: {
    created?: number;
    autoMatched?: number;
    updatedByBank?: number;
    transferSuggestions?: number;
    pendingRemoved?: number;
    orders?: { added?: number; updated?: number; unchanged?: number };
  } | null;
}

export const COUNTS = [
  { key: "new", title: "New", word: "new", of: "created" },
  { key: "matched", title: "Matched", word: "matched", of: "autoMatched" },
  { key: "updated", title: "Updated", word: "updated", of: "updatedByBank" },
  { key: "transfers", title: "Transfers", word: "transfer", of: "transferSuggestions" },
  { key: "dropped", title: "Dropped", word: "dropped", of: "pendingRemoved" },
] as const;

/** An order import has none of the row counts, so its cells are blank. */
export const countOf = (b: Batch, c: (typeof COUNTS)[number]): number | undefined => b.summary?.[c.of];

/** Never an id: the source's kind, and for an order file how many orders were in it. */
export function fromText(b: Batch): string {
  const [kind, name = ""] = b.source.split(":");
  if (kind === "file") return "File";
  if (kind === "simplefin") return "SimpleFIN";
  // History brought over from another budgeting app.
  if (kind === "history") return name === "ynab" ? "YNAB" : "History";
  if (kind !== "retail") return "Other";
  const store = `${name.charAt(0).toUpperCase()}${name.slice(1)} orders`;
  const o = b.summary?.orders;
  if (!o) return store;
  const n = (o.added ?? 0) + (o.updated ?? 0) + (o.unchanged ?? 0);
  return `${store} · ${n} ${n === 1 ? "order" : "orders"}`;
}

/** The phone's second line: "SimpleFIN · 12 new · 3 matched", leaving out zeros. */
export function phoneLine(b: Batch): string {
  const counts = COUNTS.flatMap((c) => {
    const n = countOf(b, c);
    return n ? [`${n} ${c.word}${c.word === "transfer" && n !== 1 ? "s" : ""}`] : [];
  });
  return [fromText(b), ...counts, b.undone ? "Undone" : null].filter(Boolean).join(" · ");
}
