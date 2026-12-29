/**
 * Envelope budgeting, the calculation (docs/specs/2026-12-24-envelopes, design/budgeting.md). Accounts say where money
 * is and envelopes what it's for; both are sums over the same rows, so nothing here is stored as a balance. Envelopes are
 * the category tree. To distribute is what the others leave: cash less what every envelope and card has. The day-by-day
 * arithmetic is budget-walk.ts; this file reads the rows for it and puts the answer together. Read only.
 */
import { listCategories, READY_TO_ASSIGN, type CategoryNode } from "./categories.ts";
import { q, type Db, type Row } from "./db.ts";
import { walk, type CardFlow, type CardStep, type EnvelopeStep, type Spending, type Walked, type WalkMove } from "./budget-walk.ts";
import type { Goal } from "./budget-goals.ts";
import { waitingFor, walkRows, type Waiting } from "./report.ts";
import { addDays, monthEnd, monthStart } from "./report-dates.ts";
import { CommandError } from "./types.ts";
import { POSSIBLE_TRANSFER, SETTLED_TRANSFER } from "./txquery.ts";

/** How long a payment seen on one side only is held out of the budget, waiting for the other. */
export const HELD_DAYS = 14;
const ALWAYS = "9999-12-31";

export type MoveKind = "distribute" | "move" | "auto" | "adjust";

/** One end of a move: an envelope (its category), a card's payment envelope (its account), or To distribute. */
export type MoveEnd = { categoryId: string } | { accountId: string } | null;

export interface BudgetMove {
  id: string;
  date: string;
  amount: number;
  from: MoveEnd;
  to: MoveEnd;
  kind: MoveKind;
  createdAt: string;
}

export interface Touch {
  move: BudgetMove;
  sign: number;
}

export interface CategoryBudget {
  split: boolean;
  usedFrom: string | null;
  usedOn: string | null;
  levelSince: string | null;
  goal: boolean;
  version: number;
}

interface Spend {
  date: string;
  createdAt: string;
  /** Positive takes from the envelope; a refund is negative. */
  amount: number;
  categoryId: string;
  accountId: string;
  id: string;
  payee: string | null;
  /** Dated and added after the budget started and not on the way, so it is in the budget. */
  counts: boolean;
}

export interface Held {
  transactionId: string;
  accountId: string;
  account: string;
  date: string;
  amount: number;
  /** The other account, when a suggested transfer names it. */
  toAccountId: string | null;
}

interface Account {
  id: string;
  name: string;
  card: boolean;
  cash: boolean;
  closed: boolean;
  /** When a card joined the budget after its start; null is since the start. */
  joined: { at: string; day: string } | null;
}

/** Everything the budget is worked out from, read once. */
export interface BudgetFacts {
  today: string;
  running: boolean;
  startDate: string | null;
  /** The day money was first allocated; null while nobody budgets. */
  budgetingOn: string | null;
  categories: CategoryNode[];
  byId: Map<string, CategoryNode>;
  children: Map<string | null, CategoryNode[]>;
  settings: Map<string, CategoryBudget>;
  accounts: Map<string, Account>;
  /** Categorized money of on-budget accounts, grouped by the envelope it falls in. */
  spends: Map<string, Spend[]>;
  moves: BudgetMove[];
  /** The moves that touch each envelope and each card, +1 into it and -1 out of it. */
  envelopeMoves: Map<string, Touch[]>;
  cardMoves: Map<string, Touch[]>;
  /** What the walk reads: see budget-walk.ts. */
  spending: Spending[];
  flows: CardFlow[];
  cardTransfers: { id: string; date: string; createdAt: string; from: string; to: string; amount: number }[];
  owedRows: { card: string; date: string; createdAt: string; amount: number }[];
  held: Held[];
  /** Money in the accounts that hold money, held rows left where they were. */
  cash: number;
  /** What each card owes, held rows left out. */
  owed: Map<string, number>;
  /** The rows of cards and cash accounts that count, those on the way included. */
  counted: Set<string>;
  /** Money into cash accounts that To distribute got: what `came` is read from. */
  income: { id: string; date: string; createdAt: string; payee: string | null; amount: number }[];
}

/** The join a row is judged by: only a card on budget has one, and one from before this budget started says nothing. */
function joinOf(account: Row, startedAt: string | null): { at: string; day: string } | null {
  const card = !!account.on_budget && (account.type === "credit" || account.type === "loan");
  const at = account.budget_joined_at as string | null;
  return card && at && !(startedAt && at <= startedAt) ? { at, day: account.budget_joined_date as string } : null;
}

/** A card that joined later starts empty: what was on it then, or is dated before, is as if it had stayed outside. */
const addedSinceJoin = (row: Row, joined: { at: string; day: string } | null) =>
  !joined || ((row.created_at as string) > joined.at && (row.date as string) >= joined.day);

export function budgetRow(db: Db): Row | undefined {
  return q.get(db, "SELECT * FROM budget WHERE id = 'budget'");
}

export function lastMoveId(db: Db): string | null {
  return (q.get(db, "SELECT id FROM envelope_moves ORDER BY created_at DESC, rowid DESC LIMIT 1")?.id as string | undefined) ?? null;
}

const end = (category: unknown, account: unknown): MoveEnd => (category ? { categoryId: category as string } : account ? { accountId: account as string } : null);

/** The envelope a category's rows fall in: the first category down its path that isn't split, itself if all are. */
export function envelopeOf(f: Pick<BudgetFacts, "byId" | "settings">, categoryId: string): string | null {
  const own = f.byId.get(categoryId);
  if (!own || own.role === READY_TO_ASSIGN) return null;
  const path: string[] = [];
  for (let c: CategoryNode | undefined = own; c; c = c.parent_id ? f.byId.get(c.parent_id) : undefined) path.unshift(c.id);
  return path.find((id) => !f.settings.get(id)?.split) ?? categoryId;
}

/** Whether a category is an envelope or a group of them, rather than a part of the envelope above it. */
export function atLevel(f: Pick<BudgetFacts, "byId" | "settings">, categoryId: string): boolean {
  const c = f.byId.get(categoryId);
  for (let p = c?.parent_id; p; p = f.byId.get(p)?.parent_id) if (!f.settings.get(p)?.split) return false;
  return !!c && c.role !== READY_TO_ASSIGN;
}

export function categoryBudgets(db: Db): Map<string, CategoryBudget> {
  return new Map(
    q.all(db, "SELECT * FROM category_budgets").map((r) => [
      r.category_id as string,
      { split: !!r.split, usedFrom: r.used_from as string | null, usedOn: r.used_on as string | null, levelSince: r.level_since as string | null, goal: !!r.goal_kind, version: r.version as number },
    ]),
  );
}

/**
 * `asJoined`: rows to read as if their card had been on the budget all along. `without`: moves to leave out. Both are for
 * budget-commands.ts `keepingMoved`.
 */
