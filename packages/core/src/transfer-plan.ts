// Making a whole selection transfers: what would link to what, and doing it (design/transfers.md).
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { dayDiff, MATCH } from "./match.ts";
import { transferCandidates } from "./transfer-search.ts";
import { tookApart, userCategorized } from "./transfers.ts";
import { CommandError, ConflictError, type Command, type TransferPair, type TransferPlan } from "./types.ts";

const LIMIT = 500;
/** `transferCandidates` returns no more than this: a full answer may have left the real one out. */
const FULL = 30;

const live = (db: Db, id: string) => q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", id);

/** The one row this could only be a transfer with, going by amount and date; "none" or "several" without one. */
function closest(db: Db, t: Row): Row | "none" | "several" {
  const found = transferCandidates(db, t.id, { days: MATCH.transferWindow, within: 0, withWaitingChange: true });
  if (!found.length) return "none";
  if (found.length >= FULL || new Set(found.map((c) => c.accountId)).size > 1) return "several";
  const apart = found.map((c) => Math.abs(dayDiff(t.date, c.date)));
  const best = Math.min(...apart);
  if (apart.filter((d) => d === best).length > 1) return "several";
  return live(db, found[apart.indexOf(best)]!.id)!;
}

/** Something about the row itself that the person has to see to before it becomes one side of a transfer. */
function needsLook(db: Db, t: Row): boolean {
  if (t.is_starting_balance || t.needs_review) return true;
  if (q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ?", t.id)) return true;
  // Linking takes a store order off the row.
  if (q.get(db, "SELECT 1 FROM retail_charges WHERE transaction_id = ? AND state = 'accepted'", t.id)) return true;
  return !!q.get(db, "SELECT 1 FROM match_suggestions WHERE status = 'open' AND kind != 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", t.id, t.id);
}

/** An open question asks whether this row is a transfer with some other row. */
const askedAbout = (db: Db, t: Row, otherId: string) =>
  q
    .all(db, "SELECT transaction_id, other_transaction_id FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", t.id, t.id)
    .some((s) => s.transaction_id !== otherId && s.other_transaction_id !== otherId);

/** The person has said these two, or this row nobody ticked, mustn't be linked without them. */
function theirs(db: Db, a: Row, b: Row, picked: boolean): boolean {
  if (tookApart(db, a, b) || tookApart(db, b, a)) return true;
  if (
    q.get(db, "SELECT 1 FROM match_suggestions WHERE kind = 'transfer' AND status = 'rejected' AND ((transaction_id = ? AND other_transaction_id = ?) OR (transaction_id = ? AND other_transaction_id = ?))", a.id, b.id, b.id, a.id)
  )
    return true;
  // A row that wasn't ticked keeps the category they chose, and their "not a transfer".
  return !picked && (userCategorized(b) || b.transfer_state === "declined");
}

/**
 * What making these rows transfers would do. A pair is planned only when each row is the other's one closest match, so
 * two rows that compete for one other side, or a tie, are left for the person. Read only.
 */
export function planTransfers(db: Db, ids: string[]): TransferPlan {
  if (!Array.isArray(ids) || !ids.length || ids.length > LIMIT || new Set(ids).size !== ids.length || ids.some((id) => typeof id !== "string"))
    throw new CommandError(`Pick between 1 and ${LIMIT} transactions.`);
  const selected = ids.map((id) => {
    const t = live(db, id);
    if (!t) throw new CommandError("Transaction not found", "not_found");
    return t;
  });
  const picked = new Set(ids);
  const plan: TransferPlan = { pairs: [], linked: 0, left: [] };
  const taken = new Set<string>();
  for (const t of selected) {
    if (t.transfer_peer_id) {
      plan.linked++;
      continue;
    }
    if (taken.has(t.id)) continue;
    const leave = (reason: "none" | "several" | "look") => plan.left.push({ id: t.id, reason });
    if (needsLook(db, t)) {
      leave("look");
      continue;
    }
    const other = closest(db, t);
    if (typeof other === "string") {
      leave(other);
      continue;
    }
    const back = closest(db, other);
    if (typeof back === "string" || back.id !== t.id) {
      leave("several");
      continue;
    }
    if (needsLook(db, other) || askedAbout(db, t, other.id) || askedAbout(db, other, t.id) || theirs(db, t, other, picked.has(other.id))) {
      leave("look");
      continue;
    }
    taken.add(t.id).add(other.id);
    plan.pairs.push({ id: t.id, version: t.version, otherId: other.id, otherVersion: other.version, ...(picked.has(other.id) && { bothPicked: true }) });
  }
  return plan;
}

/**
 * Link the pairs a plan showed, all or none. One command, because links made one at a time would teach transfer patterns
 * between them, and those would link a later pair before its turn.
 */
export function linkTransfers(ledger: Ledger, cmd: Extract<Command, { type: "linkTransfers" }>, run: (c: Command) => unknown) {
  const db = ledger.db;
  const pairs: TransferPair[] = cmd.pairs;
  if (!Array.isArray(pairs) || !pairs.length || pairs.length > LIMIT) throw new CommandError(`Pick between 1 and ${LIMIT} transfers.`);
  const all = pairs.flatMap((p) => [p.id, p.otherId]);
  if (new Set(all).size !== all.length) throw new CommandError("A transaction is in two of these transfers.");
  for (const p of pairs) {
    for (const [id, version] of [[p.id, p.version], [p.otherId, p.otherVersion]] as const) {
      const t = live(db, id);
      if (!t) throw new CommandError("Transaction not found", "not_found");
      if (t.version !== version) throw new ConflictError(ledger.getTransaction(id));
    }
  }
  // The same rules again: a row that arrived since may compete with one of these.
  const now = planTransfers(db, pairs.flatMap((p) => (p.bothPicked ? [p.id, p.otherId] : [p.id])));
  const still = new Set(now.pairs.map((p) => [p.id, p.otherId].sort().join(" ")));
  for (const p of pairs) if (!still.has([p.id, p.otherId].sort().join(" "))) throw new ConflictError(ledger.getTransaction(p.id));
  for (const p of pairs) run({ type: "linkTransfer", id: p.id, otherId: p.otherId });
  return { linked: pairs.length };
}
