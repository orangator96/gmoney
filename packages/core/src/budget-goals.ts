/**
 * Goals, paydays and the suggested split (docs/specs/2026-12-24-envelopes, design/budgeting.md). All of it is
 * arithmetic on the rows; nothing is stored and nothing here writes.
 */
import { atLevel, cardAt, envelopeLeft, envelopeOf, envelopeWindow, habits, inUseSince, loadBudget, toDistribute, walkBudget, type BudgetFacts, type LineGoal } from "./budget.ts";
import type { Walked } from "./budget-walk.ts";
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

/**
 * Rows of one payee as something that repeats: its last `gaps` gaps all between `min` and `max` days, `spread` apart.
 * Rows within `together` days of the first of them are one time: a paycheck that arrived twice.
 */
function repeating(rows: { date: string; amount: number }[], gaps: number, min: number, max: number, spread: number, together = 0): Repeating | null {
  const byDay = new Map<string, number>();
  let first = "";
  for (const r of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
    if (!first || daysBetween(first, r.date) > together) first = r.date;
    byDay.set(first, (byDay.get(first) ?? 0) + r.amount);
  }
  const dates = [...byDay.keys()];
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
    .map((list) => repeating(list, 3, 5, 35, 4, 3))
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

// ---------- what the screen shows ----------

/** What an envelope has: below zero is negative, and one not in use has nothing. */
export const leftIn = (f: BudgetFacts, w: Walked, envelope: string) => (inUseSince(f, envelope) ? envelopeLeft(w, envelope) : 0);

/** A missing part whose fill was undone isn't missing any more. */
export const stillShort = (db: Db, g: StoredGoal) => (!g.moveId || q.get(db, "SELECT 1 FROM envelope_moves WHERE id = ?", g.moveId) ? g.owed : 0);

/** Each envelope's goal as a line of the view shows it, as of today whatever the period. */
export function lineGoals(db: Db, f: BudgetFacts, w: Walked): Map<string, LineGoal> {
  const stored = goals(db);
  if (!stored.size) return new Map();
  const pay = paydays(db, f.today);
  return new Map(
    [...stored].map(([id, g]) => {
      const goal = g.goal;
      const byDate = goal.kind === "by_date";
      // A goal by a date fills on paydays once there are any; the stored day is for when there are none.
      const onPayday = byDate ? pay.payers.length > 0 : goal.unit === "payday";
      return [
        id,
        {
          goal,
          auto: g.auto,
          each: byDate ? toPutIn(goal, Math.max(leftIn(f, w, id), 0), pay, f.today) : null,
          per: byDate ? (pay.next ? "paycheck" : "month") : null,
          next: !g.auto ? null : onPayday ? pay.next : g.nextOn,
          short: g.auto ? stillShort(db, g) : 0,
          overdue: goal.kind === "by_date" && f.today > monthEnd(goal.month),
        },
      ];
    }),
  );
}

// ---------- the suggested split ----------

export type SuggestReason = "negative" | "bill" | "everyday" | "goal" | "goal_date";

export interface Suggestion {
  /** The day the money should last until. */
  until: string;
  nextPayday: string | null;
  toDistribute: number;
  /**
   * The negative envelopes and cards first, each with all it is missing, which takes nothing from To distribute. Then what
   * comes out of it. `missing` is the part of `amount` that only fills what is negative, or what was already spent this
   * month in a category not in use.
   */
  items: { categoryId: string | null; accountId: string | null; name: string; amount: number; missing: number; reason: SuggestReason; due: string | null }[];
  /** Debt not covered yet: listed, with no amount suggested. */
  cards: { accountId: string; name: string; notCovered: number }[];
  /** What stays in To distribute. */
  left: number;
}

/** A week: how late a bill can be and still be expected. */
const LATE = 7;

/** Bills of an envelope due before a day: one payee at gaps of 25 to 35 days, 3 times or more. */
function billsDue(db: Db, f: BudgetFacts, envelope: string, today: string, until: string): { amount: number; due: string | null } {
  const rows = (f.spends.get(envelope) ?? []).filter((s) => s.amount > 0 && s.date <= today);
  const byPayee = new Map<string, { date: string; amount: number }[]>();
  for (const s of rows) {
    const payee = q.get(db, "SELECT payee_id FROM transactions WHERE id = ?", s.id)?.payee_id as string | null;
    if (payee) (byPayee.get(payee) ?? byPayee.set(payee, []).get(payee)!).push(s);
  }
  let amount = 0;
  let due: string | null = null;
  for (const list of byPayee.values()) {
    const bill = repeating(list, 2, 25, 35, 10);
    if (!bill) continue;
    const next = addDays(bill.last, bill.gap);
    if (next < until && next >= addDays(today, -LATE)) {
      amount += bill.amount;
      if (!due || next < due) due = next;
    }
  }
  return { amount, due };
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
  const w = walkBudget(f);
  const td = toDistribute(f, w);
  const all = envelopes(f);
  const stored = goals(db);
  const name = (id: string) => (f.settings.get(id)?.split ? `${f.byId.get(id)!.name}, other` : f.byId.get(id)!.name);
  // What each would have if it were in use: for one that isn't, this month's spending and refunds count once money is in.
  const month = monthStart(opts.today);
  const would = new Map(all.map((id) => [id, envelopeWindow(f, w, id, month, opts.today).amounts.available ?? 0]));
  const available = (id: string) => Math.max(would.get(id)!, 0);

  let left = Math.max(td, 0);
  const items = new Map<string, Suggestion["items"][number]>();
  /** What is suggested out of To distribute. */
  const suggested = (id: string) => (items.get(id)?.amount ?? 0) - (items.get(id)?.missing ?? 0);
  const add = (id: string, want: number, reason: SuggestReason) => {
    if (want <= 0) return;
    const item = items.get(id);
    // The first money in a category not in use: what it already lacks takes nothing more, what was refunded to it does.
    const fresh = !item && !inUseSince(f, id);
    const comes = fresh ? Math.max(would.get(id)!, 0) : 0;
    const missing = fresh ? Math.max(-would.get(id)!, 0) : 0;
    const amount = Math.min(Math.ceil(want / 500) * 500, left - comes);
    if (amount <= 0) return;
    left -= amount + comes;
    if (item) item.amount += amount;
    else items.set(id, { categoryId: id, accountId: null, name: name(id), amount: amount + missing, missing, reason, due: null });
  };
  for (const id of all) {
    const missing = -leftIn(f, w, id);
    if (missing > 0) items.set(id, { categoryId: id, accountId: null, name: name(id), amount: missing, missing, reason: "negative", due: null });
  }
  const accounts = [...f.accounts.values()].filter((a) => a.card);
  const overCards = accounts.flatMap((a) => {
    const { over } = cardAt(w, a.id);
    return over > 0 ? [{ categoryId: null, accountId: a.id, name: a.name, amount: over, missing: over, reason: "negative" as const, due: null }] : [];
  });
  // One filled automatically is left out.
  const open = all.filter((id) => !stored.get(id)?.auto);
  for (const id of open) {
    const bills = billsDue(db, f, id, opts.today, until);
    add(id, bills.amount - available(id), "bill");
    const item = items.get(id);
    if (item?.reason === "bill") item.due = bills.due;
  }
  for (const id of open) {
    if (stored.has(id)) continue;
    const { usual, everyday } = habits(f, id);
    if (everyday) add(id, Math.round((usual / 30.4) * daysBetween(opts.today, until)) - available(id) - suggested(id), "everyday");
  }
  for (const id of open) {
    const g = stored.get(id)?.goal;
    // A bill already suggested is part of what goes in each time, not on top of it.
    if (g?.kind === "every") add(id, g.amount - suggested(id), "goal");
  }
  for (const id of open) {
    const g = stored.get(id)?.goal;
    if (g?.kind === "by_date") add(id, toPutIn(g, available(id) + suggested(id), pay, opts.today), "goal_date");
  }

  return {
    until,
    nextPayday: pay.next,
    toDistribute: td,
    // The negative ones first, then the list's order.
    items: [...all.flatMap((id) => items.get(id) ?? []).filter((i) => i.reason === "negative"), ...overCards, ...all.flatMap((id) => items.get(id) ?? []).filter((i) => i.reason !== "negative")],
    cards: accounts
      .map((a) => ({ accountId: a.id, name: a.name, notCovered: Math.max((f.owed.get(a.id) ?? 0) - cardAt(w, a.id).left, 0) }))
      .filter((c) => c.notCovered > 0),
    left: td - (Math.max(td, 0) - left),
  };
}
