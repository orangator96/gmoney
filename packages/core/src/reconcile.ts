// Whether an account agrees with its bank, and if not, when it went off and what most likely did it
// (docs/specs/2026-12-23-reconcile). Everything here only reads.
import { bankBalances } from "./bank-balances.ts";
import { q, type Db, type Row } from "./db.ts";
import { bankRecordCount } from "./history-records.ts";
import { deletedByPerson, putBackRefusal } from "./delete.ts";
import { dayDiff, shift } from "./match.ts";
import { reportDay } from "./report.ts";
import { inStartingBalance } from "./starting-balance.ts";
import type { Ledger } from "./ledger.ts";
import { CommandError, ConflictError, type Command } from "./types.ts";

export interface BankCheck {
  agrees: boolean;
  /** When it agrees: the last date of the rows whose total matched, which is what `reconcile` locks. */
  through: string | null;
  /** When it doesn't: posted total less the bank's balance. 0 means rows not yet marked cleared are in the bank's total. */
  difference: number;
}

/** The columns `bankCheck` reads, for a query over `accounts a`. */
export const BANK_CHECK_COLUMNS = `
  COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0 AND t.pending = 0 AND t.cleared != 'uncleared' AND t.date <= a.bank_balance_date), 0) AS matched_to_date,
  COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0 AND t.pending = 0 AND t.cleared != 'uncleared'), 0) AS matched_total,
  (SELECT MAX(date) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0 AND t.pending = 0 AND t.cleared != 'uncleared') AS matched_last`;

/**
 * The one answer to "does this account agree with its bank", for every screen and tool. It agrees when the posted,
 * cleared rows through the balance's date add up to the balance, or all of them do. Null when the bank can't vouch for
 * the account: it gave no balance, or it is an investment, whose value moves with the market.
 */
export function bankCheck(a: Row): BankCheck | null {
  const balance = a.bank_balance as number | null;
  if (balance == null || a.type === "investment") return null;
  const date = a.bank_balance_date as string | null;
  if (date && a.matched_to_date === balance) return { agrees: true, through: date, difference: 0 };
  if (a.matched_total === balance) return { agrees: true, through: (a.matched_last as string | null) ?? date, difference: 0 };
  return { agrees: false, through: null, difference: (a.posted_balance as number) - balance };
}

export interface ReconcileRow {
  id: string;
  version: number;
  date: string;
  amount: number;
  payee: string | null;
  cleared: string;
  /** What the bank called it; null for a row typed by hand. */
  description: string | null;
}

export interface TypedPair {
  hand: ReconcileRow;
  bank: ReconcileRow;
  swapped: boolean;
  /** Whether `useBankAmount` will take it. When not, the user compares the two and deletes or keeps the typed one. */
  canMerge: boolean;
}

export type ReconcileCause =
  /** A row of exactly the difference that has a look-alike. */
  | { kind: "twice"; rows: [ReconcileRow, ReconcileRow] }
  /** A row typed by hand beside the bank's row of a close amount. */
  | ({ kind: "typed" } & TypedPair)
  /** Pending rows add up to what the bank has and gmoney doesn't. */
  | { kind: "pending"; rows: ReconcileRow[] }
  /** A bank change waiting on a reconciled row, or a hidden or merged row. */
  | { kind: "changed" | "removed"; rows: [ReconcileRow]; /** A row the person deleted: `restoreTransaction` takes it. */ putBack?: { id: string; version: number } }
  /** A row of half the difference, or of all of it. */
  | { kind: "sign" | "size"; rows: [ReconcileRow] }
  /** Nothing explains it: a transaction of this amount is missing. */
  | { kind: "missing"; amount: number };

export interface ReconcileReport {
  accountId: string;
  balance: number;
  balanceDate: string | null;
  /** The posted total, pending left out. */
  total: number;
  check: BankCheck;
  /** Posted rows not yet cleared: waiting for the bank. */
  waiting: ReconcileRow[];
  /** Hand-typed rows that look like one of the bank's, to merge (only when it agrees; otherwise they are causes). */
  typed: TypedPair[];
  /** Each day with a bank balance, oldest first, and whether gmoney matched it. */
  days: { date: string; agrees: boolean }[];
  /** The last day that matched, and the first of the unbroken run since that didn't. */
  lastAgreed: string | null;
  firstOff: string | null;
  /** Rows dated where it went off. */
  suspects: number;
  causes: ReconcileCause[];
}

const DAYS_SHOWN = 60;
const PER_KIND = 3;
const DUPLICATE_DAYS = 3;
const TYPED_DAYS = 5;

