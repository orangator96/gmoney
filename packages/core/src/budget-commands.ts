/**
 * The budget's commands, and the one rule for when envelopes change: moving, merging, deleting or hiding a category,
 * changing a level, or deleting or switching an account can change what an envelope counts, so each of those writes an
 * `adjust` move in its own action for whatever the change shouldn't have moved (design/budgeting.md).
 */
import {
  atLevel, budgetRow, cardAt, endKey, envelopeOf, envelopeRaw, inUseSince, lastMoveId, loadBudget, netMoves, toDistribute, usualMonth, walkCards,
  type BudgetFacts, type BudgetMove, type MoveEnd, type MoveKind,
} from "./budget.ts";
import { paydays, type Goal } from "./budget-goals.ts";
import { listCategories, READY_TO_ASSIGN, readyToAssignId, subtreeIds } from "./categories.ts";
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

const COLUMNS = { split: 0, used_from: null, level_since: null, goal_kind: null, goal_amount: null, goal_n: null, goal_unit: null, goal_month: null, goal_after: null, goal_since: null, goal_done_on: null, auto: 0, auto_next_on: null, auto_payday: null, auto_owed: 0, auto_move_id: null };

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

const BUILT_IN_NAME = "Ready to Assign";
const BUDGET_NAME = "To distribute";

export function startBudget(ledger: Ledger, cmd: Cmd<"startBudget">) {
  const db = ledger.db;
  const date = moveDay(ledger, cmd.date);
  const row = budgetRow(db);
  if (row?.style === "envelopes") throw new CommandError("Budgeting has already started");
  const now = ledger.now();
  const start = { style: "envelopes", start_date: date, started_at: now };
  if (row) ledger.updateRow("budget", "budget", start, "budget.started");
  else ledger.insertRow("budget", { id: "budget", ...start, version: 1, created_at: now, updated_at: now }, "budget.started");
  // Starting again: nothing is in use until money is put in, apart from what has a goal.
  const payday = lastPayday(db, date);
  for (const c of q.all(db, "SELECT category_id, goal_kind, auto FROM category_budgets")) {
    const again = c.auto ? { auto_next_on: date, auto_payday: payday, auto_owed: 0, auto_move_id: null } : {};
    setCategory(ledger, c.category_id as string, { used_from: c.goal_kind ? date : null, ...again });
  }
  // One thing has one name. It is still found by its role.
  const rta = readyToAssignId(db);
  const category = rta ? q.get(db, "SELECT name, parent_id FROM categories WHERE id = ?", rta) : undefined;
  const taken = category && q.get(db, "SELECT 1 FROM categories WHERE parent_id IS ? AND lower(name) = lower(?)", category.parent_id, BUDGET_NAME);
  if (category?.name === BUILT_IN_NAME && !taken) ledger.updateRow("categories", rta!, { name: BUDGET_NAME }, "category.renamed", { extra: { from: BUILT_IN_NAME, name: BUDGET_NAME } });
  return { startDate: date };
}

