/**
 * Goals, paydays and the suggested split (docs/specs/2026-12-24-envelopes, design/budgeting.md). All of it is
 * arithmetic on the rows; nothing is stored and nothing here writes.
 */
import { atLevel, cardAt, envelopeOf, envelopeRaw, loadBudget, toDistribute, usualMonth, walkCards, type BudgetFacts } from "./budget.ts";
import { subtreeIds } from "./categories.ts";
import { q, type Db } from "./db.ts";
import { addDays, monthEnd, monthStart } from "./report-dates.ts";

export type Goal =
  | { kind: "every"; amount: number; n: number | null; unit: "day" | "week" | "month" | "payday" }
  | { kind: "by_date"; amount: number; month: string; after: "hide" | "again" };

/** A goal as it is kept on a category, with what the daily run remembers about it. */
export interface StoredGoal {
  goal: Goal;
  since: string | null;
  doneOn: string | null;
  auto: boolean;
  nextOn: string | null;
  payday: string | null;
  owed: number;
  moveId: string | null;
}

export function goals(db: Db): Map<string, StoredGoal> {
  return new Map(
    q.all(db, "SELECT * FROM category_budgets WHERE goal_kind IS NOT NULL").map((r) => [
      r.category_id as string,
      {
        goal:
          r.goal_kind === "by_date"
            ? { kind: "by_date", amount: r.goal_amount as number, month: r.goal_month as string, after: r.goal_after as "hide" | "again" }
            : { kind: "every", amount: r.goal_amount as number, n: r.goal_n as number | null, unit: r.goal_unit as "day" },
        since: r.goal_since as string | null,
        doneOn: r.goal_done_on as string | null,
        auto: !!r.auto,
        nextOn: r.auto_next_on as string | null,
        payday: r.auto_payday as string | null,
        owed: r.auto_owed as number,
        moveId: r.auto_move_id as string | null,
      },
    ]),
  );
}

const DAY = 86_400_000;
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** The same day some months on, or the month's last day when it is shorter. */
export function addMonths(day: string, n: number): string {
  const first = monthStart(day, n);
  const end = monthEnd(day, n);
  const at = addDays(first, Number(day.slice(8)) - 1);
  return at > end ? end : at;
}

// ---------- repeating money ----------

interface Repeating {
  /** The dates it came, oldest first. */
  dates: string[];
  /** The usual days between. */
  gap: number;
  last: string;
  amount: number;
}

const middle = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;

/** Rows of one payee as something that repeats: its last `gaps` gaps all between `min` and `max` days, `spread` apart. */
function repeating(rows: { date: string; amount: number }[], gaps: number, min: number, max: number, spread: number): Repeating | null {
  const byDay = new Map<string, number>();
  for (const r of rows) byDay.set(r.date, (byDay.get(r.date) ?? 0) + r.amount);
  const dates = [...byDay.keys()].sort();
  if (dates.length < gaps + 1) return null;
  const between = dates.slice(-gaps - 1).slice(1).map((d, i) => daysBetween(dates[dates.length - gaps - 1 + i]!, d));
  if (between.some((g) => g < min || g > max) || Math.max(...between) - Math.min(...between) > spread) return null;
  const last = dates.at(-1)!;
  return { dates, gap: middle(between), last, amount: byDay.get(last)! };
}

export interface Paydays {
  /** Who pays on a rhythm, each with when. */
  payers: Repeating[];
  /** The first expected from today on, or null when none is known. */
  next: string | null;
}

