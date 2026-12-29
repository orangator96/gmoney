// Which payee a bank description means, when it covers more than one (docs/specs/2026-12-22-payee-learning, design/payees.md).
import { q, type Db, type Row } from "./db.ts";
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

interface BankRow {
  id: string;
  payee: string;
  accountId: string;
  cents: number;
}

/** How far from a row a person named or approved an amount may be, for a description that names a bank. */
export const NEAR_AMOUNT = 0.1;

/** Same direction, and within `NEAR_AMOUNT` of `known`. */
export function nearAmount(cents: number, known: number): boolean {
  return Math.sign(cents) === Math.sign(known) && Math.abs(cents - known) <= Math.abs(known) * NEAR_AMOUNT;
}

const nameWords = (name: string) => ` ${name.toUpperCase().split(/[^A-Z0-9&]+/).filter(Boolean).join(" ")} `;

interface BankNames {
  institutions: Set<string>;
  accounts: string[];
}

function bankNames(db: Db): BankNames {
  const accounts = q.all(db, "SELECT name, institution FROM accounts");
  return { institutions: new Set(accounts.flatMap((a) => (a.institution ? [nameWords(a.institution)] : []))), accounts: accounts.map((a) => nameWords(a.name)) };
}

function isBankName(names: BankNames, text: string): boolean {
  const words = nameWords(text);
  return words.trim() !== "" && (names.institutions.has(words) || names.accounts.some((a) => a.includes(words)));
}

/** Whether all of `text` is an account's institution, or words in an account's name. */
export function namesBank(db: Db, text: string): boolean {
  return isBankName(bankNames(db), text);
}

/**
 * The name a plain bank name goes by now: its own, or that of the payee it was renamed or merged into on the payees
 * page, so that payee doesn't come back under the old one.
 */
export function renamedSince(db: Db, name: string): string {
  if (q.get(db, "SELECT 1 FROM payees WHERE name = ? COLLATE NOCASE", name)) return name;
  const rows = q.all(
    db,
    `SELECT CASE type WHEN 'payee.merged' THEN json_extract(data, '$.into_id') ELSE entity_id END AS id
       FROM events WHERE (type = 'payee.renamed' AND json_extract(data, '$.undo.before.name') = ? COLLATE NOCASE)
         OR (type = 'payee.merged' AND json_extract(data, '$.undo.row.name') = ? COLLATE NOCASE)
      ORDER BY seq DESC`,
    name,
    name,
  );
  for (const r of rows) {
    // Followed through later merges.
    for (let id = r.id as string | undefined, i = 0; id && i < 50; i++) {
      const now = q.get(db, "SELECT name FROM payees WHERE id = ?", id);
      if (now) return now.name as string;
      id = q.get(db, "SELECT json_extract(data, '$.into_id') AS into_id FROM events WHERE type = 'payee.merged' AND json_extract(data, '$.undo.id') = ? ORDER BY seq DESC LIMIT 1", id)?.into_id as string | undefined;
    }
  }
  return name;
}

/** What `find` needs to know about a row. */
export interface LookupRow {
  id?: string;
  accountId: string;
  description: string;
  date: string;
  amount: number;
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
  private bankNames: BankNames | null = null;
  private bankRows = new Map<string, BankRow[]>();

  constructor(ledger: Ledger) {
    this.ledger = ledger;
  }

  find(row: LookupRow): (PayeeChoice & { split: boolean }) | undefined {
    const db = this.ledger.db;
    const key = descriptionKey(row.description);
    const alias = this.alias(key);
    if (!alias) return undefined;
    const usual = alias.payee_id as string;
    // A description that is only a bank's name covers whatever that bank sends, so what was learned for it reaches
    // only rows like one a person named or approved. It's read as split, so each row's history is its own payee's.
    if (this.namesBank(key)) {
      const id = this.nearPayee(key, row);
      return id ? { id, name: this.payeeName(id), by: "learned", split: true } : undefined;
    }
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
    const name = id === usual ? alias.name : this.payeeName(id);
    return { id, name, by: "learned", split: true };
  }

  /** Whether something was learned for the description, but not for a row like this one: it keeps the plain bank name. */
  heldBack(row: LookupRow): boolean {
    const key = descriptionKey(row.description);
    return !!this.alias(key) && this.namesBank(key) && !this.nearPayee(key, row);
  }

  private alias(key: string): Row | undefined {
    return q.get(this.ledger.db, "SELECT a.payee_id, a.split_at, p.name FROM payee_aliases a JOIN payees p ON p.id = a.payee_id WHERE a.key = ?", key);
  }

  private payeeName(id: string): string {
    return q.get(this.ledger.db, "SELECT name FROM payees WHERE id = ?", id)!.name as string;
  }

  private namesBank(key: string): boolean {
    this.bankNames ??= bankNames(this.ledger.db);
    return isBankName(this.bankNames, key);
  }

  /**
   * The payee of the rows a person named or approved that are like this one: the same account and direction, and an
   * amount within `NEAR_AMOUNT`. The one most of them have, the most recent on a tie; null when there is no such row.
   */
  private nearPayee(key: string, row: LookupRow): string | null {
    let rows = this.bankRows.get(key);
    if (!rows) {
      rows = (this.splitRows().get(key) ?? [])
        .filter((t) => t.approved || payeeChosenByUser(this.ledger, t.id))
        .map((t) => ({ id: t.id, payee: t.payee_id, accountId: t.account_id, cents: t.amount }));
      this.bankRows.set(key, rows);
    }
    const counts = new Map<string, number>();
    for (const r of rows) {
      if (r.id !== row.id && r.accountId === row.accountId && nearAmount(row.amount, r.cents)) counts.set(r.payee, (counts.get(r.payee) ?? 0) + 1);
    }
    let best: string | null = null;
    // Most recent first, so the first of an equal count stays.
    for (const [payee, n] of counts) if (!best || n > counts.get(best)!) best = payee;
    return best;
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
    const keys = q.all(db, "SELECT key, split_at FROM payee_aliases").filter((a) => a.split_at || this.namesBank(a.key));
    const rows = new Map<string, Row[]>(keys.map((a) => [a.key as string, []]));
    for (const t of q.all(db, "SELECT id, account_id, bank_description, date, amount, payee_id, approved, created_at FROM transactions WHERE deleted = 0 AND bank_description IS NOT NULL AND payee_id IS NOT NULL ORDER BY date DESC, created_at DESC, rowid DESC")) {
      rows.get(descriptionKey(t.bank_description))?.push(t);
    }
    return (this.rows = rows);
  }
}
