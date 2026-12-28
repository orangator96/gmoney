/**
 * The daily run: handle goals with a date that were spent, then fill the goals that are filled automatically. An
 * action of its own, run by the server, never part of an import (docs/specs/2026-12-24-envelopes, "Filling
 * automatically").
 */
import { envelopeWindow, inUseSince, loadBudget, toDistribute, walkBudget, type BudgetFacts } from "./budget.ts";
import type { Walked } from "./budget-walk.ts";
import { adjust, keepingEnvelopes, put, setCategory } from "./budget-commands.ts";
import { addMonths, daysBetween, envelopes, goals, leftIn, paydays, stillShort, toPutIn, type Paydays, type StoredGoal } from "./budget-goals.ts";
import { listCategories, setCategoryHidden } from "./categories.ts";
import { q } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { addDays, monthStart } from "./report-dates.ts";

export interface FillResult {
  /** The action to undo, or null when nothing was moved, hidden or moved on. */
  actionId: string | null;
  filled: number;
  spent: string[];
}

/** Whether a goal with a date has been spent since it was set and last handled. */
function isSpent(f: BudgetFacts, w: Walked, envelope: string, g: StoredGoal): boolean {
  if (g.goal.kind !== "by_date") return false;
  const bought = (f.spends.get(envelope) ?? []).filter((s) => s.amount > 0 && s.date >= (g.since ?? "") && s.date > (g.doneOn ?? "") && s.date <= f.today);
  if (!bought.length) return false;
  const total = bought.reduce((n, s) => n + s.amount, 0);
  return total * 10 >= g.goal.amount * 9 || (!!inUseSince(f, envelope) && leftIn(f, w, envelope) <= 0 && bought.some((s) => s.date >= (g.goal as { month: string }).month));
}

/** The day after `from` that is next on the goal's rhythm. */
function following(goal: StoredGoal["goal"], from: string): string {
  if (goal.kind === "by_date") return monthStart(from, 1);
  if (goal.unit === "month") return addMonths(from, goal.n!);
  return addDays(from, goal.n! * (goal.unit === "week" ? 7 : 1));
}

/** The newest payday income that may set off a fill: after the last one by at least half the usual gap. */
function newPayday(pay: Paydays, last: string | null): string | null {
  const due = pay.payers.filter((p) => !last || daysBetween(last, p.last) >= p.gap / 2);
  return due.map((p) => p.last).sort().at(-1) ?? null;
}

interface Due {
  id: string;
  /** What it should get now. */
  want: number;
  /** What the run remembers if it moves nothing. */
  patch: Record<string, string | number | null>;
  /** Whether a missing part is paid later: an amount every so often only. */
  keeps: boolean;
}

function due(ledger: Ledger, f: BudgetFacts, w: Walked, pay: Paydays, envelope: string, g: StoredGoal): Due | null {
  const today = f.today;
  const goal = g.goal;
  const available = Math.max(leftIn(f, w, envelope), 0);
  const owed = stillShort(ledger.db, g);
  const patch: Due["patch"] = {};
  let want: number | null = null;
  const onPayday = goal.kind === "every" ? goal.unit === "payday" : pay.payers.length > 0;
  const amount = () => (goal.kind === "every" ? goal.amount : toPutIn(goal, available, pay, today));
  if (onPayday) {
    const payday = newPayday(pay, g.payday);
    if (payday) {
      want = amount();
      patch.auto_payday = payday;
    }
  } else if (g.nextOn && today >= g.nextOn) {
    want = amount();
    // Switched off and on, or its rhythm changed, on a day already filled: that day isn't filled twice.
    const filled = q.get(ledger.db, "SELECT 1 FROM envelope_moves WHERE kind = 'auto' AND to_category_id = ? AND date >= ?", envelope, today);
    if (filled) want = null;
    let next = g.nextOn;
    // Days missed fill once.
    while (next <= today) next = following(goal, filled ? today : next);
    patch.auto_next_on = next;
  }
  const keeps = goal.kind === "every";
  if (want !== null || patch.auto_next_on) {
    // A new fill replaces what was still missing from the one before.
    return { id: envelope, want: want ?? 0, patch: want === null ? patch : { ...patch, auto_owed: 0, auto_move_id: null }, keeps };
  }
  return keeps && owed > 0 ? { id: envelope, want: owed, patch: {}, keeps } : null;
}

