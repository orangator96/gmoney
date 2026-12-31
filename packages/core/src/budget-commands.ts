/**
 * The budget's commands, and the one rule for when envelopes change: moving, merging, deleting or hiding a category,
 * changing a level, or deleting or switching an account can change what an envelope counts, so each of those writes an
 * `adjust` move in its own action for whatever the change shouldn't have moved (design/budgeting.md).
 */
import {
  atLevel, budgetRow, cardAt, categoryBudgets, cardAvailable, cardCanUse, endKey, envelopeLeft, envelopeOf, envelopeWindow, inUseSince, lastMoveId, loadBudget, toDistribute, usedEnvelopes, walkBudget,
  type BudgetFacts, type BudgetMove, type MoveEnd, type MoveKind,
} from "./budget.ts";
import { paydays, type Goal } from "./budget-goals.ts";
import type { Walked } from "./budget-walk.ts";
import { createCategory, listCategories, subtreeIds } from "./categories.ts";
import { q, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { reportDay } from "./report.ts";
import { addDays, monthStart } from "./report-dates.ts";
import { CommandError, ConflictError, type Command } from "./types.ts";

type Cmd<T extends Command["type"]> = Extract<Command, { type: T }>;

const serverDay = (ledger: Ledger) => ledger.now().slice(0, 10);
const running = (ledger: Ledger) => budgetRow(ledger.db)?.style === "envelopes";

function requireRunning(ledger: Ledger) {
  if (!running(ledger)) throw new CommandError("Budgeting hasn't started", "no_budget");
}

/** A move is dated the day it is made. The person's day can be one off the server's, and no further. */
function moveDay(ledger: Ledger, value: unknown): string {
  const day = reportDay(value, "date");
  const now = serverDay(ledger);
  if (day < addDays(now, -1) || day > addDays(now, 1)) throw new CommandError("Money is moved today, not on another date");
  return day;
}

/** Refused when money has moved since the caller looked, so it can't be moved twice. */
function requireNewest(ledger: Ledger, seen: string | null | undefined) {
  const newest = lastMoveId(ledger.db);
  if ((seen ?? null) !== newest) throw new ConflictError({ lastMoveId: newest });
}

function requireCents(v: unknown) {
  if (!Number.isSafeInteger(v) || (v as number) <= 0) throw new CommandError("Enter an amount above zero");
}

// ---------- rows ----------

const COLUMNS = { split: 0, used_from: null, used_on: null, level_since: null, goal_kind: null, goal_amount: null, goal_n: null, goal_unit: null, goal_month: null, goal_after: null, goal_since: null, goal_done_on: null, auto: 0, auto_next_on: null, auto_payday: null, auto_owed: 0, auto_move_id: null };

/** Change what is kept about a category, adding its row if it has none. */
export function setCategory(ledger: Ledger, categoryId: string, patch: Partial<Record<keyof typeof COLUMNS, string | number | null>>) {
  const row = q.get(ledger.db, "SELECT * FROM category_budgets WHERE category_id = ?", categoryId);
  if (!row) {
    const now = ledger.now();
    ledger.insertRow("category_budgets", { category_id: categoryId, ...COLUMNS, ...patch, version: 1, created_at: now, updated_at: now }, "budget.envelope_added", {}, { pk: "category_id" });
    return;
  }
  const changed = Object.fromEntries(Object.entries(patch).filter(([k, v]) => row[k] !== v));
  if (Object.keys(changed).length) ledger.updateRow("category_budgets", categoryId, changed, "budget.envelope_updated", { pk: "category_id" });
}

function writeMove(ledger: Ledger, from: MoveEnd, to: MoveEnd, amount: number, date: string, kind: MoveKind, createdAt = ledger.now(), id = ledger.id()) {
  const ends = (e: MoveEnd, side: "from" | "to") => ({
    [`${side}_category_id`]: e && "categoryId" in e ? e.categoryId : null,
    [`${side}_account_id`]: e && "accountId" in e ? e.accountId : null,
  });
  ledger.insertRow("envelope_moves", { id, date, amount, ...ends(from, "from"), ...ends(to, "to"), kind, created_at: createdAt }, "budget.money_moved");
}

/** Write the move that changes what an envelope or card has by `delta`, against To distribute. */
export function adjust(ledger: Ledger, end: MoveEnd, delta: number, createdAt?: string, date = serverDay(ledger)) {
  if (delta > 0) writeMove(ledger, null, end, delta, date, "adjust", createdAt);
  else if (delta < 0) writeMove(ledger, end, null, -delta, date, "adjust", createdAt);
}

// ---------- starting and stopping ----------

/**
 * gmoney writes the start itself, the first time a household is opened: nobody is asked, and it isn't an action that can
 * be undone. A card's balance by then is card debt. The day is the one before the server's, as for a card that joins.
 */
export function ensureBudget(ledger: Ledger) {
  if (budgetRow(ledger.db)) return;
  ledger.transaction(
    () => {
      const now = ledger.now();
      ledger.insertRow("budget", { id: "budget", style: "envelopes", start_date: addDays(serverDay(ledger), -1), started_at: now, budgeting_on: null, version: 1, created_at: now, updated_at: now }, "budget.started");
    },
    { actor: "system" },
  );
}

/** Every envelope gives what it has to To distribute and stops being in use; what cards have, and their debt, stays. */
export function stopBudget(ledger: Ledger) {
  requireRunning(ledger);
  const budget = budgetRow(ledger.db)!;
  if (!budget.budgeting_on && !q.get(ledger.db, "SELECT 1 FROM category_budgets WHERE used_from IS NOT NULL")) throw new CommandError("Nothing is allocated");
  keepingEnvelopes(
    ledger,
    () => {
      for (const c of q.all(ledger.db, "SELECT category_id FROM category_budgets")) setCategory(ledger, c.category_id as string, { used_from: null, used_on: null, auto: 0, auto_next_on: null, auto_payday: null, auto_owed: 0, auto_move_id: null });
      ledger.updateRow("budget", "budget", { budgeting_on: null }, "budget.stopped");
    },
    { stopping: true },
  );
  return { stopped: true };
}

// ---------- moving money ----------

/** The end as it is stored: a category end is its envelope, a card end is a card. */
function resolveEnd(f: BudgetFacts, e: MoveEnd): MoveEnd {
  if (e === null || e === undefined) return null;
  if ("accountId" in e) {
    if (!f.accounts.get(e.accountId)?.card) throw new CommandError("Only a card has a payment envelope");
    return { accountId: e.accountId };
  }
  const envelope = typeof e.categoryId === "string" ? envelopeOf(f, e.categoryId) : null;
  if (!envelope) throw new CommandError("Unknown envelope");
  return { categoryId: envelope };
}

const sameEnd = (a: MoveEnd, b: MoveEnd) => JSON.stringify(a) === JSON.stringify(b);

/** An envelope or a card can't give more than it has available. To distribute can: it goes below zero. */
function requireAvailable(ledger: Ledger, f: BudgetFacts, from: MoveEnd, amount: number, date: string) {
  if (!from) return;
  const w = walkBudget(f);
  if ("categoryId" in from) {
    if (amount > Math.max(envelopeLeft(w, from.categoryId), 0)) throw new CommandError("The envelope doesn't have that much", "not_enough");
    return;
  }
  const after = walkBudget(f, [{ id: "", date, amount, from, to: null, kind: "move", createdAt: ledger.now() }]);
  const moreOver = (after.cards.get(from.accountId) ?? []).some((d) => d.over > cardAt(w, from.accountId, d.date).over);
  if (amount > Math.max(cardAvailable(w, from.accountId), 0) || moreOver) throw new CommandError("The card doesn't have that much available", "not_enough");
}

/** A card can't get more than it can use: what it is over, and what it owes beyond what is set aside. */
function requireUse(f: BudgetFacts, amounts: { to: MoveEnd; amount: number }[]) {
  const w = walkBudget(f);
  const cards = new Map<string, number>();
  for (const a of amounts) if (a.to && "accountId" in a.to) cards.set(a.to.accountId, (cards.get(a.to.accountId) ?? 0) + a.amount);
  for (const [id, amount] of cards) if (amount > cardCanUse(f, w, id)) throw new CommandError("That is more than the card owes", "not_enough");
}

/**
 * The first money put in a category puts it in use, from the first of that month, or the start when that is later. It
 * begins with nothing but its spending since then, so moves that already point into it are evened out.
 */
function putInUse(ledger: Ledger, envelope: string, date: string) {
  const f = loadBudget(ledger.db, date);
  if (inUseSince(f, envelope)) return;
  const month = monthStart(date);
  const usedFrom = month > f.startDate! ? month : f.startDate! < date ? f.startDate! : date;
  const counted = (f.envelopeMoves.get(envelope) ?? []).reduce((n, t) => (t.move.date >= usedFrom ? n + t.sign * t.move.amount : n), 0);
  setCategory(ledger, envelope, { used_from: usedFrom, used_on: date });
  adjust(ledger, { categoryId: envelope }, -counted, undefined, date);
}

export function put(ledger: Ledger, from: MoveEnd, to: MoveEnd, amount: number, date: string, kind: MoveKind, id?: ReturnType<Ledger["id"]>) {
  if (to && "categoryId" in to) putInUse(ledger, to.categoryId, date);
  if (to && !budgetRow(ledger.db)!.budgeting_on) ledger.updateRow("budget", "budget", { budgeting_on: date }, "budget.budgeting");
  writeMove(ledger, from, to, amount, date, kind, ledger.now(), id);
}

function requireShown(f: BudgetFacts, to: MoveEnd) {
  if (to && "categoryId" in to && !f.byId.get(to.categoryId)!.visible) throw new CommandError("Show the category before putting money in it");
}

export function moveMoney(ledger: Ledger, cmd: Cmd<"moveMoney">) {
  requireRunning(ledger);
  requireNewest(ledger, cmd.lastMoveId);
  requireCents(cmd.amount);
  const date = moveDay(ledger, cmd.date);
  const f = loadBudget(ledger.db, date);
  const from = resolveEnd(f, cmd.from);
  const to = resolveEnd(f, cmd.to);
  if (sameEnd(from, to)) throw new CommandError("Choose two different places");
  requireShown(f, to);
  requireAvailable(ledger, f, from, cmd.amount, date);
  requireUse(f, [{ to, amount: cmd.amount }]);
  put(ledger, from, to, cmd.amount, date, "move");
  return { lastMoveId: lastMoveId(ledger.db) };
}

/** What the person typed beside an envelope or card: what it had when the period began and what was put in since. */
function allocatedSince(f: BudgetFacts, w: Walked, end: MoveEnd, from: string): number {
  const key = endKey(f, end);
  if (!key) return 0;
  if ("envelope" in key) return envelopeWindow(f, w, key.envelope, from, f.today).amounts.allocated ?? 0;
  const paid = (w.cards.get(key.card) ?? []).reduce((n, d) => (d.date >= from ? n + d.paid : n), 0);
  return cardAvailable(w, key.card) + paid;
}

/** What typing in the list does: one move for the difference. */
export function setAllocated(ledger: Ledger, cmd: Cmd<"setAllocated">) {
  requireRunning(ledger);
  requireNewest(ledger, cmd.lastMoveId);
  if (!Number.isSafeInteger(cmd.allocated)) throw new CommandError("Enter an amount");
  const date = moveDay(ledger, cmd.date);
  const windowFrom = reportDay(cmd.windowFrom, "windowFrom");
  if (windowFrom > date) throw new CommandError("A period can't start after it ends", "bad_query");
  const f = loadBudget(ledger.db, date);
  const to = resolveEnd(f, cmd.to);
  if (!to) throw new CommandError("Unknown envelope");
  const difference = cmd.allocated - allocatedSince(f, walkBudget(f), to, windowFrom);
  if (difference > 0) {
    requireShown(f, to);
    requireUse(f, [{ to, amount: difference }]);
    put(ledger, null, to, difference, date, "move");
  } else if (difference < 0) {
    requireAvailable(ledger, f, to, -difference, date);
    put(ledger, to, null, -difference, date, "move");
  }
  return { lastMoveId: lastMoveId(ledger.db) };
}

export function distribute(ledger: Ledger, cmd: Cmd<"distribute">) {
  requireRunning(ledger);
  requireNewest(ledger, cmd.lastMoveId);
  if (!Array.isArray(cmd.amounts)) throw new CommandError("Say what goes where");
  const date = moveDay(ledger, cmd.date);
  const f = loadBudget(ledger.db, date);
  const amounts = cmd.amounts.map((a) => {
    requireCents(a?.amount);
    const to = resolveEnd(f, a.to);
    if (!to) throw new CommandError("Unknown envelope");
    requireShown(f, to);
    return { to, amount: a.amount };
  });
  requireUse(f, amounts);
  for (const a of amounts) put(ledger, null, a.to, a.amount, date, "distribute");
  return { lastMoveId: lastMoveId(ledger.db) };
}

// ---------- above the envelopes ----------

/**
 * Give rows filed on a group a category of their own, new or existing, and allocate money to it, as one action. Each row
 * is checked and recategorized as by hand (`recategorize`).
 */
export function settleRows(ledger: Ledger, cmd: Cmd<"settleRows">, recategorize: (row: { id: string; version: number }, from: string, to: string) => void) {
  requireRunning(ledger);
  requireNewest(ledger, cmd.lastMoveId);
  if (!Array.isArray(cmd.rows) || !cmd.rows.length) throw new CommandError("Choose the transactions");
  if (!!cmd.categoryId === !!cmd.newCategory) throw new CommandError("Choose a category, or name a new one");
  if (cmd.amount !== undefined && cmd.amount !== 0) requireCents(cmd.amount);
  const target = cmd.categoryId ?? createCategory(ledger, cmd.newCategory!).id;
  if (target === cmd.fromCategoryId) throw new CommandError("Choose another category");
  for (const row of cmd.rows) recategorize(row, cmd.fromCategoryId, target);
  if (cmd.amount) {
    const date = moveDay(ledger, cmd.date);
    const f = loadBudget(ledger.db, date);
    const to = resolveEnd(f, { categoryId: target });
    requireShown(f, to);
    put(ledger, null, to, cmd.amount, date, "move");
  }
  return { categoryId: target, lastMoveId: lastMoveId(ledger.db) };
}

// ---------- goals ----------

const lastPayday = (db: Ledger["db"], today: string) => paydays(db, today).payers.map((p) => p.last).sort().at(-1) ?? null;

const UNITS = ["day", "week", "month", "payday"];

/** The goal as its columns, checked. */
function goalColumns(goal: Goal, today: string) {
  requireCents(goal.amount);
  const empty = { goal_n: null, goal_unit: null, goal_month: null, goal_after: null };
  if (goal.kind === "every") {
    if (!UNITS.includes(goal.unit)) throw new CommandError("Choose how often");
    const n = goal.unit === "payday" ? null : goal.n;
    if (goal.unit !== "payday" && !(Number.isInteger(n) && n! >= 1 && n! <= 365)) throw new CommandError("Choose how often");
    return { ...empty, goal_kind: "every", goal_amount: goal.amount, goal_n: n, goal_unit: goal.unit };
  }
  if (goal.kind !== "by_date") throw new CommandError("Unknown goal");
  const month = reportDay(goal.month, "month");
  if (month !== monthStart(month) || month < monthStart(today)) throw new CommandError("Choose this month or a later one");
  if (goal.after !== "hide" && goal.after !== "again") throw new CommandError("Choose what happens once it is spent");
  return { ...empty, goal_kind: "by_date", goal_amount: goal.amount, goal_month: month, goal_after: goal.after };
}

/** Set, change or remove the goal of an envelope, and whether it is filled automatically. */
export function setGoal(ledger: Ledger, cmd: Cmd<"setGoal">) {
  requireRunning(ledger);
  const date = moveDay(ledger, cmd.date);
  const db = ledger.db;
  const f = loadBudget(db, date);
  const id = cmd.categoryId;
  const category = f.byId.get(id);
  if (!category || category.income) throw new CommandError("Category not found", "not_found");
  const row = q.get(db, "SELECT * FROM category_budgets WHERE category_id = ?", id);
  const version = (row?.version as number | undefined) ?? 0;
  if (version !== cmd.version) throw new ConflictError({ categoryId: id, version });
  if (!atLevel(f, id) || envelopeOf(f, id) !== id) throw new CommandError("A goal goes on an envelope");
  if (!cmd.goal) {
    if (cmd.auto) throw new CommandError("Set a goal to fill it automatically");
    if (row?.goal_kind) setCategory(ledger, id, { goal_kind: null, goal_amount: null, goal_n: null, goal_unit: null, goal_month: null, goal_after: null, goal_since: null, auto: 0, auto_next_on: null, auto_payday: null, auto_owed: 0, auto_move_id: null });
    return { categoryId: id };
  }
  const goal = goalColumns(cmd.goal, date);
  if (cmd.auto && !category.visible) throw new CommandError("Show the category before filling it automatically");
  // A change of kind counts as a new goal: what was bought before doesn't spend it.
  const fresh = row?.goal_kind !== goal.goal_kind;
  const rhythm = fresh || row?.goal_unit !== goal.goal_unit || row?.goal_n !== goal.goal_n;
  let auto: Record<string, string | number | null> = { auto: 0, auto_next_on: null, auto_payday: null, auto_owed: 0, auto_move_id: null };
  if (cmd.auto) {
    // Without a payday, a goal with a date fills on the first of the month.
    const next = goal.goal_kind === "by_date" && date !== monthStart(date) ? monthStart(date, 1) : date;
    auto = !row?.auto || rhythm ? { auto: 1, auto_next_on: next, auto_payday: lastPayday(db, date), auto_owed: 0, auto_move_id: null } : { auto: 1 };
  }
  setCategory(ledger, id, { ...goal, ...auto, ...(fresh ? { goal_since: date, goal_done_on: null } : {}) });
  return { categoryId: id };
}

// ---------- when envelopes change ----------

/** Forget what no longer applies: a category now grouped into an envelope keeps no level or goal of its own. */
function tidy(ledger: Ledger) {
  const db = ledger.db;
  const rows = q.all(db, "SELECT category_id, split, auto FROM category_budgets");
  if (!rows.length) return;
  const categories = listCategories(db);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const settings = new Map(rows.map((r) => [r.category_id as string, { split: !!r.split, usedFrom: null, usedOn: null, levelSince: null, goal: false, version: 0 }]));
  const gone = rows.filter((r) => !atLevel({ byId, settings }, r.category_id as string)).map((r) => r.category_id as string);
  for (const id of gone) ledger.deleteRow("category_budgets", id, "budget.envelope_removed", { pk: "category_id" });
  for (const r of rows) {
    const id = r.category_id as string;
    if (gone.includes(id)) continue;
    // With nothing under it, a split category is one envelope again: the same one its "other" was.
    if (r.split && !categories.some((c) => c.parent_id === id && !c.income)) setCategory(ledger, id, { split: 0 });
    if (r.auto && !byId.get(id)!.visible) setCategory(ledger, id, { auto: 0 });
  }
}

/** The envelopes in use and what each has, before or after a change. */
function inUse(f: BudgetFacts, w: Walked): Map<string, { left: number; usedFrom: string }> {
  return new Map(usedEnvelopes(f).map((id) => [id, { left: envelopeLeft(w, id), usedFrom: f.settings.get(id)!.usedFrom! }]));
}

/** Write the `adjust` moves that bring each envelope and card to what it is to have. */
function settleTo(ledger: Ledger, envelopes: Map<string, { left: number }>, cards: Map<string, { left: number; over: number }>) {
  const today = serverDay(ledger);
  // One moment for every move written below, so that they make one cut in the day.
  const now = ledger.now();
  // Again while anything differs: what an envelope has changes what a card purchase sets aside.
  for (let round = 0; round < 3; round++) {
    const after = loadBudget(ledger.db, serverDay(ledger));
    const w = walkBudget(after);
    let wrote = false;
    // Dated no earlier than the last day with something on it (a row can be dated ahead of the server).
    const day = (last: string | undefined) => (last && last > today ? last : today);
    for (const [id, t] of envelopes) {
      if (!inUseSince(after, id)) continue;
      const delta = t.left - envelopeLeft(w, id);
      if (!delta) continue;
      adjust(ledger, { categoryId: id }, delta, now, day(w.envelopes.get(id)?.at(-1)?.date));
      wrote = true;
    }
    for (const a of after.accounts.values()) {
      if (!a.card) continue;
      const want = cards.get(a.id) ?? { left: 0, over: 0 };
      const is = cardAt(w, a.id);
      if (want.left === is.left && want.over === is.over) continue;
      const date = day(w.cards.get(a.id)?.at(-1)?.date);
      const card = { accountId: a.id };
      let left = is.left;
      // A move from a card to itself pays what it is over.
      if (is.over > want.over) writeMove(ledger, card, card, is.over - want.over, date, "adjust", now);
      else if (want.over > is.over) {
        // Money out takes what is left first, and only then puts the card over.
        adjust(ledger, card, -(left + want.over - is.over), now, date);
        left = 0;
      }
      adjust(ledger, card, want.left - left, now, date);
      wrote = true;
    }
    if (!wrote) break;
  }
}

type Had = Map<string, { left: number }>;
type Cards = Map<string, { left: number; over: number }>;
type Tree = Pick<BudgetFacts, "running" | "startDate" | "byId" | "settings">;

/** What each envelope that stays is to have after a change, from what each had, writing from when the joined ones count. */
function follow(ledger: Ledger, had: Had, before: Tree, after: Tree, opts: { mergedInto?: string | null; stopping?: boolean }): Had {
  /** What each envelope that stays is to have, and the envelopes it came from. */
  const target = new Map<string, { left: number; from: string[] }>();
  for (const [id, e] of had) {
    const now = after.byId.get(id);
    const hidden = now && before.byId.get(id)!.visible && !now.visible;
    const home = now ? envelopeOf(after, id) : opts.mergedInto ? envelopeOf(after, opts.mergedInto) : null;
    if (hidden) target.set(id, { left: target.get(id)?.left ?? 0, from: target.get(id)?.from ?? [] });
    else if (home && !(opts.stopping && !inUseSince(after, home))) {
      const t = target.get(home);
      target.set(home, { left: (t?.left ?? 0) + e.left, from: [...(t?.from ?? []), id] });
    }
  }
  // One that took in another counts from the first of this month, with yesterday as the day it was given money, so that
  // card purchases from today on go on becoming debt.
  const today = serverDay(ledger);
  // Yesterday's month: west of UTC the person can still be on the last day of it.
  const month = monthStart(addDays(today, -1));
  for (const [id, t] of target) {
    if (t.from.some((x) => x !== id)) setCategory(ledger, id, { used_from: month > after.startDate! ? month : after.startDate!, used_on: addDays(today, -1), level_since: null });
  }

  return target;
}

/** The changes of one set, which share one reading of the budget (`envelopesOnce`). */
interface Batch {
  /** What each envelope is to have, followed change by change; null until a change needs it. */
  amounts: Had | null;
  first: Had | null;
  cards: Cards;
}
const batches = new WeakMap<Ledger, Batch>();

const cardsOf = (f: BudgetFacts, w: Walked): Cards => new Map([...f.accounts.values()].filter((a) => a.card).map((a) => [a.id, cardAt(w, a.id)]));

/**
 * Many category changes with the budget read once: each follows the amounts through the tree as `keepingEnvelopes` would,
 * and the `adjust` moves that bring the envelopes and cards there are written once, at the end. `mark` is for a change
 * that is taken back: call what it returns after the rollback.
 */
export function envelopesOnce<T>(ledger: Ledger, fn: (mark: () => () => void) => T): T {
  if (batches.has(ledger)) throw new Error("A set of envelope changes can't be made inside another.");
  const batch: Batch = { amounts: null, first: null, cards: new Map() };
  batches.set(ledger, batch);
  try {
    const result = fn(() => {
      const then = batch.amounts;
      return () => void (batch.amounts = then ?? batch.first);
    });
    if (batch.amounts) settleTo(ledger, batch.amounts, batch.cards);
    return result;
  } finally {
    batches.delete(ledger);
  }
}

/** `keepingEnvelopes` for one change of a set. */
function keepingBatched<T>(ledger: Ledger, batch: Batch, change: () => T, opts: { mergedInto?: string | null; stopping?: boolean }): T {
  if (opts.stopping) throw new Error("Stopping the budget isn't part of a set.");
  tidy(ledger);
  if (!batch.amounts) {
    const f = loadBudget(ledger.db, serverDay(ledger));
    const w = walkBudget(f);
    batch.cards = cardsOf(f, w);
    batch.amounts = batch.first = inUse(f, w);
  }
  const amounts = batch.amounts;
  const tree = (): Tree => ({
    running: true,
    startDate: budgetRow(ledger.db)!.start_date as string,
    byId: new Map(listCategories(ledger.db).map((c) => [c.id, c])),
    settings: categoryBudgets(ledger.db),
  });
  const before = tree();
  const had: Had = new Map(usedEnvelopes(before).map((id) => [id, { left: amounts.get(id)?.left ?? 0 }]));
  const result = change();
  tidy(ledger);
  batch.amounts = follow(ledger, had, before, tree(), opts);
  return result;
}

/**
 * Make a change to categories or accounts, then put back what it shouldn't have moved. What two envelopes had comes
 * together where they now are one; a deleted or newly hidden envelope's money is in To distribute; every other envelope,
 * and every card, has what it had. Stopping is such a change too: cards keep what they have, and nothing is over.
 */
export function keepingEnvelopes<T>(ledger: Ledger, change: () => T, opts: { mergedInto?: string | null; stopping?: boolean } = {}): T {
  if (!running(ledger)) {
    const result = change();
    tidy(ledger);
    return result;
  }
  const batch = batches.get(ledger);
  if (batch) return keepingBatched(ledger, batch, change, opts);
  tidy(ledger);
  const before = loadBudget(ledger.db, serverDay(ledger));
  const walked = walkBudget(before);
  const had = inUse(before, walked);
  const cards = new Map([...before.accounts.values()].filter((a) => a.card).map((a) => [a.id, cardAt(walked, a.id)]));
  const result = change();
  tidy(ledger);

  const target = follow(ledger, had, before, loadBudget(ledger.db, serverDay(ledger)), opts);

  if (opts.stopping) for (const c of cards.values()) c.over = 0;
  settleTo(ledger, target, cards);
  return result;
}

/**
 * A row moved to a card that joined later stops counting, like anything older than the join, so its envelope would get
 * the money back and the card would hold nothing for it. The move writes `adjust` moves in its own action for the
 * difference: every envelope and card ends where it would be had the new card been on the budget all along. The
 * difference, and not where it would be: a row carried by an earlier move already has its `adjust`.
 */
export function keepingMoved(
  ledger: Ledger,
  /** `carried` gives the rows an earlier move brought where they are, of those moving and of all the others. */
  opts: { rows: string[]; carried: (f: BudgetFacts) => Set<string>; leaveOut: (f: BudgetFacts) => Set<string>; accountId: string },
  change: () => void,
) {
  if (!running(ledger)) return change();
  const today = serverDay(ledger);
  const f = loadBudget(ledger.db, today);
  const carried = opts.carried(f);
  if (!f.accounts.get(opts.accountId)?.joined && !opts.rows.some((id) => carried.has(id))) return change();
  const leftOut = opts.leaveOut(f);
  const moving = opts.rows.filter((id) => (f.counted.has(id) || carried.has(id)) && !leftOut.has(id));
  if (!moving.length) return change();
  const had = walkBudget(f);
  // The ledger as if every card had always been on the budget: rows carried by any move count on their own days, and
  // the corrections those moves wrote are left out, or they would count twice.
  const corrections = new Set(
    q.all(
      ledger.db,
      `SELECT m.id FROM envelope_moves m JOIN events e ON e.entity_id = m.id AND e.type = 'budget.money_moved'
       WHERE m.kind = 'adjust' AND EXISTS (SELECT 1 FROM events x WHERE x.action_id = e.action_id AND x.type = 'transaction.moved')`,
    ).map((r) => r.id as string),
  );
  const read = { asJoined: new Set([...carried, ...moving]), without: corrections };
  const simBefore = walkBudget(loadBudget(ledger.db, today, read));
  change();
  const after = loadBudget(ledger.db, today);
  // This move has written nothing yet, so the same moves are left out.
  const simAfter = walkBudget(loadBudget(ledger.db, today, read));
  const now = walkBudget(after);
  const envelopes = new Map(usedEnvelopes(after).map((id) => [id, { left: envelopeLeft(had, id) + envelopeLeft(simAfter, id) - envelopeLeft(simBefore, id) }]));
  const cards = new Map(
    [...after.accounts.values()]
      .filter((a) => a.card)
      .map((a) => {
        const [was, then, would] = [cardAt(had, a.id), cardAt(simBefore, a.id), cardAt(simAfter, a.id)];
        const left = Math.max(was.left + would.left - then.left, 0);
        // What is set aside is never more than is owed, unless it was already.
        const most = Math.max(after.owed.get(a.id) ?? 0, cardAt(now, a.id).left, 0);
        return [a.id, { left: Math.min(left, most), over: Math.max(was.over + would.over - then.over, 0) }] as const;
      }),
  );
  settleTo(ledger, envelopes, cards);
}

/**
 * What to store when an account becomes a card on budget: it joins now, with an empty envelope. Stored whether or not a
 * budget runs, since undoing a stop brings one back; a join from before the budget's start is ignored.
 */
export function cardJoin(ledger: Ledger, before: Row | null, after: { type: string; onBudget: boolean }): Row {
  const isCard = (type: unknown, onBudget: unknown) => !!onBudget && (type === "credit" || type === "loan");
  if (!isCard(after.type, after.onBudget) || (before && isCard(before.type, before.on_budget))) return {};
  // A day before the server's, as `moveDay` allows: west of UTC the person is still on it in the evening.
  return { budget_joined_at: ledger.now(), budget_joined_date: addDays(serverDay(ledger), -1) };
}

/** An account being deleted leaves the moves that named it pointing at To distribute. */
export function forgetAccountMoves(ledger: Ledger, accountId: string) {
  for (const m of q.all(ledger.db, "SELECT * FROM envelope_moves WHERE from_account_id = ? OR to_account_id = ?", accountId, accountId)) {
    const from = m.from_account_id === accountId;
    const otherEmpty = from ? !m.to_category_id && !m.to_account_id : !m.from_category_id && !m.from_account_id;
    if (otherEmpty || m.from_account_id === m.to_account_id) ledger.deleteRow("envelope_moves", m.id, "budget.move_removed");
    else ledger.updateRow("envelope_moves", m.id, from ? { from_account_id: null } : { to_account_id: null }, "budget.move_repointed");
  }
}

// ---------- levels ----------

/**
 * Making a category a group leaves its money and goal on its "other" line. When it was in use, the categories directly
 * under it count only from now: what was spent in them before was paid by the envelope they were in.
 */
function split(ledger: Ledger, categoryId: string) {
  const now = ledger.now();
  const f = loadBudget(ledger.db, serverDay(ledger));
  // Only an envelope in use has paid for anything, so only then is there something not to charge twice.
  const children = inUseSince(f, categoryId) ? (f.children.get(categoryId) ?? []).filter((c) => !c.income) : [];
  keepingEnvelopes(ledger, () => {
    setCategory(ledger, categoryId, { split: 1 });
    for (const c of children) setCategory(ledger, c.id, { level_since: now });
  });
}

export function setEnvelopeLevel(ledger: Ledger, cmd: Cmd<"setEnvelopeLevel">) {
  const db = ledger.db;
  const f = loadBudget(db, serverDay(ledger));
  const category = f.byId.get(cmd.categoryId);
  if (!category || category.income) throw new CommandError("Category not found", "not_found");
  const row = f.settings.get(category.id);
  if ((row?.version ?? 0) !== cmd.version) throw new ConflictError({ categoryId: category.id, version: row?.version ?? 0 });
  if (!!row?.split === !!cmd.split) return { categoryId: category.id, split: !!cmd.split };
  if (!atLevel(f, category.id)) throw new CommandError("The categories above it are one envelope. Choose \"By subcategory\" there first.");
  // Undoing a split leaves what was set on the categories under it; they must not come back with it.
  tidy(ledger);
  if (cmd.split) {
    if (!(f.children.get(category.id) ?? []).some((c) => !c.income)) throw new CommandError("There are no subcategories to make envelopes of");
    split(ledger, category.id);
  } else keepingEnvelopes(ledger, () => setCategory(ledger, category.id, { split: 0 }));
  return { categoryId: category.id, split: !!cmd.split };
}