export function loadBudget(db: Db, today: string, { asJoined, without }: { asJoined?: ReadonlySet<string>; without?: ReadonlySet<string> } = {}): BudgetFacts {
  const budget = budgetRow(db);
  const running = budget?.style === "envelopes";
  const budgetingOn = running ? ((budget!.budgeting_on as string | null) ?? null) : null;
  const startDate = running ? (budget!.start_date as string) : null;
  const startedAt = running ? (budget!.started_at as string) : null;

  const categories = listCategories(db);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const children = new Map<string | null, CategoryNode[]>();
  for (const c of categories) (children.get(c.parent_id) ?? children.set(c.parent_id, []).get(c.parent_id)!).push(c);
  const settings = categoryBudgets(db);

  const accounts = new Map<string, Account>(
    q.all(db, "SELECT id, name, type, on_budget, closed, budget_joined_at, budget_joined_date FROM accounts ORDER BY sort_order IS NULL, sort_order, name COLLATE NOCASE, id").map((a) => {
      const card = !!a.on_budget && (a.type === "credit" || a.type === "loan");
      const joined = running ? joinOf(a, startedAt) : null;
      return [a.id as string, { id: a.id as string, name: a.name as string, card, cash: !!a.on_budget && !card, closed: !!a.closed, joined }];
    }),
  );

  const meta = q.all(
    db,
    `SELECT t.id, t.account_id, t.date, t.amount, t.created_at, t.transfer_peer_id, t.is_starting_balance,
       (t.transfer_state IN ('awaiting', 'suggested') AND ${POSSIBLE_TRANSFER} AND NOT ${SETTLED_TRANSFER}) AS one_sided
     FROM transactions t WHERE t.deleted = 0`,
  );
  const rowById = new Map(meta.map((r) => [r.id as string, r]));
  const added = (r: Row) => running && !r.is_starting_balance && r.date >= startDate! && r.created_at > startedAt!;
  const peerOf = (r: Row) => (r.transfer_peer_id ? rowById.get(r.transfer_peer_id as string) : undefined);
  const sinceJoin = (r: Row) => !!asJoined?.has(r.id as string) || addedSinceJoin(r, accounts.get(r.account_id as string)!.joined);
  // When one side of a linked transfer is older than the budget, neither counts.
  const started = (r: Row) => {
    const peer = peerOf(r);
    return added(r) && (!peer || added(peer));
  };
  const counts = (r: Row) => started(r) && sinceJoin(r);

  const heldFrom = addDays(today, -HELD_DAYS);
  const held: Held[] = [];
  const heldIds = new Set<string>();
  const counted = new Set<string>();
  const cardTransfers: BudgetFacts["cardTransfers"] = [];
  const owedRows: BudgetFacts["owedRows"] = [];
  const owed = new Map<string, number>();
  /** The card rows that fill or empty a card: its own, from the start and since it joined, and not between cards. */
  const onCard = new Map<string, Row>();
  let cash = 0;
  for (const r of meta) {
    const a = accounts.get(r.account_id as string)!;
    if (!a.card && !a.cash) continue;
    const amount = r.amount as number;
    if (counts(r)) counted.add(r.id as string);
    if (r.one_sided && r.date >= heldFrom && counts(r)) {
      heldIds.add(r.id as string);
      held.push({ transactionId: r.id as string, accountId: a.id, account: a.name, date: r.date as string, amount, toAccountId: null });
      continue;
    }
    if (a.cash) cash += amount;
    else {
      owed.set(a.id, (owed.get(a.id) ?? 0) - amount);
      owedRows.push({ card: a.id, date: r.date as string, createdAt: r.created_at as string, amount: -amount });
    }
    if (!a.card || !started(r)) continue;
    const peer = peerOf(r);
    const other = peer ? accounts.get(peer.account_id as string) : undefined;
    if (peer && other?.card) {
      // Between two cards it is one transfer once either row is newer than the later join: a card that just joined has
      // nothing to hand over. With both rows older, each side stands alone, as it did before the join.
      const joined = [a.joined?.at, other.joined?.at].filter(Boolean).sort().at(-1);
      if (!joined || (r.created_at as string) > joined || (peer.created_at as string) > joined || asJoined?.has(r.id as string) || asJoined?.has(peer.id as string)) {
        // Once, from the side that is paid.
        if (amount > 0) cardTransfers.push({ id: r.id as string, date: r.date as string, createdAt: r.created_at as string, from: other.id, to: a.id, amount });
        else {
          // The sides can post days apart. What is owed moves over on the day the envelope does, the paid side's, or
          // "never more than is owed" would take the money from a card that doesn't owe it yet.
          const owedRow = owedRows[owedRows.length - 1]!;
          owedRow.date = peer.date as string;
          owedRow.createdAt = peer.created_at as string;
        }
        continue;
      }
    }
    if (sinceJoin(r)) onCard.set(r.id as string, r);
  }
  if (held.length) {
    for (const h of held) {
      const s = q.get(db, "SELECT transaction_id, other_transaction_id FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", h.transactionId, h.transactionId);
      const other = s ? (s.transaction_id === h.transactionId ? s.other_transaction_id : s.transaction_id) : null;
      h.toAccountId = other ? ((rowById.get(other as string)?.account_id as string) ?? null) : null;
    }
  }

  const facts = { byId, settings };
  const spends = new Map<string, Spend[]>();
  const spending: Spending[] = [];
  const flows: CardFlow[] = [];
  const envelopes = new Map<string, string | null>();
  const flow = (row: Row, kind: CardFlow["kind"], amount: number, envelope?: string) => flows.push({ id: row.id as string, card: row.account_id as string, date: row.date as string, createdAt: row.created_at as string, kind, amount, envelope });
  /** What a card's money does when no envelope in use takes it: To distribute paid, or gets it back. */
  const unfiled = (row: Row, amount: number, envelope?: string) => flow(row, amount < 0 ? "brought" : "refund", Math.abs(amount), envelope);
  const seen = new Set<string>();
  const income: BudgetFacts["income"] = [];
  for (const r of walkRows(db, {})) {
    const a = accounts.get(r.accountId)!;
    if (!a.card && !a.cash) continue;
    const row = rowById.get(r.id)!;
    const card = onCard.get(r.id);
    seen.add(r.id);
    // Money into cash that To distribute gets (`came`). A transfer from another bank account only moves it, and one from a
    // card is set aside on that card.
    const peer = peerOf(row);
    const from = peer ? accounts.get(peer.account_id as string) : undefined;
    if (a.cash && running && r.amount > 0 && !heldIds.has(r.id) && !row.is_starting_balance && !from?.cash && !from?.card) {
      const amount = r.parts.reduce((n, p) => {
        const e = p.categoryId ? envelopeOf(facts, p.categoryId) : null;
        const usedFrom = e ? settings.get(e)?.usedFrom : null;
        const inEnvelope = r.kind === "counted" && counts(row) && !!usedFrom && r.date >= usedFrom && madeItsOwn(settings.get(e!)!.levelSince, { date: r.date, createdAt: row.created_at as string });
        return n + (inEnvelope ? 0 : p.amount);
      }, 0);
      if (amount > 0) income.push({ id: r.id, date: r.date, createdAt: row.created_at as string, payee: r.payee, amount });
    }
    if (r.kind !== "counted") {
      // A transfer, or half of one: on a card, money in is a payment and money out fills it.
      if (card) flow(card, r.amount > 0 ? "payment" : "brought", Math.abs(r.amount));
      continue;
    }
    const inBudget = !heldIds.has(r.id) && counts(row);
    for (const p of r.parts) {
      let e: string | null = null;
      if (p.categoryId) {
        if (!envelopes.has(p.categoryId)) envelopes.set(p.categoryId, envelopeOf(facts, p.categoryId));
        e = envelopes.get(p.categoryId)!;
      }
      if (!e) {
        // Money in that nothing says is a payment counts as a refund, which never puts a card over.
        if (card) unfiled(card, p.amount);
        continue;
      }
      const s = { date: r.date, createdAt: row.created_at as string, amount: -p.amount, categoryId: p.categoryId!, accountId: r.accountId, id: r.id, payee: r.payeeId, counts: inBudget };
      (spends.get(e) ?? spends.set(e, []).get(e)!).push(s);
      if (!inBudget) continue;
      const set = settings.get(e);
      if (running && set?.usedFrom && s.date >= set.usedFrom && madeItsOwn(set.levelSince, s)) spending.push({ id: r.id, envelope: e, account: r.accountId, date: s.date, createdAt: s.createdAt, amount: s.amount });
      else if (card) unfiled(card, p.amount, e);
    }
  }
  // Card rows the reports leave out.
  for (const [id, r] of onCard) if (!seen.has(id)) flow(r, (r.amount as number) > 0 ? "payment" : "brought", Math.abs(r.amount as number));

  const moves = running
    ? q.all(db, "SELECT * FROM envelope_moves WHERE created_at >= ? ORDER BY date, created_at, rowid", startedAt).filter((m) => !without?.has(m.id as string)).map((m) => ({
        id: m.id as string,
        date: m.date as string,
        amount: m.amount as number,
        from: end(m.from_category_id, m.from_account_id),
        to: end(m.to_category_id, m.to_account_id),
        kind: m.kind as MoveKind,
        createdAt: m.created_at as string,
      }))
    : [];

  const envelopeMoves = new Map<string, Touch[]>();
  const cardMoves = new Map<string, Touch[]>();
  const ends = { byId, settings, accounts };
  for (const move of moves) {
    for (const [end, sign] of [[move.to, 1], [move.from, -1]] as const) {
      const key = endKey(ends, end, move.createdAt);
      if (!key) continue;
      const [map, id] = "envelope" in key ? [envelopeMoves, key.envelope] : [cardMoves, key.card];
      const list = map.get(id) ?? map.set(id, []).get(id)!;
      // Both ends in one envelope, as after a merge: nothing moved.
      if (list.at(-1)?.move === move) list.pop();
      else list.push({ move, sign });
    }
  }

  return { today, running, startDate, budgetingOn, categories, byId, children, settings, accounts, spends, moves, envelopeMoves, cardMoves, spending, flows, cardTransfers, owedRows, held, cash, owed, counted, income };
}