/** Money that came from one payee at similar gaps: the last 3 gaps within 4 days of each other. Nobody is asked. */
export function paydays(db: Db, today: string): Paydays {
  const rows = q.all(
    db,
    `SELECT t.payee_id AS payee, t.date, t.amount FROM transactions t JOIN accounts a ON a.id = t.account_id
     WHERE t.deleted = 0 AND t.amount > 0 AND t.payee_id IS NOT NULL AND t.transfer_peer_id IS NULL AND t.is_starting_balance = 0
       AND a.on_budget = 1 AND a.type NOT IN ('credit', 'loan') AND t.date <= ? AND t.date >= ?`,
    today,
    addDays(today, -400),
  );
  const byPayee = new Map<string, { date: string; amount: number }[]>();
  for (const r of rows) (byPayee.get(r.payee as string) ?? byPayee.set(r.payee as string, []).get(r.payee as string)!).push({ date: r.date as string, amount: r.amount as number });
  const payers = [...byPayee.values()]
    .map((list) => repeating(list, 3, 5, 35, 4))
    // One that missed two paydays has stopped.
    .filter((p): p is Repeating => !!p && daysBetween(p.last, today) <= 2 * p.gap);
  const next = payers.map((p) => upcoming(p, today)).sort()[0] ?? null;
  return { payers, next };
}

/** The payer's next payday after its last one that isn't before today. */
function upcoming(p: Repeating, today: string): string {
  let day = addDays(p.last, p.gap);
  while (day < today) day = addDays(day, p.gap);
  return day;
}

/** The paydays after today and up to a day, as the earliest payer's rhythm has them. */
export function paydaysAfter(p: Paydays, today: string, through: string): number {
  const first = [...p.payers].sort((a, b) => upcoming(a, today).localeCompare(upcoming(b, today)))[0];
  if (!first) return 0;
  let n = 0;
  for (let day = upcoming(first, today); day <= through; day = addDays(day, first.gap)) if (day > today) n++;
  return n;
}

/** What to put in now for an amount needed by the end of a month: what's missing over the paydays left, this one too. */
export function toPutIn(goal: Extract<Goal, { kind: "by_date" }>, available: number, p: Paydays, today: string): number {
  const end = monthEnd(goal.month);
  const missing = goal.amount - available;
  if (today > end || missing <= 0) return 0;
  let left = 1 + paydaysAfter(p, today, end);
  if (!p.next) {
    left = 0;
    for (let m = monthStart(today); m <= goal.month; m = monthStart(m, 1)) left++;
  }
  return Math.ceil(missing / Math.max(left, 1));
}

// ---------- usual spending ----------

export interface Usual {
  month: number;
  day: number;
  /** At least 3 purchases in a usual month. */
  everyday: boolean;
  /** "About 16 days": how long what's available lasts, for an everyday envelope with 3 full months of history. */
  daysLeft: number | null;
}

export function usual(f: BudgetFacts, db: Db, envelope: string): Usual {
  const rows = f.spends.get(envelope) ?? [];
  const month = usualMonth(f, envelope, new Set(subtreeIds(db, envelope)));
  const counts = [1, 2, 3, 4, 5, 6].map((n) => {
    const from = monthStart(f.today, -n);
    const to = monthEnd(f.today, -n);
    return rows.filter((s) => s.amount > 0 && s.date >= from && s.date <= to).length;
  });
  counts.sort((a, b) => a - b);
  const everyday = (counts[2]! + counts[3]!) / 2 >= 3;
  const perDay = month / 30.4;
  const history = rows.some((s) => s.date < monthStart(f.today, -2));
  const available = Math.max(envelopeRaw(f, envelope), 0);
  return { month, day: perDay, everyday, daysLeft: everyday && history && perDay > 0 ? Math.floor(available / perDay) : null };
}

// ---------- the suggested split ----------

export type SuggestReason = "bill" | "everyday" | "goal" | "goal_date";

export interface Suggestion {
  /** The day the money should last until. */
  until: string;
  nextPayday: string | null;
  toDistribute: number;
  items: { categoryId: string; name: string; amount: number; reason: SuggestReason }[];
  /** Debt not covered yet: listed, with no amount suggested. */
  cards: { accountId: string; name: string; notCovered: number }[];
  /** What stays in To distribute. */
  left: number;
}