type Full = ReconcileRow & { pending: boolean; deleted: boolean; manual: boolean; starting: boolean; createdAt: string; needsReview: string | null; conflict: string | null; description: string | null };

const words = (t: Full) => new Set(`${t.payee ?? ""} ${t.description ?? ""}`.toLowerCase().match(/\p{L}{3,}/gu) ?? []);
const sharesWord = (a: Full, b: Full) => {
  const mine = words(a);
  return [...words(b)].some((w) => mine.has(w));
};

const slim = ({ id, version, date, amount, payee, cleared, description }: Full): ReconcileRow => ({ id, version, date, amount, payee, cleared, description });

export function reconcileReport(db: Db, accountId: string): ReconcileReport {
  const a = q.get(
    db,
    `SELECT a.*, ${BANK_CHECK_COLUMNS},
       COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0 AND t.pending = 0), 0) AS posted_balance
     FROM accounts a WHERE a.id = ?`,
    accountId,
  );
  if (!a) throw new CommandError("There's no account with that id.", "not_found");
  const check = bankCheck(a);
  if (!check) throw new CommandError("The bank hasn't given a balance to reconcile this account with.", "bad_query");

  const all: Full[] = q
    .all(db, `SELECT t.*, p.name AS payee FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id WHERE t.account_id = ? ORDER BY t.date DESC, t.created_at DESC`, accountId)
    .map((t) => ({
      id: t.id as string, version: t.version as number, date: t.date as string, amount: t.amount as number, payee: t.payee as string | null,
      cleared: t.cleared as string, pending: !!t.pending, deleted: !!t.deleted, manual: !!t.manual, starting: !!t.is_starting_balance,
      createdAt: t.created_at as string, needsReview: t.needs_review as string | null, conflict: t.bank_conflict as string | null, description: t.bank_description as string | null,
    }));
  const live = all.filter((t) => !t.deleted);
  const posted = live.filter((t) => !t.pending);
  const rows = live.filter((t) => !t.starting);

  // When it went off. A bank's balance is often struck before the day's last rows, so a day matches through itself or
  // the day before, with or without rows that only appeared after the balance was reported.
  const balances = bankBalances(db, accountId);
  const matches = (date: string, balance: number, observedAt: string) =>
    [date, shift(date, -1)].some((through) => {
      const upTo = posted.filter((t) => t.date <= through);
      return [upTo, upTo.filter((t) => t.starting || t.createdAt <= observedAt)].some((set) =>
        [set, set.filter((t) => t.cleared !== "uncleared")].some((s) => s.reduce((n, t) => n + t.amount, 0) === balance),
      );
    });
  const days = balances.map((b) => ({ date: b.date, agrees: matches(b.date, b.balance, b.observedAt) }));
  let last = days.length - 1;
  while (last >= 0 && !days[last]!.agrees) last--;
  const lastAgreed = last >= 0 ? days[last]!.date : null;
  const firstOff = check.agrees ? null : (days[last + 1]?.date ?? null);
  const inWindow = (t: Full) => (lastAgreed === null ? t.cleared !== "reconciled" : t.date >= lastAgreed && (firstOff === null || t.date <= firstOff));
  const suspectsFirst = (list: Full[]) => [...list].sort((x, y) => Number(inWindow(y)) - Number(inWindow(x)));

  const banked = new Map<string, boolean>();
  const fromBank = (t: Full) => banked.get(t.id) ?? (banked.set(t.id, bankRecordCount(db, t.id) > 0), banked.get(t.id)!);
  const hand = suspectsFirst(rows.filter((t) => t.manual && !t.pending && t.cleared !== "reconciled" && !fromBank(t)));
  const used = new Set<string>();
  const typedPairs: { hand: Full; bank: Full; swapped: boolean; canMerge: boolean }[] = [];
  for (const h of hand) {
    const near = rows
      .filter((t) => !t.pending && t.cleared !== "reconciled" && !used.has(t.id) && t.amount !== h.amount && Math.sign(t.amount) === Math.sign(h.amount))
      .filter((t) => Math.abs(dayDiff(t.date, h.date)) <= TYPED_DAYS && fromBank(t))
      .map((t) => ({ t, gap: Math.abs(t.amount - h.amount), swapped: swappedDigits(h.amount, t.amount) }))
      // Without swapped digits a close amount isn't enough: the two also have to share a word of the name.
      .filter((c) => c.swapped || (c.gap <= Math.abs(c.t.amount) / 10 && sharesWord(h, c.t)))
      .sort((x, y) => Number(y.swapped) - Number(x.swapped) || x.gap - y.gap)[0];
    if (!near) continue;
    used.add(near.t.id);
    typedPairs.push({ hand: h, bank: near.t, swapped: near.swapped, canMerge: !inStartingBalance(db, { id: h.id, account_id: accountId }) });
  }

  const waiting = posted.filter((t) => !t.starting && t.cleared === "uncleared");
  /** The rows that would explain a difference of x, not looking at `skip`. Empty when nothing does. */
  const causesOf = (x: number, skip: Set<string>): ReconcileCause[] => {
    const causes: ReconcileCause[] = [];
    const named = new Set<string>(skip);
    const add = (list: { ids: string[]; cause: ReconcileCause }[]) => {
      let n = 0;
      for (const { ids, cause } of list) {
        if (n >= PER_KIND || ids.some((id) => named.has(id))) continue;
        ids.forEach((id) => named.add(id));
        causes.push(cause);
        n++;
      }
    };
    const exact = suspectsFirst(posted.filter((t) => !t.starting && t.amount === x));
    add(
      exact.flatMap((r) => {
        const other = rows.find((o) => o.id !== r.id && !o.pending && o.amount === r.amount && Math.abs(dayDiff(o.date, r.date)) <= DUPLICATE_DAYS);
        return other ? [{ ids: [r.id, other.id], cause: { kind: "twice" as const, rows: [slim(r), slim(other)] as [ReconcileRow, ReconcileRow] } }] : [];
      }),
    );
    add(typedPairs.filter((p) => p.hand.amount === x).map((p) => ({ ids: [p.hand.id, p.bank.id], cause: { kind: "typed" as const, hand: slim(p.hand), bank: slim(p.bank), swapped: p.swapped, canMerge: p.canMerge } })));
    const pending = rows.filter((t) => t.pending);
    if (pending.length && pending.reduce((n, t) => n + t.amount, 0) === -x) causes.push({ kind: "pending", rows: pending.map(slim) });
    add(
      rows
        .filter((t) => t.needsReview === "reconciled_changed" && t.conflict && ((JSON.parse(t.conflict) as { amount?: number }).amount ?? t.amount) - t.amount === -x)
        .map((t) => ({ ids: [t.id], cause: { kind: "changed" as const, rows: [slim(t)] as [ReconcileRow] } })),
    );
    add(
      all
        .filter((t) => t.deleted && !t.starting && t.amount === -x && (lastAgreed === null || inWindow(t)))
        .map((t) => ({ ids: [t.id], cause: { kind: "removed" as const, rows: [slim(t)] as [ReconcileRow], ...(deletedByPerson(db, t.id) && !putBackRefusal(db, q.get(db, "SELECT * FROM transactions WHERE id = ?", t.id)!) && { putBack: { id: t.id, version: t.version } }) } })),
    );
    if (x % 2 === 0) add(suspectsFirst(posted.filter((t) => !t.starting && t.amount === x / 2)).map((t) => ({ ids: [t.id], cause: { kind: "sign" as const, rows: [slim(t)] as [ReconcileRow] } })));
    add(exact.map((t) => ({ ids: [t.id], cause: { kind: "size" as const, rows: [slim(t)] as [ReconcileRow] } })));
    return causes;
  };

  // The difference can hold rows that are only waiting for the bank. When nothing explains it whole, look again
  // without them: what is cleared less the bank's balance.
  let causes: ReconcileCause[] = [];
  const x = check.difference;
  if (!check.agrees && x !== 0) {
    causes = causesOf(x, new Set());
    const rest = x - waiting.reduce((n, t) => n + t.amount, 0);
    if (!causes.length && waiting.length && rest !== 0) causes = causesOf(rest, new Set(waiting.map((t) => t.id)));
    if (!causes.length) causes = [{ kind: "missing", amount: waiting.length && rest !== 0 ? -rest : -x }];
  }

  return {
    accountId,
    balance: a.bank_balance as number,
    balanceDate: a.bank_balance_date as string | null,
    total: a.posted_balance as number,
    check,
    waiting: waiting.map(slim),
    typed: check.agrees ? typedPairs.map((p) => ({ hand: slim(p.hand), bank: slim(p.bank), swapped: p.swapped, canMerge: p.canMerge })) : [],
    days: days.slice(-DAYS_SHOWN),
    lastAgreed,
    firstOff,
    suspects: check.agrees ? 0 : rows.filter(inWindow).length,
    causes,
  };
}

