// Moving transactions typed into, or imported from a file into, the wrong account (docs/specs/2026-12-23-move-transactions).
// After a move the ledger is as if the rows had been put in the right account in the first place. When in doubt a row is
// refused. Everything goes through the row writers, so one Undo takes a move back (undo.ts has the checks for that).
import { keepingMoved } from "./budget-commands.ts";
import type { BudgetFacts } from "./budget.ts";
import { q, type Db, type Row } from "./db.ts";
import { bankRecordCount, fileSource, hasHistoryRecord, HISTORY_PREFIX, notUndone } from "./history-records.ts";
import { fingerprintFor } from "./importer.ts";
import type { Ledger } from "./ledger.ts";
import { dayDiff, MATCH, round, shift } from "./match.ts";
import { descriptionKey, readsLikeTransfer, similarity } from "./payee.ts";
import { countedInStartingBalance, recomputeStartingBalance } from "./starting-balance.ts";
import { pairTransfers, resting, TRANSFER_SIDE_ADDED } from "./transfers.ts";
import { standingEvents } from "./undo.ts";
import { CommandError, ConflictError, type Command, type ImportSummary, type MovePreview, type MoveRefusal } from "./types.ts";

export const MOVE_MAX = 500;

/** The words on screen for each reason a row stays where it is. */
export const MOVE_REFUSALS: Record<MoveRefusal, string> = {
  synced: "Synced from the bank",
  history: "From an imported history",
  reconciled: "Reconciled",
  pending: "Pending",
  starting_balance: "Starting balance",
  linked: "Linked transfer",
  counted: "Part of the starting balance",
  merged: "Merged with another",
  question: "Possible duplicate: answer that first",
  already_there: "Already in the other account",
  undone_there: "Its import there was undone",
};

type Cmd = Extract<Command, { type: "moveTransactions" }>;

/** A row that moves, and the question to ask about it, if it looks like a row of the new account. */
interface Planned {
  row: Row;
  question?: { drop: string; keep: string; score: number; reasons: string[] };
}

/** The `moveTransactions` command. It moves every row asked for, or nothing. */
export function moveTransactions(ledger: Ledger, cmd: Cmd) {
  const rows = read(ledger, cmd.rows.map((r) => r?.id));
  rows.forEach((t, i) => {
    if (t.version !== cmd.rows[i]!.version) throw new ConflictError(ledger.getTransaction(t.id));
  });
  if (typeof cmd.accountId !== "string" || !cmd.accountId) throw new CommandError("Unknown account");
  checkAccounts(ledger, rows, cmd.accountId);
  const { planned, refused } = plan(ledger, rows, cmd.accountId);
  const first = refused[0];
  if (first) throw new CommandError(MOVE_REFUSALS[first.reason], "cant_move");
  keepingMoved(
    ledger,
    {
      accountId: cmd.accountId,
      rows: planned.map((p) => p.row.id as string),
      carried: (f) => new Set(carriedRows(ledger.db).filter((id) => !f.counted.has(id))),
      // The row already on the new card pays for it: carrying both would charge twice for good.
      leaveOut: (f: BudgetFacts) => new Set(planned.filter((p) => p.question?.drop === p.row.id && f.counted.has(p.question!.keep)).map((p) => p.row.id as string)),
    },
    () => apply(ledger, planned, cmd.accountId),
  );
  return { moved: planned.length, possibleDuplicates: planned.filter((p) => p.question).length };
}

/**
 * What a move would do, without doing it: the caller rolls the database transaction back, so this and the move can't
 * disagree. With no account chosen yet, only the reasons that don't depend on one.
 */
export function previewMove(ledger: Ledger, ids: string[], accountId: string | null): MovePreview {
  const rows = read(ledger, ids);
  checkAccounts(ledger, rows, accountId);
  const { planned, refused } = plan(ledger, rows, accountId);
  const balance = (id: string) => q.get(ledger.db, "SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE account_id = ? AND deleted = 0", id)!.s as number;
  const names = accountId ? [...new Set([...planned.map((p) => p.row.account_id as string), accountId])] : [];
  const before = names.map((id) => ({ id, name: ledger.getAccount(id)!.name as string, before: balance(id) }));
  const rowsOut = planned.map((p) => ({ id: p.row.id as string, version: p.row.version as number }));
  if (accountId && planned.length) apply(ledger, planned, accountId);
  return {
    rows: rowsOut,
    refused,
    possibleDuplicates: planned.filter((p) => p.question).length,
    accounts: before.map((a) => ({ ...a, after: balance(a.id) })),
  };
}