/** A week: how late a bill can be and still be expected. */
const LATE = 7;

/** Bills of an envelope due before a day: one payee at gaps of 25 to 35 days, 3 times or more. */
function billsDue(db: Db, f: BudgetFacts, envelope: string, today: string, until: string): number {
  const rows = (f.spends.get(envelope) ?? []).filter((s) => s.amount > 0 && s.date <= today);
  const byPayee = new Map<string, { date: string; amount: number }[]>();
  for (const s of rows) {
    const payee = q.get(db, "SELECT payee_id FROM transactions WHERE id = ?", s.id)?.payee_id as string | null;
    if (payee) (byPayee.get(payee) ?? byPayee.set(payee, []).get(payee)!).push(s);
  }
  let due = 0;
  for (const list of byPayee.values()) {
    const bill = repeating(list, 2, 25, 35, 10);
    if (!bill) continue;
    const next = addDays(bill.last, bill.gap);
    if (next < until && next >= addDays(today, -LATE)) due += bill.amount;
  }
  return due;
}

/** The envelopes a person can put money in, in the list's order. */
export function envelopes(f: BudgetFacts): string[] {
  return f.categories.filter((c) => c.visible && atLevel(f, c.id) && envelopeOf(f, c.id) === c.id).map((c) => c.id);
}

export function suggestSplit(db: Db, opts: { today: string; until?: string }): Suggestion {
  const f = loadBudget(db, opts.today);
  const pay = paydays(db, opts.today);
  const after = pay.next && pay.next > opts.today ? pay.next : pay.payers.map((p) => addDays(upcoming(p, opts.today), p.gap)).sort()[0];
  const until = opts.until && opts.until > opts.today ? opts.until : (after ?? addDays(opts.today, 30));
  const cards = walkCards(f);
  const td = toDistribute(f, cards);
  const all = envelopes(f);
  const stored = goals(db);
  const name = (id: string) => (f.settings.get(id)?.split ? `${f.byId.get(id)!.name}, other` : f.byId.get(id)!.name);
  const available = (id: string) => Math.max(envelopeRaw(f, id), 0);

  let left = Math.max(td, 0);
  const items = new Map<string, Suggestion["items"][number]>();
  const suggested = (id: string) => items.get(id)?.amount ?? 0;
  const add = (id: string, want: number, reason: SuggestReason) => {
    if (want <= 0) return;
    const amount = Math.min(Math.ceil(want / 500) * 500, left);
    if (amount <= 0) return;
    left -= amount;
    const item = items.get(id);
    if (item) item.amount += amount;
    else items.set(id, { categoryId: id, name: name(id), amount, reason });
  };
  // One filled automatically is left out.
  const open = all.filter((id) => !stored.get(id)?.auto);
  for (const id of open) add(id, billsDue(db, f, id, opts.today, until) - available(id), "bill");
  for (const id of open) {
    if (stored.has(id)) continue;
    const u = usual(f, db, id);
    if (u.everyday) add(id, Math.round(u.day * daysBetween(opts.today, until)) - available(id) - suggested(id), "everyday");
  }
  for (const id of open) {
    const g = stored.get(id)?.goal;
    if (g?.kind === "every") add(id, g.amount, "goal");
  }
  for (const id of open) {
    const g = stored.get(id)?.goal;
    if (g?.kind === "by_date") add(id, toPutIn(g, available(id) + suggested(id), pay, opts.today), "goal_date");
  }

  return {
    until,
    nextPayday: pay.next,
    toDistribute: td,
    items: all.flatMap((id) => items.get(id) ?? []),
    cards: [...f.accounts.values()]
      .filter((a) => a.card)
      .map((a) => ({ accountId: a.id, name: a.name, notCovered: Math.max((f.owed.get(a.id) ?? 0) - cardAt(cards.get(a.id)).left, 0) }))
      .filter((c) => c.notCovered > 0),
    left: td - (Math.max(td, 0) - left),
  };
}