export interface StatementCheck {
  accountId: string;
  date: string;
  /** What was typed, in the ledger's sign: money owed is below zero. */
  balance: number;
  status: "adds_up" | "off" | "too_early";
  /** The total that was compared: all posted rows through the date or, when only that matches, without uncleared ones. */
  total: number;
  /** total less balance; 0 unless it is off. */
  difference: number;
  /** Uncleared rows through the date left out of `total`, newest first. */
  notCounted: ReconcileRow[];
  /** Uncleared rows through the date that `total` includes, newest first. */
  counted: ReconcileRow[];
  /** How many rows reconciling would lock. */
  toLock: number;
  /** Whether `reconcileStatement` would take this answer. Can be true with `toLock` 0: already reconciled. */
  canReconcile: boolean;
  /** What would make it add up, when it is off and may be offered: `amount` is `balance` less `total`. */
  adjustment: { date: string; amount: number } | null;
  /** The first day the account can answer for, or null with no posted rows. */
  startsOn: string | null;
}

/**
 * Whether an account's transactions add up to a statement's ending balance on its ending date. Read only.
 *
 * `notCounted` names the uncleared rows that aren't on the statement. Without it, all uncleared rows count, or none when
 * only that adds up. Ids that aren't uncleared rows of this account through the date are ignored.
 */