export function runBudgetFill(ledger: Ledger, today: string): FillResult {
  const none: FillResult = { actionId: null, filled: 0, spent: [] };
  if (!goals(ledger.db).size || !loadBudget(ledger.db, today).running) return none;
  return ledger.transaction(
    () => {
      const actionId = ledger.id();
      const result: FillResult = { actionId: null, filled: 0, spent: [] };
      // What the run remembers is written outside the action, so undoing a fill doesn't fill the same day again.
      const remember = (id: string, patch: Record<string, string | number | null>) => {
        ledger.setAction(null);
        setCategory(ledger, id, patch);
      };
      const act = () => {
        ledger.setAction(actionId);
      };

      let f = loadBudget(ledger.db, today);
      let w = walkBudget(f);
      for (const [id, g] of goals(ledger.db)) {
        if (!f.byId.has(id) || !isSpent(f, w, id, g) || g.goal.kind !== "by_date") continue;
        remember(id, { goal_done_on: today, auto_owed: 0, auto_move_id: null });
        result.spent.push(id);
        // "Other" can't be hidden on its own: the goal goes, and what it has returns to To distribute.
        const other = !!f.settings.get(id)?.split;
        if (g.goal.after === "again") {
          act();
          setCategory(ledger, id, { goal_month: addMonths(g.goal.month, 12) });
        } else if (other) {
          act();
          adjust(ledger, { categoryId: id }, -Math.max(leftIn(f, w, id), 0), undefined, today);
          setCategory(ledger, id, { goal_kind: null, goal_amount: null, goal_month: null, goal_after: null, goal_since: null, auto: 0 });
        } else {
          const c = listCategories(ledger.db).find((x) => x.id === id)!;
          // Already hidden: nothing is written, so there is nothing to undo.
          if (c.visible) {
            act();
            keepingEnvelopes(ledger, () => setCategoryHidden(ledger, { id, version: c.version, hidden: true }));
          }
        }
        f = loadBudget(ledger.db, today);
        w = walkBudget(f);
      }

      const pay = paydays(ledger.db, today);
      const stored = goals(ledger.db);
      let money = Math.max(toDistribute(f, w), 0);
      // Down the list in its order, never making To distribute negative.
      for (const id of envelopes(f)) {
        const g = stored.get(id);
        if (!g?.auto || result.spent.includes(id)) continue;
        const d = due(ledger, f, w, pay, id, g);
        if (!d) continue;
        // What only covers a negative envelope takes nothing from To distribute, so it can all go in at once.
        // For a category not in use that is what was spent in it this month, which counts once money is in.
        const would = inUseSince(f, id) ? leftIn(f, w, id) : (envelopeWindow(f, w, id, monthStart(today), today).amounts.available ?? 0);
        const missing = Math.max(-would, 0);
        let amount = money > 0 ? Math.min(d.want, money + missing) : 0;
        let moveId: string | null = null;
        // Putting a category in use can take more than the amount (a refund filed there this month), so look at what
        // became of To distribute, and put in less if it went below zero.
        while (amount > 0) {
          ledger.db.exec("SAVEPOINT fill");
          act();
          const tried = ledger.id();
          put(ledger, null, { categoryId: id }, amount, today, "auto", tried);
          const short = -toDistribute(loadBudget(ledger.db, today));
          if (short <= 0) {
            ledger.db.exec("RELEASE fill");
            moveId = tried;
            break;
          }
          ledger.db.exec("ROLLBACK TO fill; RELEASE fill");
          amount -= short;
        }
        // A goal by a date keeps it only to say so: its later amounts rise by themselves.
        const short = d.want - Math.max(amount, 0);
        const patch = { ...d.patch };
        if (moveId) Object.assign(patch, { auto_owed: short, auto_move_id: short > 0 ? moveId : null });
        else if ("auto_owed" in patch) patch.auto_owed = short;
        if (Object.keys(patch).length) remember(id, patch);
        if (!moveId) continue;
        result.filled++;
        f = loadBudget(ledger.db, today);
        w = walkBudget(f);
        // Read again: what went into a negative envelope took nothing from it.
        money = Math.max(toDistribute(f, w), 0);
      }
      result.actionId = q.get(ledger.db, "SELECT 1 FROM events WHERE action_id = ? LIMIT 1", actionId) ? actionId : null;
      return result;
    },
    { actor: "system" },
  );
}
