import { SimilarModel, defaultOf, payeeNameFromDescription, trainingRows, type Ledger } from "@gmoney/core";

/**
 * The local category guess, measured. Nothing here calls a model or leaves the machine: a made-up year of labelled
 * rows (or, read-only, the household's own approved rows) is replayed in date order, and each guesser answers
 * using only the rows before it. Deterministic and free to rerun, so the numbers are pinned by a test and are not
 * kept in ai-benchmarks.json (that file is per language model).
 */
export interface CategorizeRow {
  date: string;
  description: string;
  /** cents, negative for money out */
  amount: number;
  accountId: string;
  /** what the importer would call the payee */
  payeeId: string;
  /** the true category (a name for made-up rows, an id for a household's own) */
  categoryId: string;
}

export interface GuesserMetrics {
  cases: number;
  right: number;
  wrong: number;
  none: number;
  /** right / cases */
  accuracy: number;
  /** right / (right + wrong) */
  precision: number;
}

export interface CategorizeReplay {
  history: GuesserMetrics;
  "history+similar": GuesserMetrics;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

interface Merchant {
  name: string;
  category: string;
  /** cents */
  lo: number;
  hi: number;
}

const KNOWN: Merchant[] = [
  { name: "GREENGROCER MARKET", category: "Groceries", lo: 3000, hi: 14000 },
  { name: "CORNER MARKET", category: "Groceries", lo: 1500, hi: 8000 },
  { name: "HARVEST FOODS", category: "Groceries", lo: 4000, hi: 16000 },
  { name: "BEAN THERE COFFEE", category: "Coffee", lo: 350, hi: 900 },
  { name: "SUNRISE COFFEE ROASTERS", category: "Coffee", lo: 400, hi: 1200 },
  { name: "LUNA TAQUERIA", category: "Dining Out", lo: 1500, hi: 4500 },
  { name: "PIZZA PORTO", category: "Dining Out", lo: 1800, hi: 5500 },
  { name: "NOODLE HOUSE", category: "Dining Out", lo: 1400, hi: 4000 },
  { name: "QUICKFILL FUEL", category: "Fuel", lo: 3000, hi: 6500 },
  { name: "ROADSTAR FUEL", category: "Fuel", lo: 3000, hi: 6500 },
  { name: "CITY TRANSIT", category: "Transport", lo: 200, hi: 1500 },
  { name: "RIDEWELL", category: "Transport", lo: 900, hi: 3500 },
  { name: "STREAMBOX", category: "Subscriptions", lo: 1199, hi: 1599 },
  { name: "TUNEBOX MUSIC", category: "Subscriptions", lo: 999, hi: 999 },
  { name: "PAGE TURNER BOOKS", category: "Shopping", lo: 1500, hi: 5000 },
  { name: "HOMEWORKS HARDWARE", category: "Shopping", lo: 1200, hi: 12000 },
  { name: "CAREWELL PHARMACY", category: "Health", lo: 800, hi: 4500 },
  { name: "BRIGHT SMILE DENTAL", category: "Health", lo: 3500, hi: 15000 },
  { name: "PAWS AND CLAWS VET", category: "Pets", lo: 4000, hi: 18000 },
  { name: "FETCH PET SUPPLY", category: "Pets", lo: 1500, hi: 6000 },
];

/** Merchants first seen in the last quarter: half share a word with a known kind, half share nothing. */
const NEW: Merchant[] = [
  { name: "HILLTOP COFFEE", category: "Coffee", lo: 350, hi: 900 },
  { name: "BLUELINE FUEL", category: "Fuel", lo: 3000, hi: 6500 },
  { name: "FARMSTAND MARKET", category: "Groceries", lo: 2000, hi: 9000 },
  { name: "ORCHARD COFFEE BAR", category: "Coffee", lo: 400, hi: 1000 },
  { name: "SUMMIT FUEL", category: "Fuel", lo: 3000, hi: 6500 },
  { name: "ZEBRA TAILORING", category: "Shopping", lo: 2500, hi: 9000 },
  { name: "QWERTY GADGETS", category: "Shopping", lo: 2000, hi: 12000 },
  { name: "VELVET LANTERN", category: "Dining Out", lo: 2500, hi: 7000 },
  { name: "OBSIDIAN YOGA", category: "Health", lo: 1500, hi: 4000 },
  { name: "MARIGOLD GIFTS", category: "Shopping", lo: 1500, hi: 6000 },
];

const CITIES = ["SEATTLE WA", "PORTLAND OR", "AUSTIN TX", "DENVER CO"];

/** Bank-style variants of one merchant's description: processor prefixes, store numbers, city and state. */
function variants(name: string): ((n: number, rand: () => number) => string)[] {
  return [
    () => name,
    (n) => `SQ *${name} ${String(n % 10000).padStart(4, "0")}`,
    (n, rand) => `TST* ${name} #${n % 100} ${CITIES[Math.floor(rand() * CITIES.length)]}`,
  ];
}

/** About 600 labelled rows over a made-up year: 20 known merchants all year, 10 new ones in the last quarter. */
export function categorizeRows(seed = 20261217): CategorizeRow[] {
  const rand = rng(seed);
  const between = (lo: number, hi: number) => Math.round(lo + rand() * (hi - lo));
  const out: CategorizeRow[] = [];
  const day = (from: number, to: number) => {
    const d = new Date(Date.UTC(2026, 0, 1) + between(from, to) * 86400000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  };
  const push = (m: Merchant, date: string, vs: ReturnType<typeof variants>) => {
    const description = vs[Math.floor(rand() * vs.length)](between(1, 9999), rand);
    out.push({
      date,
      description,
      amount: -between(m.lo, m.hi),
      accountId: rand() < 0.7 ? "checking" : "card",
      payeeId: payeeNameFromDescription(description).toUpperCase(),
      categoryId: m.category,
    });
  };
  const perVariants = new Map([...KNOWN, ...NEW].map((m) => [m.name, variants(m.name).slice(0, 2 + Math.floor(rand() * 2))] as const));
  // New merchants: 3 visits each from October on.
  for (const m of NEW) for (let i = 0; i < 3; i++) push(m, day(273, 350), perVariants.get(m.name)!);
  // Known merchants fill the rest of the year.
  for (let i = 0; i < 570; i++) {
    const m = KNOWN[Math.floor(rand() * KNOWN.length)];
    push(m, day(0, 350), perVariants.get(m.name)!);
  }
  return out.map((r, i) => ({ r, i })).sort((a, b) => (a.r.date < b.r.date ? -1 : a.r.date > b.r.date ? 1 : a.i - b.i)).map((x) => x.r);
}

function metrics(m: { right: number; wrong: number; none: number }): GuesserMetrics {
  const cases = m.right + m.wrong + m.none;
  const pct = (n: number, d: number) => (d ? Math.round((n / d) * 10000) / 10000 : 0);
  return { cases, ...m, accuracy: pct(m.right, cases), precision: pct(m.right, m.right + m.wrong) };
}

/** Walk the rows in date order; each guesser sees only the rows before the one it is guessing. */
export function replayCategorize(rows: CategorizeRow[]): CategorizeReplay {
  const ordered = rows.map((r, i) => ({ r, i })).sort((a, b) => (a.r.date < b.r.date ? -1 : a.r.date > b.r.date ? 1 : a.i - b.i)).map((x) => x.r);
  const model = new SimilarModel();
  const byPayee = new Map<string, string[]>();
  const tally = { history: { right: 0, wrong: 0, none: 0 }, both: { right: 0, wrong: 0, none: 0 } };
  const score = (t: { right: number; wrong: number; none: number }, guess: string | null, truth: string) => {
    if (!guess) t.none++;
    else if (guess === truth) t.right++;
    else t.wrong++;
  };
  for (const r of ordered) {
    const history = defaultOf(byPayee.get(r.payeeId) ?? [])?.categoryId ?? null;
    const input = { text: r.description, payeeId: r.payeeId, accountId: r.accountId, amount: r.amount };
    const both = history ?? model.guess(input, () => true)?.categoryId ?? null;
    score(tally.history, history, r.categoryId);
    score(tally.both, both, r.categoryId);
    const list = byPayee.get(r.payeeId) ?? [];
    list.push(r.categoryId);
    byPayee.set(r.payeeId, list);
    model.add({ ...input, categoryId: r.categoryId });
  }
  return { history: metrics(tally.history), "history+similar": metrics(tally.both) };
}

/** The household's own approved rows, oldest first. Read-only, in memory: nothing is stored or sent anywhere. */
export function householdCategorizeRows(ledger: Ledger): CategorizeRow[] {
  return trainingRows(ledger.db, 50_000).map((r) => ({
    date: String(r.date),
    description: String(r.text ?? ""),
    amount: r.amount,
    accountId: r.account_id,
    payeeId: r.payee_id ?? `text:${payeeNameFromDescription(String(r.text ?? "")).toUpperCase()}`,
    categoryId: r.category_id,
  }));
}
