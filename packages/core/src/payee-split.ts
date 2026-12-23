// Which payee a bank description means, when it covers more than one (docs/specs/2026-12-22-payee-learning).
import { q, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { descriptionKey } from "./payee.ts";
import { payeeChosenByUser } from "./undo.ts";

/** One past row as the chooser sees it. `old`: from before the split, so its name may never have been looked at. */
export interface Sample {
  payee: string;
  /** whole days since 1970 */
  day: number;
  cents: number;
  words: Set<string>;
  old?: boolean;
}

export interface PayeeChoice {
  id: string;
  name: string;
  /** alias: the one payee learned for the description; learned: chosen among the description's payees */
  by: "alias" | "learned";
}

const EVIDENCE_MAX = 300;
/** A payee wins on at least this share of the total score. */
const SURE = 0.8;
/** With this many confirmed rows of the usual payee, old rows aren't needed. */
const ENOUGH_CONFIRMED = 6;

const bell = (x: number, width: number) => Math.exp((-x * x) / (2 * width * width)) / (width * Math.sqrt(2 * Math.PI));
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const logAmount = (cents: number) => Math.log(Math.max(1, Math.abs(cents)));
const dayOf = (date: string) => Math.floor(Date.parse(date) / 86_400_000);
/** Words of the raw description, digits kept: the cleaned one drops the ids that tell two senders apart. */
const wordsOf = (description: string) => new Set(description.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean));

function amountFit(own: Sample[], x: Sample) {
  const logs = own.map((r) => logAmount(r.cents));
  const m = mean(logs);
  const wide = Math.max(0.15, Math.sqrt(mean(logs.map((l) => (l - m) ** 2))));
  const at = logAmount(x.cents);
  return 0.9 * mean(logs.map((l) => (bell(at - l, 0.03) + bell(at - l, wide)) / 2)) + 0.015;
}

/** 0.9 when the date fits the payee's rhythm, 0.1 when it doesn't, 0.5 when it has none. */
function scheduleFit(own: Sample[], x: Sample) {
  const days = [...new Set(own.map((r) => r.day))].sort((a, b) => a - b);
  if (days.length < 4) return 0.5;
  const gaps = days.slice(1).map((d, i) => d - days[i]);
  const gap = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
  if (gap < 6 || gaps.filter((g) => Math.abs(g - gap) <= 2).length / gaps.length < 0.7) return 0.5;
  const away = Math.min(...days.map((d) => Math.abs(d - x.day)));
  const steps = Math.round(away / gap);
  return steps >= 1 && Math.abs(away - steps * gap) <= 2 ? 0.9 : 0.1;
}

/** Every payee's share of the total score for one row, best first. */
function shares(evidence: Sample[], x: Sample): { payee: string; n: number; share: number }[] {
  const by = new Map<string, Sample[]>();
  for (const r of evidence) by.set(r.payee, [...(by.get(r.payee) ?? []), r]);
  const telling = [...x.words].filter((w) => {
    const known = evidence.filter((r) => r.words.has(w)).length;
    return known >= 2 && known < evidence.length;
  });
  const side = Math.sign(x.cents);
  const scores = [...by].map(([payee, own]) => {
    let s = Math.log((own.length + 1) / (evidence.length + by.size)) + Math.log(amountFit(own, x)) + Math.log(scheduleFit(own, x));
    for (const w of telling) s += Math.log((own.filter((r) => r.words.has(w)).length + 0.5) / (own.length + 1));
    s += Math.log((own.filter((r) => Math.sign(r.cents) === side).length + 0.5) / (own.length + 1));
    return { payee, s, n: own.length };
  });
  const top = Math.max(...scores.map((s) => s.s));
  const total = scores.reduce((a, s) => a + Math.exp(s.s - top), 0);
  return scores.map((s) => ({ payee: s.payee, n: s.n, share: Math.exp(s.s - top) / total })).sort((a, b) => b.share - a.share);
}

/**
 * The rows to trust. Old ones (named before the split, maybe never looked at) count only while they read like the usual
 * payee, and not at all once enough of its rows are confirmed.
 */
export function trustedSamples(all: Sample[], usual: string): Sample[] {
  const confirmed = all.filter((r) => !r.old);
  if (confirmed.filter((r) => r.payee === usual).length >= ENOUGH_CONFIRMED) return confirmed;
  let kept = all;
  for (let i = 0; i < 5; i++) {
    const next = all.filter((r) => {
      const rest = kept.filter((o) => o !== r);
      if (!r.old || !rest.some((o) => o.payee === usual)) return true;
      return shares(rest, r).find((p) => p.payee === usual)!.share >= SURE;
    });
    if (next.length === kept.length && next.every((r, j) => r === kept[j])) break;
    kept = next;
  }
  return kept;
}

