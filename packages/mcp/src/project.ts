import { GUESS_SOURCES } from "@gmoney/core";
import type { AccountOutcome, BudgetLine, BudgetView, DuplicatePage, DuplicateSide, ReconcileCause, ReconcileReport, ReconcileRow, StatementCheck, TypedPair, ProposalView, BalancePoint, BalanceSeries, CategoryNode, DetailRecord, HistoryEntry, TransactionView, CategorySetView, CategoryUse } from "@gmoney/core";

/** Replaces every run of 6 or more digits (an account number in a description or file name) with a mask. */
export function maskNumbers(text: string): string {
  return text.replace(/\d{6,}/g, "••••");
}
const maskOrNull = (s: unknown) => (typeof s === "string" ? maskNumbers(s) : null);

/** "-$1,234.56" */
export function money(cents: number): string {
  const abs = Math.abs(cents);
  const body = `$${Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${String(abs % 100).padStart(2, "0")}`;
  return cents < 0 ? `-${body}` : body;
}

export function projectAccount(a: Record<string, any>) {
  const hasBank = typeof a.bank_balance === "number";
  // The same answer the app gives (reconcile.ts in core).
  const check = a.bank_check as { agrees: boolean; difference: number } | null;
  return {
    id: a.id as string,
    name: maskNumbers(String(a.name)),
    type: a.type as string,
    onBudget: !!a.on_budget,
    balance: a.balance as number,
    balanceText: money(a.balance),
    clearedBalance: a.cleared_balance as number,
    postedBalance: a.posted_balance as number,
    unapproved: a.unapproved as number,
    connection: a.synced ? "simplefin" : a.has_files ? "file" : "manual",
    lastSyncAt: (a.last_sync_at as string | null) ?? null,
    syncFailed: !!a.sync_failed,
    bank: hasBank ? { balance: a.bank_balance as number, asOf: (a.bank_balance_date as string | null) ?? null } : null,
    difference: check ? check.difference : null,
    agrees: check ? check.agrees : null,
  };
}

export function projectCategory(c: CategoryNode) {
  return {
    id: c.id,
    name: c.name,
    path: c.path.join(" > "),
    parentId: c.parent_id,
    hidden: !c.visible,
    isReadyToAssign: c.role === "ready_to_assign",
    isIncome: c.income,
  };
}

/** What uses a category, for tidying the tree: `list_categories` with `usage`. */
export function projectCategoryUse(c: CategoryNode, u: CategoryUse | undefined) {
  return {
    hiddenItself: c.hidden,
    transactions: u?.transactions ?? 0,
    rules: u?.rules ?? 0,
    lastUsed: u?.lastUsed ?? null,
    inBudget: u?.inBudget ?? false,
    hasGoal: u?.goal ?? false,
  };
}

/** A suggested set of category changes as it would go now, numbered as the person sees it. */
export function projectCategorySet(v: CategorySetView) {
  const path = (p: string[] | null) => (p ? maskNumbers(p.join(" > ")) : null);
  return {
    changes: v.steps.map((s) => ({
      change: s.n,
      action: s.action,
      from: path(s.from),
      to: path(s.to),
      transactions: s.transactions,
      rules: s.rules,
      warnings: [
        ...(s.income === "in" ? ["becomes money in"] : s.income === "out" ? ["no longer money in"] : []),
        ...(s.goals.length ? [`removes the goal of ${s.goals.map(maskNumbers).join(", ")}`] : []),
        ...(s.inside ? [`takes ${s.inside} categories inside it along`] : []),
        ...(s.problem ? [`can't be applied now: ${maskNumbers(s.problem)}`] : []),
      ],
    })),
    toDistribute: v.toDistribute ? { now: v.toDistribute.now, nowText: money(v.toDistribute.now), after: v.toDistribute.after, afterText: money(v.toDistribute.after) } : null,
  };
}

export function projectPayee(p: { id: string; name: string; n: number }) {
  return { id: p.id, name: maskNumbers(p.name), transactions: p.n };
}