/**
 * A category that became a line of its own when its group was made counts only from that moment: rows dated later, and
 * rows of that day added after it.
 */
const madeItsOwn = (since: string | null, row: { date: string; createdAt: string }) =>
  !since || row.date > since.slice(0, 10) || (row.date === since.slice(0, 10) && row.createdAt > since);

/**
 * The envelope or card an end of a move counts in now; null is To distribute. A card's end counts only for a move made
 * since it joined: an older one stays with To distribute, as while the card was outside.
 */
export function endKey(f: Pick<BudgetFacts, "byId" | "settings" | "accounts">, e: MoveEnd, createdAt?: string): { envelope: string } | { card: string } | null {
  if (!e) return null;
  if ("accountId" in e) {
    const a = f.accounts.get(e.accountId);
    return a?.card && !(a.joined && createdAt !== undefined && createdAt <= a.joined.at) ? { card: e.accountId } : null;
  }
  const envelope = envelopeOf(f, e.categoryId);
  return envelope ? { envelope } : null;
}

export const inUseSince = (f: BudgetFacts, envelope: string) => (f.running ? (f.settings.get(envelope)?.usedFrom ?? null) : null);

/** The envelopes in use. */
export function usedEnvelopes(f: BudgetFacts): string[] {
  return [...f.settings.keys()].filter((id) => inUseSince(f, id) && atLevel(f, id) && envelopeOf(f, id) === id);
}

/** The moves as the walk reads them. */
function walkMoves(f: BudgetFacts, extra: BudgetMove[]): WalkMove[] {
  return [...f.moves, ...extra].map((m) => {
    // An envelope starts with nothing on the day it counts from, so what named it before that isn't its own.
    const counted = (e: MoveEnd) => {
      const key = endKey(f, e, m.createdAt);
      return key && "envelope" in key && m.date < (inUseSince(f, key.envelope) ?? ALWAYS) ? null : key;
    };
    return { date: m.date, createdAt: m.createdAt, amount: m.amount, from: counted(m.from), to: counted(m.to), adjust: m.kind === "adjust" };
  });
}

/** Walk every day, with `extra` moves as if they had been made. */
export function walkBudget(f: BudgetFacts, extra: BudgetMove[] = []): Walked {
  const envelopes = new Map(usedEnvelopes(f).map((id) => [id, { usedFrom: f.settings.get(id)!.usedFrom!, usedOn: f.settings.get(id)!.usedOn }]));
  const cards = [...f.accounts.values()].filter((a) => a.card).map((a) => a.id);
  return walk({ envelopes, spending: f.spending, cards, flows: f.flows, transfers: f.cardTransfers, moves: walkMoves(f, extra), owed: f.owedRows, budgetingOn: f.budgetingOn });
}

/** The last step on or before a day (every day by default). */
function at<T extends { date: string }>(series: T[] | undefined, through: string): T | undefined {
  let out: T | undefined;
  for (const d of series ?? []) {
    if (d.date > through) break;
    out = d;
  }
  return out;
}

/** What an envelope in use has at the end of a day: below zero is negative. */
export const envelopeLeft = (w: Walked, envelope: string, through = ALWAYS) => at<EnvelopeStep>(w.envelopes.get(envelope), through)?.left ?? 0;

/** A card's envelope at the end of a day: what is set aside on it, and what it is over by. */
export function cardAt(w: Walked, accountId: string, through = ALWAYS): { left: number; over: number } {
  const step = at<CardStep>(w.cards.get(accountId), through);
  return { left: step?.left ?? 0, over: step?.over ?? 0 };
}

/** What a card can give or shows: negative while it is over, otherwise what is set aside. */
export function cardAvailable(w: Walked, accountId: string, through = ALWAYS): number {
  const { left, over } = cardAt(w, accountId, through);
  return over > 0 ? -over : left;
}

/** How much money a card can still use: what it is over, and what it owes beyond what is set aside. */
export function cardCanUse(f: BudgetFacts, w: Walked, accountId: string): number {
  const { left, over } = cardAt(w, accountId);
  return over + Math.max((f.owed.get(accountId) ?? 0) - left, 0);
}

const trials = new WeakMap<BudgetFacts, Map<string, Walked>>();

/**
 * The walk as if every envelope not in use had been in use since `since` with nothing put in: what a gray line shows, so
 * that putting in exactly that much brings it to zero. It knows what a refund to a card can't give back.
 */
function walkAsIfUsed(f: BudgetFacts, since: string): Walked {
  const cached = trials.get(f) ?? trials.set(f, new Map()).get(f)!;
  const known = cached.get(since);
  if (known) return known;
  const used = new Set(usedEnvelopes(f));
  const envelopes = new Map([...used].map((id) => [id, { usedFrom: f.settings.get(id)!.usedFrom!, usedOn: f.settings.get(id)!.usedOn }]));
  const spending = [...f.spending];
  const moved = new Set<string>();
  for (const [id, rows] of f.spends) {
    if (used.has(id)) continue;
    envelopes.set(id, { usedFrom: since, usedOn: ALWAYS });
    moved.add(id);
    const made = f.settings.get(id)?.levelSince ?? null;
    for (const s of rows) if (s.counts && s.date >= since && madeItsOwn(made, s)) spending.push({ id: s.id, envelope: id, account: s.accountId, date: s.date, createdAt: s.createdAt, amount: s.amount });
  }
  const flows = f.flows.filter((x) => !(x.envelope && moved.has(x.envelope) && x.date >= since && madeItsOwn(f.settings.get(x.envelope)?.levelSince ?? null, x)));
  const cards = [...f.accounts.values()].filter((a) => a.card).map((a) => a.id);
  const w = walk({ envelopes, spending, cards, flows, transfers: f.cardTransfers, moves: walkMoves(f, []), owed: f.owedRows, budgetingOn: f.budgetingOn });
  cached.set(since, w);
  return w;
}

