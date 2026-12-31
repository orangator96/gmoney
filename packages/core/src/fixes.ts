// Fixes an assistant suggests to rows themselves (docs/specs/2026-12-29-assistant-fixes and
// 2026-12-31-assistant-suggestions): remove a duplicate or a row, mark it cleared or not, add a missing row, link or
// unlink a transfer. They are proposals of their own kinds. Suggesting writes
// nothing on a transaction; the person applies them (`applyFixes`) through the same commands they'd use by hand, so
// those commands' refusals and undo hold. What a command would refuse is found by running it in a dry run, never by
// copying its rules. Commands are run through `run`, since this file can't import commands.ts.
import { createHash } from "node:crypto";
import { categoryPaths, categoryVisible } from "./categories.ts";
import { q, type Db, type Row } from "./db.ts";
import { broughtBy, DUPLICATE_APART, keptApart, listedTogether } from "./duplicates.ts";
import type { Ledger } from "./ledger.ts";
import { deleteRefusal } from "./row-holds.ts";
import { dayDiff } from "./match.ts";
import { BANK_CHECK_COLUMNS, bankCheck, type BankCheck } from "./reconcile.ts";
import { reportDay } from "./report.ts";
import { startingBalancesOnce } from "./starting-balance.ts";
import { CommandError, ConflictError, PROPOSAL_LIMITS, FIX_KINDS, isFixKind, type Command, type FixItem, type FixKind, type ProposalSkipCode } from "./types.ts";

type Run = (cmd: Command) => unknown;

/** For a query over `proposals` that must not count fixes. */
export const NOT_FIX_SQL = `kind NOT IN (${FIX_KINDS.map((k) => `'${k}'`).join(", ")})`;

/** A row as the assistant saw it. */
interface Seen {
  id: string;
  date: string;
  amount: number;
  peer: string | null;
}

interface FixParts {
  /** The rows the fix touches, the removed or cleared one first; then the one that stays, then other sides. */
  rows: Seen[];
  /** What an `add` adds; it has no rows. */
  add?: { accountId: string; date: string; amount: number; memo: string | null };
  /** A `cleared` that takes the mark off; without it, it marks the row cleared. */
  to?: "uncleared";
}

export interface Refusal {
  code: ProposalSkipCode;
  message: string;
}

const refuse = (code: ProposalSkipCode, message: string): Refusal => ({ code, message });

const clean = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

