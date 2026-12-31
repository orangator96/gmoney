import { createHash } from "node:crypto";
import { payeeIdByName } from "./categorize.ts";
import { categoryVisible } from "./categories.ts";
import { madeCategory, madeNames, type MadeBy } from "./category-changes.ts";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { CHANGE_LIVE, isTracking, TRACKING_NO_CATEGORY } from "./txquery.ts";
import { CommandError, type Command, type ProposalItem, type ProposalSkipCode } from "./types.ts";

/**
 * Proposal kind `change`: another payee, category, memo or split for a row that is already approved (or another payee or
 * memo for a waiting one). Nothing is written on the row. The values it would replace are kept in `parts`, beside the new
 * memo and split, and it is live only while the row still holds them (`CHANGE_LIVE` in txquery.ts), which is what puts the row in To review.
 */

export type ChangeItem = Extract<ProposalItem, { kind: "change" }>;

export interface SplitPart {
  category_id: string;
  amount: number;
  memo: string | null;
}

/** What a stored change holds in `parts`: what it would replace, and the values that have no column of their own. */
export interface ChangeParts {
  payee_id: string | null;
  category_id: string | null;
  memo?: { from: string | null; to: string | null };
  split?: SplitPart[];
  /** A category that doesn't exist yet: the proposal's `category_id` is null. */
  made?: MadeBy;
}

export function parseChangeParts(s: unknown): ChangeParts {
  try {
    const v = JSON.parse(String(s ?? "{}"));
    return v && typeof v === "object" ? v : { payee_id: null, category_id: null };
  } catch {
    return { payee_id: null, category_id: null };
  }
}

/** A split's categories and amounts, whatever order its parts are in. */
const pairs = (split: SplitPart[]) => JSON.stringify(split.map((x) => [x.category_id, x.amount]).sort());

export interface PlannedChange {
  transactionId: string;
  name: string | null;
  categoryId: string | null;
  was: { payee_id: string | null; category_id: string | null };
  memo?: ChangeParts["memo"];
  split?: SplitPart[];
  made?: MadeBy & { path: string };
}

const skip = (code: ProposalSkipCode, message: string) => ({ code, message });

const nameOf = (db: Db, payeeId: unknown) => (payeeId ? ((q.get(db, "SELECT name FROM payees WHERE id = ?", payeeId)?.name as string | undefined) ?? "") : "");

/** A payee already known under this name keeps its own capitals: naming one row must not respell it everywhere. */
function storedName(db: Db, name: string): string {
  const id = payeeIdByName(db, name);
  return id ? nameOf(db, id) || name : name;
}

/** Whether what the person kept (dismissed) on this row already said no to this value. */
function refused(db: Db, txId: string, field: "name" | "category_id", value: string): boolean {
  return !!q.get(db, `SELECT 1 FROM proposals WHERE kind = 'change' AND transaction_id = ? AND status = 'dismissed' AND ${field} = ? COLLATE NOCASE LIMIT 1`, txId, value);
}

const keptParts = (db: Db, txId: string): ChangeParts[] =>
  q.all(db, "SELECT parts FROM proposals WHERE kind = 'change' AND transaction_id = ? AND status = 'dismissed'", txId).map((p) => parseChangeParts(p.parts));

/** The text fields of a suggestion, already cleaned. `memo` is undefined when none is suggested, and "" to clear it. */
export interface ChangeText {
  payee: string | null;
  memo: string | undefined;
  split: SplitPart[] | null;
  /** The category asked for by ref, when `categoryId` is one. */
  made?: MadeBy & { path: string };
}

/** What the suggestion would change, with the parts that are no change left out, or why there is nothing to suggest. */
export function planChange(db: Db, item: ChangeItem, { payee, memo: memoText, split: wantedSplit, made }: ChangeText): PlannedChange | { code: ProposalSkipCode; message: string } {
  if (typeof item.transactionId !== "string") return skip("invalid", "Say which transaction to change.");
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", item.transactionId);
  if (!t) return skip("not_found", "There's no transaction with that id.");
  if (t.is_starting_balance) return skip("starting_balance", "A starting balance isn't changed by suggestion.");
  const wantedCategory = typeof item.categoryId === "string" && item.categoryId ? item.categoryId : null;
  if (!payee && !wantedCategory && memoText === undefined && !wantedSplit) return skip("invalid", "Suggest a payee, a category, a memo or a split.");
  if (wantedCategory && wantedSplit) return skip("invalid", "A split has its own categories: suggest a split or one category.");

  // A payee that differs only in capitals would respell the payee everywhere, so it is no change.
  let name = payee && payee.toLowerCase() !== nameOf(db, t.payee_id).toLowerCase() ? storedName(db, payee) : null;
  let categoryId = wantedCategory && !made && wantedCategory !== t.category_id ? wantedCategory : null;
  if (made) {
    if (isTracking(db, t.account_id)) return skip("tracking_account", TRACKING_NO_CATEGORY);
    if (t.transfer_peer_id) return skip("transfer", "A transfer between your accounts takes no category.");
    if (q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id)) return skip("has_splits", "This transaction is split.");
  }
  if (categoryId) {
    if (isTracking(db, t.account_id)) return skip("tracking_account", TRACKING_NO_CATEGORY);
    if (!t.approved) return skip("use_suggest_categories", "This row is still waiting for review: suggest its category as a suggestion for a waiting row. A payee can be suggested here.");
    if (t.transfer_peer_id) return skip("transfer", "A transfer between your accounts takes no category.");
    if (q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id)) return skip("has_splits", "This transaction is split.");
    if (!categoryVisible(db, categoryId)) return skip("bad_category", "That category doesn't exist or is hidden.");
  }
  if (wantedSplit) {
    if (isTracking(db, t.account_id)) return skip("tracking_account", TRACKING_NO_CATEGORY);
    if (!t.approved) return skip("use_suggest_categories", "This row is still waiting for review: suggest its split as a suggestion for a waiting row.");
    if (t.transfer_peer_id) return skip("transfer", "A transfer between your accounts takes no split.");
    if (q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id)) return skip("has_splits", "This transaction is split.");
    const sum = wantedSplit.reduce((s, x) => s + x.amount, 0);
    if (sum !== t.amount) return skip("bad_parts", `The parts add up to ${sum} cents, not ${t.amount}.`);
  }
  const to = memoText || null;
  let memo = memoText !== undefined && to !== (t.memo ?? null) ? { from: (t.memo as string | null) ?? null, to } : undefined;
  let split = wantedSplit ?? undefined;
  if (!name && !categoryId && !made && !memo && !split) return skip("no_difference", "The transaction already reads that way.");
  if (name && refused(db, t.id, "name", name)) name = null;
  if (categoryId && refused(db, t.id, "category_id", categoryId)) categoryId = null;
  const kept = memo || split ? keptParts(db, t.id) : [];
  if (memo && kept.some((k) => k.memo && k.memo.to === to)) memo = undefined;
  if (split && kept.some((k) => k.split && pairs(k.split) === pairs(split!))) split = undefined;
  if (!name && !categoryId && !made && !memo && !split) return skip("dismissed_before", "The user kept this transaction as it is.");
  return { transactionId: t.id, name, categoryId, was: { payee_id: t.payee_id ?? null, category_id: t.category_id ?? null }, ...(memo ? { memo } : {}), ...(split ? { split } : {}), ...(made ? { made } : {}) };
}

