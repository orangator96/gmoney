import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { releaseTransaction } from "./retail-settle.ts";
import { dayDiff, MATCH, round, shift } from "./match.ts";
import { isWaiting, WAITING_SQL } from "./transfer-wait.ts";
import { accountHints, descriptionKey, isPaymentApp, namesAccount } from "./payee.ts";
import type { ImportSummary } from "./types.ts";
import { eventStands, standingEvents } from "./undo.ts";

/** The event that adds a row as the other side of a transfer the user marked (commands.ts, markTransfer). */
export const TRANSFER_SIDE_ADDED = "transaction.transfer_side_added";

/**
 * What a row goes back to when a question or a link about it falls away, as a patch: what the user last said about its
 * wait, if they haven't since unlinked it, chosen a category or split, or called it no transfer; else gmoney's own
 * reading. A row the user marked "before history" comes back with no category, as when they marked it: a guess may have
 * reached it while it was suggested.
 */
export function resting(db: Db, t: Row): Record<string, unknown> {
  const last = standingEvents(db, t.id, ["transfer.expected", "transfer.before_history", "transfer.declined", "transfer.unlinked", "transaction.categorized", "transaction.split"])
    .filter((e) => {
      const data = JSON.parse(String(e.data ?? "{}"));
      if (e.type === "transfer.unlinked") return data.by_user;
      return e.type.startsWith("transaction.") ? data.answered : true;
    })
    .at(-1)?.type;
  // A category or split the user gave while a pair was suggested answers it too. So does a guess they approved on a
  // "before history" row: marking took its category off and none can be guessed since, so it arrived with the pair. A row
  // waiting for another account may have had an approved category all along.
  const theirs = t.category_source === "user" || (last === "transfer.before_history" && !!t.approved && !!t.category_id);
  if ((last === "transfer.expected" || last === "transfer.before_history") && theirs) return { transfer_state: "declined" };
  if (last === "transfer.expected") return { transfer_state: "expected" };
  if (last === "transfer.before_history") {
    return { transfer_state: "before_history", category_id: null, category_source: null, category_confidence: null };
  }
  return { transfer_state: t.transfer_like ? "awaiting" : "none" };
}

/**
 * Link two transactions as the two sides of one transfer. Transfers carry no category. `restored` marks a link that only
 * puts back an earlier one, so nothing takes it for a person confirming a transfer.
 */
export function linkTransfer(ledger: Ledger, aId: string, bId: string, { restored = false } = {}) {
  // Neither side is a store purchase.
  releaseTransaction(ledger, aId, { keepDismissed: true });
  releaseTransaction(ledger, bId, { keepDismissed: true });
  for (const [x, y] of [[aId, bId], [bId, aId]]) {
    ledger.updateRow("transactions", x, { transfer_peer_id: y, transfer_state: "linked", category_id: null, category_source: null, category_confidence: null }, "transaction.transfer_set");
  }
  ledger.appendEvent("transfer.linked", "transactions", aId, { a: aId, b: bId, ...(restored && { restored }) });
}

/** What a person can say about a row's transfer: it waits, it is none, or its category (standing events only). */
const ANSWERS = ["transfer.expected", "transfer.before_history", "transfer.declined", "transfer.unlinked", "transaction.categorized", "transaction.split"];
const isAnswer = (e: Row) => {
  const data = JSON.parse(String(e.data ?? "{}"));
  if (e.type === "transfer.unlinked") return !!data.by_user;
  if (e.type === "transfer.declined") return !data.by_payee;
  return e.type.startsWith("transaction.") ? !!data.answered : true;
};
const answeredSince = (db: Db, id: string, seq: number) => standingEvents(db, id, ANSWERS).some((e) => e.seq > seq && isAnswer(e));

/** The state `amountChanged` left a row in, and the event that did. */
export interface Left { state: string; seq: number }

/** Marks the events of a link or question taken apart because an amount changed (import-undo.ts puts those back). */
export const AMOUNT_CHANGED = "amount_changed";

const opposite = (a: Row | undefined, b: Row | undefined) => !!a && !!b && a.amount === -b.amount;