/** Cash less what every envelope in use and every card has set aside; a negative one counts as nothing. */
export function toDistribute(f: BudgetFacts, w = walkBudget(f)): number {
  let out = f.cash;
  for (const id of usedEnvelopes(f)) out -= Math.max(envelopeLeft(w, id), 0);
  for (const a of f.accounts.values()) if (a.card) out -= cardAt(w, a.id).left;
  return out;
}

/** The median of the last 6 full months of what these categories spent, started or not. */
export function usualMonth(f: BudgetFacts, envelope: string, categories: Set<string>): number {
  const months = [1, 2, 3, 4, 5, 6].map((n) => {
    const from = monthStart(f.today, -n);
    const to = monthEnd(f.today, -n);
    return (f.spends.get(envelope) ?? []).reduce((sum, s) => sum + (s.date >= from && s.date <= to && categories.has(s.categoryId) ? s.amount : 0), 0);
  });
  months.sort((a, b) => a - b);
  return Math.max(Math.round((months[2]! + months[3]!) / 2), 0);
}

/** How far back money in is shown. */
const CAME_DAYS = 35;

/**
 * The money that came in since the last Distribute, by the day it is dated: the newest names it. Only for the wording and
 * which button is the main one. An undone Distribute has no moves left, so it isn't the last one.
 */
function cameIn(f: BudgetFacts): BudgetView["toDistribute"]["came"] {
  const last = f.moves.filter((m) => m.kind === "distribute").map((m) => m.createdAt).sort().at(-1);
  const since = addDays(f.today, -CAME_DAYS);
  const rows = f.income
    .filter((r) => r.date >= since && (!last || r.createdAt > last))
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const newest = rows.at(-1);
  return newest ? { date: newest.date, payee: newest.payee, amount: rows.reduce((n, r) => n + r.amount, 0), count: rows.length } : null;
}

// ---------- the view ----------

export interface BudgetAmounts {
  /** Null only for a period before an envelope was put in use: then only `spent` says anything. */
  had: number | null;
  putIn: number | null;
  /** What it had when the period began and what was put in since: the number the person types. */
  allocated: number | null;
  /** Written by a change of categories or accounts. It belongs in the sum. */
  changed: number;
  spent: number;
  /** How much of `spent` To distribute paid before the sum starts, on a category that isn't in use. */
  earlier: number;
  /** What became card debt, and what was refunded to a card that had already been paid. */
  onDebt: number;
  toCard: number;
  /** allocated + changed - (spent - earlier) + onDebt - toCard. */
  available: number | null;
}

export interface BudgetLine extends BudgetAmounts {
  categoryId: string;
  name: string;
  depth: number;
  /** A group only adds up the envelopes under it; a part only says what was spent in it. */
  kind: "envelope" | "group" | "part";
  /** A group's own envelope, for what is filed on it. */
  other: boolean;
  /** Given money, or in a group, holding one that was. A negative one in use stands out; one not in use is gray. */
  inUse: boolean;
  /** The cards that took debt in the period. */
  debtCards: string[];
  /** On a group's "other" that isn't in use: the transactions that are above the envelopes. */
  aboveEnvelopes: string[];
  /** Spent filed on this category itself, when others are under it. */
  ownSpent: number;
  hidden: boolean;
  usedFrom: string | null;
  /** The day the figures start, when that is later than the window's first. */
  since: string | null;
  /** To send back when changing the level. */
  version: number;
  /** A usual month of an envelope: the median of the last 6 full months. Null for a group or a part. */
  usual: number | null;
  /** Bought from at least 3 times in a usual month. */
  everyday: boolean;
  /** How long what is available lasts at the usual pace, for an everyday envelope with 3 full months behind it. */
  days: number | null;
  /** Its goal, on an envelope that has one. */
  goal: LineGoal | null;
  /** Set when this month's spending is ahead of the envelope's own past months (`aheadOfUsual`). */
  ahead: Ahead | null;
}

export interface Ahead {
  /** Spent so far this month and what usually still follows. */
  heading: number;
  /** What that is more than 5% over: the goal as a month's worth, or a usual month. */
  against: number;
  goal: boolean;
}

/** An envelope's goal, and what follows from it today (budget-goals.ts `lineGoals`). */
export interface LineGoal {
  goal: Goal;
  auto: boolean;
  /** A goal by a date: what to put in now, and whether that is each paycheck or each month. */
  each: number | null;
  per: "paycheck" | "month" | null;
  /** When it fills next, when that is known. */
  next: string | null;
  /** What the last fill was short by. */
  short: number;
  /** The month of a goal by a date is over. */
  overdue: boolean;
}

/** An envelope in use that went over on a card this month. */
export interface WentOver {
  categoryId: string;
  name: string;
  amount: number;
  /** The last day it did. */
  date: string;
  /** How much of it is on each card, by the day it went over, so that an answer covers only the days it saw. */
  cards: { accountId: string; amount: number; days: { date: string; amount: number }[] }[];
}

export interface BudgetCard {
  accountId: string;
  name: string;
  had: number;
  putIn: number;
  changed: number;
  /** Purchases that filled it, and payments and refunds that emptied it. */
  filled: number;
  paid: number;
  /** What is available and what was paid in the period. */
  allocated: number;
  available: number;
  /** What purchases have set aside, also while the card is over. */
  setAside: number;
  balance: number;
  debt: number;
}

export interface BudgetView {
  style: "envelopes" | "none";
  startDate: string | null;
  from: string;
  to: string;
  /** Whether money was ever allocated. Until then there is one envelope, and its number is `toDistribute.amount`. */
  budgeting: boolean;
  toDistribute: {
    amount: number;
    onTheWay: Held[];
    /** What the last daily run put into envelopes, if any: the day, how much and how many. */
    filled: { date: string; amount: number; count: number; name: string | null } | null;
    /** Money in of the last 35 days, added since the last Distribute. */
    came: { date: string; payee: string | null; amount: number; count: number } | null;
  };
  /** What all cards owe beyond what is set aside for them. */
  cardDebt: number;
  /**
   * Rows waiting for approval, which no envelope has until then: from the budget's start (or the period's first day, if
   * earlier) through the period's end, since Available runs on from earlier months.
   */
  unapproved: Waiting & { from: string };
  /** What is below zero today, whatever the period. */
  negative: { categoryId: string | null; accountId: string | null; name: string; amount: number }[];
  /** Over on a card this month, whatever the period. */
  wentOver: WentOver[];
  lines: BudgetLine[];
  cards: BudgetCard[];
  lastMoveId: string | null;
}

export interface BudgetWindow {
  /** The person's own day, which decides what is still on the way. */
  today: string;
  from?: string;
  to?: string;
}