export function stopBudget(ledger: Ledger) {
  requireRunning(ledger);
  ledger.updateRow("budget", "budget", { style: "none" }, "budget.stopped");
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

/** Refuses more than the source has: envelopes only hold money that has arrived. */
function requireAvailable(ledger: Ledger, f: BudgetFacts, from: MoveEnd, amount: number, date: string) {
  if (!from) {
    if (amount > toDistribute(f)) throw new CommandError("There isn't that much to distribute", "not_enough");
    return;
  }
  if ("categoryId" in from) {
    if (amount > Math.max(envelopeRaw(f, from.categoryId), 0)) throw new CommandError("The envelope doesn't have that much", "not_enough");
    return;
  }
  const before = walkCards(f).get(from.accountId);
  const after = walkCards(f, [{ id: "", date, amount, from, to: null, kind: "move", createdAt: ledger.now() }]).get(from.accountId);
  const moreOver = (after ?? []).some((d) => d.over > cardAt(before, d.date).over);
  if (amount > cardAt(before).left || moreOver) throw new CommandError("The card's payment envelope doesn't have that much", "not_enough");
}

/** The first money put in an envelope puts it in use, from the first of that month. It starts with its spending since then. */
function putInUse(ledger: Ledger, envelope: string, date: string) {
  const f = loadBudget(ledger.db, serverDay(ledger));
  if (inUseSince(f, envelope)) return;
  const month = monthStart(date);
  // Moves that already point into it would otherwise count again.
  adjust(ledger, { categoryId: envelope }, -netMoves(f, envelope));
  setCategory(ledger, envelope, { used_from: month > f.startDate! ? month : f.startDate });
}

export function put(ledger: Ledger, from: MoveEnd, to: MoveEnd, amount: number, date: string, kind: MoveKind, id?: ReturnType<Ledger["id"]>) {
  if (to && "categoryId" in to) putInUse(ledger, to.categoryId, date);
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
  put(ledger, from, to, cmd.amount, date, "move");
  return { lastMoveId: lastMoveId(ledger.db) };
}

/** What was moved into an envelope or card from a day on, `cover` and `adjust` left out. */
function putInSince(f: BudgetFacts, end: MoveEnd, from: string): number {
  const key = endKey(f, end);
  if (!key) return 0;
  const envelope = "envelope" in key ? key.envelope : null;
  if (envelope && !inUseSince(f, envelope)) return 0;
  const settings = envelope ? f.settings.get(envelope) : undefined;
  const levelDay = settings?.levelSince?.slice(0, 10) ?? null;
  const since = [from, ...(settings?.usedFrom ? [settings.usedFrom] : []), ...(levelDay ? [levelDay] : [])].sort().at(-1)!;
  let total = 0;
  for (const { move: m, sign } of ("envelope" in key ? f.envelopeMoves.get(key.envelope) : f.cardMoves.get(key.card)) ?? []) {
    if (m.kind === "cover" || m.kind === "adjust") continue;
    if (since === levelDay ? m.createdAt <= settings!.levelSince! : m.date < since) continue;
    total += sign * m.amount;
  }
  return total;
}

export function setPutIn(ledger: Ledger, cmd: Cmd<"setPutIn">) {
  requireRunning(ledger);
  requireNewest(ledger, cmd.lastMoveId);
  if (!Number.isSafeInteger(cmd.putIn)) throw new CommandError("Enter an amount");
  const date = moveDay(ledger, cmd.date);
  const windowFrom = reportDay(cmd.windowFrom, "windowFrom");
  const f = loadBudget(ledger.db, date);
  const to = resolveEnd(f, cmd.to);
  if (!to) throw new CommandError("Unknown envelope");
  const difference = cmd.putIn - putInSince(f, to, windowFrom);
  if (difference > 0) {
    requireShown(f, to);
    requireAvailable(ledger, f, null, difference, date);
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
  const total = amounts.reduce((n, a) => n + a.amount, 0);
  if (total > 0) requireAvailable(ledger, f, null, total, date);
  // What went over is paid for by To distribute already; this writes it down, so "over" ends.
  for (const id of f.settings.keys()) {
    if (!inUseSince(f, id) || !atLevel(f, id) || envelopeOf(f, id) !== id) continue;
    const raw = envelopeRaw(f, id);
    if (raw < 0) writeMove(ledger, null, { categoryId: id }, -raw, date, "cover");
  }
  const cards = walkCards(f);
  for (const a of f.accounts.values()) {
    const over = a.card ? cardAt(cards.get(a.id)).over : 0;
    if (over > 0) writeMove(ledger, null, { accountId: a.id }, over, date, "cover");
  }
  for (const a of amounts) put(ledger, null, a.to, a.amount, date, "distribute");
  return { lastMoveId: lastMoveId(ledger.db) };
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
  if (!category || category.role === READY_TO_ASSIGN) throw new CommandError("Category not found", "not_found");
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
  putInUse(ledger, id, date);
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
  const settings = new Map(rows.map((r) => [r.category_id as string, { split: !!r.split, usedFrom: null, levelSince: null, goal: false, version: 0 }]));
  const gone = rows.filter((r) => !atLevel({ byId, settings }, r.category_id as string)).map((r) => r.category_id as string);
  for (const id of gone) ledger.deleteRow("category_budgets", id, "budget.envelope_removed", { pk: "category_id" });
  for (const r of rows) {
    const id = r.category_id as string;
    if (gone.includes(id)) continue;
    // With nothing under it, a split category is one envelope again: the same one its "other" was.
    if (r.split && !categories.some((c) => c.parent_id === id && c.role !== READY_TO_ASSIGN)) setCategory(ledger, id, { split: 0 });
    if (r.auto && !byId.get(id)!.visible) setCategory(ledger, id, { auto: 0 });
  }
}

/** The envelopes in use and what each has, before or after a change. */
function inUse(f: BudgetFacts): Map<string, { raw: number; usedFrom: string }> {
  const out = new Map<string, { raw: number; usedFrom: string }>();
  for (const [id, s] of f.settings) {
    if (s.usedFrom && atLevel(f, id) && envelopeOf(f, id) === id) out.set(id, { raw: envelopeRaw(f, id), usedFrom: s.usedFrom });
  }
  return out;
}

/**
 * Make a change to categories or accounts, then put back what it shouldn't have moved. What two envelopes had comes
 * together where they now are one, from the earlier of the days they were in use since; a deleted or newly hidden
 * envelope's money is in To distribute; every other envelope, and every card, has what it had.
 */
export function keepingEnvelopes<T>(ledger: Ledger, change: () => T, opts: { mergedInto?: string | null; cards?: boolean } = {}): T {
  if (!running(ledger)) {
    const result = change();
    tidy(ledger);
    return result;
  }
  tidy(ledger);
  const before = loadBudget(ledger.db, serverDay(ledger));
  const had = inUse(before);
  const cardsBefore = opts.cards ? walkCards(before) : null;
  const result = change();
  tidy(ledger);

  let after = loadBudget(ledger.db, serverDay(ledger));
  const target = new Map<string, { raw: number; usedFrom: string | null }>();
  for (const [id, e] of had) {
    const now = after.byId.get(id);
    const hidden = now && before.byId.get(id)!.visible && !now.visible;
    const home = now ? envelopeOf(after, id) : opts.mergedInto ? envelopeOf(after, opts.mergedInto) : null;
    if (hidden) target.set(id, { raw: target.get(id)?.raw ?? 0, usedFrom: target.get(id)?.usedFrom ?? null });
    else if (home) {
      const t = target.get(home);
      target.set(home, { raw: (t?.raw ?? 0) + e.raw, usedFrom: t?.usedFrom && t.usedFrom < e.usedFrom ? t.usedFrom : e.usedFrom });
    }
  }
  for (const [id, t] of target) if (t.usedFrom) setCategory(ledger, id, { used_from: t.usedFrom });
  after = loadBudget(ledger.db, serverDay(ledger));
  for (const [id, t] of target) if (inUseSince(after, id)) adjust(ledger, { categoryId: id }, t.raw - envelopeRaw(after, id));

  if (cardsBefore) {
    // Money moved out of a card comes off what is left, and money moved in first pays what it is over, so look again.
    for (let i = 0; i < 2; i++) {
      after = loadBudget(ledger.db, serverDay(ledger));
      const cards = walkCards(after);
      for (const a of after.accounts.values()) {
        if (!a.card) continue;
        const now = cardAt(cards.get(a.id));
        // Dated no earlier than the card's last counted day (a row can be dated ahead of the server): money taken out
        // before it arrives would count as overspending, and arrive anyway.
        const last = cards.get(a.id)?.at(-1)?.date;
        const today = serverDay(ledger);
        const restore = (delta: number) => adjust(ledger, { accountId: a.id }, delta, undefined, last && last > today ? last : today);
        const was = cardAt(cardsBefore.get(a.id));
        // Money put in repays all of `over` first, so giving a card back what was left clears what it is over too.
        if (was.left > now.left) restore(was.left - now.left + now.over);
        else {
          // What it is newly over (a payment from a card that left is now an ordinary one) is paid, which leaves `left`.
          if (now.over > was.over) restore(now.over - was.over);
          if (now.left > was.left) restore(was.left - now.left);
        }
      }
    }
  }
  return result;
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
 * The envelopes directly under a split one share what was available by their usual month, to the cent. Without history,
 * or when it was over, "other" keeps it all. Each takes the day the parent was in use since, so a purchase that arrives
 * late still comes out of its envelope.
 */
function split(ledger: Ledger, categoryId: string) {
  const db = ledger.db;
  const now = ledger.now();
  const before = running(ledger) ? loadBudget(db, serverDay(ledger)) : null;
  const usedFrom = before ? inUseSince(before, categoryId) : null;
  if (!usedFrom) {
    setCategory(ledger, categoryId, { split: 1 });
    return;
  }
  const raw = envelopeRaw(before!, categoryId);
  const children = (before!.children.get(categoryId) ?? []).filter((c) => c.role !== READY_TO_ASSIGN);
  const available = Math.max(raw, 0);
  const weights = children.map((c) => (c.visible ? usualMonth(before!, categoryId, new Set(subtreeIds(db, c.id))) : 0));
  const total = weights.reduce((n, w) => n + w, 0);
  const shares = weights.map((w) => (total ? Number((BigInt(available) * BigInt(w)) / BigInt(total)) : 0));
  if (total) {
    const largest = weights.indexOf(Math.max(...weights));
    shares[largest]! += available - shares.reduce((n, s) => n + s, 0);
  }
  setCategory(ledger, categoryId, { split: 1, level_since: now });
  for (const c of children) setCategory(ledger, c.id, { used_from: usedFrom, level_since: now });
  const after = loadBudget(db, serverDay(ledger));
  // Stamped with the moment of the split, so windows read it as what each envelope started with.
  children.forEach((c, i) => adjust(ledger, { categoryId: c.id }, shares[i]! - envelopeRaw(after, c.id), now));
  adjust(ledger, { categoryId }, raw - shares.reduce((n, s) => n + s, 0) - envelopeRaw(after, categoryId), now);
}

export function setEnvelopeLevel(ledger: Ledger, cmd: Cmd<"setEnvelopeLevel">) {
  const db = ledger.db;
  const f = loadBudget(db, serverDay(ledger));
  const category = f.byId.get(cmd.categoryId);
  if (!category || category.role === READY_TO_ASSIGN) throw new CommandError("Category not found", "not_found");
  const row = f.settings.get(category.id);
  if ((row?.version ?? 0) !== cmd.version) throw new ConflictError({ categoryId: category.id, version: row?.version ?? 0 });
  if (!!row?.split === !!cmd.split) return { categoryId: category.id, split: !!cmd.split };
  if (!atLevel(f, category.id)) throw new CommandError("The categories above it are one envelope. Choose \"By subcategory\" there first.");
  // Undoing a split leaves what was set on the categories under it; they must not come back with it.
  tidy(ledger);
  if (cmd.split) {
    if (!(f.children.get(category.id) ?? []).some((c) => c.role !== READY_TO_ASSIGN)) throw new CommandError("There are no subcategories to make envelopes of");
    split(ledger, category.id);
    tidy(ledger);
  } else keepingEnvelopes(ledger, () => setCategory(ledger, category.id, { split: 0 }));
  return { categoryId: category.id, split: !!cmd.split };
}