const live = (db: Db, id: unknown) => (typeof id === "string" ? q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", id) : undefined);
const seen = (t: Row): Seen => ({ id: t.id as string, date: t.date as string, amount: t.amount as number, peer: (t.transfer_peer_id as string | null) ?? null });

export function parseFixParts(s: unknown): FixParts {
  try {
    const v = JSON.parse(String(s ?? "{}"));
    return { rows: Array.isArray(v?.rows) ? v.rows : [], ...(v?.add ? { add: v.add } : {}), ...(v?.to === "uncleared" ? { to: "uncleared" as const } : {}) };
  } catch {
    return { rows: [] };
  }
}

/** A row no fix may remove or change. */
function locked(t: Row, mayBeReconciled = false): Refusal | null {
  if (t.pending) return refuse("pending", "A transaction is still pending at the bank.");
  if (t.is_starting_balance) return refuse("starting_balance", "A starting balance can't be part of a fix.");
  if (t.cleared === "reconciled" && !mayBeReconciled) return refuse("reconciled", "A transaction is reconciled, so it is locked.");
  return null;
}

/** Removed rows' memos that the rows staying lack: deleting a linked pair would lose them. */
const losesMemo = (removed: Row, stays: Row) => !!removed.memo && !stays.memo;

/** The same checks, row by row, that suggesting makes before any command runs. `plan` is what to store. */
export function planFix(ledger: Ledger, item: FixItem): Refusal | { plan: FixPlan } {
  const db = ledger.db;
  const reason = clean(item.reason, PROPOSAL_LIMITS.reasonMax);
  if (!reason) return refuse("invalid", "Say why in reason.");
  if (item.kind === "duplicate") {
    const keep = live(db, item.keepId);
    const drop = live(db, item.removeId);
    if (!keep || !drop) return refuse("not_found", "There's no transaction with that id.");
    if (keep.id === drop.id) return refuse("invalid", "Pick two different transactions.");
    if (keep.account_id !== drop.account_id) return refuse("different_account", "They are in different accounts.");
    if (keep.amount !== drop.amount) return refuse("different_amount", "Their amounts differ.");
    if (Math.abs(dayDiff(keep.date as string, drop.date as string)) > DUPLICATE_APART) return refuse("too_far_apart", `They are more than ${DUPLICATE_APART} days apart.`);
    if (keptApart(db, keep.id as string, drop.id as string)) return refuse("kept_apart", "The user chose to keep these two apart.");
    if (listedTogether(ledger, keep.id as string, drop.id as string)) return refuse("same_import", "One import listed both, which usually means two real purchases.");
    const pair = !!keep.transfer_peer_id && !!drop.transfer_peer_id;
    const rows = [drop, keep];
    const lockedRow = locked(drop) ?? locked(keep, !pair);
    if (lockedRow) return lockedRow;
    if (pair) {
      const dropPeer = live(db, drop.transfer_peer_id);
      const keepPeer = live(db, keep.transfer_peer_id);
      if (!dropPeer || !keepPeer) return refuse("not_found", "A transfer's other side is gone.");
      const peerLocked = locked(dropPeer) ?? locked(keepPeer);
      if (peerLocked) return peerLocked;
      if (dropPeer.id === keepPeer.id || dropPeer.account_id !== keepPeer.account_id || dropPeer.amount !== keepPeer.amount || Math.abs(dayDiff(dropPeer.date as string, keepPeer.date as string)) > DUPLICATE_APART) {
        return refuse("refused", "Both are linked as transfers, and their other sides don't look like copies of each other.");
      }
      if (losesMemo(drop, keep) || losesMemo(dropPeer, keepPeer)) return refuse("refused", "The one to remove has a memo the other lacks. Suggest it the other way round.");
      // Removing this pair removes the other sides too, so what rules them out rules this out.
      if (keptApart(db, keepPeer.id as string, dropPeer.id as string)) return refuse("kept_apart", "The user chose to keep the two other sides apart.");
      if (listedTogether(ledger, keepPeer.id as string, dropPeer.id as string)) return refuse("same_import", "One import listed both other sides, which usually means two real purchases.");
      rows.push(dropPeer, keepPeer);
    } else {
      // The other side of the linked one is shown and watched, though merging writes it only by relinking.
      for (const t of rows.slice()) {
        const peer = t.transfer_peer_id ? live(db, t.transfer_peer_id) : undefined;
        if (peer) {
          const peerLocked = locked(peer, true);
          if (peerLocked) return peerLocked;
          rows.push(peer);
        }
      }
    }
    return {
      plan: {
        kind: "duplicate",
        transactionId: drop.id as string,
        otherId: keep.id as string,
        parts: { rows: rows.map(seen) },
        reason,
        // Either way round, and from either side of a linked pair, is the same fix.
        identity: (pair ? rows : [drop, keep]).map((t) => t.id as string).sort(),
      },
    };
  }
  if (item.kind === "cleared") {
    const to = item.to ?? "cleared";
    if (to !== "cleared" && to !== "uncleared") return refuse("invalid", "to is cleared or uncleared.");
    const t = live(db, item.transactionId);
    if (!t) return refuse("not_found", "There's no transaction with that id.");
    const lockedRow = locked(t);
    if (lockedRow) return lockedRow;
    if (t.cleared === to) return to === "cleared" ? refuse("already_cleared", "It is already cleared.") : refuse("no_difference", "It is already uncleared.");
    const uncleared = to === "uncleared";
    return { plan: { kind: "cleared", transactionId: t.id as string, parts: { rows: [seen(t)], ...(uncleared ? { to } : {}) }, reason, identity: uncleared ? [t.id as string, to] : [t.id as string] } };
  }
  if (item.kind === "delete") {
    const t = live(db, item.transactionId);
    if (!t) return refuse("not_found", "There's no transaction with that id.");
    // Only what deleting by hand refuses: a pending charge can go, and comes back if it posts.
    const refused = deleteRefusal(t);
    if (refused) return refuse(t.is_starting_balance ? "starting_balance" : "reconciled", refused);
    return { plan: { kind: "delete", transactionId: t.id as string, parts: { rows: [seen(t)] }, reason, identity: [t.id as string] } };
  }
  if (item.kind === "link" || item.kind === "unlink") {
    const a = live(db, item.transactionId);
    const b = live(db, item.kind === "link" ? item.otherId : a?.transfer_peer_id);
    if (!a) return refuse("not_found", "There's no transaction with that id.");
    if (item.kind === "unlink" && !a.transfer_peer_id) return refuse("refused", "It isn't linked as a transfer.");
    if (!b) return refuse("not_found", "There's no transaction with that id.");
    if (a.id === b.id) return refuse("invalid", "Pick two different transactions.");
    const ids = [a.id as string, b.id as string];
    return { plan: { kind: item.kind, transactionId: ids[0], otherId: ids[1], parts: { rows: [seen(a), seen(b)] }, reason, identity: ids.sort() } };
  }
  if (item.kind !== "add") return refuse("invalid", "That isn't a fix.");
  const account = q.get(db, "SELECT id FROM accounts WHERE id = ?", String(item.accountId));
  if (!account) return refuse("not_found", "There's no account with that id.");
  try {
    reportDay(item.date, "date");
  } catch {
    return refuse("invalid", "date is a real day, YYYY-MM-DD.");
  }
  if (!Number.isSafeInteger(item.amount) || item.amount === 0) return refuse("invalid", "amount is a nonzero whole number of cents.");
  const payee = clean(item.payee, PROPOSAL_LIMITS.payeeMax);
  if (!payee) return refuse("invalid", "Give the payee's name.");
  const categoryId = item.categoryId || null;
  if (categoryId && !categoryVisible(db, categoryId)) return refuse("bad_category", "That category doesn't exist or is hidden.");
  if (nearbyRow(db, account.id as string, item.amount, item.date)) return refuse("already_there", "The account already has a transaction of this amount within 3 days.");
  const memo = clean(item.memo, PROPOSAL_LIMITS.memoMax) || null;
  return {
    plan: {
      kind: "add",
      parts: { rows: [], add: { accountId: account.id as string, date: item.date, amount: item.amount, memo } },
      name: payee,
      categoryId,
      reason,
      // The payee is wording: the same amount on the same day is the same fix.
      identity: [account.id as string, item.date, String(item.amount)],
    },
  };
}

export interface FixPlan {
  kind: FixKind;
  transactionId?: string;
  otherId?: string;
  parts: FixParts;
  name?: string;
  categoryId?: string | null;
  reason: string;
  identity: string[];
}

export const fixKey = (plan: FixPlan) => createHash("sha256").update(["fix", plan.kind, ...plan.identity].join("\n")).digest("hex");

const nearbyRow = (db: Db, accountId: string, amount: number, date: string) =>
  q
    .all(db, "SELECT date FROM transactions WHERE account_id = ? AND amount = ? AND deleted = 0", accountId, amount)
    .some((t) => Math.abs(dayDiff(t.date as string, date)) <= DUPLICATE_APART);

/** The rows applying a fix would take out of the ledger. */
function removes(kind: unknown, parts: FixParts): string[] {
  if (kind === "delete") return parts.rows.slice(0, 1).map((r) => r.id);
  // A linked pair's other copy goes too (rows: removed, kept, then their other sides).
  if (kind === "duplicate") return parts.rows.filter((_, i) => i === 0 || (i === 2 && parts.rows.length === 4)).map((r) => r.id);
  return [];
}

/**
 * Whether an open fix is in this plan's way: a row one of them removes takes no other fix, a row takes one open fix of
 * each kind, and a missing row is added once.
 */
export function inAnotherFix(db: Db, plan: FixPlan): boolean {
  const mine = plan.parts.rows.map((r) => r.id);
  const add = plan.parts.add;
  // Only those naming one of these rows are read: there can be thousands open.
  const near = add
    ? q.all(db, `SELECT * ${OPEN_FIXES} AND kind = 'add'`)
    : q.all(db, `SELECT * ${OPEN_FIXES} AND (${mine.map(() => "instr(parts, ?) > 0").join(" OR ")})`, ...mine.map((id) => `"${id}"`));
  return near.some((p) => {
    const other = parseFixParts(p.parts);
    const theirs = other.rows.map((r) => r.id);
    const b = other.add;
    const clash = add
      ? !!b && add.accountId === b.accountId && add.amount === b.amount && Math.abs(dayDiff(add.date, b.date)) <= DUPLICATE_APART
      : removes(p.kind, other).some((id) => mine.includes(id)) || removes(plan.kind, plan.parts).some((id) => theirs.includes(id)) || (p.kind === plan.kind && theirs.some((id) => mine.includes(id)));
    // One that is out of date can't be applied, so it blocks nothing.
    return clash && !staleFix(db, p);
  });
}

/** Why an open fix can't be applied any more, or null. Read only. */
export function staleFix(db: Db, p: Row): string | null {
  const parts = parseFixParts(p.parts);
  if (p.kind === "add") {
    const add = parts.add;
    if (!add || !q.get(db, "SELECT 1 FROM accounts WHERE id = ?", add.accountId)) return "the account is gone";
    if (p.category_id && !categoryVisible(db, p.category_id)) return "the category was deleted or hidden";
    return nearbyRow(db, add.accountId, add.amount, add.date) ? "such a transaction is there now" : null;
  }
  const now: Row[] = [];
  for (const s of parts.rows) {
    const t = live(db, s.id);
    if (!t) return "a transaction is gone";
    if (t.date !== s.date || t.amount !== s.amount || ((t.transfer_peer_id as string | null) ?? null) !== s.peer) return "a transaction changed";
    now.push(t);
  }
  if (p.kind === "cleared") {
    const from = parts.to ? "cleared" : "uncleared";
    if (now[0]?.cleared === from && !now[0].pending) return null;
    return parts.to ? "it isn't marked cleared any more" : "it was cleared already";
  }
  if (p.kind === "delete") return deleteRefusal(now[0]!) ? "it was reconciled since" : null;
  if (p.kind === "link" || p.kind === "unlink") return null;
  const [drop, keep, dropPeer, keepPeer] = now;
  if (drop!.transfer_peer_id && keep!.transfer_peer_id && (losesMemo(drop!, keep!) || (dropPeer && keepPeer && losesMemo(dropPeer, keepPeer)))) {
    return "a memo was added to the one to remove";
  }
  return null;
}

/** The commands a fix runs, on the rows as they are now. Throws when a command refuses any of it. */
export function runFix(db: Db, p: Row, run: Run, { waiting = false } = {}): void {
  const parts = parseFixParts(p.parts);
  const version = (id: string) => q.get(db, "SELECT version FROM transactions WHERE id = ?", id)!.version as number;
  if (p.kind === "add") {
    const add = parts.add!;
    run({ type: "addTransaction", accountId: add.accountId, date: add.date, amount: add.amount, payee: p.name, categoryId: p.category_id ?? null, ...(add.memo ? { memo: add.memo } : {}), cleared: "cleared", ...(waiting ? { approved: false } : {}) });
    return;
  }
  if (p.kind === "cleared") {
    run({ type: "setCleared", id: p.transaction_id, version: version(p.transaction_id), cleared: parts.to ?? "cleared" });
    return;
  }
  const deleting = (ids: string[]) => {
    // Deleting takes what it can and reports the rest: any of it refuses the whole fix.
    const out = run({ type: "deleteTransactions", rows: ids.map((id) => ({ id, version: version(id) })) }) as { refused: { reason: string }[] };
    if (out.refused.length) throw new CommandError(out.refused[0]!.reason);
  };
  if (p.kind === "delete") return deleting([p.transaction_id as string]);
  if (p.kind === "link") {
    const [id, otherId] = [p.transaction_id as string, p.other_transaction_id as string];
    run({ type: "linkTransfer", id, version: version(id), otherId, otherVersion: version(otherId) });
    return;
  }
  if (p.kind === "unlink") {
    run({ type: "unlinkTransfer", id: p.transaction_id });
    return;
  }
  const keep = q.get(db, "SELECT * FROM transactions WHERE id = ?", p.other_transaction_id)!;
  const drop = q.get(db, "SELECT * FROM transactions WHERE id = ?", p.transaction_id)!;
  if (keep.transfer_peer_id && drop.transfer_peer_id) {
    // Half a pair left behind is what `deleting` refuses.
    return deleting([drop.id as string, drop.transfer_peer_id as string]);
  }
  run({ type: "mergeTransactions", keepId: keep.id as string, keepVersion: keep.version as number, dropId: drop.id as string, dropVersion: drop.version as number });
}

/** The accounts whose totals a fix can change. */
export function fixAccounts(db: Db, p: Row): string[] {
  const parts = parseFixParts(p.parts);
  const ids = parts.add
    ? [q.get(db, "SELECT id FROM accounts WHERE id = ?", parts.add.accountId)?.id as string | undefined]
    : parts.rows.map((r) => q.get(db, "SELECT account_id FROM transactions WHERE id = ?", r.id)?.account_id as string | undefined);
  return [...new Set(ids.filter((id): id is string => !!id))];
}

/** What a command would say to this fix, from a dry run. Outside any other transaction only. */
export function refusalOf(ledger: Ledger, p: Row, run: Run): string | null {
  try {
    // No total is read, and working the starting balance out refuses nothing, so it is skipped.
    ledger.transaction(() => startingBalancesOnce(ledger, () => runFix(ledger.db, p, run), { write: false }), { dryRun: true });
    return null;
  } catch (e) {
    if (e instanceof CommandError) return e.message;
    throw e;
  }
}

/** A plan as the row it would be stored as, for a dry run before it is stored. */
export const planRow = (plan: FixPlan): Row => ({
  kind: plan.kind,
  transaction_id: plan.transactionId ?? null,
  other_transaction_id: plan.otherId ?? null,
  parts: JSON.stringify(plan.parts),
  name: plan.name ?? null,
  category_id: plan.categoryId ?? null,
});

export interface AccountOutcome {
  accountId: string;
  name: string;
  /** The posted total and the bank check now, and with the chosen fixes applied. The check is null with no bank balance. */
  now: { total: number; check: BankCheck | null };
  after: { total: number; check: BankCheck | null };
}

export interface FixView {
  id: string;
  version: number;
  kind: "duplicate" | "cleared" | "add";
  reason: string;
  origin: { kind: string; name: string; model: string | null };
  /** Why it can't be applied, or null. */
  stale: string | null;
  /** duplicate: the row removed and the one that stays. cleared: `row`. */
  remove: ReturnType<Ledger["getTransaction"]> | null;
  keep: ReturnType<Ledger["getTransaction"]> | null;
  row: ReturnType<Ledger["getTransaction"]> | null;
  /** The other sides of a linked pair, removed with `remove` and staying with `keep`. */
  removeOther: ReturnType<Ledger["getTransaction"]> | null;
  keepOther: ReturnType<Ledger["getTransaction"]> | null;
  /** duplicate: what brought each copy (`DuplicateSide.broughtBy`). */
  brought: { remove: { label: string; at: string }[]; keep: { label: string; at: string }[] } | null;
  add: { accountId: string; date: string; amount: number; payee: string; categoryId: string | null; categoryPath: string | null; memo: string | null } | null;
  accountIds: string[];
}

export interface Fixes {
  fixes: FixView[];
  /** Every account the listed fixes touch. */
  accounts: AccountOutcome[];
}

export function accountState(db: Db, id: string) {
  const a = q.get(
    db,
    `SELECT a.*, ${BANK_CHECK_COLUMNS},
       COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0 AND t.pending = 0), 0) AS posted_balance
     FROM accounts a WHERE a.id = ?`,
    id,
  )!;
  return { name: a.name as string, total: a.posted_balance as number, check: bankCheck(a) };
}

/** A fix whose removed or cleared row is hidden is nobody's to answer (ANSWERABLE). */
const OPEN_FIXES = `FROM proposals WHERE status = 'open' AND kind IN (${FIX_KINDS.map((k) => `'${k}'`).join(", ")})
  AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.id = proposals.transaction_id AND t.deleted = 1)`;

/** The open fixes, oldest first. */
export const openFixes = (db: Db) => q.all(db, `SELECT * ${OPEN_FIXES} ORDER BY created_at, rowid`);

/** Reconcile's list has words for these kinds only; the others wait for the one screen that applies suggestions. */
const reconcileFixes = (db: Db) => openFixes(db).filter((p) => p.kind === "add" || p.kind === "duplicate" || (p.kind === "cleared" && !parseFixParts(p.parts).to));

/** How many open fixes touch each account. */
export function fixCounts(db: Db): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of reconcileFixes(db)) for (const id of fixAccounts(db, p)) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

