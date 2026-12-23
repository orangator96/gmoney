import type { ProposalView, BalancePoint, BalanceSeries, CategoryNode, DetailRecord, HistoryEntry, TransactionView } from "@gmoney/core";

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
    category: p.categoryPath ? maskNumbers(p.categoryPath) : null,
    parts: p.parts ? p.parts.map((x) => ({ category: x.categoryPath ? maskNumbers(x.categoryPath) : null, amount: x.amount, memo: maskOrNull(x.memo) })) : null,
    reason: maskOrNull(p.reason),
    payee: maskOrNull(p.payee),
    otherPayee: maskOrNull(p.otherPayee),
    matchType: p.matchType,
    suggestedBy: { kind: p.origin.kind, name: maskNumbers(p.origin.name), model: maskOrNull(p.origin.model) },
    outOfDate: p.stale !== null,
    createdAt: p.createdAt,
    resolvedAt: p.resolvedAt,
  };
}
