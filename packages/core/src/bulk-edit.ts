import { q } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { descriptionKey } from "./payee.ts";
import { setPayeeOn } from "./set-payee.ts";
import { isTracking, TRACKING_NO_CATEGORY } from "./txquery.ts";
import { CommandError, type BulkChange, type BulkResult, type Command } from "./types.ts";
import { staleReason } from "./proposals.ts";

/** At most this many transactions in one bulk change. */
export const BULK_MAX = 500;

const text = (v: unknown) => (v == null ? null : String(v).trim() || null);
const same = (a: unknown, b: unknown) => text(a) === text(b);

/** Checks the shape of what came over HTTP: every field is optional, but a change has to change something. */
function check(changes: unknown): BulkChange[] {
  if (!Array.isArray(changes) || changes.length < 1) throw new CommandError("Nothing to change");
  if (changes.length > BULK_MAX) throw new CommandError(`Change at most ${BULK_MAX} transactions at once`);
  const ids = new Set<string>();
  const pair = (v: any, name: string, nullable: boolean) => {
    if (v === undefined) return;
    if (!v || typeof v !== "object" || !("from" in v) || !("to" in v)) throw new CommandError(`${name} needs from and to`);
    for (const k of ["from", "to"]) if (v[k] !== null && typeof v[k] !== "string") throw new CommandError(`${name} is text`);
    if (!nullable && !text(v.to)) throw new CommandError(`${name} can't be empty`);
  };
  for (const c of changes as any[]) {
    if (!c || typeof c.id !== "string") throw new CommandError("Each change needs a transaction id");
    if (ids.has(c.id)) throw new CommandError("A transaction is listed twice");
    ids.add(c.id);
    pair(c.payee, "Payee", false);
    pair(c.categoryId, "Category", true);
    pair(c.memo, "Memo", true);
    if (c.approve !== undefined && typeof c.approve !== "boolean") throw new CommandError("approve is true or false");
    if (!c.payee && !c.categoryId && !c.memo && !c.approve) throw new CommandError("A change has to change something");
    if (text(c.memo?.to) && String(c.memo.to).length > 500) throw new CommandError("Keep memos to 500 characters");
  }
  return changes as BulkChange[];
}

/**
 * Applies a set of changes the user saw in a preview (Ask Glen's, so far) and approved, inside the one command, so
 * they are one action for Undo. Every row is checked before anything is written: a row whose payee, category or memo
 * is no longer what the preview showed (someone changed it since) is left alone and reported, as is a row that can't
 * take the change (a transfer or a split can't take a category). Then each row goes through the same commands the
 * Transactions screen uses, in this order: payee, category, memo, approve.
 */