export function statementCheck(db: Db, accountId: string, date: string, balance: number, notCounted?: string[]): StatementCheck {
  const a = q.get(db, "SELECT type, bank_balance FROM accounts WHERE id = ?", accountId);
  if (!a) throw new CommandError("There's no account with that id.", "not_found");
  if (a.type === "investment") throw new CommandError("An investment account's value moves with the market, so it can't be checked against a statement.", "bad_query");
  reportDay(date, "date");
  if (!Number.isSafeInteger(balance)) throw new CommandError("balance must be a whole number of cents", "bad_query");

  const startsOn = q.get(
    db,
    `SELECT COALESCE(
       (SELECT MIN(date) FROM transactions WHERE account_id = ? AND deleted = 0 AND pending = 0 AND is_starting_balance = 1),
       (SELECT MIN(date) FROM transactions WHERE account_id = ? AND deleted = 0 AND pending = 0)) AS d`,
    accountId,
    accountId,
  )!.d as string | null;
  const answer = { accountId, date, balance, startsOn, difference: 0, notCounted: [] as ReconcileRow[], counted: [] as ReconcileRow[], toLock: 0, canReconcile: false, adjustment: null as StatementCheck["adjustment"] };
  if (!startsOn || startsOn > date) return { ...answer, status: "too_early", total: 0 };

  const posted = q
    .all(
      db,
      `SELECT t.id, t.version, t.date, t.amount, t.cleared, t.bank_description AS description, p.name AS payee
       FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id
       WHERE t.account_id = ? AND t.deleted = 0 AND t.pending = 0 AND t.date <= ?
       ORDER BY t.date DESC, t.created_at DESC`,
      accountId,
      date,
    )
    .map((t) => ({ ...t }) as unknown as ReconcileRow);
  const sum = (rows: ReconcileRow[]) => rows.reduce((n, t) => n + t.amount, 0);
  const uncleared = posted.filter((t) => t.cleared === "uncleared");
  // What the statement's bank hasn't seen yet, such as a check just written, mustn't spoil a match.
  const without = sum(posted) - sum(uncleared);
  const leftOut = notCounted
    ? uncleared.filter((t) => notCounted.includes(t.id))
    : sum(posted) !== balance && without === balance
      ? uncleared
      : [];
  const counted = uncleared.filter((t) => !leftOut.includes(t));
  const total = sum(posted) - sum(leftOut);
  const addsUp = total === balance;
  // With a bank balance, a typed one may only lock or adjust what leaves the account agreeing with the bank.
  const agrees = agreesAfter(db, accountId);
  const adjustment = { date, amount: balance - total };
  return {
    ...answer,
    status: addsUp ? "adds_up" : "off",
    total,
    difference: total - balance,
    notCounted: leftOut,
    counted,
    toLock: posted.filter((t) => t.cleared === "cleared").length + counted.length,
    canReconcile: addsUp && agrees(counted),
    adjustment: !addsUp && agrees(counted, adjustment) ? adjustment : null,
  };
}

/**
 * Whether the account would still agree with its bank (`bankCheck`) after these uncleared rows were cleared and, for an
 * adjustment, a cleared row added. Without a bank balance there is nothing to disagree with.
 *
 * An adjustment is held to more. It must be dated no later than the bank's balance, or that balance can't vouch for it.
 * And it is added before anything is locked, so alone it mustn't put off an account that agrees now.
 */
