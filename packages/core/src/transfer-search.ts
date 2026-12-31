import { q, type Db, type Row } from "./db.ts";
import { dayDiff, shift } from "./match.ts";
import { accountHints, descriptionKey, namesAccount } from "./payee.ts";

/** Rows that could be the other side of one transfer, for the user to pick from. Read only; it links nothing. */
export interface TransferCandidate {
  id: string;
  version: number;
  accountId: string;
  account: string;
  date: string;
  amount: number;
  description: string;
  /** How much bigger the candidate is than the row, in cents. Only 0 can be linked. */
  difference: number;
  reasons: string[];
}

export interface TransferSearch {
  /** How far apart the dates may be. */
  days: number;
  /** How far apart the amounts may be, in cents. */
  within: number;
  accountId?: string;
  /** Also rows with a bank change waiting. They can't be linked, but `planTransfers` has to count them as rivals. */
  withWaitingChange?: boolean;
}

const LIMIT = 30;

export function transferCandidates(db: Db, id: string, opts: TransferSearch): TransferCandidate[] {
  const t = q.get(db, "SELECT t.*, a.name AS acct_name, a.last4 AS acct_last4 FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE t.id = ? AND t.deleted = 0", id);
  if (!t || t.transfer_peer_id || t.is_starting_balance) return [];
  const rows = q.all(
    db,
    `SELECT c.*, a.name AS acct_name, a.last4 AS acct_last4, a.on_budget AS acct_on_budget, p.name AS payee
       FROM transactions c JOIN accounts a ON a.id = c.account_id LEFT JOIN payees p ON p.id = c.payee_id
      WHERE c.deleted = 0 AND c.is_starting_balance = 0 AND c.transfer_peer_id IS NULL AND c.account_id != ?
        ${opts.withWaitingChange ? "" : " AND COALESCE(c.needs_review, '') != 'reconciled_changed'"} AND c.date BETWEEN ? AND ? AND c.amount BETWEEN ? AND ?
        AND (c.amount < 0) != (? < 0)${opts.accountId ? " AND c.account_id = ?" : ""}`,
    ...[t.account_id, shift(t.date, -opts.days), shift(t.date, opts.days), -t.amount - opts.within, -t.amount + opts.within, t.amount, ...(opts.accountId ? [opts.accountId] : [])],
  );
  const scored = rows.map((c) => {
    const days = dayDiff(t.date, c.date);
    const difference = Math.abs(c.amount) - Math.abs(t.amount);
    const reasons: string[] = [days === 0 ? "same day" : `${Math.abs(days)} day${Math.abs(days) > 1 ? "s" : ""} ${days > 0 ? "later" : "earlier"}`];
    const mine = t.bank_description ?? "";
    const theirs = c.bank_description ?? "";
    if ((c.acct_last4 && accountHints(mine).includes(c.acct_last4)) || (t.acct_last4 && accountHints(theirs).includes(t.acct_last4))) reasons.push("account number in description");
    const named = namesAccount(mine, c.acct_name) ?? namesAccount(theirs, t.acct_name);
    if (named) reasons.push(`mentions ${named.charAt(0)}${named.slice(1).toLowerCase()}`);
    const learned = pairedBefore(db, t, c) || pairedBefore(db, c, t);
    if (learned) reasons.push("you paired these before");
    if (!c.acct_on_budget) reasons.push("tracking-only account");
    const candidate: TransferCandidate = {
      id: c.id,
      version: c.version,
      accountId: c.account_id,
      account: c.acct_name,
      date: c.date,
      amount: c.amount,
      description: c.bank_description ?? c.payee ?? "",
      difference,
      reasons,
    };
    return { candidate, learned, days: Math.abs(days) };
  });
  return scored
    .sort(
      (a, b) =>
        Math.abs(a.candidate.difference) - Math.abs(b.candidate.difference) || Number(b.learned) - Number(a.learned) || a.days - b.days || a.candidate.id.localeCompare(b.candidate.id),
    )
    .slice(0, LIMIT)
    .map((s) => s.candidate);
}

const pairedBefore = (db: Db, row: Row, other: Row) =>
  !!q.get(db, "SELECT 1 FROM transfer_patterns WHERE account_id = ? AND payee_key = ? AND other_account_id = ?", row.account_id, descriptionKey(row.bank_description ?? ""), other.account_id);
