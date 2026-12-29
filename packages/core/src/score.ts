// The scorer for "which payee" (design/payees.md, "The scorer"). It weighs how common each payee is, amount, schedule,
// words, direction and account. It reads no database. Categories have their own, category-vote.ts.

/** One past row, under the payee it was given. */
export interface Evidence {
  label: string;
  /** whole days since 1970 */
  day: number;
  cents: number;
  account: string;
  words: Set<string>;
}

/** The row being asked about. */
export type Asked = Omit<Evidence, "label">;

export interface Scored {
  label: string;
  /** how many rows of evidence carry it */
  n: number;
  /** its share of the total score, 0 to 1 */
  share: number;
}

/** The most rows of evidence read, the newest. */
export const EVIDENCE_MAX = 300;
/** Width, in log amount, of "the same amount". */
const NARROW = 0.03;
/** Two amounts repeat when they are this close, in log amount. Wider, and amounts that merely lie close pass for a bill. */
const TWIN = 0.015;
/** A label's repeat share is (twins + `REPEAT_A`) / (rows + `REPEAT_B`). */
const REPEAT_A = 0.3;
const REPEAT_B = 1;
/** Every amount gets at least this much, so none is impossible. */
const ANY_AMOUNT = 0.015;
const MOVE_SMOOTH = 0.1;
const WORD_SMOOTH = 0.5;

const bell = (x: number, width: number) => Math.exp((-x * x) / (2 * width * width)) / (width * Math.sqrt(2 * Math.PI));
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const logAmount = (cents: number) => Math.log(Math.max(1, Math.abs(cents)));

export const dayOf = (date: string) => Math.floor(Date.parse(date) / 86_400_000);
/** Words of the raw description, digits kept: the cleaned one drops the ids that tell two senders apart. */
export const wordsOf = (description: string) => new Set(description.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean));

/** How many amounts have another of these within `TWIN`. */
function twins(logs: number[]): number {
  const v = [...logs].sort((a, b) => a - b);
  const near = (a: number, b: number) => Math.abs(a - b) <= TWIN;
  return v.filter((x, i) => (i > 0 && near(x, v[i - 1])) || (i + 1 < v.length && near(x, v[i + 1]))).length;
}

/** A label whose amounts repeat is held to near amounts; one whose amounts vary isn't. */
function amountFit(own: Evidence[], x: Asked) {
  const logs = own.map((r) => logAmount(r.cents));
  const at = logAmount(x.cents);
  const m = mean(logs);
  // One amount doesn't show how much they vary.
  const wide = own.length === 1 ? 0.5 : Math.max(0.15, Math.sqrt(mean(logs.map((l) => (l - m) ** 2))));
  const repeats = (twins(logs) + REPEAT_A) / (own.length + REPEAT_B);
  return (1 - ANY_AMOUNT) * mean(logs.map((l) => repeats * bell(at - l, NARROW) + (1 - repeats) * bell(at - l, wide))) + ANY_AMOUNT;
}

/** 0.9 when the date fits the label's rhythm, 0.1 when it doesn't, 0.5 when it has none. */
function scheduleFit(own: Evidence[], x: Asked) {
  const days = [...new Set(own.map((r) => r.day))].sort((a, b) => a - b);
  if (days.length < 4) return 0.5;
  const gaps = days.slice(1).map((d, i) => d - days[i]);
  const gap = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
  if (gap < 6 || gaps.filter((g) => Math.abs(g - gap) <= 2).length / gaps.length < 0.7) return 0.5;
  const away = Math.min(...days.map((d) => Math.abs(d - x.day)));
  const steps = Math.round(away / gap);
  return steps >= 1 && Math.abs(away - steps * gap) <= 2 ? 0.9 : 0.1;
}

/** How well one clue fits a label, and how far the label's own rows support it. */
interface Clue {
  fit: number;
  /** the share of its rows that match */
  support: number;
}

/**
 * The log of one clue's fit for each label. A label with fewer rows gets no more for a clue than one with more rows that
 * has at least as much support. Few rows say little against anything, so without this the label with the fewest would
 * win on whatever is new to all of them, like an account.
 */
function clue(by: Map<string, Evidence[]>, of: (own: Evidence[]) => Clue): Map<string, number> {
  const all = [...by].map(([label, own]) => ({ label, n: own.length, ...of(own) }));
  return new Map(all.map((l) => [l.label, Math.log(Math.min(l.fit, ...all.filter((o) => o.n > l.n && o.support >= l.support).map((o) => o.fit)))]));
}

/** The smoothed share of `rows` that pass; its support is the plain share. */
function shareOf(rows: Evidence[], smooth: number, pass: (r: Evidence) => boolean): Clue {
  const hits = rows.filter(pass).length;
  return { fit: (hits + smooth) / (rows.length + 2 * smooth), support: rows.length ? hits / rows.length : 0 };
}

/** Every label's share of the total score for one row, best first. The order of `evidence` doesn't matter. */
export function score(evidence: Evidence[], x: Asked): Scored[] {
  const by = new Map<string, Evidence[]>();
  for (const r of evidence) {
    const own = by.get(r.label);
    if (own) own.push(r);
    else by.set(r.label, [r]);
  }
  // A row typed in by hand has no words, which says nothing about them.
  const worded = evidence.filter((r) => r.words.size);
  const telling = [...x.words].filter((w) => {
    const known = worded.filter((r) => r.words.has(w)).length;
    return known >= 2 && known < worded.length;
  });
  const side = Math.sign(x.cents);
  // Amount and schedule aren't levelled: an uneven amount or date is just what tells repaid expenses from steady pay.
  const clues = [
    // One clue, not two: on a card nearly every row is money out, so counted apart they'd say the same thing twice.
    clue(by, (own) => shareOf(own, MOVE_SMOOTH, (r) => Math.sign(r.cents) === side && r.account === x.account)),
    ...telling.map((w) => clue(by, (own) => shareOf(own.filter((r) => r.words.size), WORD_SMOOTH, (r) => r.words.has(w)))),
  ];
  // One more row for each, so the most common doesn't win on that alone.
  const scores = [...by].map(([label, own]) => ({
    label,
    n: own.length,
    s: clues.reduce((sum, c) => sum + c.get(label)!, Math.log((own.length + 1) / evidence.length) + Math.log(amountFit(own, x)) + Math.log(scheduleFit(own, x))),
  }));
  const top = Math.max(...scores.map((e) => e.s));
  const sum = scores.reduce((a, e) => a + Math.exp(e.s - top), 0);
  return scores.map((e) => ({ label: e.label, n: e.n, share: Math.exp(e.s - top) / sum })).sort((a, b) => b.share - a.share);
}