/**
 * The open fixes touching an account from either side (all of them when none is named), and for every account they
 * touch the bank check now and after the chosen ones (`ids`; every applicable one when left out). "After" comes from
 * applying them in a dry run, not from adding amounts: removing a row the starting balance was worked out from doesn't
 * change the total.
 */
export function fixesFor(ledger: Ledger, accountId: string | null, ids: string[] | undefined, run: Run): Fixes {
  const db = ledger.db;
  if (accountId !== null && !q.get(db, "SELECT 1 FROM accounts WHERE id = ?", accountId)) throw new CommandError("There's no account with that id.", "not_found");
  const paths = categoryPaths(db);
  const listed = reconcileFixes(db)
    .map((p) => ({ p, accountIds: fixAccounts(db, p) }))
    .filter((f) => accountId === null || f.accountIds.includes(accountId));
  const row = (id: unknown) => (typeof id === "string" ? (ledger.getTransaction(id) ?? null) : null);
  const fixes = listed.map(({ p, accountIds }): FixView => {
    const parts = parseFixParts(p.parts);
    const stale = staleFix(db, p) ?? refusalOf(ledger, p, run);
    const [, , removeOther, keepOther] = parts.rows;
    const paired = p.kind === "duplicate" && parts.rows.length === 4;
    return {
      id: p.id as string,
      version: p.version as number,
      kind: p.kind as FixView["kind"],
      reason: p.reason as string,
      origin: { kind: p.origin_kind as string, name: p.origin_name as string, model: (p.origin_model as string | null) ?? null },
      stale,
      remove: p.kind === "duplicate" ? row(p.transaction_id) : null,
      keep: p.kind === "duplicate" ? row(p.other_transaction_id) : null,
      row: p.kind === "cleared" ? row(p.transaction_id) : null,
      removeOther: paired ? row(removeOther!.id) : null,
      keepOther: paired ? row(keepOther!.id) : null,
      brought: p.kind === "duplicate" ? { remove: broughtBy(ledger, p.transaction_id as string), keep: broughtBy(ledger, p.other_transaction_id as string) } : null,
      add: parts.add ? { ...parts.add, payee: p.name as string, categoryId: (p.category_id as string | null) ?? null, categoryPath: p.category_id ? (paths.get(p.category_id as string) ?? null) : null } : null,
      accountIds,
    };
  });

  const touched = [...new Set(listed.flatMap((f) => f.accountIds))];
  const chosen = new Set(ids ?? fixes.map((f) => f.id));
  const applicable = listed.filter(({ p }) => chosen.has(p.id as string) && !fixes.find((f) => f.id === p.id)!.stale);
  const now = new Map(touched.map((id) => [id, accountState(db, id)]));
  let after = now;
  if (applicable.length) {
    ledger.transaction(
      () => {
        // Each on what the ones before it left, as `applyFixes` does. One they got in the way of is taken back whole and
        // shown as unusable, so "after" holds exactly what can be applied together.
        for (const { p } of applicable) {
          db.exec("SAVEPOINT fix");
          let problem = staleFix(db, p);
          if (!problem) {
            try {
              runFix(db, p, run);
            } catch (e) {
              if (!(e instanceof CommandError)) throw e;
              problem = e.message;
            }
          }
          if (problem) {
            db.exec("ROLLBACK TO fix");
            fixes.find((f) => f.id === p.id)!.stale = "another fix changes the same transactions";
          }
          db.exec("RELEASE fix");
        }
        after = new Map(touched.map((id) => [id, accountState(db, id)]));
      },
      { dryRun: true },
    );
  }
  return {
    fixes,
    accounts: touched.map((id) => ({
      accountId: id,
      name: now.get(id)!.name,
      now: { total: now.get(id)!.total, check: now.get(id)!.check },
      after: { total: after.get(id)!.total, check: after.get(id)!.check },
    })),
  };
}

