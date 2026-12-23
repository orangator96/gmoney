import { categoryVisible } from "./categories.ts";
import { q, type Db, type Row } from "./db.ts";
import { CASH_TYPES, trainingFilter, trainingRows } from "./training.ts";
import type { Ledger } from "./ledger.ts";

/**
 * A small statistical guess of a category from the user's own approved rows: multinomial naive Bayes over the
 * words of the description, the payee, the account and the sign and size of the amount. It lives in memory (built
 * from the database on demand, cached per database), so it needs no migration, and it never calls a model.
 */
export const SIMILAR = {
  /** training rows the household needs before the guesser says anything */
  minTraining: 30,
  /** rows in the winning category that share a description word or the payee with the input */
  minSimilar: 3,
  /** posterior of the winner */
  minConfidence: 0.8,
  /** most recent approved rows used for training */
  maxTraining: 50_000,
};

const STOP = new Set("POS DEBIT CREDIT PURCHASE CARD CHECKCARD VISA ACH WWW COM THE AND INC LLC".split(" "));

export interface SimilarInput {
  text: string;
  payeeId: string | null;
  accountId: string | null;
  amount: number;
}

export interface TrainingRow extends SimilarInput {
  categoryId: string;
}

function amountBucket(cents: number): number {
  const a = Math.abs(cents);
  return a < 500 ? 0 : a < 1500 ? 1 : a < 4000 ? 2 : a < 10000 ? 3 : a < 25000 ? 4 : a < 100000 ? 5 : 6;
}

/** The features of a row, each once, in sorted order. */
export function featuresOf(input: SimilarInput): string[] {
  const out = new Set<string>();
  for (const tok of input.text.toUpperCase().replace(/[^A-Z0-9]+/g, " ").split(" ")) {
    if (!tok || tok.length < 3 || /\d/.test(tok) || STOP.has(tok)) continue;
    out.add(`w:${tok}`);
  }
  if (input.payeeId) out.add(`p:${input.payeeId}`);
  if (input.accountId) out.add(`a:${input.accountId}`);
  out.add(input.amount < 0 ? "s:-" : "s:+");
  out.add(`b:${amountBucket(input.amount)}`);
  return [...out].sort();
}

const isLink = (f: string) => f.startsWith("w:") || f.startsWith("p:");

interface CategoryStats {
  rows: number;
  total: number;
  counts: Map<string, number>;
  /** feature (word or payee) to the indexes of this category's rows that have it */
  index: Map<string, number[]>;
}

export type SimilarExplanation =
  | { stopped: null; categoryId: string; confidence: number; similarCount: number }
  | { stopped: "too_few_rows" | "too_few_similar"; have: number; need: number }
  | { stopped: "not_sure"; categoryId: string; confidence: number; need: number }
  /** every category it learned is hidden */
  | { stopped: "no_match" };

export class SimilarModel {
  private cats = new Map<string, CategoryStats>();
  private vocab = new Set<string>();
  private n = 0;

  get size(): number {
    return this.n;
  }

  add(row: TrainingRow): void {
    let c = this.cats.get(row.categoryId);
    if (!c) this.cats.set(row.categoryId, (c = { rows: 0, total: 0, counts: new Map(), index: new Map() }));
    const idx = c.rows++;
    this.n++;
    for (const f of featuresOf(row)) {
      c.counts.set(f, (c.counts.get(f) ?? 0) + 1);
      c.total++;
      this.vocab.add(f);
      if (isLink(f)) {
        const list = c.index.get(f);
        if (list) list.push(idx);
        else c.index.set(f, [idx]);
      }
    }
  }

  guess(input: SimilarInput, isVisible: (categoryId: string) => boolean): { categoryId: string; confidence: number; similarCount: number } | null {
    const e = this.explain(input, isVisible);
    return e.stopped ? null : { categoryId: e.categoryId, confidence: e.confidence, similarCount: e.similarCount };
  }