/**
 * A live row's amount changed. A link whose two sides are no longer equal and opposite is taken apart, or money would
 * drop out of the reports, and an open question about such a pair closes. Call it wherever an amount changes.
 */
export function amountChanged(ledger: Ledger, id: string) {
  const db = ledger.db;
  const tx = (x: unknown) => q.get(db, "SELECT * FROM transactions WHERE id = ?", x);
  const t = tx(id);
  if (!t || t.deleted) return;
  const extra = { reason: AMOUNT_CHANGED };
  if (t.transfer_peer_id && !opposite(t, tx(t.transfer_peer_id))) {
    for (const side of [t, tx(t.transfer_peer_id)]) {
      if (side) ledger.updateRow("transactions", side.id, { transfer_peer_id: null, ...resting(db, side) }, "transfer.unlinked", { extra });
    }
  }
  for (const s of q.all(db, "SELECT * FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", id, id)) {
    const [a, b] = [tx(s.transaction_id), tx(s.other_transaction_id)];
    if (opposite(a, b)) continue;
    ledger.updateRow("match_suggestions", s.id, { status: "superseded" }, "suggestion.superseded", { extra });
    for (const side of [a, b]) {
      if (side?.transfer_state === "suggested") ledger.updateRow("transactions", side.id, resting(db, side), "transfer.state_reset", { extra });
    }
  }
}

/**
 * Put back a pair `amountChanged` took apart, once the amounts are undone (import-undo.ts): linked again, or, for a
 * question (`suggestionId`), asked again. Only when nothing has been done with either row since: `left` says what state
 * `amountChanged` left each row in, and after which event.
 */