const subtree = (f: BudgetFacts, id: string): CategoryNode[] => {
  const c = f.byId.get(id)!;
  return [c, ...(f.children.get(id) ?? []).flatMap((k) => subtree(f, k.id))];
};

const sum = (rows: Spend[]) => rows.reduce((n, s) => n + s.amount, 0);
const total = <T>(list: T[], value: (x: T) => number) => list.reduce((n, x) => n + value(x), 0);

/** What an envelope's rows say about its habits, whatever the period. */
export function habits(f: BudgetFacts, envelope: string): { usual: number; everyday: boolean } {
  const ids = new Set(subtree(f, envelope).map((c) => c.id));
  const counts = [1, 2, 3, 4, 5, 6].map((n) => {
    const from = monthStart(f.today, -n);
    const to = monthEnd(f.today, -n);
    return (f.spends.get(envelope) ?? []).filter((s) => s.amount > 0 && s.date >= from && s.date <= to && ids.has(s.categoryId)).length;
  });
  counts.sort((a, b) => a - b);
  return { usual: usualMonth(f, envelope, ids), everyday: (counts[2]! + counts[3]!) / 2 >= 3 };
}

/** Days of the usual pace that `available` covers, once there are 3 full months to go by. */
function lasts(f: BudgetFacts, envelope: string, { usual, everyday }: { usual: number; everyday: boolean }, available: number | null): number | null {
  if (!everyday || !usual || available === null || available <= 0) return null;
  const before = monthStart(f.today, -2);
  if (!(f.spends.get(envelope) ?? []).some((s) => s.date < before)) return null;
  return Math.floor(available / (usual / 30.4));
}

const median = (list: number[]) => {
  const s = [...list].sort((a, b) => a - b);
  return Math.round((s[Math.floor((s.length - 1) / 2)]! + s[Math.ceil((s.length - 1) / 2)]!) / 2);
};

/** A goal of an amount every so often as a month's worth; null for the others, which say nothing about a month. */
function monthly(goal: Goal | undefined): number | null {
  if (goal?.kind !== "every" || goal.unit === "payday") return null;
  const n = goal.n ?? 1;
  return Math.round(goal.unit === "month" ? goal.amount / n : (goal.amount * 30.4) / (n * (goal.unit === "week" ? 7 : 1)));
}

