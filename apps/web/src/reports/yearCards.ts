/**
 * Which cards Year in review tells and with what numbers (docs/specs/2026-12-23-reports/year-in-review.md), as plain
 * functions over the year's report asked for by month with `detail`. Amounts are whole cents.
 */
import { dollars, type MoneyReport, type ReportLine } from "../api.ts";
import type { ReportList } from "./ReportTable.tsx";
import { monthsCounted } from "./ring.ts";

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The fewest months with counted rows that make a year worth telling. */
export const YEAR_MONTHS = 6;

const monthOf = (day: string) => Number(day.slice(5, 7)) - 1;

/**
 * The years that can be told, the latest first, from a report of all time by month. A month is counted when money came in
 * or went out in it.
 */
export function yearsToTell(report: Pick<MoneyReport, "periods">): number[] {
  const months = new Map<number, number>();
  for (const p of report.periods) if (p.in !== 0 || p.out !== 0) months.set(Number(p.from.slice(0, 4)), (months.get(Number(p.from.slice(0, 4))) ?? 0) + 1);
  return [...months].filter(([, n]) => n >= YEAR_MONTHS).map(([y]) => y).sort((a, b) => b - a);
}

/** A year's days: the current one up to today. */
export const yearDays = (year: number, today: string) => ({ from: `${year}-01-01`, to: year === Number(today.slice(0, 4)) ? today : `${year}-12-31` });

/** A piece of a card's line: words, or words with a list of transactions behind them. */
export type Said = string | { text: string; open: ReportList };

export interface Card {
  id: "opening" | "kept" | "month" | "spike" | "category";
  title: string;
  /** The large number, and what it opens. */
  cents?: number;
  open?: ReportList;
  line: Said[];
  /** A small chart, one value per month of the year. */
  chart?: { values: number[]; /** The month the card is about. */ marked?: number; of: string };
}

interface Subject {
  line: ReportLine;
  /** Its amount in each of the twelve months. */
  months: number[];
}

const NUMBERS = ["no", "one", "two", "three", "four", "five"];