export function projectRow(t: TransactionView) {
  return {
    id: t.id,
    date: t.date,
    amount: t.amount,
    amountText: money(t.amount),
    account: { id: t.account_id, name: maskNumbers(t.account) },
    payee: maskOrNull(t.payee),
    // A tracking account takes no category; one stored from before isn't shown.
    category: t.tracking ? null : t.category,
    tracking: t.tracking,
    splits: t.splits.map((s) => ({ category: t.tracking ? null : ((s.category as string | null) ?? null), amount: s.amount as number, memo: (s.memo as string | null) ?? null })),
    memo: (t.memo as string | null) ?? null,
    bankDescription: maskOrNull(t.bank_description),
    pending: t.pending,
    cleared: t.cleared as string,
    approved: t.approved,
    // Set only while the category is a guess nobody has approved; null on one a person chose.
    guessedFrom: !t.approved && !t.tracking && !t.is_starting_balance && t.category_id && (GUESS_SOURCES as readonly string[]).includes(t.category_source as string) ? (t.category_source as string) : null,
    toReview: t.to_review,
    transferAccount: maskOrNull(t.transfer_account),
    isStartingBalance: !!t.is_starting_balance,
    handEntered: t.hand_entered,
  };
}

export function projectRecord(r: DetailRecord) {
  return {
    sourceLabel: maskNumbers(r.sourceLabel),
    date: r.date,
    amount: r.amount,
    description: maskOrNull(r.description),
    pending: r.pending,
    gone: r.gone,
    matchKind: r.matchKind,
    importedAt: r.importedAt,
    lastSeenAt: r.lastSeenAt,
  };
}

/** Copies a history entry, masking every string. The shapes hold names and amounts only, never ids of records. */
function maskDeep(v: unknown): unknown {
  if (typeof v === "string") return maskNumbers(v);
  if (Array.isArray(v)) return v.map(maskDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskDeep(x)]));
  return v;
}
export function projectHistory(h: HistoryEntry) {
  // Who made a change (`userId`, `startedBy`) and through which API token (`via`): gmoney's own detail, never sent to
  // an assistant.
  const { at, via: _via, userId: _user, startedBy: _starter, ...rest } = h as Record<string, unknown>;
  return { ...(maskDeep(rest) as object), at: at as string } as Record<string, unknown>;
}

export function projectPoint(p: BalancePoint) {
  return { date: p.date, balance: p.balance, cleared: p.cleared, posted: p.posted, inflow: p.inflow, outflow: p.outflow };
}

export function projectSeries(s: BalanceSeries) {
  return {
    opening: { date: s.opening.date, balance: s.opening.balance, cleared: s.opening.cleared, posted: s.opening.posted },
    points: s.points.map(projectPoint),
  };
}

export function projectBank(a: Record<string, any>) {
  const hasBank = typeof a.bank_balance === "number";
  return {
    accountId: a.id as string,
    balance: hasBank ? (a.bank_balance as number) : null,
    asOf: hasBank ? ((a.bank_balance_date as string | null) ?? null) : null,
    ledgerPosted: a.posted_balance as number,
    difference: (a.bank_check as { difference: number } | null)?.difference ?? null,
    agrees: (a.bank_check as { agrees: boolean } | null)?.agrees ?? null,
    historyStored: false,
  };
}

/** A proposal as an assistant sees it: what was suggested, for which transaction, by whom and where it stands. */
export function projectProposal(p: ProposalView) {
  return {
    id: p.id,
    kind: p.kind,
    status: p.status,
    transactionId: p.transactionId,
    ...(p.kind === "duplicate" ? { keepTransactionId: p.otherTransactionId } : {}),
    ...(p.kind === "link" || p.kind === "unlink" ? { otherTransactionId: p.otherTransactionId } : {}),
    ...(p.cleared ? { cleared: p.cleared } : {}),
    ...(p.memo ? { memo: { from: maskOrNull(p.memo.from), to: maskOrNull(p.memo.to) } } : {}),
    ...(p.add ? { add: { accountId: p.add.accountId, date: p.add.date, amount: p.add.amount, amountText: money(p.add.amount), memo: maskOrNull(p.add.memo) } } : {}),
    category: p.categoryPath ? maskNumbers(p.categoryPath) : null,
    parts: p.parts ? p.parts.map((x) => ({ category: x.categoryPath ? maskNumbers(x.categoryPath) : null, amount: x.amount, memo: maskOrNull(x.memo) })) : null,
    reason: maskOrNull(p.reason),
    payee: maskOrNull(p.payee),
    otherPayee: maskOrNull(p.otherPayee),
    matchType: p.matchType,
    ...(p.changes ? { changes: p.changes.map((c) => ({ change: maskNumbers(c.change), leftOut: c.leftOut })) } : {}),
    suggestedBy: { kind: p.origin.kind, name: maskNumbers(p.origin.name), model: maskOrNull(p.origin.model) },
    outOfDate: p.stale !== null,
    createdAt: p.createdAt,
    resolvedAt: p.resolvedAt,
  };
}

