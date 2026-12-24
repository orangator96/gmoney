/**
 * Envelope budgeting, the calculation (docs/specs/2026-12-24-envelopes, design/budgeting.md). Accounts say where money
 * is and envelopes what it's for; both are sums over the same rows, so nothing here is stored as a balance. Envelopes are
 * the category tree. To distribute is what the others leave: cash less what's available in every envelope. Read only.
 */
import { listCategories, READY_TO_ASSIGN, type CategoryNode } from "./categories.ts";
import { q, type Db, type Row } from "./db.ts";
import { walkRows } from "./report.ts";
import { addDays, monthEnd, monthStart } from "./report-dates.ts";
import { CommandError } from "./types.ts";
import { POSSIBLE_TRANSFER, SETTLED_TRANSFER } from "./txquery.ts";

/** How long a payment seen on one side only is held out of the budget, waiting for the other. */
export const HELD_DAYS = 14;
const ALWAYS = "9999-12-31";

export type MoveKind = "distribute" | "move" | "auto" | "cover" | "adjust";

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
  levelSince: string | null;
  goal: boolean;
  version: number;
}

interface Spend {
  date: string;
  /** Positive takes from the envelope; a refund is negative. */
  amount: number;
  categoryId: string;
  accountId: string;
  id: string;
  /** Dated and added after the budget started, so it can count in an envelope. */
  counts: boolean;
}

interface CardRow {
  id: string;
  accountId: string;
  date: string;
  amount: number;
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

interface CardDay {
  date: string;
  left: number;
  over: number;
  /** That day alone: what purchases filled it with, and what payments and refunds took. */
  filled: number;
  paid: number;
}

/** Everything the budget is worked out from, read once. */
export interface BudgetFacts {
  today: string;
  running: boolean;
  startDate: string | null;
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
  cardRows: CardRow[];
  /** Card to card, both linked and counting. */
  cardTransfers: { id: string; date: string; from: string; to: string; amount: number }[];
  held: Held[];
  /** Money in the accounts that hold money, held rows left where they were. */
  cash: number;
  /** What each card owes, held rows left out. */
  owed: Map<string, number>;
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
      { split: !!r.split, usedFrom: r.used_from as string | null, levelSince: r.level_since as string | null, goal: !!r.goal_kind, version: r.version as number },
    ]),
  );
}

