import { q, type Db } from "./db.ts";
import { categoryVisible } from "./categories.ts";
import { trainingRows } from "./categorize.ts";
import { LOCAL_AI, localAiOn } from "./local-ai.ts";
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
    if (this.n < SIMILAR.minTraining) return null;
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
    if (best < 0) return null;
    const confidence = Math.round((exps[best] / sum) * 100) / 100;
    if (confidence < SIMILAR.minConfidence) return null;
    const c = this.cats.get(ids[best])!;
    const rows = new Set<number>();
    for (const f of feats) if (isLink(f)) for (const i of c.index.get(f) ?? []) rows.add(i);
    if (rows.size < SIMILAR.minSimilar) return null;
    return { categoryId: ids[best], confidence, similarCount: rows.size };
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

/** The model for this household, rebuilt only when approved rows (or accounts) have changed. */
export function similarModel(ledger: Ledger): SimilarModel {
  const db = ledger.db;
  // Switched off in Settings → AI: a model with no rows, which never guesses.
  if (!localAiOn(db, LOCAL_AI.similar)) return new SimilarModel();
  const key = cacheKey(db);
  const hit = cache.get(db);
  if (hit && hit.key === key) return hit.model;
  similarBuilds.count++;
  const model = new SimilarModel();
  for (const r of trainingRows(db, SIMILAR.maxTraining)) {
    model.add({ text: String(r.text ?? ""), payeeId: r.payee_id ?? null, accountId: r.account_id, amount: r.amount, categoryId: r.category_id });
  }
  cache.set(db, { key, model });
  return model;
}

/** The stand-alone guess (for comparing guessers): a category from similar approved rows, or null. */
export function guessSimilar(ledger: Ledger, input: SimilarInput) {
  return similarModel(ledger).guess(input, (id) => categoryVisible(ledger.db, id));
}