export function restorePair(ledger: Ledger, aId: string, bId: string, left: Map<string, Left>, suggestionId?: string) {
  const db = ledger.db;
  const read = (id: string) => q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", id);
  const [a, b] = [read(aId), read(bId)];
  if (!a || !b || a.account_id === b.account_id || !opposite(a, b) || !mayAutoLink(db, a, b)) return;
  for (const t of [a, b]) {
    if (t.transfer_peer_id) return;
    const was = left.get(t.id);
    // A row that was waiting on the person's word rests in that state, unless they have set it or answered again since.
    const untouched = !!was && t.transfer_state === was.state && !answeredSince(db, t.id, was.seq);
    if (!["none", "awaiting", "suggested"].includes(t.transfer_state as string) && !untouched) return;
    if (q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ?", t.id)) return;
  }
  const questions = q.all(db, "SELECT * FROM match_suggestions WHERE kind = 'transfer' AND (transaction_id IN (?, ?) OR other_transaction_id IN (?, ?))", aId, bId, aId, bId);
  const theirs = (s: Row) => [s.transaction_id, s.other_transaction_id].every((id) => id === aId || id === bId);
  if (questions.some((s) => (theirs(s) ? s.status === "rejected" : s.status === "open"))) return;
  const open = questions.find((s) => s.status === "open");
  if (!suggestionId) {
    if (open) ledger.updateRow("match_suggestions", open.id, { status: "superseded" }, "suggestion.superseded");
    linkTransfer(ledger, aId, bId, { restored: true });
  } else if (!open) {
    ledger.updateRow("match_suggestions", suggestionId, { status: "open" }, "suggestion.created");
    for (const t of [a, b]) if (t.transfer_state !== "suggested") ledger.updateRow("transactions", t.id, { transfer_state: "suggested" }, "transfer.suggested");
  }
}

/** Pair new transactions (and earlier ones still waiting) with their other side in another account. */
export function pairTransfers(ledger: Ledger, batchId: string | null, touched: Iterable<string>, summary: ImportSummary) {
  const db = ledger.db;
  const waiting = q.all(db, `SELECT id FROM transactions WHERE deleted = 0 AND transfer_state IN ${WAITING_SQL}`).map((r) => r.id as string);
  const ids = [...new Set([...touched, ...waiting])];
  for (const id of ids) {
    const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", id);
    if (!t || t.deleted || t.transfer_peer_id || (t.transfer_state !== "none" && !isWaiting(t.transfer_state))) continue;
    if (q.get(db, "SELECT 1 FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", id, id)) continue;
    const cands = q.all(
      db,
      `SELECT t.*, a.last4 AS acct_last4, a.name AS acct_name FROM transactions t JOIN accounts a ON a.id = t.account_id
       WHERE t.deleted = 0 AND t.is_starting_balance = 0 AND t.account_id != ? AND t.amount = ? AND t.transfer_peer_id IS NULL
         AND (t.transfer_state = 'none' OR t.transfer_state IN ${WAITING_SQL}) AND t.date BETWEEN ? AND ?`,
      t.account_id,
      -t.amount,
      shift(t.date, -MATCH.transferWindow),
      shift(t.date, MATCH.transferWindow),
    );
    const mine = q.get(db, "SELECT last4, name FROM accounts WHERE id = ?", t.account_id) as Row;
    const scored = cands
      .filter((c) => !q.get(db, "SELECT 1 FROM match_suggestions WHERE kind = 'transfer' AND status = 'rejected' AND ((transaction_id = ? AND other_transaction_id = ?) OR (transaction_id = ? AND other_transaction_id = ?))", t.id, c.id, c.id, t.id))
      .filter((c) => !q.get(db, "SELECT 1 FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", c.id, c.id))
      .map((c) => {
        const reasons: string[] = ["equal and opposite amounts"];
        const days = Math.abs(dayDiff(t.date, c.date));
        let score = 0.45 + 0.15 * (1 - days / MATCH.transferWindow);
        // A payment app's row counts toward a pair like transfer wording does, without ever making the row wait alone.
        const appT = isPaymentApp(t.bank_description ?? "");
        const appC = isPaymentApp(c.bank_description ?? "");
        if (t.transfer_like || appT) score += 0.15;
        if (c.transfer_like || appC) score += 0.15;
        if (t.transfer_like || c.transfer_like) reasons.push("reads like a transfer");
        else if (appT || appC) reasons.push("sent through a payment app");
        const hintT = accountHints(t.bank_description ?? "");
        const hintC = accountHints(c.bank_description ?? "");
        if ((c.acct_last4 && hintT.includes(c.acct_last4)) || (mine?.last4 && hintC.includes(mine.last4))) {
          score += 0.25;
          reasons.push("account number in description");
        }
        // "Harbor Card Payment" in checking, paying the "Harbor Rewards Card". Only when one side already reads like a
        // transfer or went through a payment app: a card named after a store ("Amazon Visa") would otherwise pair a refund with a purchase.
        const worded = t.transfer_like || c.transfer_like || appT || appC;
        const named =
          worded ? (namesAccount(t.bank_description ?? "", c.acct_name) ?? namesAccount(c.bank_description ?? "", mine?.name)) : null;
        if (named) {
          score += 0.15;
          reasons.push(`names the other account (${named.charAt(0)}${named.slice(1).toLowerCase()})`);
        }
        const learned =
          q.get(db, "SELECT 1 FROM transfer_patterns WHERE account_id = ? AND payee_key = ? AND other_account_id = ?", t.account_id, descriptionKey(t.bank_description ?? ""), c.account_id) ||
          q.get(db, "SELECT 1 FROM transfer_patterns WHERE account_id = ? AND payee_key = ? AND other_account_id = ?", c.account_id, descriptionKey(c.bank_description ?? ""), t.account_id);
        if (learned) reasons.push("you paired these before");
        if (days > 0) reasons.push(`${days} day${days > 1 ? "s" : ""} apart`);
        return { c, score: Math.min(1, score), learned: !!learned, reasons, days };
      })
      .sort((a, b) => Number(b.learned) - Number(a.learned) || b.score - a.score || a.days - b.days);

    // A learned pair links without asking: the best one that may. Else the best is asked about, if it scores enough.
    const auto = scored.find((x) => x.learned && mayAutoLink(db, t, x.c));
    if (auto) {
      linkTransfer(ledger, t.id, auto.c.id);
      summary.transfersAutoLinked++;
      continue;
    }
    const best = scored[0];
    if (best && best.score >= MATCH.transferSuggest) {
      ledger.insertRow(
        "match_suggestions",
        {
          id: ledger.id(),
          kind: "transfer",
          transaction_id: t.id,
          other_transaction_id: best.c.id,
          score: round(best.score),
          reasons: JSON.stringify(best.reasons),
          status: "open",
          batch_id: batchId,
          created_at: ledger.now(),
        },
        "suggestion.created",
      );
      for (const x of [t, best.c]) if (x.transfer_state !== "suggested") ledger.updateRow("transactions", x.id, { transfer_state: "suggested" }, "transfer.suggested");
      summary.transferSuggestions++;
      continue;
    }
    if (t.transfer_like && t.transfer_state === "none") {
      if (declinedPayee(db, t)) {
        // Doesn't wait, but stays 'none': it still pairs if its other side does turn up.
        if (!eventStands(ledger.db, t.id, "transfer.declined")) {
          ledger.appendEvent("transfer.declined", "transactions", t.id, { by_payee: true });
        }
        continue;
      }
      ledger.updateRow("transactions", t.id, { transfer_state: "awaiting" }, "transfer.awaiting");
      summary.awaitingTransfers++;
    }
  }
}

/** The user picked this row's category or split, or approved it with one. Linking it would take that away. */
const userCategorized = (t: Row) => t.category_source === "user" || (!!t.approved && !!t.category_id);

/** The user unlinked these two, or undid linking them, and that still stands. */
function tookApart(db: Db, a: Row, b: Row): boolean {
  return standingEvents(db, a.id, ["transfer.unlinked", "undo.applied"]).some((e) => {
    const data = JSON.parse(String(e.data));
    const theirs = e.type === "transfer.unlinked" ? !!data.by_user : data.of === "transaction.transfer_set" && !data.redo;
    return theirs && data.undo?.before?.transfer_peer_id === b.id;
  });
}

/** Whether a learned pattern may link these two without asking: it never overrides what the user did. */
export const mayAutoLink = (db: Db, a: Row, b: Row) => !userCategorized(a) && !userCategorized(b) && !tookApart(db, a, b) && !tookApart(db, b, a);

/** The user said an earlier row of this payee, in this account, wasn't a transfer. */
function declinedPayee(db: Db, t: Row): boolean {
  if (!t.payee_id) return false;
  return !!q.get(db, "SELECT 1 FROM transactions WHERE deleted = 0 AND payee_id = ? AND account_id = ? AND transfer_state = 'declined' AND id != ? LIMIT 1", t.payee_id, t.account_id, t.id);
}

/**
 * A transaction is gone (undone or merged away): its transfer's other side goes back to waiting for a match,
 * and open suggestions that involve it close.
 */
export function retireLinks(ledger: Ledger, id: string) {
  const db = ledger.db;
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", id);
  if (!t) return;
  // Find the other side from both ends: an undo may already have cleared this row's own link
  // (when the link was made in the same batch) while a kept, user-edited row still points here.
  for (const peer of q.all(db, "SELECT * FROM transactions WHERE transfer_peer_id = ? AND id != ?", id, id)) {
    ledger.updateRow("transactions", peer.id, { transfer_peer_id: null, ...resting(db, peer) }, "transfer.unlinked");
  }
  if (t.transfer_peer_id) ledger.updateRow("transactions", id, { transfer_peer_id: null, transfer_state: "none" }, "transfer.unlinked");
  for (const s of q.all(db, "SELECT * FROM match_suggestions WHERE status = 'open' AND (transaction_id = ? OR other_transaction_id = ?)", id, id)) {
    ledger.updateRow("match_suggestions", s.id, { status: "superseded" }, "suggestion.superseded");
    const other = q.get(db, "SELECT * FROM transactions WHERE id = ?", s.transaction_id === id ? s.other_transaction_id : s.transaction_id);
    if (s.kind === "transfer" && other && other.transfer_state === "suggested") {
      ledger.updateRow("transactions", other.id, resting(db, other), "transfer.state_reset");
    }
  }
}