export function loadBudget(db: Db, today: string): BudgetFacts {
  const budget = budgetRow(db);
  const running = budget?.style === "envelopes";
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
  const sinceJoin = (r: Row) => addedSinceJoin(r, accounts.get(r.account_id as string)!.joined);
  // When one side of a linked transfer is older than the budget, neither counts.
  const started = (r: Row) => {
    const peer = peerOf(r);
    return added(r) && (!peer || added(peer));
  };
  const counts = (r: Row) => started(r) && sinceJoin(r);

  const heldFrom = addDays(today, -HELD_DAYS);
  const held: Held[] = [];
  const heldIds = new Set<string>();
  const cardRows: CardRow[] = [];
  const cardTransfers: BudgetFacts["cardTransfers"] = [];
  const owed = new Map<string, number>();
  let cash = 0;
  for (const r of meta) {
    const a = accounts.get(r.account_id as string)!;
    if (!a.card && !a.cash) continue;
    const amount = r.amount as number;
    if (r.one_sided && r.date >= heldFrom && counts(r)) {
      heldIds.add(r.id as string);
      held.push({ transactionId: r.id as string, accountId: a.id, account: a.name, date: r.date as string, amount, toAccountId: null });
      continue;
    }
    if (a.cash) cash += amount;
    else owed.set(a.id, (owed.get(a.id) ?? 0) - amount);
    if (!a.card || !started(r)) continue;
    const peer = peerOf(r);
    const other = peer ? accounts.get(peer.account_id as string) : undefined;
    if (peer && other?.card) {
      // Between two cards it is one transfer once either row is newer than the later join: a card that just joined has
      // nothing to hand over. With both rows older, each side stands alone, as it did before the join.
      const joined = [a.joined?.at, other.joined?.at].filter(Boolean).sort().at(-1);
      if (!joined || (r.created_at as string) > joined || (peer.created_at as string) > joined) {
        // Once, from the side that is paid.
        if (amount > 0) cardTransfers.push({ id: r.id as string, date: r.date as string, from: other.id, to: a.id, amount });
        continue;
      }
    }
    if (sinceJoin(r)) cardRows.push({ id: r.id as string, accountId: a.id, date: r.date as string, amount });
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
  const envelopes = new Map<string, string | null>();
  for (const r of walkRows(db, {})) {
    const a = accounts.get(r.accountId)!;
    if (r.kind !== "counted" || (!a.card && !a.cash)) continue;
    const row = rowById.get(r.id)!;
    for (const p of r.parts) {
      if (!p.categoryId) continue;
      if (!envelopes.has(p.categoryId)) envelopes.set(p.categoryId, envelopeOf(facts, p.categoryId));
      const e = envelopes.get(p.categoryId);
      if (!e) continue;
      const list = spends.get(e) ?? spends.set(e, []).get(e)!;
      list.push({ date: r.date, amount: -p.amount, categoryId: p.categoryId, accountId: r.accountId, id: r.id, counts: !heldIds.has(r.id) && counts(row) });
    }
  }

  const moves = running
    ? q.all(db, "SELECT * FROM envelope_moves WHERE created_at >= ? ORDER BY date, created_at, rowid", startedAt).map((m) => ({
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

  return { today, running, startDate, categories, byId, children, settings, accounts, spends, moves, envelopeMoves, cardMoves, cardRows, cardTransfers, held, cash, owed };
}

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

/** What moves put into an envelope, less what they took out. */
export function netMoves(f: BudgetFacts, envelope: string): number {
  return (f.envelopeMoves.get(envelope) ?? []).reduce((sum, t) => sum + t.sign * t.move.amount, 0);
}

/** Put in less spent, since the budget started. Below zero it is over. Zero for an envelope not in use. */
export function envelopeRaw(f: BudgetFacts, envelope: string): number {
  const since = inUseSince(f, envelope);
  if (!since) return 0;
  return netMoves(f, envelope) - (f.spends.get(envelope) ?? []).reduce((sum, s) => sum + (s.counts && s.date >= since ? s.amount : 0), 0);
}

/**
 * Each card's payment envelope, day by day. Purchases fill it, then money put in pays what it is over and fills it,
 * then payments, refunds and money moved out empty it; what it can't pay is over. A transfer between cards hands what
 * is left of the paid card's envelope to the other card's.
 */
export function walkCards(f: BudgetFacts, extra: BudgetMove[] = []): Map<string, CardDay[]> {
  interface Day {
    buy: number;
    put: number;
    take: number;
    paid: number;
    /** Restoring moves (`adjust`): what a change shouldn't have moved, so they apply once the whole day has happened. */
    after: { put: number; take: number };
  }
  const days = new Map<string, Map<string, Day>>();
  const day = (date: string, card: string) => {
    const cards = days.get(date) ?? days.set(date, new Map()).get(date)!;
    return cards.get(card) ?? cards.set(card, { buy: 0, put: 0, take: 0, paid: 0, after: { put: 0, take: 0 } }).get(card)!;
  };
  for (const r of f.cardRows) {
    if (r.amount < 0) day(r.date, r.accountId).buy -= r.amount;
    else {
      const d = day(r.date, r.accountId);
      d.take += r.amount;
      d.paid += r.amount;
    }
  }
  for (const m of [...f.moves, ...extra]) {
    const to = endKey(f, m.to, m.createdAt);
    const from = endKey(f, m.from, m.createdAt);
    const at = (card: string) => (m.kind === "adjust" ? day(m.date, card).after : day(m.date, card));
    if (to && "card" in to) at(to.card).put += m.amount;
    if (from && "card" in from) at(from.card).take += m.amount;
  }
  const transfers = new Map<string, BudgetFacts["cardTransfers"]>();
  for (const t of f.cardTransfers) {
    (transfers.get(t.date) ?? transfers.set(t.date, []).get(t.date)!).push(t);
    day(t.date, t.from);
    day(t.date, t.to);
  }

  const state = new Map<string, { left: number; over: number }>();
  const out = new Map<string, CardDay[]>();
  /** Money put in repays what the card is over first; money taken out past what's left puts it over. */
  const apply = (s: { left: number; over: number }, put: number, take: number) => {
    const repaid = Math.min(put, s.over);
    s.over -= repaid;
    s.left += put - repaid;
    const taken = Math.min(take, s.left);
    s.left -= taken;
    s.over += take - taken;
  };
  for (const date of [...days.keys()].sort()) {
    const cards = days.get(date)!;
    for (const [card, d] of cards) {
      const s = state.get(card) ?? state.set(card, { left: 0, over: 0 }).get(card)!;
      s.left += d.buy;
      apply(s, d.put, d.take);
    }
    const today = (transfers.get(date) ?? []).sort((a, b) => a.to.localeCompare(b.to) || a.id.localeCompare(b.id));
    for (const t of today) {
      const paid = state.get(t.to)!;
      const moved = Math.min(paid.left, t.amount);
      paid.left -= moved;
      state.get(t.from)!.left += moved;
    }
    for (const [card, d] of cards) {
      const s = state.get(card)!;
      apply(s, d.after.put, d.after.take);
      (out.get(card) ?? out.set(card, []).get(card)!).push({ date, left: s.left, over: s.over, filled: d.buy, paid: d.paid });
    }
  }
  return out;
}

/** A card's payment envelope at the end of a day (every day by default). */
export function cardAt(series: CardDay[] | undefined, through = ALWAYS): { left: number; over: number } {
  let at = { left: 0, over: 0 };
  for (const d of series ?? []) {
    if (d.date > through) break;
    at = d;
  }
  return { left: at.left, over: at.over };
}

/** Cash less what's available in every envelope and every card's payment envelope. */
export function toDistribute(f: BudgetFacts, cards = walkCards(f)): number {
  let out = f.cash;
  for (const [id, s] of f.settings) if (s.usedFrom && atLevel(f, id) && envelopeOf(f, id) === id) out -= Math.max(envelopeRaw(f, id), 0);
  for (const a of f.accounts.values()) if (a.card) out -= cardAt(cards.get(a.id)).left;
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

// ---------- the view ----------

export interface BudgetAmounts {
  /** Null on an envelope that isn't in use, or before it was: only `spent` says anything then. */
  had: number | null;
  putIn: number | null;
  /** Written by Distribute for what went over, and by a change of categories. Both belong in the sum. */
  covered: number;
  changed: number;
  spent: number;
  available: number | null;
  over: number;
}

export interface BudgetLine extends BudgetAmounts {
  categoryId: string;
  name: string;
  depth: number;
  /** A group only adds up the envelopes under it; a part only says what was spent in it. */
  kind: "envelope" | "group" | "part";
  /** A split category's own envelope, for what is filed on it. */
  other: boolean;
  /** Spent filed on this category itself, when others are under it. */
  ownSpent: number;
  hidden: boolean;
  usedFrom: string | null;
  /** The day the figures start, when that is later than the window's first. */
  since: string | null;
  /** To send back when changing the level. */
  version: number;
}

export interface BudgetCard {
  accountId: string;
  name: string;
  had: number;
  putIn: number;
  covered: number;
  changed: number;
  /** Purchases that filled it, and payments and refunds that emptied it. */
  filled: number;
  paid: number;
  available: number;
  over: number;
  owed: number;
  notCovered: number;
}

export interface BudgetView {
  style: "envelopes" | "none";
  startDate: string | null;
  from: string;
  to: string;
  toDistribute: {
    amount: number;
    over: { categoryId: string | null; accountId: string | null; name: string; amount: number }[];
    onTheWay: Held[];
    /** What the last daily run put into envelopes, if any: the day, how much and how many. */
    filled: { date: string; amount: number; count: number; name: string | null } | null;
  };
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

/** One envelope over a window, with which of its rows the window counts. */
function envelopeWindow(f: BudgetFacts, envelope: string, from: string, to: string) {
  const through = to >= f.today ? ALWAYS : to;
  const spends = f.spends.get(envelope) ?? [];
  const usedFrom = inUseSince(f, envelope);
  const levelSince = f.settings.get(envelope)?.levelSince ?? null;
  const levelDay = levelSince?.slice(0, 10) ?? null;
  const since = usedFrom ? [from, usedFrom, ...(levelDay ? [levelDay] : [])].sort().at(-1)! : null;
  if (!usedFrom || through < since!) {
    const rows = spends.filter((s) => s.date >= from && s.date <= through);
    const amounts: BudgetAmounts = { had: null, putIn: null, covered: 0, changed: 0, spent: sum(rows), available: null, over: 0 };
    return { amounts, rows, usedFrom, since: null };
  }
  let had = 0;
  let putIn = 0;
  let covered = 0;
  let changed = 0;
  for (const { move: m, sign } of f.envelopeMoves.get(envelope) ?? []) {
    const signed = sign * m.amount;
    // From the day of a split, what was made up to it is what each envelope started with. A move's date is the person's
    // own day and `level_since` a time, so only the time can say which came first.
    if (since === levelDay ? m.createdAt <= levelSince! : m.date < since!) had += signed;
    else if (m.date > through) continue;
    else if (m.kind === "cover") covered += signed;
    else if (m.kind === "adjust") changed += signed;
    else putIn += signed;
  }
  had -= sum(spends.filter((s) => s.counts && s.date >= usedFrom && s.date < since!));
  const rows = spends.filter((s) => s.counts && s.date >= since! && s.date <= through);
  const spent = sum(rows);
  const raw = had + putIn + covered + changed - spent;
  const amounts: BudgetAmounts = { had, putIn, covered, changed, spent, available: Math.max(raw, 0), over: Math.max(-raw, 0) };
  return { amounts, rows, usedFrom, since: since! > from ? since : null };
}

const sum = (rows: Spend[]) => rows.reduce((n, s) => n + s.amount, 0);

const addAmounts = (list: BudgetAmounts[]): BudgetAmounts => {
  const known = (key: "had" | "putIn" | "available") => (list.some((a) => a[key] !== null) ? list.reduce((n, a) => n + (a[key] ?? 0), 0) : null);
  const total = (key: "covered" | "changed" | "spent" | "over") => list.reduce((n, a) => n + a[key], 0);
  return { had: known("had"), putIn: known("putIn"), covered: total("covered"), changed: total("changed"), spent: total("spent"), available: known("available"), over: total("over") };
};

function lines(f: BudgetFacts, from: string, to: string): BudgetLine[] {
  const out: BudgetLine[] = [];
  const base = (c: CategoryNode, depth: number) => ({ categoryId: c.id, name: c.name, depth, hidden: !c.visible, version: f.settings.get(c.id)?.version ?? 0 });
  const kids = (id: string | null) => (f.children.get(id) ?? []).filter((c) => c.role !== READY_TO_ASSIGN);
  const isSplit = (id: string) => !!f.settings.get(id)?.split && kids(id).length > 0;
  /** A hidden category is listed while money or a shortfall is left in it. */
  const hasBalance = (id: string): boolean => (inUseSince(f, id) !== null && envelopeRaw(f, id) !== 0) || (isSplit(id) && kids(id).some((c) => hasBalance(c.id)));
  /** Ready to Assign is money to distribute, so what only holds it isn't listed. */
  const onlyIncome = (c: CategoryNode) => (f.children.get(c.id) ?? []).length > 0 && kids(c.id).length === 0 && !f.spends.has(c.id) && !inUseSince(f, c.id);

  const parts = (c: CategoryNode, depth: number, rows: Spend[]) => {
    for (const k of kids(c.id)) {
      if (!k.visible) continue;
      const ids = new Set(subtree(f, k.id).map((x) => x.id));
      out.push({
        ...base(k, depth), kind: "part", other: false, usedFrom: null, since: null,
        had: null, putIn: null, covered: 0, changed: 0, available: null, over: 0,
        spent: sum(rows.filter((s) => ids.has(s.categoryId))),
        ownSpent: kids(k.id).length ? sum(rows.filter((s) => s.categoryId === k.id)) : 0,
      });
      parts(k, depth + 1, rows);
    }
  };

  /** Lists a category and what is under it, and gives back what its envelopes add up to. */
  const list = (c: CategoryNode, depth: number): BudgetAmounts[] => {
    if (c.role === READY_TO_ASSIGN || onlyIncome(c) || (!c.visible && !hasBalance(c.id))) return [];
    if (!isSplit(c.id)) {
      const w = envelopeWindow(f, c.id, from, to);
      out.push({ ...base(c, depth), kind: "envelope", other: false, usedFrom: w.usedFrom, since: w.since, ownSpent: kids(c.id).length ? sum(w.rows.filter((s) => s.categoryId === c.id)) : 0, ...w.amounts });
      parts(c, depth + 1, w.rows);
      return [w.amounts];
    }
    const at = out.length;
    const under: BudgetAmounts[] = [];
    const own = envelopeWindow(f, c.id, from, to);
    const listOwn = f.spends.has(c.id) || f.settings.get(c.id)?.goal || f.envelopeMoves.has(c.id);
    if (listOwn) {
      out.push({ ...base(c, depth + 1), kind: "envelope", other: true, usedFrom: own.usedFrom, since: own.since, ownSpent: 0, ...own.amounts });
      under.push(own.amounts);
    }
    for (const k of kids(c.id)) under.push(...list(k, depth + 1));
    out.splice(at, 0, { ...base(c, depth), kind: "group", other: false, usedFrom: null, since: null, ownSpent: 0, ...addAmounts(under) });
    return under;
  };
  for (const c of kids(null)) list(c, 1);
  return out;
}

function cardViews(f: BudgetFacts, series: Map<string, CardDay[]>, from: string, to: string): BudgetCard[] {
  const through = to >= f.today ? ALWAYS : to;
  const out: BudgetCard[] = [];
  for (const a of f.accounts.values()) {
    if (!a.card) continue;
    const days = series.get(a.id) ?? [];
    const inWindow = days.filter((d) => d.date >= from && d.date <= through);
    let putIn = 0;
    let covered = 0;
    let changed = 0;
    for (const { move: m, sign } of f.cardMoves.get(a.id) ?? []) {
      if (m.date < from || m.date > through) continue;
      const signed = sign * m.amount;
      if (m.kind === "cover") covered += signed;
      else if (m.kind === "adjust") changed += signed;
      else putIn += signed;
    }
    const at = cardAt(days, through);
    const owed = f.owed.get(a.id) ?? 0;
    const now = cardAt(days);
    if (a.closed && !owed && !at.left && !at.over) continue;
    out.push({
      accountId: a.id,
      name: a.name,
      had: cardAt(days, addDays(from, -1)).left,
      putIn,
      covered,
      changed,
      filled: inWindow.reduce((n, d) => n + d.filled, 0),
      paid: inWindow.reduce((n, d) => n + d.paid, 0),
      available: at.left,
      over: at.over,
      owed,
      notCovered: Math.max(owed - now.left, 0),
    });
  }
  return out;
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

export function budgetView(db: Db, opts: BudgetWindow): BudgetView {
  const { from, to } = window(opts);
  const f = loadBudget(db, opts.today);
  const series = walkCards(f);
  const all = lines(f, from, to);
  const over: BudgetView["toDistribute"]["over"] = [];
  // Today's, whatever the window: To distribute is always today's.
  for (const [id] of f.settings) {
    if (!inUseSince(f, id) || !atLevel(f, id) || envelopeOf(f, id) !== id) continue;
    const raw = envelopeRaw(f, id);
    if (raw < 0) over.push({ categoryId: id, accountId: null, name: f.settings.get(id)?.split ? `${f.byId.get(id)!.name}, other` : f.byId.get(id)!.name, amount: -raw });
  }
  for (const a of f.accounts.values()) {
    const at = a.card ? cardAt(series.get(a.id)) : null;
    if (at && at.over > 0) over.push({ categoryId: null, accountId: a.id, name: a.name, amount: at.over });
  }
  const order = new Map(f.categories.map((c, i) => [c.id, i]));
  over.sort((a, b) => (order.get(a.categoryId ?? "") ?? order.size) - (order.get(b.categoryId ?? "") ?? order.size));
  return {
    style: f.running ? "envelopes" : "none",
    startDate: f.startDate,
    from,
    to,
    toDistribute: { amount: toDistribute(f, series), over, onTheWay: f.held, filled: lastFill(f) },
    lines: all,
    cards: cardViews(f, series, from, to),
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
  moves: BudgetMove[];
}

const DETAIL_ROWS = 50;

function entries(db: Db, f: BudgetFacts, rows: { id: string; accountId: string; date: string; amount: number }[]): BudgetEntry[] {
  return [...rows]
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
    .slice(0, DETAIL_ROWS)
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

export function envelopeDetail(db: Db, categoryId: string, opts: BudgetWindow): EnvelopeDetail {
  const { from, to } = window(opts);
  const f = loadBudget(db, opts.today);
  const envelope = envelopeOf(f, categoryId);
  // A category grouped below an envelope shows that envelope.
  const line = lines(f, from, to).find((l) => l.kind === "envelope" && l.categoryId === envelope) ?? lines(f, from, to).find((l) => l.categoryId === categoryId);
  if (!envelope || !line) throw new CommandError("There's no envelope for that category", "not_found");
  const w = envelopeWindow(f, envelope, from, to);
  const all = f.spends.get(envelope) ?? [];
  return {
    line,
    months: [5, 4, 3, 2, 1, 0].map((n) => {
      const month = monthStart(opts.today, -n).slice(0, 7);
      return { month, spent: sum(all.filter((s) => s.date.startsWith(month))) };
    }),
    usualMonth: usualMonth(f, envelope, new Set(subtree(f, envelope).map((c) => c.id))),
    onCards: sum(w.rows.filter((s) => f.accounts.get(s.accountId)!.card)),
    entries: entries(db, f, w.rows.map((s) => ({ ...s, amount: -s.amount }))),
    moves: newestMoves(f.envelopeMoves.get(envelope)),
  };
}

export interface CardDetail {
  card: BudgetCard;
  entries: BudgetEntry[];
  moves: BudgetMove[];
}

export function cardDetail(db: Db, accountId: string, opts: BudgetWindow): CardDetail {
  const { from, to } = window(opts);
  const f = loadBudget(db, opts.today);
  const card = cardViews(f, walkCards(f), from, to).find((c) => c.accountId === accountId);
  if (!card) throw new CommandError("There's no card with that id", "not_found");
  const rows = [...f.cardRows.filter((r) => r.accountId === accountId), ...f.cardTransfers.filter((t) => t.to === accountId).map((t) => ({ ...t, accountId })), ...f.cardTransfers.filter((t) => t.from === accountId).map((t) => ({ ...t, accountId, amount: -t.amount }))];
  return { card, entries: entries(db, f, rows.filter((r) => r.date >= from && r.date <= to)), moves: newestMoves(f.cardMoves.get(accountId)) };
}