export function yearCards(report: MoneyReport, today: string): Card[] {
  const year = Number(report.from.slice(0, 4));
  const list = (days: { from: string; to: string }, rest: Omit<ReportList, "from" | "to" | "accountIds">): ReportList => ({ from: days.from, to: days.to, accountIds: report.accountIds, ...rest });
  const whole = (rest: Parameters<typeof list>[1]) => list(report, rest);

  /** The report's twelve months, with nothing where it has no interval. */
  const byMonth = (values: number[]) => {
    const out: number[] = Array(12).fill(0);
    report.periods.forEach((p, i) => (out[monthOf(p.from)] = values[i] ?? 0));
    return out;
  };
  const ins = byMonth(report.periods.map((p) => p.in));
  const outs = byMonth(report.periods.map((p) => p.out));
  const days = (month: number) => {
    const p = report.periods.find((x) => monthOf(x.from) === month)!;
    return { from: p.from, to: p.to };
  };
  // Months with anything counted; the current one by its days so far.
  const months = report.periods.filter((p) => p.in !== 0 || p.out !== 0).reduce((sum, p) => sum + monthsCounted(p.from, p.to, today), 0);
  // Top categories, in the person's own order: a sort keeps it on a tie.
  const subjects: Subject[] = report.out.categories.filter((c) => c.parentId === null).map((line) => ({ line, months: byMonth(line.periods ?? []) }));
  const largest = subjects.filter((s) => s.line.total > 0).sort((a, b) => b.line.total - a.line.total);
  const categoryList = (s: Subject, month?: number) => list(month === undefined ? report : days(month), { categoryIds: [s.line.id!], counted: "out" });

  const cards: Card[] = [];
  const { in: came, out: went, net } = report.totals;
  if (came !== 0 || went !== 0) {
    const chart = { values: ins.map((v, m) => v - outs[m]!), of: "Kept" };
    if (net >= 0) {
      const share = came > 0 ? Math.round((net * 100) / came) : null;
      cards.push({ id: "kept", title: "You kept", cents: net, open: whole({ counted: "all" }), line: share === null ? [] : [`${share}% of the `, { text: dollars(came), open: whole({ counted: "in" }) }, " that came in."], chart });
    } else {
      cards.push({
        id: "kept",
        title: "You spent more than came in",
        cents: -net,
        open: whole({ counted: "all" }),
        line: came > 0 ? [`${Math.round((-net * 100) / came)}% more than the `, { text: dollars(came), open: whole({ counted: "in" }) }, " that came in."] : ["Nothing came in."],
        chart,
      });
    }
  }

  const big = outs.indexOf(Math.max(...outs));
  if (outs[big]! > 0) {
    // Furthest above its own monthly average; the larger amount on a tie.
    const above = subjects
      .map((s) => ({ s, over: s.months[big]! - (months > 0 ? s.line.total / months : 0) }))
      // Money went to it that month: with more refunds than spending in the year, nothing is above its average.
      .filter((x) => x.over > 0 && x.s.months[big]! > 0)
      .sort((a, b) => b.over - a.over || b.s.months[big]! - a.s.months[big]!)
      .slice(0, 2)
      .map((x) => x.s);
    const sum = above.reduce((a, s) => a + s.months[big]!, 0);
    const named = above.flatMap<Said>((s, i) => [...(i ? [" and "] : []), { text: s.line.name, open: categoryList(s, big) }]);
    cards.push({
      id: "month",
      title: `${MONTH_NAMES[big]} was the big one`,
      cents: outs[big],
      open: list(days(big), { counted: "out" }),
      line: above.length ? [...named, ` ${above.length > 1 ? "were" : "was"} ${dollars(sum)} of it.`] : [],
      chart: { values: outs, marked: big, of: "Money out" },
    });
  }

  let spike: { s: Subject; month: number; share: number } | null = null;
  for (const s of largest) {
    // At least 3% of money out, and a quarter of its year in one month. Largest first, so a tie keeps the larger.
    if (went <= 0 || s.line.total * 100 < went * 3) continue;
    const month = s.months.indexOf(Math.max(...s.months));
    const share = s.months[month]! / s.line.total;
    if (share >= 0.25 && (!spike || share > spike.share)) spike = { s, month, share };
  }
  if (spike) {
    const { s, month } = spike;
    cards.push({
      id: "spike",
      title: `You spent on ${s.line.name}`,
      cents: s.line.total,
      open: categoryList(s),
      line: ["The most in one month was ", { text: dollars(s.months[month]!), open: categoryList(s, month) }, `, in ${MONTH_NAMES[month]}.`],
      chart: { values: s.months, marked: month, of: s.line.name },
    });
  }

  // The second largest, since the largest is usually the home; the third when the card before has it.
  const next = largest.slice(1).find((s) => s !== spike?.s);
  if (next) {
    cards.push({
      id: "category",
      title: `${next.line.name} came to`,
      cents: next.line.total,
      open: categoryList(next),
      line: months > 0 ? [`About ${dollars(Math.round(next.line.total / months))} a month.`] : [],
      chart: { values: next.months, of: next.line.name },
    });
  }

  const uncategorized = report.out.uncategorized?.total ?? 0;
  const count = NUMBERS[cards.length + 1]!;
  const soFar = year === Number(today.slice(0, 4)) && today < `${year}-12-25`;
  cards.unshift({
    id: "opening",
    title: `Your ${year}${soFar ? " so far" : ""}, in ${count} ${cards.length ? "pictures" : "picture"}`,
    line: [
      "I kept the receipts.",
      ...(went > 0 && uncategorized * 10 > went
        ? [" ", { text: `${dollars(uncategorized)} of what went out`, open: whole({ categoryIds: ["uncategorized"], counted: "out" }) }, " has no category yet."]
        : []),
    ],
  });
  return cards;
}
