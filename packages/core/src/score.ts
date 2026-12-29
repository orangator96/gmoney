// The one scorer for "which payee" and "which category" (design/payees.md, "The scorer"). It weighs how common each
// answer is, amount, schedule, words, direction and account. It reads no database.

/** One past row, under the answer it was given (a payee or a category). */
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
  /** null: "something else", none of the known answers */
  label: string | null;
  /** how many rows of evidence carry it */
  n: number;
  /** its share of the total score, 0 to 1 */
  share: number;
}

/** The most rows of evidence either use reads, the newest. */
export const EVIDENCE_MAX = 300;
/** With `recent`, what each older row counts beside the one after it. */
const DECAY = 0.63;
/** With `recent`, added to every label's weight, so an old one isn't ruled out. */
const FLOOR = 0.05;
/** Width, in log amount, of "the same amount". */
const NARROW = 0.03;
/** A label's repeat share is (twins + `REPEAT_A`) / (rows + `REPEAT_B`). */
const REPEAT_A = 0.3;
const REPEAT_B = 1;
/** Every amount gets at least this much, so none is impossible. */
const ANY_AMOUNT = 0.015;
const MOVE_SMOOTH = 0.1;
/** "Something else": how common it is, how likely its amounts are, and its fit on schedule, direction and account. */
const ELSE_DENSITY = 0.33;

const bell = (x: number, width: number) => Math.exp((-x * x) / (2 * width * width)) / (width * Math.sqrt(2 * Math.PI));
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const logAmount = (cents: number) => Math.log(Math.max(1, Math.abs(cents)));

export const dayOf = (date: string) => Math.floor(Date.parse(date) / 86_400_000);
/** Words of the raw description, digits kept: the cleaned one drops the ids that tell two senders apart. */
export const wordsOf = (description: string) => new Set(description.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean));

/** How many amounts have another of these within twice `NARROW`. */
function twins(logs: number[]): number {
  const v = [...logs].sort((a, b) => a - b);
  const near = (a: number, b: number) => Math.abs(a - b) <= 2 * NARROW;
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

/**
 * How well the amount fits each label. With `recent`, a label with fewer rows gets no more for it than one with more
 * that has a row at least as near: a single row spreads its guess wide, which isn't evidence for a far amount.
 */
function amountFits(by: Map<string, Evidence[]>, x: Asked, recent: boolean): Map<string, number> {
  const labels = [...by].map(([label, own]) => {
    const same = own.filter((r) => Math.sign(r.cents) === Math.sign(x.cents));
    return { label, n: own.length, fit: amountFit(own, x), gap: Math.min(...same.map((r) => Math.abs(logAmount(r.cents) - logAmount(x.cents)))) };
  });
  const capped = (l: (typeof labels)[number]) => Math.min(l.fit, ...labels.filter((o) => o.n > l.n && o.gap <= l.gap).map((o) => o.fit));
  return new Map(labels.map((l) => [l.label, recent ? capped(l) : l.fit]));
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

/**
 * Every label's share of the total score for one row, best first. `evidence` is oldest first when `recent`, which makes
 * later rows count more; otherwise its order doesn't matter. `elseWeight` above 0 adds "something else" to the race.
 */
export function score(evidence: Evidence[], x: Asked, { recent = false, elseWeight = 0 } = {}): Scored[] {
  const by = new Map<string, Evidence[]>();
  const weight = new Map<string, number>();
  let total = 0;
  evidence.forEach((r, i) => {
    const own = by.get(r.label);
    if (own) own.push(r);
    else by.set(r.label, [r]);
    const v = recent ? DECAY ** (evidence.length - 1 - i) : 1;
    total += v;
    weight.set(r.label, (weight.get(r.label) ?? 0) + v);
  });
  // A row typed in by hand has no words, which says nothing about them.
  const worded = evidence.filter((r) => r.words.size);
  const telling = [...x.words].filter((w) => {
    const known = worded.filter((r) => r.words.has(w)).length;
    return known >= 2 && known < worded.length;
  });
  const side = Math.sign(x.cents);
  const fits = amountFits(by, x, recent);
  const scores: { label: string | null; n: number; s: number }[] = [...by].map(([label, own]) => {
    const n = own.length;
    let s = Math.log(recent ? weight.get(label)! / total + FLOOR : n / (evidence.length + elseWeight));
    s += Math.log(fits.get(label)!) + Math.log(scheduleFit(own, x));
    const described = own.filter((r) => r.words.size);
    for (const w of telling) s += Math.log((described.filter((r) => r.words.has(w)).length + 0.5) / (described.length + 1));
    // One clue, not two: on a card nearly every row is money out, so counted apart they'd say the same thing twice.
    s += Math.log((own.filter((r) => Math.sign(r.cents) === side && r.account === x.account).length + MOVE_SMOOTH) / (n + 2 * MOVE_SMOOTH));
    return { label, n, s };
  });
  if (elseWeight) scores.push({ label: null, n: 0, s: Math.log(elseWeight / (evidence.length + elseWeight)) + Math.log(ELSE_DENSITY) + 3 * Math.log(0.5) });
  const top = Math.max(...scores.map((e) => e.s));
  const sum = scores.reduce((a, e) => a + Math.exp(e.s - top), 0);
  return scores.map((e) => ({ label: e.label, n: e.n, share: Math.exp(e.s - top) / sum })).sort((a, b) => b.share - a.share);
}