function agreesAfter(db: Db, accountId: string) {
  const a = q.get(
    db,
    `SELECT a.*, ${BANK_CHECK_COLUMNS},
       COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.account_id = a.id AND t.deleted = 0 AND t.pending = 0), 0) AS posted_balance
     FROM accounts a WHERE a.id = ?`,
    accountId,
  )!;
  const through = a.bank_balance_date as string | null;
  const after = (rows: { date: string; amount: number }[]) => {
    const sum = (list: { amount: number }[]) => list.reduce((n, t) => n + t.amount, 0);
    return bankCheck({
      ...a,
      matched_total: (a.matched_total as number) + sum(rows),
      matched_to_date: (a.matched_to_date as number) + sum(rows.filter((t) => through !== null && t.date <= through)),
    })!.agrees;
  };
  return (cleared: ReconcileRow[], added?: { date: string; amount: number }): boolean => {
    if (a.bank_balance == null) return true;
    if (!added) return after(cleared);
    if (through !== null && added.date > through) return false;
    return after([...cleared, added]) && (after([added]) || !after([]));
  };
}

const WOULD_PUT_OFF = "This would put the account off from the bank's balance.";

/** The words for a figure that moved between being shown and being acted on. */
export const RECONCILE_CHANGED = "The transactions or the bank's balance changed since you looked. Check again.";

type StatementCommand = Extract<Command, { type: "reconcileStatement" | "adjustToStatement" }>;

/** What both statement commands make sure of before writing: the total as the person was shown it, row by row. */
function checkStatement(ledger: Ledger, { accountId, date, balance, counted }: StatementCommand): StatementCheck {
  const db = ledger.db;
  // Refuses an unknown or investment account, a date that isn't real and a balance that isn't cents.
  const now = statementCheck(db, accountId, date, balance);
  if (now.status === "too_early") throw new CommandError("This account's history starts after that date.");
  if (!Array.isArray(counted) || counted.some((c) => typeof c?.id !== "string" || !Number.isInteger(c.version)) || new Set(counted.map((c) => c.id)).size !== counted.length)
    throw new CommandError("counted must list each uncleared transaction once, with its version");
  const uncleared = [...now.counted, ...now.notCounted];
  for (const c of counted) if (!uncleared.some((t) => t.id === c.id && t.version === c.version)) throw new ConflictError(q.get(db, "SELECT * FROM transactions WHERE id = ?", c.id));
  const ids = new Set(counted.map((c) => c.id));
  return statementCheck(db, accountId, date, balance, uncleared.filter((t) => !ids.has(t.id)).map((t) => t.id));
}

/** Locks the cleared rows through a statement's date, and the uncleared ones the person says are on it. */
export function reconcileStatement(ledger: Ledger, cmd: Extract<Command, { type: "reconcileStatement" }>): { reconciled: number } {
  const now = checkStatement(ledger, cmd);
  if (now.total !== cmd.balance) throw new CommandError(RECONCILE_CHANGED, "changed");
  if (!now.canReconcile) throw new CommandError(WOULD_PUT_OFF);
  const cleared = q.all(ledger.db, "SELECT id FROM transactions WHERE account_id = ? AND deleted = 0 AND pending = 0 AND cleared = 'cleared' AND date <= ?", cmd.accountId, cmd.date);
  for (const r of cleared) ledger.updateRow("transactions", r.id as string, { cleared: "reconciled" }, "transaction.reconciled");
  for (const c of cmd.counted) ledger.updateRow("transactions", c.id, { cleared: "reconciled" }, "transaction.reconciled", { expectedVersion: c.version });
  return { reconciled: cleared.length + cmd.counted.length };
}

/** Adds the row that makes the account add up to the statement: an ordinary typed row, not locked. */
export function adjustToStatement(ledger: Ledger, cmd: Extract<Command, { type: "adjustToStatement" }>, run: (c: Command) => unknown): unknown {
  const now = checkStatement(ledger, cmd);
  // Asked again, so a stale screen can't add the same adjustment twice.
  if (!cmd.amount || cmd.amount !== cmd.balance - now.total) throw new CommandError(RECONCILE_CHANGED, "changed");
  if (!now.adjustment) throw new CommandError(WOULD_PUT_OFF);
  return run({ type: "addTransaction", accountId: cmd.accountId, date: cmd.date, amount: cmd.amount, payee: "Balance adjustment", cleared: "cleared", categoryId: cmd.categoryId ?? null });
}

/** Two amounts with two digits swapped. */
function swappedDigits(a: number, b: number): boolean {
  const [x, y] = [String(Math.abs(a)), String(Math.abs(b))];
  if (x.length !== y.length) return false;
  const [i, j, ...more] = [...x].flatMap((d, k) => (d === y[k] ? [] : [k]));
  return i !== undefined && j !== undefined && !more.length && x[i] === y[j] && x[j] === y[i];
}