  /** The guess, or which limit stopped it: the one place the limits are applied. */
  explain(input: SimilarInput, isVisible: (categoryId: string) => boolean): SimilarExplanation {
    if (this.n < SIMILAR.minTraining) return { stopped: "too_few_rows", have: this.n, need: SIMILAR.minTraining };
    const feats = featuresOf(input);
    const V = this.vocab.size;
    const C = this.cats.size;
    const ids = [...this.cats.keys()].sort();
    const scores: number[] = [];
    for (const id of ids) {
      const c = this.cats.get(id)!;
      let s = Math.log((c.rows + 1) / (this.n + C));
      for (const f of feats) s += Math.log(((c.counts.get(f) ?? 0) + 1) / (c.total + V));
      scores.push(s);
    }
    const max = Math.max(...scores);
    const exps = scores.map((s) => Math.exp(s - max));
    const sum = exps.reduce((a, b) => a + b, 0);
    let best = -1;
    for (let i = 0; i < ids.length; i++) {
      if (!isVisible(ids[i])) continue;
      if (best < 0 || exps[i] > exps[best]) best = i; // ties keep the lower id (ids are sorted)
    }
    if (best < 0) return { stopped: "no_match" };
    const confidence = Math.round((exps[best] / sum) * 100) / 100;
    if (confidence < SIMILAR.minConfidence) return { stopped: "not_sure", categoryId: ids[best], confidence, need: SIMILAR.minConfidence };
    const c = this.cats.get(ids[best])!;
    const rows = new Set<number>();
    for (const f of feats) if (isLink(f)) for (const i of c.index.get(f) ?? []) rows.add(i);
    if (rows.size < SIMILAR.minSimilar) return { stopped: "too_few_similar", have: rows.size, need: SIMILAR.minSimilar };
    return { stopped: null, categoryId: ids[best], confidence, similarCount: rows.size };
  }
}

/** Counts model builds, so tests can check an import of unapproved rows doesn't retrain. */
export const similarBuilds = { count: 0 };

const cache = new WeakMap<Db, { key: string; model: SimilarModel }>();

function cacheKey(db: Db): string {
  const t = q.get(
    db,
    "SELECT COUNT(*) AS n, COALESCE(SUM(version),0) AS v, COALESCE(MAX(updated_at),'') AS u FROM transactions WHERE approved = 1 OR category_source = 'user'",
  );
  const a = q.get(db, "SELECT COALESCE(SUM(version),0) AS v FROM accounts");
  return `${t?.n}|${t?.v}|${t?.u}|${a?.v}`;
}

function trainedModel(db: Db, except?: (row: Row) => boolean, rows = trainingRows(db, SIMILAR.maxTraining)): SimilarModel {
  const model = new SimilarModel();
  for (const r of rows) {
    if (except?.(r)) continue;
    model.add({ text: String(r.text ?? ""), payeeId: r.payee_id ?? null, accountId: r.account_id, amount: r.amount, categoryId: r.category_id });
  }
  return model;
}

/**
 * The model as it is without one row, so asking about a row never counts that row as evidence. A row it trains on
 * costs a build of its own, which is never cached; any other row gets the household's cached model.
 */
export function similarModelWithout(ledger: Ledger, txId: string): SimilarModel {
  const db = ledger.db;
  const trainsOn = q.get(db, `SELECT 1 ${trainingFilter("t.id = ?")}`, txId, ...CASH_TYPES);
  return trainsOn ? trainedModel(db, (r) => r.id === txId) : similarModel(ledger);
}

/** The model for this household, rebuilt only when approved rows (or accounts) have changed. */
export function similarModel(ledger: Ledger): SimilarModel {
  const db = ledger.db;
  const key = cacheKey(db);
  const hit = cache.get(db);
  if (hit && hit.key === key) return hit.model;
  similarBuilds.count++;
  const model = trainedModel(db);
  cache.set(db, { key, model });
  return model;
}

/**
 * What similar rows would guess for each of these, with every row of its own payee left out of what is learned: the
 * comparison for a model's test, which gets no example of that payee either.
 */
export function similarGuessesWithoutPayee(ledger: Ledger, rows: { payeeId: string | null; description: string; accountId: string | null; amount: number }[]): (string | null)[] {
  const db = ledger.db;
  // A model is rebuilt for each payee, which takes seconds on a long history, so the answer is kept until something changes.
  const key = `${cacheKey(db)}|${q.get(db, "SELECT COALESCE(SUM(version),0) AS v FROM categories")?.v}|${JSON.stringify(rows)}`;
  const hit = comparisons.get(db);
  if (hit?.key === key) return hit.guesses;
  const training = trainingRows(db, SIMILAR.maxTraining);
  const whole = trainedModel(db, undefined, training);
  const known = new Set(training.map((r) => r.payee_id as string | null));
  const guesses = rows.map((row) => {
    const model = row.payeeId && known.has(row.payeeId) ? trainedModel(db, (r) => r.payee_id === row.payeeId, training) : whole;
    return model.guess({ text: row.description, payeeId: row.payeeId, accountId: row.accountId, amount: row.amount }, (id) => categoryVisible(db, id))?.categoryId ?? null;
  });
  comparisons.set(db, { key, guesses });
  return guesses;
}

const comparisons = new WeakMap<Db, { key: string; guesses: (string | null)[] }>();