/** The rows an earlier move brought where they are and charged to their envelope with an `adjust`. */
function carriedRows(db: Db): string[] {
  const moved = q.all(
    db,
    `SELECT DISTINCT t.id, t.account_id FROM events e JOIN transactions t ON t.id = e.entity_id AND t.deleted = 0
     WHERE e.type = 'transaction.moved' AND EXISTS (SELECT 1 FROM events x WHERE x.action_id = e.action_id AND x.type = 'budget.money_moved')`,
  );
  return moved
    .filter((t) => {
      const last = standingEvents(db, t.id as string, ["transaction.moved"]).at(-1);
      return !!last && JSON.parse(last.data as string).to === t.account_id;
    })
    .map((t) => t.id as string);
}

function read(ledger: Ledger, ids: unknown[]): Row[] {
  if (!Array.isArray(ids) || !ids.length) throw new CommandError("Choose a transaction to move");
  if (ids.length > MOVE_MAX) throw new CommandError(`Move at most ${MOVE_MAX} transactions at a time`);
  if (new Set(ids).size !== ids.length) throw new CommandError("A transaction is listed twice");
  return ids.map((id) => {
    const t = typeof id === "string" ? q.get(ledger.db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", id) : undefined;
    if (!t) throw new CommandError("Transaction not found", "not_found");
    return t;
  });
}

/** What refuses the whole move: the accounts themselves. */
function checkAccounts(ledger: Ledger, rows: Row[], accountId: string | null) {
  const from = [...new Set(rows.map((t) => t.account_id as string))].map((id) => ledger.getAccount(id)!);
  if (from.some((a) => a.closed)) throw new CommandError("Reopen the closed account first");
  if (!accountId) return;
  const to = ledger.getAccount(accountId);
  if (!to) throw new CommandError("Unknown account");
  if (to.closed) throw new CommandError("That account is closed");
  if (from.some((a) => a.id === to.id)) throw new CommandError("Already in that account");
  if (from.some((a) => !!a.on_budget !== !!to.on_budget)) throw new CommandError("You can't move between an on-budget and a tracking-only account");
}

/** Typed by hand, and nothing else: no file, bank or other app has reported it. */
const isTyped = (db: Db, t: Row) => !!t.manual && bankRecordCount(db, t.id) === 0 && !hasHistoryRecord(db, t.id);

/** The user did something to it that merging it away would lose. */
function workedOn(db: Db, t: Row): boolean {
  return (
    !!t.user_touched ||
    !!t.approved ||
    !!t.memo ||
    !!t.transfer_peer_id ||
    !!q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id) ||
    !!q.get(db, "SELECT 1 FROM retail_charges WHERE transaction_id = ? AND state = 'accepted' LIMIT 1", t.id)
  );
}

/** Why this row stays, whatever the new account is. `merged` holds the rows another was merged into. */
function ownRefusal(db: Db, t: Row, merged: Set<string>): MoveRefusal | null {
  const records = q.all(db, "SELECT id, source FROM imported_records WHERE transaction_id = ?", t.id);
  if (records.some((r) => !String(r.source).startsWith("file:") && !String(r.source).startsWith(HISTORY_PREFIX))) return "synced";
  if (records.some((r) => String(r.source).startsWith(HISTORY_PREFIX))) return "history";
  if (t.cleared === "reconciled" && !t.is_starting_balance) return "reconciled";
  if (t.pending) return "pending";
  if (t.is_starting_balance) return "starting_balance";
  if (t.transfer_peer_id || q.get(db, "SELECT 1 FROM events WHERE entity_id = ? AND type = ? LIMIT 1", t.id, TRANSFER_SIDE_ADDED)) return "linked";
  if (countedInStartingBalance(db, t)) return "counted";
  const wasElsewhere = records.some(
    (r) =>
      !!q.get(
        db,
        `SELECT 1 FROM events WHERE entity_id = ? AND type IN ('record.relinked', 'record.reimported')
           AND json_extract(data, '$.undo.before.transaction_id') != ? LIMIT 1`,
        r.id,
        t.id,
      ),
  );
  if (merged.has(t.id) || wasElsewhere) return "merged";
  if (q.get(db, "SELECT 1 FROM match_suggestions WHERE status = 'open' AND kind = 'duplicate' AND (transaction_id = ? OR other_transaction_id = ?) LIMIT 1", t.id, t.id)) return "question";
  return null;
}

/** Why the new account can't take this row's file records: ids are unique within a file format and account. */
function idRefusal(db: Db, t: Row, accountId: string, claimed: Set<string>): MoveRefusal | null {
  const mine: string[] = [];
  for (const r of q.all(db, "SELECT source, external_id FROM imported_records WHERE transaction_id = ? AND external_id IS NOT NULL", t.id)) {
    const source = fileSource(String(r.source).split(":")[1]!, accountId);
    const there = q.get(db, `SELECT ${notUndone("imported_records")} AS live FROM imported_records WHERE source = ? AND external_id = ?`, source, r.external_id);
    if (there) return there.live ? "already_there" : "undone_there";
    const key = JSON.stringify([source, r.external_id]);
    // Another row of this same move brings the same id.
    if (claimed.has(key)) return "already_there";
    mine.push(key);
  }
  for (const key of mine) claimed.add(key);
  return null;
}