const amount = (cents: number) => ({ amount: cents, amountText: money(cents) });
/** A field and its `...Text` twin; null where the period says nothing (before the envelope was put in use). */
const cents = <K extends string>(key: K, value: number | null) =>
  ({ [key]: value, [`${key}Text`]: value === null ? null : money(value) }) as Record<K, number | null> & Record<`${K}Text`, string | null>;

const EVERY = { day: "day", week: "week", month: "month", payday: "paycheck" } as const;

function projectGoal(g: NonNullable<BudgetLine["goal"]>) {
  const { goal } = g;
  const n = goal.kind === "every" ? (goal.n ?? 1) : 1;
  return {
    text:
      goal.kind === "by_date"
        ? `${money(goal.amount)} by the end of ${goal.month.slice(0, 7)}`
        : `${money(goal.amount)} every ${n > 1 ? `${n} ${EVERY[goal.unit]}s` : EVERY[goal.unit]}`,
    filledAutomatically: g.auto,
    ...(g.each === null ? {} : { ...cents("putInNow", g.each), per: g.per }),
    ...(g.overdue ? { overdue: true } : {}),
  };
}

/**
 * The budget as an assistant sees it. Someone who never allocated money has one number and no envelopes, as on the
 * Budget screen. `paths` names each category in full.
 */
export function projectBudget(v: BudgetView, paths: Map<string, string>) {
  const card = new Map(v.cards.map((c) => [c.accountId, maskNumbers(c.name)]));
  const top = {
    period: { from: v.from, to: v.to },
    cardDebt: amount(v.cardDebt),
    notApproved: { count: v.unapproved.count, ...amount(v.unapproved.amount), since: v.unapproved.from },
    // The row's own account: a negative amount left it, a positive one arrived there.
    onTheWay: v.toDistribute.onTheWay.map((h) => ({ account: maskNumbers(h.account), otherCard: h.toAccountId ? (card.get(h.toAccountId) ?? null) : null, date: h.date, ...amount(h.amount) })),
  };
  if (!v.budgeting) return { budgeting: false as const, available: amount(v.toDistribute.amount), ...top };
  // A part only repeats what its envelope spent, which spending_summary and in_and_out answer. A hidden category with
  // nothing to say is left out, as on the screen.
  const lines = v.lines.filter((l) => l.kind !== "part" && !(l.hidden && !l.available && !l.spent && !l.allocated));
  // Only a budgeted line leaves out spending from before it counts; one never given money lists the whole period's.
  // The core dates no group, so a group takes the latest day of the envelopes under it.
  const countsFrom = (l: BudgetLine, i: number) => {
    if (l.kind !== "group") return l.inUse ? l.since : null;
    const end = lines.findIndex((x, k) => k > i && x.depth <= l.depth);
    return lines.slice(i + 1, end < 0 ? undefined : end).reduce<string | null>((latest, x) => (x.kind === "envelope" && x.inUse && x.since && (!latest || x.since > latest) ? x.since : latest), null);
  };
  return {
    budgeting: true as const,
    toDistribute: amount(v.toDistribute.amount),
    ...top,
    belowZero: v.negative.map((n) => ({ name: maskNumbers(n.name), isCard: n.accountId !== null, ...cents("short", n.amount) })),
    wentOverOnCardsThisMonth: v.wentOver.map((w) => ({ name: maskNumbers(w.name), ...amount(w.amount), date: w.date, cards: w.cards.map((c) => card.get(c.accountId) ?? null) })),
    lines: lines.map((l, i) => ({
      categoryId: l.categoryId,
      category: maskNumbers((paths.get(l.categoryId) ?? l.name) + (l.other && l.kind === "envelope" ? ", other" : "")),
      kind: l.kind === "group" ? ("group, the sum of the envelopes under it" as const) : ("envelope" as const),
      budgeted: l.inUse,
      ...(countsFrom(l, i) ? { countsFrom: countsFrom(l, i)! } : {}),
      ...cents("allocated", l.allocated),
      ...cents("spent", l.spent),
      ...cents("available", l.available),
      ...(l.onDebt ? cents("becameCardDebt", l.onDebt) : {}),
      ...(l.usual ? cents("usualMonth", l.usual) : {}),
      ...(l.days === null ? {} : { daysLeftAtUsualPace: l.days }),
      ...(l.ahead ? { aheadOfUsual: { ...cents("headingFor", l.ahead.heading), ...cents(l.ahead.goal ? "goal" : "usualMonth", l.ahead.against) } } : {}),
      ...(l.goal ? { goal: projectGoal(l.goal) } : {}),
      ...(l.aboveEnvelopes.length ? { transactionsNotInAnEnvelope: l.aboveEnvelopes.length } : {}),
    })),
    cards: v.cards.map((c) => ({ name: maskNumbers(c.name), ...cents("balanceOwed", c.balance), ...cents("available", c.available), ...cents("debt", c.debt) })),
  };
}

