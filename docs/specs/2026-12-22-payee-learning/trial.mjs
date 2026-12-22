// The trial behind spec.md: which signals tell two payees with one bank description apart. Made-up data only.
// Run: node trial.mjs
let seed = 1;
const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const between = (a, b) => a + rand() * (b - a);
const spread = (a, b) => Math.exp(between(Math.log(a), Math.log(b)));
const rows = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const row = (payee, day, cents, word = "") => ({ payee, day: Math.floor(day), cents: Math.round(cents), word });

// Day numbers over about 18 months. "usual" and "other" are the true payees.
export const HISTORIES = {
  "steady pay, uneven repayments": () => [...rows(40, (i) => row("usual", i * 14, 241200 + between(-600, 600))), ...rows(14, () => row("other", between(0, 560), spread(3000, 90000)))],
  "varying pay, uneven repayments": () => [...rows(40, (i) => row("usual", i * 14, between(90000, 150000))), ...rows(14, () => row("other", between(0, 560), spread(3000, 180000)))],
  "same amounts, another sender id": () => [...rows(40, (i) => row("usual", i * 14, between(90000, 150000), "111")), ...rows(14, () => row("other", between(0, 560), between(90000, 150000), "222"))],
  "rent and small bills": () => [...rows(18, (i) => row("usual", i * 30, 150000)), ...rows(25, () => row("other", between(0, 540), between(1000, 20000)))],
  "nothing tells them apart": () => [...rows(30, () => row("usual", between(0, 540), between(2000, 20000))), ...rows(15, () => row("other", between(0, 540), between(2000, 20000)))],
  "checks, a name each": () => rows(40, (i) => row(i < 25 ? "usual" : `check ${i}`, i * 9, between(2000, 90000), `${i}`)),
};

const bell = (x, width) => Math.exp((-x * x) / (2 * width * width)) / (width * Math.sqrt(2 * Math.PI));
const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
function amountFit(own, x) {
  const logs = own.map((r) => Math.log(Math.abs(r.cents)));
  const m = mean(logs);
  const wide = Math.max(0.15, Math.sqrt(mean(logs.map((l) => (l - m) ** 2))));
  return 0.9 * mean(logs.map((l) => (bell(Math.log(Math.abs(x.cents)) - l, 0.03) + bell(Math.log(Math.abs(x.cents)) - l, wide)) / 2)) + 0.015;
}
function scheduleFit(own, x) {
  const days = [...new Set(own.map((r) => r.day))].sort((a, b) => a - b);
  if (days.length < 4) return 0.5;
  const gaps = days.slice(1).map((d, i) => d - days[i]);
  const gap = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
  if (gap < 6 || gaps.filter((g) => Math.abs(g - gap) <= 2).length / gaps.length < 0.7) return 0.5;
  const away = Math.min(...days.map((d) => Math.abs(d - x.day)));
  const steps = Math.round(away / gap);
  return steps >= 1 && Math.abs(away - steps * gap) <= 2 ? 0.9 : 0.1;
}
/** Every payee's share of the total score for one row. */
function shares(evidence, x) {
  const by = Map.groupBy(evidence, (r) => r.payee);
  const known = evidence.filter((r) => r.word === x.word).length;
  const useWord = x.word && known >= 2 && known < evidence.length;
  const scores = [...by].map(([payee, own]) => {
    let s = Math.log((own.length + 1) / (evidence.length + by.size)) + Math.log(amountFit(own, x)) + Math.log(scheduleFit(own, x));
    if (useWord) s += Math.log((own.filter((r) => r.word === x.word).length + 0.5) / (own.length + 1));
    return { payee, s, n: own.length };
  });
  const top = Math.max(...scores.map((s) => s.s));
  const total = scores.reduce((a, s) => a + Math.exp(s.s - top), 0);
  return scores.map((s) => ({ payee: s.payee, n: s.n, share: Math.exp(s.s - top) / total })).sort((a, b) => b.share - a.share);
}
/** Leave out old rows (named before the split) that don't read like the usual payee; once 6 usual rows are confirmed, all old ones. */
function evidenceFor(all, usual) {
  const confirmed = all.filter((r) => !r.old);
  if (confirmed.filter((r) => r.payee === usual).length >= 6) return confirmed;
  let kept = all;
  for (let i = 0; i < 5; i++) {
    const next = all.filter((r) => {
      const rest = kept.filter((o) => o !== r);
      if (!r.old || !rest.some((o) => o.payee === usual)) return true;
      return shares(rest, r).find((p) => p.payee === usual).share >= 0.8;
    });
    if (next.length === kept.length && next.every((r, j) => r === kept[j])) break;
    kept = next;
  }
  return kept;
}
export function choose(all, x, usual) {
  const [best] = shares(evidenceFor(all, usual), x);
  return best && best.share >= 0.8 && best.n >= 2 ? best.payee : usual;
}

/** Name each row from the ones before it. The first `oldShare` of the rows all carry the usual name, right or wrong. */
export function trial(make, oldShare, runs = 50) {
  let found = 0, others = 0, wrong = 0, usual = 0;
  for (let i = 0; i < runs; i++) {
    seed = i * 7919 + 13;
    const history = make().sort((a, b) => a.day - b.day);
    const seen = [];
    let named = 0;
    history.forEach((r, j) => {
      if (j < history.length * oldShare) return void seen.push({ ...r, payee: "usual", old: true });
      if (seen.length > 5 && named >= 2) {
        const pick = choose(seen, r, "usual");
        if (r.payee === "usual") usual++, (wrong += pick !== "usual");
        else others++, (found += pick === r.payee);
      }
      seen.push(r);
      named += r.payee !== "usual";
    });
  }
  return { found: found / others, wrong: usual ? wrong / usual : 0 };
}
const pct = (x) => `${(100 * x).toFixed(1)}%`;
for (const [name, make] of Object.entries(HISTORIES)) {
  const right = trial(make, 0), old = trial(make, 0.5);
  console.log(name.padEnd(34), "all labels right", pct(right.found), "wrong", pct(right.wrong), "| old half unsorted", pct(old.found), "wrong", pct(old.wrong));
}