export const changeKey = (c: PlannedChange) =>
  createHash("sha256")
    // A memo or split is added only when there is one, so keys stored before them still match.
    .update(["change", c.transactionId, (c.name ?? "").toLowerCase(), c.categoryId ?? "", ...(c.memo ? ["memo", JSON.stringify(c.memo.to)] : []), ...(c.split ? ["split", pairs(c.split)] : []), ...(c.made ? ["made", c.made.path.toLowerCase()] : [])].join("\n"))
    .digest("hex");

/** The row still holds what the change would replace. */
export const changeLive = (db: Db, id: string): boolean =>
  !!q.get(db, `SELECT 1 FROM proposals p JOIN transactions x ON x.id = p.transaction_id WHERE p.id = ? AND ${CHANGE_LIVE}`, id);

export const staleChange = (db: Db, p: Row): string | null => (changeLive(db, p.id) ? madeStale(db, p) : "the transaction changed");

/** For a change that waits on a category set: why that category won't come, or null. */
export function madeStale(db: Db, p: Row): string | null {
  const { made } = parseChangeParts(p.parts);
  return made && !madeCategory(db, made) ? `Needs ${madeNames(db, made).name}` : null;
}

/**
 * The person's Change: marked accepted first (the categorize inside would otherwise supersede it), then payee and category
 * applied as the one row in a list, teaching nothing to the bank's description or payee, then the memo or split by their
 * own commands. A row left out refuses the whole change.
 */
export function applyChange(ledger: Ledger, p: Row, run: (cmd: Command) => unknown) {
  const db = ledger.db;
  const t = q.get(db, "SELECT payee_id, category_id, approved FROM transactions WHERE id = ?", p.transaction_id)!;
  const parts = parseChangeParts(p.parts);
  let categoryId = p.category_id as string | null;
  if (parts.made) {
    const found = madeCategory(db, parts.made);
    if (!found || !("id" in found)) throw new CommandError(`Needs ${madeNames(db, parts.made).name}`);
    categoryId = found.id;
  }
  // A new category on a waiting row is filed as the person's own pick, which `categorize` is; the row stays waiting.
  const file = !!parts.made && !t.approved;
  ledger.updateRow("proposals", p.id, { status: "accepted", resolved_at: ledger.now() }, "proposal.accepted");
  const change = {
    id: p.transaction_id as string,
    ...(p.name ? { payee: { from: nameOf(db, t.payee_id) || null, to: storedName(db, p.name) } } : {}),
    ...(categoryId && !file ? { categoryId: { from: (t.category_id as string | null) ?? null, to: categoryId } } : {}),
  };
  if (p.name || (categoryId && !file)) {
    const done = run({ type: "applyChanges", changes: [change], learn: false }) as { skipped: { reason: string }[] };
    if (done.skipped.length) throw new CommandError(done.skipped[0]!.reason);
  }
  const id = p.transaction_id as string;
  const version = () => q.get(db, "SELECT version FROM transactions WHERE id = ?", id)!.version as number;
  if (file) run({ type: "categorize", id, version: version(), categoryId: categoryId! });
  if (parts.memo) run({ type: "setMemo", id, version: version(), memo: parts.memo.to });
  if (parts.split) run({ type: "split", id, version: version(), splits: parts.split.map((x) => ({ categoryId: x.category_id, amount: x.amount, ...(x.memo ? { memo: x.memo } : {}) })) });
}

/** The open, live change waiting on a row, if any. */
export const waitingChange = (db: Db, txId: string): Row | undefined =>
  q.get(db, `SELECT p.* FROM proposals p JOIN transactions x ON x.id = p.transaction_id WHERE p.transaction_id = ? AND p.status = 'open' AND p.kind = 'change' AND ${CHANGE_LIVE} LIMIT 1`, txId) as Row | undefined;