/** Each payee's purchases in some rows, as transaction ids, earliest first. A split row is one purchase. */
function purchases(rows: Spend[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const s of [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
    if (!s.payee || s.amount <= 0) continue;
    const ids = out.get(s.payee) ?? out.set(s.payee, []).get(s.payee)!;
    if (!ids.includes(s.id)) ids.push(s.id);
  }
  return out;
}

/**
 * Whether an everyday envelope is ahead this month, by its own past months and never by an even pace: more spent by this
 * day than in any of the last 6 full months with history, at least 3, and heading more than 5% over its goal or usual month. Bills
 * early in a month are in the past months by that day too, so they don't set it off; one that comes sooner than usual
 * isn't expected a second time.
 */
export function aheadOfUsual(f: BudgetFacts, envelope: string, goal: Goal | undefined): Ahead | null {
  const ids = new Set(subtree(f, envelope).map((c) => c.id));
  const rows = (f.spends.get(envelope) ?? []).filter((s) => ids.has(s.categoryId) && s.date <= f.today);
  if (!rows.length) return null;
  const first = monthStart(rows.reduce((d, s) => (s.date < d ? s.date : d), f.today));
  const within = (from: string, to: string) => rows.filter((s) => s.date >= from && s.date <= to);
  const between = (from: string, to: string) => sum(within(from, to));
  const lastDay = f.today === monthEnd(f.today);
  const months = [1, 2, 3, 4, 5, 6]
    // The month it starts in may be a part one, so it isn't compared.
    .filter((n) => monthStart(f.today, -n) > first)
    .map((n) => {
      const from = monthStart(f.today, -n);
      const end = monthEnd(f.today, -n);
      // The same day of that month, its last when this is this month's last or that month is shorter.
      const day = addDays(from, Number(f.today.slice(8)) - 1);
      const by = lastDay || day > end ? end : day;
      const all = within(from, end);
      return { total: sum(all), by: between(from, by), later: all.filter((s) => s.date > by), bought: purchases(all) };
    });
  if (months.length < 3) return null;
  const thisMonth = within(monthStart(f.today), f.today);
  const spent = sum(thisMonth);
  if (spent <= Math.max(...months.map((m) => m.by))) return null;
  // A payee paid once or twice a month is a bill: what of it has come this month doesn't still follow.
  const paid = [...purchases(thisMonth)].filter(([payee]) => months.every((m) => (m.bought.get(payee)?.length ?? 0) <= 2));
  const follows = (m: (typeof months)[number]) => {
    const came = new Set(paid.flatMap(([payee, ids]) => m.bought.get(payee)?.slice(0, ids.length) ?? []));
    return sum(m.later.filter((s) => !came.has(s.id) || s.amount <= 0));
  };
  const heading = spent + Math.max(median(months.map(follows)), 0);
  const target = monthly(goal);
  const against = target ?? median(months.map((m) => m.total));
  return against > 0 && heading * 100 > against * 105 ? { heading, against, goal: target !== null } : null;
}

/** One envelope over a window, with which of its rows the window counts. */
export function envelopeWindow(f: BudgetFacts, w: Walked, envelope: string, from: string, to: string) {
  const through = to >= f.today ? ALWAYS : to;
  const spends = f.spends.get(envelope) ?? [];
  const usedFrom = inUseSince(f, envelope);
  const levelSince = f.settings.get(envelope)?.levelSince ?? null;
  const levelDay = levelSince?.slice(0, 10) ?? "";
  const none = { had: null, putIn: null, allocated: null, changed: 0, spent: 0, earlier: 0, onDebt: 0, toCard: 0, available: null };
  if (usedFrom) {
    const since = [from, usedFrom].sort().at(-1)!;
    if (through < since) {
      const rows = spends.filter((s) => s.date >= from && s.date <= through);
      return { amounts: { ...none, spent: sum(rows) } as BudgetAmounts, rows, usedFrom, since: null, debtCards: [] as string[], above: [] as string[] };
    }
    const steps = (w.envelopes.get(envelope) ?? []).filter((s) => s.date >= since && s.date <= through);
    const had = envelopeLeft(w, envelope, addDays(since, -1));
    const putIn = total(steps, (s) => s.put);
    const amounts: BudgetAmounts = {
      had,
      putIn,
      allocated: had + putIn,
      changed: total(steps, (s) => s.changed),
      spent: total(steps, (s) => s.spent),
      earlier: 0,
      onDebt: total(steps, (s) => s.onDebt),
      toCard: total(steps, (s) => s.toCard),
      available: envelopeLeft(w, envelope, through),
    };
    const rows = spends.filter((s) => s.counts && s.date >= since && s.date <= through && madeItsOwn(levelSince, s));
    return { amounts, rows, usedFrom, since: since > from ? since : null, debtCards: [...new Set(steps.flatMap((s) => s.debtCards))], above: [] as string[] };
  }
  // Not in use, its spending comes straight out of To distribute. It shows what it would have if it were in use from
  // the first of the month with nothing put in.
  const sumStart = [monthStart(through === ALWAYS ? f.today : to), through < levelDay ? "" : levelDay].sort().at(-1)!;
  const made = through < levelDay ? null : levelSince;
  const rows = spends.filter((s) => s.date >= from && s.date <= through && madeItsOwn(made, s));
  const paid = f.running ? spends.filter((s) => s.counts && s.date >= sumStart && s.date <= through && madeItsOwn(levelSince, s)) : [];
  const trial = paid.length ? walkAsIfUsed(f, sumStart) : null;
  const start = from > sumStart ? from : sumStart;
  const steps = (trial?.envelopes.get(envelope) ?? []).filter((s) => s.date >= start && s.date <= through);
  const had = trial ? envelopeLeft(trial, envelope, addDays(start, -1)) : 0;
  const amounts: BudgetAmounts = {
    ...none,
    had,
    putIn: 0,
    allocated: had,
    spent: sum(rows),
    earlier: sum(rows) - sum(paid.filter((s) => s.date >= from)),
    onDebt: total(steps, (s) => s.onDebt),
    toCard: total(steps, (s) => s.toCard),
    available: trial ? envelopeLeft(trial, envelope, through) : 0,
  };
  return { amounts, rows, usedFrom, since: sumStart > from ? sumStart : null, debtCards: [] as string[], above: [...new Set(paid.map((s) => s.id))] };
}

const addAmounts = (list: BudgetAmounts[]): BudgetAmounts => {
  const known = (key: "had" | "putIn" | "allocated" | "available") => (list.some((a) => a[key] !== null) ? total(list, (a) => a[key] ?? 0) : null);
  const all = (key: "changed" | "spent" | "earlier" | "onDebt" | "toCard") => total(list, (a) => a[key]);
  return { had: known("had"), putIn: known("putIn"), allocated: known("allocated"), changed: all("changed"), spent: all("spent"), earlier: all("earlier"), onDebt: all("onDebt"), toCard: all("toCard"), available: known("available") };
};

function lines(f: BudgetFacts, w: Walked, from: string, to: string, goals: Map<string, LineGoal>): BudgetLine[] {
  const out: BudgetLine[] = [];
  const base = (c: CategoryNode, depth: number) => ({ categoryId: c.id, name: c.name, depth, hidden: !c.visible, version: f.settings.get(c.id)?.version ?? 0 });
  const kids = (id: string | null) => (f.children.get(id) ?? []).filter((c) => c.role !== READY_TO_ASSIGN);
  const isSplit = (id: string) => !!f.settings.get(id)?.split && kids(id).length > 0;
  /** A hidden category is listed while money or a shortfall is left in it. */
  const hasBalance = (id: string): boolean => (inUseSince(f, id) !== null && envelopeLeft(w, id) !== 0) || (isSplit(id) && kids(id).some((c) => hasBalance(c.id)));
  /** Ready to Assign is money to distribute, so what only holds it isn't listed. */
  const onlyIncome = (c: CategoryNode) => (f.children.get(c.id) ?? []).length > 0 && kids(c.id).length === 0 && !f.spends.has(c.id) && !inUseSince(f, c.id);
  const envelope = (c: CategoryNode, depth: number, win: ReturnType<typeof envelopeWindow>, other: boolean): BudgetLine => {
    const habit = habits(f, c.id);
    const goal = goals.get(c.id) ?? null;
    // Only today's view of an envelope that was given money, and not beside a note that matters more.
    const quiet = win.usedFrom === null || f.budgetingOn === null || to < f.today || !habit.everyday || win.amounts.onDebt > 0 || (win.amounts.available ?? 0) < 0;
    return {
    ...base(c, depth),
    goal,
    ahead: quiet ? null : aheadOfUsual(f, c.id, goal?.goal),
    usual: habit.usual,
    everyday: habit.everyday,
    days: win.usedFrom !== null && to >= f.today ? lasts(f, c.id, habit, win.amounts.available) : null,
    kind: "envelope",
    other,
    inUse: win.usedFrom !== null,
    debtCards: win.debtCards,
    aboveEnvelopes: other ? win.above : [],
    usedFrom: win.usedFrom,
    since: win.since,
    ownSpent: !other && kids(c.id).length ? sum(win.rows.filter((s) => s.categoryId === c.id)) : 0,
    ...win.amounts,
    };
  };

  const parts = (c: CategoryNode, depth: number, rows: Spend[]) => {
    for (const k of kids(c.id)) {
      if (!k.visible) continue;
      const ids = new Set(subtree(f, k.id).map((x) => x.id));
      out.push({
        ...base(k, depth), goal: null, ahead: null, usual: null, everyday: false, days: null, kind: "part", other: false, inUse: false, debtCards: [], aboveEnvelopes: [], usedFrom: null, since: null,
        had: null, putIn: null, allocated: null, changed: 0, earlier: 0, onDebt: 0, toCard: 0, available: null,
        spent: sum(rows.filter((s) => ids.has(s.categoryId))),
        ownSpent: kids(k.id).length ? sum(rows.filter((s) => s.categoryId === k.id)) : 0,
      });
      parts(k, depth + 1, rows);
    }
  };

  /** Lists a category and what is under it, and gives back the lines of its envelopes. */
  const list = (c: CategoryNode, depth: number): BudgetLine[] => {
    if (c.role === READY_TO_ASSIGN || onlyIncome(c) || (!c.visible && !hasBalance(c.id))) return [];
    if (!isSplit(c.id)) {
      const win = envelopeWindow(f, w, c.id, from, to);
      const line = envelope(c, depth, win, false);
      out.push(line);
      parts(c, depth + 1, win.rows);
      return [line];
    }
    const start = out.length;
    const under: BudgetLine[] = [];
    const own = envelopeWindow(f, w, c.id, from, to);
    const a = own.amounts;
    // Money or a lack counts also when the period has no rows of it: a refund or spending earlier in the month.
    if (own.rows.length || f.settings.get(c.id)?.goal || a.available || (own.usedFrom && (a.had || a.putIn || a.changed))) {
      const line = envelope(c, depth + 1, own, true);
      out.push(line);
      under.push(line);
    }
    for (const k of kids(c.id)) under.push(...list(k, depth + 1));
    out.splice(start, 0, {
      ...base(c, depth), goal: null, ahead: null, usual: null, everyday: false, days: null, kind: "group", other: false, usedFrom: null, since: null, ownSpent: 0, aboveEnvelopes: [],
      inUse: under.some((l) => l.inUse), debtCards: [...new Set(under.flatMap((l) => l.debtCards))], ...addAmounts(under),
    });
    return under;
  };
  for (const c of kids(null)) list(c, 1);
  return out;
}

export function cardViews(f: BudgetFacts, w: Walked, from: string, to: string): BudgetCard[] {
  const through = to >= f.today ? ALWAYS : to;
  const out: BudgetCard[] = [];
  for (const a of f.accounts.values()) {
    if (!a.card) continue;
    const steps = (w.cards.get(a.id) ?? []).filter((d) => d.date >= from && d.date <= through);
    const available = cardAvailable(w, a.id, through);
    const balance = f.owed.get(a.id) ?? 0;
    const now = cardAt(w, a.id);
    if (a.closed && !balance && !now.left && !now.over) continue;
    const paid = total(steps, (d) => d.paid);
    out.push({
      accountId: a.id,
      name: a.name,
      had: cardAvailable(w, a.id, addDays(from, -1)),
      putIn: total(steps, (d) => d.put),
      changed: total(steps, (d) => d.changed),
      filled: total(steps, (d) => d.filled),
      paid,
      allocated: available + paid,
      available,
      setAside: cardAt(w, a.id, through).left,
      balance,
      debt: Math.max(balance - now.left, 0),
    });
  }
  return out;
}

/** Envelopes that went over on a card since the first of the month, less what refunds have taken off that debt since. */
function wentOver(f: BudgetFacts, w: Walked): WentOver[] {
  if (!f.budgetingOn) return [];
  const since = monthStart(f.today);
  return usedEnvelopes(f).flatMap((id) => {
    const steps = (w.envelopes.get(id) ?? []).filter((s) => s.date >= since);
    // In the order of the days: a refund takes off what went over earlier this month, the latest first, and one of
    // older debt nothing.
    const by = new Map<string, { date: string; amount: number }[]>();
    for (const s of steps) {
      for (const [card, change] of s.debtByCard) {
        const days = by.get(card) ?? [];
        by.set(card, days);
        // A move of categories cuts a day into two steps: still one day, as an answer is kept per day.
        const sameDay = days.at(-1)?.date === s.date ? days.at(-1)! : null;
        if (change > 0 && sameDay) sameDay.amount += change;
        else if (change > 0) days.push({ date: s.date, amount: change });
        for (let back = -change; back > 0 && days.length; ) {
          const last = days.at(-1)!;
          const off = Math.min(back, last.amount);
          last.amount -= off;
          back -= off;
          if (!last.amount) days.pop();
        }
      }
    }
    const cards = [...by].filter(([, days]) => days.length).map(([accountId, days]) => ({ accountId, amount: total(days, (d) => d.amount), days }));
    if (!cards.length) return [];
    const name = f.settings.get(id)?.split ? `${f.byId.get(id)!.name}, other` : f.byId.get(id)!.name;
    const date = steps.filter((s) => s.debtCards.length).at(-1)!.date;
    return [{ categoryId: id, name, amount: total(cards, (c) => c.amount), date, cards }];
  });
}

/** The window asked for, this month by default. */
function window(opts: BudgetWindow) {
  const from = opts.from ?? monthStart(opts.today);
  const to = opts.to ?? opts.today;
  if (from > to) throw new CommandError("A period can't start after it ends", "bad_query");
  return { from, to };
}

function lastFill(f: BudgetFacts): BudgetView["toDistribute"]["filled"] {
  const auto = f.moves.filter((m) => m.kind === "auto");
  const date = auto.at(-1)?.date;
  if (!date) return null;
  const last = auto.filter((m) => m.date === date);
  const to = last[0]!.to;
  const name = last.length === 1 && to && "categoryId" in to ? (f.byId.get(to.categoryId)?.name ?? null) : null;
  return { date, amount: last.reduce((n, m) => n + m.amount, 0), count: last.length, name };
}

/** Reads what the goals say; budget-goals.ts has it, and imports this file. */
export type GoalReader = (db: Db, f: BudgetFacts, w: Walked) => Map<string, LineGoal>;

export function budgetView(db: Db, opts: BudgetWindow, goals: GoalReader): BudgetView {
  const { from, to } = window(opts);
  const f = loadBudget(db, opts.today);
  const w = walkBudget(f);
  const negative: BudgetView["negative"] = [];
  // Today's, whatever the window: To distribute is always today's.
  for (const id of usedEnvelopes(f)) {
    const left = envelopeLeft(w, id);
    if (left < 0) negative.push({ categoryId: id, accountId: null, name: f.settings.get(id)?.split ? `${f.byId.get(id)!.name}, other` : f.byId.get(id)!.name, amount: -left });
  }
  const order = new Map(f.categories.map((c, i) => [c.id, i]));
  negative.sort((a, b) => order.get(a.categoryId!)! - order.get(b.categoryId!)!);
  for (const a of f.accounts.values()) {
    const over = a.card ? cardAt(w, a.id).over : 0;
    if (over > 0) negative.push({ categoryId: null, accountId: a.id, name: a.name, amount: over });
  }
  const cards = cardViews(f, w, from, to);
  const since = f.startDate && f.startDate < from ? f.startDate : from;
  return {
    style: f.running ? "envelopes" : "none",
    startDate: f.startDate,
    from,
    to,
    budgeting: f.budgetingOn !== null,
    toDistribute: { amount: toDistribute(f, w), onTheWay: f.held, filled: lastFill(f), came: cameIn(f) },
    cardDebt: total(cards, (c) => c.debt),
    unapproved: { ...(f.running ? waitingFor(db, { dateFrom: since, dateTo: to }) : { count: 0, amount: 0 }), from: since },
    negative,
    wentOver: wentOver(f, w),
    lines: lines(f, w, from, to, goals(db, f, w)),
    cards,
    lastMoveId: lastMoveId(db),
  };
}

// ---------- details ----------

export interface BudgetEntry {
  transactionId: string;
  date: string;
  accountId: string;
  account: string;
  payee: string | null;
  amount: number;
  onCard: boolean;
}

export interface EnvelopeDetail {
  line: BudgetLine;
  /** The last 6 months, oldest first. */
  months: { month: string; spent: number }[];
  usualMonth: number;
  /** How much of the window's spending was on cards. */
  onCards: number;
  entries: BudgetEntry[];
  /** For a group's flagged "other" line: every row in `line.aboveEnvelopes`, with what of it is filed on the group. */
  above: (BudgetEntry & { version: number })[];
  moves: BudgetMove[];
}

const DETAIL_ROWS = 50;

function entries(db: Db, f: BudgetFacts, rows: { id: string; accountId: string; date: string; amount: number }[], most = DETAIL_ROWS): BudgetEntry[] {
  return [...rows]
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
    .slice(0, most)
    .map((r) => ({
      transactionId: r.id,
      date: r.date,
      accountId: r.accountId,
      account: f.accounts.get(r.accountId)!.name,
      payee: (q.get(db, "SELECT p.name FROM transactions t JOIN payees p ON p.id = t.payee_id WHERE t.id = ?", r.id)?.name as string | undefined) ?? null,
      amount: r.amount,
      onCard: f.accounts.get(r.accountId)!.card,
    }));
}

const newestMoves = (touches: Touch[] = []) => touches.map((t) => t.move).reverse().slice(0, DETAIL_ROWS);

export function envelopeDetail(db: Db, categoryId: string, opts: BudgetWindow, goals: GoalReader): EnvelopeDetail {
  const { from, to } = window(opts);
  const f = loadBudget(db, opts.today);
  const envelope = envelopeOf(f, categoryId);
  const walked = walkBudget(f);
  const all_lines = lines(f, walked, from, to, goals(db, f, walked));
  // A category grouped below an envelope shows that envelope.
  const line = all_lines.find((l) => l.kind === "envelope" && l.categoryId === envelope) ?? all_lines.find((l) => l.categoryId === categoryId);
  if (!envelope || !line) throw new CommandError("There's no envelope for that category", "not_found");
  const w = envelopeWindow(f, walked, envelope, from, to);
  const all = f.spends.get(envelope) ?? [];
  // From all the rows, not the period's: they are flagged from the first of the month. A split can have several parts
  // on the group: one row, their sum.
  const above = new Map<string, (typeof all)[number]>();
  const flagged = new Set(line.aboveEnvelopes);
  for (const s of all) if (flagged.has(s.id)) above.set(s.id, { ...s, amount: s.amount + (above.get(s.id)?.amount ?? 0) });
  return {
    line,
    months: [5, 4, 3, 2, 1, 0].map((n) => {
      const month = monthStart(opts.today, -n).slice(0, 7);
      return { month, spent: sum(all.filter((s) => s.date.startsWith(month))) };
    }),
    usualMonth: usualMonth(f, envelope, new Set(subtree(f, envelope).map((c) => c.id))),
    onCards: sum(w.rows.filter((s) => f.accounts.get(s.accountId)!.card)),
    entries: entries(db, f, w.rows.map((s) => ({ ...s, amount: -s.amount }))),
    above: entries(db, f, [...above.values()].map((s) => ({ ...s, amount: -s.amount })), Infinity).map((e) => ({ ...e, version: q.get(db, "SELECT version FROM transactions WHERE id = ?", e.transactionId)!.version as number })),
    moves: newestMoves(f.envelopeMoves.get(envelope)),
  };
}

/**
 * One thing that went into or out of a card's envelope. `amount` is what it changed there, positive into it, and `of`
 * is what the row or move came to when that is another figure: a purchase partly on debt, say.
 */
export interface CardActivity {
  key: string;
  date: string;
  kind: "purchase" | "refund" | "payment" | "put" | "took" | "from-card" | "to-card" | "returned";
  amount: number;
  of: number | null;
  payee: string | null;
  /** The other card of a balance transfer. */
  other: string | null;
}

export interface CardDetail {
  card: BudgetCard;
  /** The period's, newest first. */
  activity: CardActivity[];
}

/** What a card's rows, moves and balance transfers did to its envelope, day by day as the walk settled them. */
function cardActivity(db: Db, f: BudgetFacts, w: Walked, accountId: string, from: string, to: string): CardActivity[] {
  // A period up to today has what is dated ahead too, as the card's figures do.
  const inWindow = (date: string) => date >= from && (date <= to || to >= f.today);
  const out: CardActivity[] = [];
  const line = (kind: CardActivity["kind"], key: string, date: string, amount: number, more: Partial<CardActivity> = {}) => out.push({ key, date, kind, amount, of: null, payee: null, other: null, ...more });

  // What the walk settled for each day, which can be in parts.
  type Day = Pick<CardStep, "envelopes" | "refunded" | "transfers" | "dropped" | "returned">;
  const days = new Map<string, Day>();
  for (const s of w.cards.get(accountId) ?? []) {
    const day = days.get(s.date) ?? days.set(s.date, { envelopes: new Map(), refunded: 0, transfers: [], dropped: 0, returned: 0 }).get(s.date)!;
    for (const [id, share] of s.envelopes) {
      const sum = day.envelopes.get(id) ?? day.envelopes.set(id, { set: 0, debt: 0 }).get(id)!;
      sum.set += share.set;
      sum.debt += share.debt;
    }
    day.refunded += s.refunded;
    day.transfers.push(...s.transfers);
    day.dropped += s.dropped;
    day.returned += s.returned;
  }

  // The rows, in the order they were added: what of each was spending, a refund or a payment.
  type Parts = { date: string; createdAt: string; flows: CardFlow[]; spending: Spending[] };
  const rows = new Map<string, Parts>();
  const row = (id: string, at: { date: string; createdAt: string }) => rows.get(id) ?? rows.set(id, { date: at.date, createdAt: at.createdAt, flows: [], spending: [] }).get(id)!;
  for (const x of f.flows) if (x.card === accountId) row(x.id, x).flows.push(x);
  for (const x of f.spending) if (x.account === accountId) row(x.id, x).spending.push(x);
  const ids = [...rows.keys()].sort((a, b) => rows.get(a)!.createdAt.localeCompare(rows.get(b)!.createdAt) || a.localeCompare(b));

  // A day's debt and refunds are shared out over its rows: the first added are the covered ones.
  const at = (date: string, envelope: string) => `${date} ${envelope}`;
  const bought = new Map<string, number>();
  for (const id of ids) for (const s of rows.get(id)!.spending) if (s.amount > 0) bought.set(at(s.date, s.envelope), (bought.get(at(s.date, s.envelope)) ?? 0) + s.amount);
  const covered = new Map<string, number>();
  const givenBack = new Map<string, number>();
  for (const [date, day] of days) {
    for (const [envelope, share] of day.envelopes) {
      const shown = (bought.get(at(date, envelope)) ?? 0) - share.debt;
      covered.set(at(date, envelope), shown);
      givenBack.set(at(date, envelope), shown - share.set);
    }
  }
  const refunded = new Map([...days].map(([date, day]) => [date, day.refunded]));
  const dropped = new Map([...days].map(([date, day]) => [date, day.dropped]));
  const take = (from: Map<string, number>, key: string, most: number) => {
    const amount = Math.min(Math.max(from.get(key) ?? 0, 0), most);
    from.set(key, (from.get(key) ?? 0) - amount);
    return amount;
  };

  for (const id of ids) {
    const r = rows.get(id)!;
    /** What the row changed in the envelope, and what the row itself came to, both positive into it. */
    let amount = 0;
    let whole = 0;
    let payment = false;
    for (const x of r.flows) {
      if (x.kind === "payment") {
        amount -= x.amount - take(dropped, x.date, x.amount);
        whole -= x.amount;
        payment = true;
      } else if (x.kind === "brought") {
        amount += x.amount;
        whole += x.amount;
      } else {
        amount -= take(refunded, x.date, x.amount);
        whole -= x.amount;
      }
    }
    for (const s of r.spending) {
      const key = at(s.date, s.envelope);
      if (s.amount > 0) amount += take(covered, key, s.amount);
      else amount -= take(givenBack, key, -s.amount);
      whole += s.amount;
    }
    const kind = payment ? "payment" : whole < 0 ? "refund" : "purchase";
    if (inWindow(r.date)) line(kind, id, r.date, amount, { of: whole !== amount ? Math.abs(whole) : null });
  }

  for (const { move, sign } of f.cardMoves.get(accountId) ?? []) {
    if (move.kind === "adjust") continue;
    const lost = sign < 0 ? take(dropped, move.date, move.amount) : 0;
    if (inWindow(move.date)) line(sign > 0 ? "put" : "took", move.id, move.date, sign * (move.amount - lost), { of: lost ? move.amount : null });
  }
  for (const [date, day] of days) {
    if (!inWindow(date)) continue;
    for (const t of day.transfers) if (t.amount) line(t.amount > 0 ? "from-card" : "to-card", `transfer ${t.id}`, date, t.amount, { other: f.accounts.get(t.other)!.name });
    if (day.returned) line("returned", `returned ${date}`, date, -day.returned);
  }

  out.sort((a, b) => b.date.localeCompare(a.date) || (rows.get(b.key)?.createdAt ?? "").localeCompare(rows.get(a.key)?.createdAt ?? "") || a.key.localeCompare(b.key));
  const newest = out.slice(0, DETAIL_ROWS);
  for (const x of newest) {
    if (rows.has(x.key)) x.payee = (q.get(db, "SELECT p.name FROM transactions t JOIN payees p ON p.id = t.payee_id WHERE t.id = ?", x.key)?.name as string | undefined) ?? null;
  }
  return newest;
}

export function cardDetail(db: Db, accountId: string, opts: BudgetWindow): CardDetail {
  const { from, to } = window(opts);
  const f = loadBudget(db, opts.today);
  const w = walkBudget(f);
  const card = cardViews(f, w, from, to).find((c) => c.accountId === accountId);
  if (!card) throw new CommandError("There's no card with that id", "not_found");
  return { card, activity: cardActivity(db, f, w, accountId, from, to) };
}