function plan(ledger: Ledger, rows: Row[], accountId: string | null) {
  const db = ledger.db;
  const refused: { id: string; reason: MoveRefusal }[] = [];
  const merged = new Set(q.all(db, "SELECT json_extract(data, '$.into') AS i FROM events WHERE type = 'transaction.merged'").map((r) => r.i as string));
  const claimed = new Set<string>();
  const movable: Row[] = [];
  for (const t of rows) {
    const reason = ownRefusal(db, t, merged) ?? (accountId ? idRefusal(db, t, accountId, claimed) : null);
    if (reason) refused.push({ id: t.id, reason });
    else movable.push(t);
  }
  if (!accountId) return { planned: movable.map((row): Planned => ({ row })), refused };

  const looksLike = duplicates(ledger, movable, accountId);
  const planned: Planned[] = [];
  for (const row of movable) {
    const found = looksLike.get(row.id);
    if (found === "refused") refused.push({ id: row.id, reason: "already_there" });
    else planned.push({ row, question: found });
  }
  return { planned, refused };
}

/**
 * Each moved row against the live rows of the new account, one to one, best score first, scored as an import does. A
 * question is asked only when Merge (acceptSuggestion) can lose nothing the user did to the row it drops; otherwise the
 * moved row is refused.
 */
function duplicates(ledger: Ledger, moving: Row[], accountId: string) {
  const db = ledger.db;
  const keys = (t: Row) => {
    const payee = t.payee_id ? (q.get(db, "SELECT name FROM payees WHERE id = ?", t.payee_id)?.name as string | undefined) : undefined;
    return [t.bank_description, payee].filter(Boolean).map((s) => descriptionKey(String(s)));
  };
  const pairs: { row: Row; there: Row; score: number; keep: "moved" | "there" | null; reasons: string[] }[] = [];
  for (const row of moving) {
    const typed = isTyped(db, row);
    const span = Math.max(MATCH.windowManual, MATCH.windowCrossSource);
    const there = q.all(
      db,
      "SELECT * FROM transactions WHERE account_id = ? AND deleted = 0 AND is_starting_balance = 0 AND amount = ? AND date BETWEEN ? AND ?",
      accountId,
      row.amount,
      shift(row.date, -span),
      shift(row.date, span),
    );
    for (const e of there) {
      const theirs = isTyped(db, e);
      if (typed && theirs) continue;
      const days = Math.abs(dayDiff(e.date, row.date));
      if (days > (typed || theirs ? MATCH.windowManual : MATCH.windowCrossSource)) continue;
      const mine = keys(row);
      const sim = Math.max(0, ...keys(e).flatMap((a) => mine.map((b) => similarity(a, b))));
      const score = Math.min(1, 0.8 + 0.2 * sim - 0.03 * days);
      if (score < MATCH.suggestScore) continue;
      const open = e.cleared !== "reconciled";
      // The row from a bank or file is dropped, and nobody has done anything to it.
      const dropThere = bankRecordCount(db, e.id) > 0 && open && !workedOn(db, e) && (!e.pending || typed);
      // The moved file row is dropped into the one typed there.
      const dropMoved = !dropThere && !typed && theirs && open && !workedOn(db, row);
      const reasons = ["same amount", ...(sim >= 0.5 ? ["similar description"] : []), ...(days ? [`${days} day${days > 1 ? "s" : ""} apart`] : []), "moved from another account"];
      pairs.push({ row, there: e, score, keep: dropThere ? "moved" : dropMoved ? "there" : null, reasons });
    }
  }
  const out = new Map<string, "refused" | NonNullable<Planned["question"]>>();
  const used = new Set<string>();
  // On a tie, a pair that can be asked about goes first.
  for (const p of pairs.sort((a, b) => b.score - a.score || Number(!a.keep) - Number(!b.keep))) {
    if (out.has(p.row.id) || used.has(p.there.id)) continue;
    if (!p.keep) {
      // It stays where it is, so the row there is still free for another.
      out.set(p.row.id, "refused");
      continue;
    }
    used.add(p.there.id);
    const [keep, drop] = p.keep === "moved" ? [p.row.id, p.there.id] : [p.there.id, p.row.id];
    out.set(p.row.id, { keep, drop, score: round(p.score), reasons: p.reasons });
  }
  return out;
}

