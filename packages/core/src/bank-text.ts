// Which source's text a row keeps when more than one reports it (docs/specs/2026-12-31-matched-row-text, design/matching.md).
import { q, type Db } from "./db.ts";
import { notUndone } from "./history-records.ts";
import { descriptionKey, namesNobody, readsLikeTransfer } from "./payee.ts";
import { namesBank } from "./payee-split.ts";

/** A longer text may hold this many words more than a shorter one and still be it: "City ST" and a store number. */
export const TEXT_EXTRA_WORDS = 3;

/** One export of one source: a CSV's columns are part of which one it is, a feed or OFX file has only the source. */
export function exportOf(source: string, raw: unknown): string {
  const r = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  const layout = r && typeof r === "object" ? (r as { layout?: unknown }).layout : undefined;
  return typeof layout === "string" && layout ? `${source}#${layout}` : source;
}

export interface TextChange {
  /** the transaction the text is for */
  transactionId: string;
  /** the row's text now */
  held: string | null;
  /** the incoming text */
  said: string;
  /** the export the incoming text is from */
  from: string;
  /** what `from` said before, when its record has already taken the new text */
  earlier?: string;
  amount: number;
  accountType: string | null;
}

const words = (s: string) => s.toUpperCase().split(/\s+/).filter(Boolean);

/** `held` is `said` cut off in the middle of a word. */
function cutOff(held: string[], said: string[]): boolean {
  const last = held.length - 1;
  if (last < 0 || said.length - held.length > TEXT_EXTRA_WORDS) return false;
  return held.slice(0, last).every((w, i) => w === said[i]) && !!said[last]?.startsWith(held[last]) && said[last] !== held[last];
}

/** `held` is `said` with a tail of other things after it. */
function padded(held: string[], said: string[]): boolean {
  return said.length > 0 && held.length - said.length > TEXT_EXTRA_WORDS && said.every((w, i) => w === held[i]);
}

/** Whether the incoming text replaces the row's. The first good text stands. */
export function takesText(db: Db, t: TextChange): boolean {
  const { held, said } = t;
  if (!held) return true;
  const records = q.all(
    db,
    `SELECT source, description, raw FROM imported_records WHERE transaction_id = ? AND source NOT LIKE 'history:%' AND ${notUndone("imported_records")}`,
    t.transactionId,
  );
  const saidHeld = records.filter((r) => r.description === held);
  // Its own words: pending to posted, a source restating its row, a corrected column.
  if (t.earlier === held || saidHeld.some((r) => exportOf(r.source, r.raw) === t.from)) return true;
  // Nobody's words: typed by hand, or another app's.
  if (t.earlier !== held && !saidHeld.length) return true;
  const transfer = (text: string) => readsLikeTransfer(text, t.amount, t.accountType);
  // Card payment wording says something too, though only on a card.
  const nobody = (text: string) => !transfer(text) && (namesNobody(text) || namesBank(db, descriptionKey(text)));
  if (nobody(said) || (transfer(held) && !transfer(said))) return false;
  if (nobody(held)) return true;
  return cutOff(words(held), words(said)) || padded(words(held), words(said));
}