export function applyChanges(ledger: Ledger, cmd: { changes: unknown; learn?: boolean }, run: (cmd: Command) => unknown): BulkResult {
  const changes = check(cmd.changes);
  const db = ledger.db;
  const skipped: { id: string; reason: string }[] = [];
  const todo: BulkChange[] = [];
  let unchanged = 0;

  for (const c of changes) {
    const t = ledger.getTransaction(c.id);
    if (!t || t.deleted) {
      skipped.push({ id: c.id, reason: "It's gone." });
      continue;
    }
    const why = reasonToSkip(ledger, t, c);
    if (why) {
      skipped.push({ id: c.id, reason: why });
      continue;
    }
    const left: BulkChange = { id: c.id };
    if (c.payee && !same(t.payee, c.payee.to)) left.payee = c.payee;
    if (c.categoryId && !same(t.category_id, c.categoryId.to)) left.categoryId = c.categoryId;
    if (c.memo && !same(t.memo, c.memo.to)) left.memo = c.memo;
    if (c.approve && !t.approved) left.approve = true;
    if (left.payee || left.categoryId || left.memo || left.approve) todo.push(left);
    else unchanged++;
  }

  // Rows that share a bank description but get different names (a check number each) don't teach that description a
  // payee: each rename would otherwise rename the others.
  const namesByKey = new Map<string, Set<string>>();
  const keyOf = new Map<string, string>();
  for (const c of todo) {
    if (!c.payee) continue;
    const desc = q.get(db, "SELECT bank_description FROM transactions WHERE id = ?", c.id)?.bank_description as string | null;
    if (!desc) continue;
    const key = descriptionKey(desc);
    keyOf.set(c.id, key);
    if (!namesByKey.has(key)) namesByKey.set(key, new Set());
    namesByKey.get(key)!.add(c.payee.to.trim().toLowerCase());
  }

  // Nor do rows teach it a name that a row outside the list doesn't share: that row would be renamed too.
  const renaming = new Set(keyOf.keys());
  const keptKeys = new Set<string>(q.all(db, "SELECT key FROM payee_aliases WHERE split_at IS NOT NULL").map((a) => a.key as string));
  // Only for what may be taught: it reads every transaction.
  if (cmd.learn !== false && renaming.size) {
    for (const r of q.all(db, "SELECT t.id, t.bank_description, p.name FROM transactions t JOIN payees p ON p.id = t.payee_id WHERE t.deleted = 0 AND t.bank_description IS NOT NULL")) {
      if (renaming.has(r.id)) continue;
      const key = descriptionKey(r.bank_description);
      const names = namesByKey.get(key);
      if (names && !names.has(String(r.name).toLowerCase())) keptKeys.add(key);
    }
  }

  const categorizedPayees = new Set<string>();
  for (const c of todo) {
    const row = () => q.get(db, "SELECT * FROM transactions WHERE id = ?", c.id)!;
    if (c.payee) {
      // An earlier rename in this batch may already have named it (rows waiting for review follow a learned name).
      const cur = ledger.getTransaction(c.id)!;
      if (!same(cur.payee, c.payee.to)) {
        const key = keyOf.get(c.id);
        const learn = cmd.learn !== false && (!key || ((namesByKey.get(key)?.size ?? 0) <= 1 && !keptKeys.has(key)));
        const r = row();
        // A bulk change never teaches the bank's payee: rows outside its list would follow.
        setPayeeOn(ledger, r, c.payee.to, r.version, { learn, changeBack: false, teachBank: false });
      }
    }
    if (c.categoryId) {
      const r = row();
      if (!same(r.category_id, c.categoryId.to) || r.category_source !== "user") run({ type: "categorize", id: c.id, version: r.version, categoryId: c.categoryId.to });
      const payeeId = row().payee_id as string | null;
      if (c.categoryId.to && payeeId) categorizedPayees.add(payeeId);
    }
    if (c.memo) run({ type: "setMemo", id: c.id, version: row().version, memo: c.memo.to });
    if (c.approve) run({ type: "approve", id: c.id, version: row().version });
  }
  return { applied: todo.length, unchanged, skipped, categorizedPayees: [...categorizedPayees] };
}

function reasonToSkip(ledger: Ledger, t: Record<string, any>, c: BulkChange): string | null {
  const moved = "It changed after the preview.";
  // Before the comparisons below: a preview shows no category on a tracking row, whatever is stored.
  if (c.categoryId?.to && isTracking(ledger.db, t.account_id)) return TRACKING_NO_CATEGORY;
  if (c.payee && !same(t.payee, c.payee.from) && !same(t.payee, c.payee.to)) return moved;
  if (c.categoryId && !same(t.category_id, c.categoryId.from) && !same(t.category_id, c.categoryId.to)) return moved;
  if (c.memo && !same(t.memo, c.memo.from) && !same(t.memo, c.memo.to)) return moved;
  if (c.categoryId && !same(t.category_id, c.categoryId.to)) {
    if (t.transfer_peer_id) return "It's a transfer between your accounts, which takes no category.";
    if (t.splits?.length) return "It's split; change its parts in its details.";
    if (c.categoryId.to && !q.get(ledger.db, "SELECT 1 FROM categories WHERE id = ?", c.categoryId.to)) return "That category no longer exists.";
  }
  if (c.approve && !t.approved) {
    if (t.needs_review === "split_mismatch") return "Its splits don't add up to the amount.";
    if (t.needs_review === "reconciled_changed") return "The bank changed it after it was reconciled.";
    const p = q.get(ledger.db, "SELECT * FROM proposals WHERE transaction_id = ? AND kind = 'split' AND origin_kind = 'order' AND status = 'open'", t.id);
    if (!c.categoryId && p && !staleReason(ledger, p) && String(p.parts).includes('"category_id":null')) return "Its split from an order needs categories first.";
  }
  return null;
}