function apply(ledger: Ledger, planned: Planned[], accountId: string) {
  const db = ledger.db;
  const type = (ledger.getAccount(accountId)!.type as string) ?? null;
  const accounts = new Set<string>([accountId]);

  for (const { row } of planned) {
    accounts.add(row.account_id);
    const patch: Row = {
      account_id: accountId,
      user_touched: 1,
      transfer_like: readsLikeTransfer(row.bank_description ?? "", row.amount, type) ? 1 : 0,
    };
    // Cleared was about the old account's bank. A file's row stays cleared.
    if (isTyped(db, row)) patch.cleared = "uncleared";
    ledger.updateRow("transactions", row.id, patch, "transaction.moved", { extra: { from: row.account_id, to: accountId } });
    for (const r of q.all(db, "SELECT * FROM imported_records WHERE transaction_id = ? ORDER BY first_seen_at, rowid", row.id)) moveRecord(ledger, r, accountId);
  }

  // Transfer questions on a moved row were about its old account.
  for (const { row } of planned) {
    const asked = q.all(db, "SELECT * FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", row.id, row.id);
    for (const s of asked) {
      ledger.updateRow("match_suggestions", s.id, { status: "superseded" }, "suggestion.superseded");
      const other = q.get(db, "SELECT * FROM transactions WHERE id = ?", s.transaction_id === row.id ? s.other_transaction_id : s.transaction_id);
      if (other && other.transfer_state === "suggested") ledger.updateRow("transactions", other.id, resting(db, other), "transfer.state_reset");
    }
    const now = q.get(db, "SELECT * FROM transactions WHERE id = ?", row.id)!;
    // A row waiting on gmoney's own reading is read again for its new account.
    if (now.transfer_state !== "suggested" && now.transfer_state !== "awaiting") continue;
    const rest = resting(db, now);
    if (rest.transfer_state !== now.transfer_state) ledger.updateRow("transactions", now.id, rest, "transfer.state_reset");
  }

  for (const { question } of planned) {
    if (!question) continue;
    ledger.insertRow(
      "match_suggestions",
      {
        id: ledger.id(),
        kind: "duplicate",
        transaction_id: question.drop,
        other_transaction_id: question.keep,
        score: question.score,
        reasons: JSON.stringify(question.reasons),
        status: "open",
        batch_id: null,
        created_at: ledger.now(),
      },
      "suggestion.created",
    );
  }

  // Linking clears a category, and a move never clears one the user chose.
  const pair = planned
    .filter((p) => !p.question)
    .map((p) => q.get(db, "SELECT * FROM transactions WHERE id = ?", p.row.id)!)
    .filter((t) => !t.approved && t.category_source !== "user" && !q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id))
    .map((t) => t.id as string);
  if (pair.length) pairTransfers(ledger, null, pair, { transferSuggestions: 0, transfersAutoLinked: 0, awaitingTransfers: 0 } as ImportSummary);

  for (const id of accounts) recomputeStartingBalance(ledger, id);
}

/** File a record under the new account. What the bank sent (id, date, amount, description, raw) is never touched. */
function moveRecord(ledger: Ledger, rec: Row, accountId: string) {
  const facts = { date: rec.date as string, amount: rec.amount as number, description: (rec.description as string | null) ?? "", pending: !!rec.pending };
  // Which of several identical rows it is, read back from its fingerprint.
  let occurrence = 1;
  for (let n = 1; n <= 200; n++) {
    if (fingerprintFor(rec.account_id, facts, n) !== rec.fingerprint) continue;
    occurrence = n;
    break;
  }
  let fingerprint = fingerprintFor(accountId, facts, occurrence);
  // Without an id the fingerprint is all that tells identical rows apart, so it takes the next free number.
  while (!rec.external_id && q.get(ledger.db, "SELECT 1 FROM imported_records WHERE account_id = ? AND fingerprint = ? LIMIT 1", accountId, fingerprint)) {
    fingerprint = fingerprintFor(accountId, facts, ++occurrence);
  }
  const source = fileSource(String(rec.source).split(":")[1]!, accountId);
  ledger.updateRow("imported_records", rec.id, { account_id: accountId, source, fingerprint }, "record.moved");
}

/**
 * The account a row of this file format was moved to out of `accountId`, since `since`: the newest standing move, or
 * null. A remembered file asks which account it's for after one (fileimport).
 */
export function movedOutTo(db: Db, accountId: string, format: string, since: string): string | null {
  const events = q.all(
    db,
    `SELECT seq, entity_id, json_extract(data, '$.after.account_id') AS account FROM events
      WHERE type = 'record.moved' AND ts >= ? AND json_extract(data, '$.undo.before.source') = ? ORDER BY seq DESC`,
    since,
    fileSource(format, accountId),
  );
  const stands = events.find((e) => standingEvents(db, e.entity_id, ["record.moved"]).some((s) => s.seq === e.seq));
  return (stands?.account as string | undefined) ?? null;
}

/** A record that a standing move put where it is: it was read with another account's columns and signs. */
export function recordWasMoved(db: Db, recordId: string): boolean {
  return standingEvents(db, recordId, ["record.moved"]).length > 0;
}