/** The person applies fixes: all or nothing, in this one action. */
export function applyFixes(ledger: Ledger, cmd: Extract<Command, { type: "applyFixes" }>, run: Run) {
  const db = ledger.db;
  if (!Array.isArray(cmd.fixes) || !cmd.fixes.length || cmd.fixes.length > PROPOSAL_LIMITS.dismissMax || !Array.isArray(cmd.expected)) {
    throw new CommandError("Choose the fixes to apply.");
  }
  if (cmd.fixes.some((f) => typeof f?.id !== "string") || cmd.expected.some((e) => typeof e?.accountId !== "string")) throw new CommandError("Choose the fixes to apply.");
  if (new Set(cmd.fixes.map((f) => f.id)).size !== cmd.fixes.length) throw new CommandError("The same fix is listed twice.");
  const touched = new Set<string>();
  for (const { id, version } of cmd.fixes) {
    const p = q.get(db, "SELECT * FROM proposals WHERE id = ?", id);
    if (!p || !isFixKind(p.kind)) throw new CommandError("Suggestion not found", "not_found");
    // Out of date is judged after the fixes before it, so two that conflict apply neither.
    if (p.version !== version || p.status !== "open" || staleFix(db, p)) throw new ConflictError(p);
    for (const a of fixAccounts(db, p)) touched.add(a);
    try {
      runFix(db, p, run);
    } catch (e) {
      if (e instanceof CommandError) throw new ConflictError(p);
      throw e;
    }
    ledger.updateRow("proposals", id, { status: "accepted", resolved_at: ledger.now() }, "proposal.accepted");
  }
  const expected = new Map(cmd.expected.map((e) => [e.accountId, e.total]));
  for (const id of touched) {
    if (expected.get(id) !== accountState(db, id).total) throw new ConflictError({ accountId: id, total: accountState(db, id).total });
  }
  return { applied: cmd.fixes.length };
}