/** At most this many rows of one list in a check of an account. */
export const CHECK_ROWS = 100;

function projectCheckRow(t: ReconcileRow) {
  return { id: t.id, date: t.date, amount: t.amount, amountText: money(t.amount), payee: maskOrNull(t.payee), bankDescription: maskOrNull(t.description), cleared: t.cleared };
}
const checkRows = (rows: ReconcileRow[]) => ({ count: rows.length, rows: rows.slice(0, CHECK_ROWS).map(projectCheckRow) });

const projectTyped = (p: TypedPair) => ({ typedByHand: projectCheckRow(p.hand), fromBank: projectCheckRow(p.bank), digitsSwapped: p.swapped });

const CAUSE_TEXT: Record<ReconcileCause["kind"], string> = {
  twice: "one transaction may be in twice",
  typed: "a transaction typed by hand may be the same as one from the bank",
  pending: "pending transactions add up to what the bank has",
  changed: "the bank changed a reconciled transaction and it is waiting for the user",
  removed: "a removed or merged transaction has this amount",
  sign: "a transaction may have the wrong sign",
  size: "a transaction of exactly the difference",
  missing: "nothing explains it, so a transaction may be missing",
};

function projectCause(c: ReconcileCause) {
  const base = { kind: c.kind, meaning: CAUSE_TEXT[c.kind] };
  if (c.kind === "typed") return { ...base, ...projectTyped(c) };
  if (c.kind === "missing") return { ...base, amount: c.amount, amountText: money(c.amount) };
  return { ...base, rows: c.rows.map(projectCheckRow), ...(c.kind === "removed" && c.putBack ? { canBePutBackInTheApp: true } : {}) };
}

export function projectReconcile(r: ReconcileReport) {
  return {
    accountId: r.accountId,
    agrees: r.check.agrees,
    difference: r.check.difference,
    differenceText: money(r.check.difference),
    bankBalance: r.balance,
    bankBalanceText: money(r.balance),
    bankBalanceDate: r.balanceDate,
    postedTotal: r.total,
    postedTotalText: money(r.total),
    lastDayItMatched: r.lastAgreed,
    firstDayItDidNot: r.firstOff,
    likelyCauses: r.causes.map(projectCause),
    waitingForTheBank: checkRows(r.waiting),
    typedByHandLooksLikeBank: r.typed.map(projectTyped),
  };
}

export function projectStatement(s: StatementCheck) {
  return {
    accountId: s.accountId,
    date: s.date,
    balance: s.balance,
    balanceText: money(s.balance),
    status: s.status,
    total: s.total,
    totalText: money(s.total),
    difference: s.difference,
    differenceText: money(s.difference),
    startsOn: s.startsOn,
    notCounted: checkRows(s.notCounted),
  };
}

const projectDuplicateSide = (s: DuplicateSide) => ({
  transaction: projectRow(s.row),
  otherSide: s.otherSide ? projectRow(s.otherSide) : null,
  broughtBy: s.broughtBy.map((b) => ({ from: maskNumbers(b.label), at: b.at })),
});

export function projectDuplicates(p: DuplicatePage) {
  // The total and the cursor come first: Ask Glen cuts a long answer short.
  return { total: p.total, next: p.next, pairs: p.pairs.map((x) => ({ sameImport: x.sameImport, rows: x.rows.map(projectDuplicateSide) })) };
}

const projectOutcome = (o: { total: number; check: { agrees: boolean; difference: number } | null }) => ({
  total: o.total,
  totalText: money(o.total),
  agrees: o.check?.agrees ?? null,
  difference: o.check?.difference ?? null,
  differenceText: o.check ? money(o.check.difference) : null,
});

/** Where an account stands now and with every open fix applied; difference and agrees are null with no bank balance. */
export const projectFixAccount = (a: AccountOutcome) => ({ accountId: a.accountId, name: maskNumbers(a.name), now: projectOutcome(a.now), withOpenFixes: projectOutcome(a.after) });

/** The same for `suggest_changes`, which applies every open suggestion and not only fixes. */
export const projectSuggestedAccount = (a: AccountOutcome) => ({ accountId: a.accountId, name: maskNumbers(a.name), now: projectOutcome(a.now), withOpenSuggestions: projectOutcome(a.after) });