/** The payee for a row, from trusted samples: the best when it's sure and seen twice, else the usual one. */
export function pickPayee(trusted: Sample[], x: Sample, usual: string): string {
  if (!trusted.length) return usual;
  const ranked = shares(trusted, x);
  if (ranked.length === 1) return ranked[0].payee;
  return ranked[0].share >= SURE && ranked[0].n >= 2 ? ranked[0].payee : usual;
}

interface Candidate extends Sample {
  id: string;
}

/**
 * The one lookup from a bank description to its payee. Make one per batch or re-guess run: the rows of split
 * descriptions are read in a single pass the first time one is asked for, and never when there is none.
 */
export class PayeeLookup {
  private ledger: Ledger;
  /** by description key, most recent first */
  private rows: Map<string, Row[]> | null = null;
  private candidates = new Map<string, Candidate[]>();
  private trusted = new Map<string, Sample[]>();

  constructor(ledger: Ledger) {
    this.ledger = ledger;
  }

  find(row: { id?: string; description: string; date: string; amount: number }): (PayeeChoice & { split: boolean }) | undefined {
    const db = this.ledger.db;
    const key = descriptionKey(row.description);
    const alias = q.get(db, "SELECT a.payee_id, a.split_at, p.name FROM payee_aliases a JOIN payees p ON p.id = a.payee_id WHERE a.key = ?", key);
    if (!alias) return undefined;
    const usual = alias.payee_id as string;
    if (!alias.split_at) return { id: usual, name: alias.name, by: "alias", split: false };
    const all = this.evidence(key, alias.split_at, usual);
    const own = row.id ? all.findIndex((c) => c.id === row.id) : -1;
    // A row is never evidence about itself. Most rows asked about aren't evidence, so the trusted set is kept per key.
    let trusted = own < 0 ? this.trusted.get(key) : undefined;
    if (!trusted) {
      const rest = (own < 0 ? all : all.filter((_, i) => i !== own)).slice(0, EVIDENCE_MAX);
      trusted = trustedSamples(rest, usual);
      if (own < 0) this.trusted.set(key, trusted);
    }
    const x: Sample = { payee: "", day: dayOf(row.date), cents: row.amount, words: wordsOf(row.description) };
    const id = pickPayee(trusted, x, usual);
    const name = id === usual ? alias.name : (q.get(db, "SELECT name FROM payees WHERE id = ?", id)!.name as string);
    return { id, name, by: "learned", split: true };
  }

  /**
   * Rows that count: confirmed (a person named the payee, or approved a row made after the split) and old ones that
   * still have the usual payee. A name the chooser gave that nobody reviewed isn't evidence.
   */
  private evidence(key: string, splitAt: string, usual: string): Candidate[] {
    const cached = this.candidates.get(key);
    if (cached) return cached;
    const out: Candidate[] = [];
    // One extra, so leaving out the row being named still leaves a full set.
    for (const t of this.splitRows().get(key) ?? []) {
      if (out.length > EVIDENCE_MAX) break;
      const confirmed = payeeChosenByUser(this.ledger, t.id) || (t.created_at > splitAt && !!t.approved);
      if (!confirmed && !(t.created_at <= splitAt && t.payee_id === usual)) continue;
      out.push({ id: t.id, payee: t.payee_id, day: dayOf(t.date), cents: t.amount, words: wordsOf(t.bank_description), old: !confirmed });
    }
    this.candidates.set(key, out);
    return out;
  }

  private splitRows(): Map<string, Row[]> {
    if (this.rows) return this.rows;
    const db = this.ledger.db;
    const rows = new Map<string, Row[]>(q.all(db, "SELECT key FROM payee_aliases WHERE split_at IS NOT NULL").map((a) => [a.key as string, []]));
    for (const t of q.all(db, "SELECT id, bank_description, date, amount, payee_id, approved, created_at FROM transactions WHERE deleted = 0 AND bank_description IS NOT NULL AND payee_id IS NOT NULL ORDER BY date DESC, created_at DESC, rowid DESC")) {
      rows.get(descriptionKey(t.bank_description))?.push(t);
    }
    return (this.rows = rows);
  }
}
