import { createHash } from "node:crypto";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { accountHints, descriptionKey, namesAccount, payeeNameFromDescription, readsLikeTransfer, similarity } from "./payee.ts";
import { categorize } from "./categorize.ts";
import { isTracking } from "./txquery.ts";
import { importedHint, reguessTransaction } from "./import-categories.ts";
import { similarModel, type SimilarModel } from "./similar.ts";
import { eventStands } from "./undo.ts";
import { PAYEE_LOOKALIKE, proposeLookalike } from "./lookalike.ts";
import type { ImportOptions, ImportSummary, ImportTx } from "./types.ts";

/** The event that adds a row as the other side of a transfer the user marked (commands.ts, markTransfer). */
export const TRANSFER_SIDE_ADDED = "transaction.transfer_side_added";

/** Thresholds and windows. Kept together so they can be tuned against the corpus. */
export const MATCH = {
  autoScore: 0.85,
  suggestScore: 0.55,
  uniqueMargin: 0.1,
  windowManual: 4,
  windowPending: 10,
  windowCrossSource: 3,
  tipMax: 0.35,
  transferWindow: 7,
  transferSuggest: 0.65,
};

interface Ctx {
  ledger: Ledger;
  source: string;
  batchId: string;
  summary: ImportSummary;
  seenRecords: Set<string>;
  matchedTx: Set<string>;
  newTx: string[];
  /** payees this batch created from a bank description, with the transaction that made each (creation order) */
  newPayees: Map<string, string>;
  /** external ids present anywhere in the current response for the account being imported */
  incoming: Set<string>;
  /** transactions whose bank facts changed in this batch: re-check them for transfers */
  changed: Set<string>;
  /** per-merchant memory of whether pending amounts change when they post */
  behavior: Map<string, { same: number; changed: number }>;
  /** the similar-rows guesser, built the first time a row needs it and kept for the batch */
  similar?: SimilarModel;
  /** every payee's name in capitals, read once per batch and added to as the batch creates payees (resolvePayee) */
  payees?: { id: string; name: string; words: number }[];
}

function batchPayees(ctx: Ctx) {
  return (ctx.payees ??= q
    .all(ctx.ledger.db, "SELECT id, name FROM payees WHERE name != 'Starting Balance'")
    .map((p) => { const name = String(p.name).toUpperCase(); return { id: p.id as string, name, words: name.split(" ").length }; }));
}

function batchSimilar(ctx: Ctx): SimilarModel {
  return (ctx.similar ??= similarModel(ctx.ledger));
}

export function runImport(ledger: Ledger, opts: ImportOptions): ImportSummary {
  const batchId = ledger.id();
  const summary: ImportSummary = {
    batchId,
    dryRun: !!opts.dryRun,
    received: 0,
    created: 0,
    unchanged: 0,
    updatedByBank: 0,
    autoMatched: 0,
    duplicateSuggestions: 0,
    transferSuggestions: 0,
    transfersAutoLinked: 0,
    awaitingTransfers: 0,
    pendingRemoved: 0,
    pendingFlagged: 0,
    conflicts: 0,
    notes: [],
  };
  ledger.transaction(
    () => {
      q.run(ledger.db, "INSERT INTO import_batches (id, source, started_at) VALUES (?, ?, ?)", batchId, opts.source, ledger.now());
      ledger.appendEvent("batch.started", "import_batches", batchId, { source: opts.source, ...(opts.label ? { file_name: opts.label } : {}), ...(opts.startedBy ? { started_by: opts.startedBy } : {}) });
      const ctx: Ctx = { ledger, source: opts.source, batchId, summary, seenRecords: new Set(), matchedTx: new Set(), newTx: [], newPayees: new Map(), incoming: new Set(), changed: new Set(), behavior: new Map() };

      for (const acct of opts.accounts) {
        if (!ledger.getAccount(acct.accountId)) throw new Error(`unknown account ${acct.accountId}`);
        // Posted rows first, oldest first: a posted row should claim its pending row before
        // anything else does, and identical same-day rows get stable occurrence numbers.
        const rows = [...acct.transactions].sort((a, b) => Number(a.pending) - Number(b.pending) || a.date.localeCompare(b.date) || (a.externalId ?? "").localeCompare(b.externalId ?? ""));
        ctx.incoming = new Set(rows.map((r) => r.externalId).filter(Boolean) as string[]);
        const occurrences = new Map<string, number>();
        const newBefore = ctx.newTx.length;
        for (const row of rows) {
          summary.received++;
          const key = descriptionKey(row.description);
          const occKey = `${row.date}|${row.amount}|${key}|${row.pending ? "p" : "c"}`;
          const occ = (occurrences.get(occKey) ?? 0) + 1;
          occurrences.set(occKey, occ);
          const fingerprint = fingerprintFor(acct.accountId, row, occ);
          importRow(ctx, acct.accountId, row, key, fingerprint);
        }
        restatedRows(ctx, acct.accountId, rows, ctx.newTx.slice(newBefore));
        if (acct.window) cleanupPending(ctx, acct.accountId, acct.window);
        if (acct.balance != null) {
          q.run(ledger.db, "UPDATE accounts SET bank_balance = ?, bank_balance_date = ? WHERE id = ?", acct.balance, acct.balanceDate ?? null, acct.accountId);
          // A balance that arrives with no rows for an account that already has history may belong
          // to a different moment than those transactions, so it isn't used to set the starting point.
          const hasHistory = !!q.get(ledger.db, "SELECT 1 FROM transactions WHERE account_id = ? LIMIT 1", acct.accountId);
          const balanceInWindow = !acct.window || !acct.balanceDate || acct.balanceDate >= acct.window.start;
          if (rows.length || (!hasHistory && balanceInWindow)) ensureStartingBalance(ctx, acct.accountId, acct.balance, acct.window?.start ?? rows[0]?.date, acct.balanceDate);
        }
      }

      pairTransfers(ctx);
      proposeLookalikes(ctx);

      q.run(ledger.db, "UPDATE import_batches SET finished_at = ?, summary = ? WHERE id = ?", ledger.now(), JSON.stringify(summary), batchId);
      ledger.appendEvent("batch.finished", "import_batches", batchId, summary);
    },
    { actor: "sync", batchId, dryRun: opts.dryRun },
  );
  return summary;
}

function sha(s: string) {
  return createHash("sha1").update(s).digest("hex").slice(0, 24);
}

/** The key that recognizes the same row again when a source has no ids: account, day, amount, description, occurrence. */
export function fingerprintFor(accountId: string, row: Pick<ImportTx, "date" | "amount" | "description" | "pending">, occurrence: number) {
  return sha(`${accountId}|${row.date}|${row.amount}|${descriptionKey(row.description)}|${row.pending ? "p" : "c"}|${occurrence}`);
}

/**
 * Re-read rows already imported, after the user corrected how a file is read (a CSV column mapping, flipped
 * signs). Each record takes the new bank facts and fingerprint; its transaction gets them the way a bank
 * correction would, so payee, category, splits and approval stay and reconciled rows are flagged, not changed.
 */
export function reapplyRecords(ledger: Ledger, source: string, items: { recordId: string; row: ImportTx }[], actor = "user"): ImportSummary {
  const summary = runImport(ledger, { source, accounts: [], startedBy: actor });
  ledger.transaction(
    () => {
      const ctx: Ctx = { ledger, source, batchId: summary.batchId, summary, seenRecords: new Set(), matchedTx: new Set(), newTx: [], newPayees: new Map(), incoming: new Set(), changed: new Set(), behavior: new Map() };
      const occurrences = new Map<string, number>();
      for (const { recordId, row } of items) {
        const rec = q.get(ledger.db, "SELECT * FROM imported_records WHERE id = ? AND source = ?", recordId, source);
        if (!rec) continue;
        summary.received++;
        const occKey = `${rec.account_id}|${row.date}|${row.amount}|${descriptionKey(row.description)}`;
        const occ = (occurrences.get(occKey) ?? 0) + 1;
        occurrences.set(occKey, occ);
        const fingerprint = fingerprintFor(rec.account_id, row, occ);
        if (fingerprint !== rec.fingerprint) ledger.updateRow("imported_records", rec.id, { fingerprint }, "record.refingerprinted");
        refreshRecord(ctx, { ...rec, fingerprint }, row);
      }
      pairTransfers(ctx);
      proposeLookalikes(ctx);
      q.run(ledger.db, "UPDATE import_batches SET finished_at = ?, summary = ? WHERE id = ?", ledger.now(), JSON.stringify(summary), summary.batchId);
      ledger.appendEvent("batch.reapplied", "import_batches", summary.batchId, summary);
    },
    { actor, batchId: summary.batchId },
  );
  return summary;
}

function importRow(ctx: Ctx, accountId: string, row: ImportTx, key: string, fingerprint: string) {
  const { ledger, source } = ctx;
  const db = ledger.db;

  // A. Seen before under the same external id: refresh it and pass bank changes through.
  if (row.externalId) {
    const rec = q.get(db, "SELECT * FROM imported_records WHERE source = ? AND external_id = ?", source, row.externalId);
    if (rec) {
      ctx.seenRecords.add(rec.id);
      refreshRecord(ctx, rec, row);
      return;
    }
  }

  // B. Same fingerprint already recorded for this account (same row from a source without ids,
  //    or the same row arriving through a second source).
  const fpRec = q.get(db, "SELECT * FROM imported_records WHERE account_id = ? AND fingerprint = ? AND gone = 0", accountId, fingerprint);
  if (fpRec && !ctx.seenRecords.has(fpRec.id) && (fpRec.source !== source || !fpRec.external_id)) {
    ctx.seenRecords.add(fpRec.id);
    if (fpRec.source === source) {
      refreshRecord(ctx, fpRec, row);
    } else if (fpRec.transaction_id && !ctx.matchedTx.has(fpRec.transaction_id)) {
      const recId = insertRecord(ctx, accountId, row, fingerprint, fpRec.transaction_id, "fingerprint", 1);
      ctx.seenRecords.add(recId);
      ctx.matchedTx.add(fpRec.transaction_id);
      ctx.summary.autoMatched++;
      if (row.category) reguessIfWaiting(ctx, fpRec.transaction_id);
    }
    return;
  }

  // C. Something already in the ledger that this row probably is.
  const candidates = findCandidates(ctx, accountId, row, key);
  const best = candidates[0];
  const second = candidates[1];
  const interchangeable = !!second && equivalent(best.tx, second.tx);
  if (best && best.score >= MATCH.autoScore && (!second || interchangeable || best.score - second.score >= MATCH.uniqueMargin)) {
    const recId = insertRecord(ctx, accountId, row, fingerprint, best.tx.id, `auto:${best.kind}`, best.score);
    ctx.seenRecords.add(recId);
    ctx.matchedTx.add(best.tx.id);
    applyBankUpdate(ctx, best.tx, row, best.kind === "manual");
    ctx.summary.autoMatched++;
    if (row.category) reguessIfWaiting(ctx, best.tx.id);
    return;
  }

  // D. A new transaction.
  const txId = createTransaction(ctx, accountId, row, key);
  const recId = insertRecord(ctx, accountId, row, fingerprint, txId, "new", null);
  ctx.seenRecords.add(recId);
  ctx.matchedTx.add(txId);
  if (best && best.score >= MATCH.suggestScore) {
    ledger.insertRow(
      "match_suggestions",
      {
        id: ledger.id(),
        kind: "duplicate",
        transaction_id: txId,
        other_transaction_id: best.tx.id,
        score: round(best.score),
        reasons: JSON.stringify(best.reasons),
        status: "open",
        batch_id: ctx.batchId,
        created_at: ledger.now(),
      },
      "suggestion.created",
    );
    ctx.summary.duplicateSuggestions++;
  }
}

interface Candidate {
  tx: Row;
  score: number;
  kind: "manual" | "pending" | "cross-source";
  reasons: string[];
}

function findCandidates(ctx: Ctx, accountId: string, row: ImportTx, key: string): Candidate[] {
  const db = ctx.ledger.db;
  const span = Math.max(MATCH.windowManual, MATCH.windowPending, MATCH.windowCrossSource);
  const rows = q.all(
    db,
    `SELECT * FROM transactions WHERE account_id = ? AND deleted = 0 AND is_starting_balance = 0 AND date BETWEEN ? AND ?
       AND ((amount < 0) = (? < 0))`,
    accountId,
    shift(row.date, -span),
    shift(row.date, span),
    row.amount,
  );
  const out: Candidate[] = [];
  for (const tx of rows) {
    if (ctx.matchedTx.has(tx.id)) continue;
    const records = q.all(db, "SELECT * FROM imported_records WHERE transaction_id = ? AND gone = 0", tx.id);
    const fromThisSource = records.filter((r) => r.source === ctx.source);
    let kind: Candidate["kind"];
    let window: number;
    if (records.length === 0 && tx.manual) {
      kind = "manual";
      window = MATCH.windowManual;
    } else if (tx.pending && !row.pending && fromThisSource.length > 0 && fromThisSource.every((r) => r.pending && !ctx.seenRecords.has(r.id) && !ctx.incoming.has(r.external_id))) {
      // A pending row from this source that was not returned again: the new posted row may be it.
      kind = "pending";
      window = MATCH.windowPending;
    } else if (records.length > 0 && fromThisSource.length === 0) {
      kind = "cross-source";
      window = MATCH.windowCrossSource;
    } else continue;

    const days = Math.abs(dayDiff(tx.date, row.date));
    if (days > window) continue;
    // Pending rows are dated at purchase; their posted versions are never earlier.
    if (kind === "pending" && row.date < tx.date && days > 1) continue;

    const reasons: string[] = [];
    let base: number;
    if (tx.amount === row.amount) {
      base = 1;
      reasons.push("same amount");
    } else if (kind === "pending") {
      const pend = Math.abs(tx.amount);
      const ratio = Math.abs(row.amount) / pend;
      const habit = merchantHabit(ctx, accountId, key);
      const preauth = pend === 1_00 || pend === 100_00 || pend === 50_00 || pend === 75_00;
      // A merchant whose pending amounts have always posted unchanged doesn't get amount tolerance.
      if (!preauth && habit.same >= 3 && habit.changed === 0) continue;
      const learned = habit.changed > 0;
      if (preauth) {
        base = 0.8;
        reasons.push("pre-authorization amount");
      } else if (ratio > 1 && ratio <= 1 + MATCH.tipMax) {
        base = learned ? 0.9 : 0.84;
        reasons.push(learned ? "amount grew by a tip, as it usually does here" : "amount grew by a tip");
      } else if (ratio < 1 && ratio >= 0.5 && pend >= 50_00) {
        base = learned ? 0.85 : 0.78;
        reasons.push("hold released lower");
      } else continue;
    } else continue;

    const sim = Math.max(similarity(descriptionKey(tx.bank_description ?? ""), key), payeeSimilarity(ctx, tx, key));
    // A changed amount only counts when the description also matches.
    if (base < 1 && sim < 0.5) continue;
    // The gap between purchase and post is expected for pending rows, so it costs less there.
    let score = base * 0.8 + 0.2 * sim - (kind === "pending" ? 0.01 : 0.03) * days;
    if (kind === "pending") score += 0.05;
    if (sim >= 0.5) reasons.push("similar description");
    if (days > 0) reasons.push(`${days} day${days > 1 ? "s" : ""} apart`);
    out.push({ tx, score: Math.min(1, score), kind, reasons });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * Rows from a source without ids (a CSV export) that an earlier file already brought in, and that this file no longer
 * has as they were: the bank or the aggregator restated them (a tip added, a date moved). Such a row arrives as a new
 * transaction, since its fingerprint changed. When a new row looks like an earlier record this file didn't return, it is
 * suggested as a duplicate of that record's transaction, never merged: the file may simply have dropped the old row, and
 * the user decides. Run after the whole account is read, because rows go oldest first and a record later in the same
 * file isn't "seen" until then.
 */
function restatedRows(ctx: Ctx, accountId: string, rows: ImportTx[], created: string[]) {
  if (!rows.length || !created.length) return;
  const db = ctx.ledger.db;
  const dates = rows.map((r) => r.date).sort();
  const created_ = new Set(created);
  const fresh = created
    .map((id) => {
      const rec = q.get(db, "SELECT * FROM imported_records WHERE transaction_id = ? AND source = ? AND batch_id = ? AND external_id IS NULL AND match_kind = 'new'", id, ctx.source, ctx.batchId);
      const tx = rec ? q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0 AND is_starting_balance = 0", id) : null;
      return tx ? tx : null;
    })
    .filter((t): t is Row => !!t)
    .filter((t) => !q.get(db, "SELECT 1 FROM match_suggestions WHERE status = 'open' AND kind = 'duplicate' AND (transaction_id = ? OR other_transaction_id = ?)", t.id, t.id));
  if (!fresh.length) return;
  const missing = q
    .all(
      db,
      "SELECT * FROM imported_records WHERE source = ? AND account_id = ? AND external_id IS NULL AND gone = 0 AND transaction_id IS NOT NULL AND date BETWEEN ? AND ?",
      ctx.source,
      accountId,
      dates[0],
      dates[dates.length - 1],
    )
    .filter((r) => !ctx.seenRecords.has(r.id))
    .map((r) => ({ rec: r, tx: q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0 AND is_starting_balance = 0", r.transaction_id) }))
    .filter((m) => m.tx && !created_.has(m.tx.id) && !ctx.matchedTx.has(m.tx.id)) as { rec: Row; tx: Row }[];
  if (!missing.length) return;

  const pairs: { fresh: Row; old: Row; score: number; reasons: string[] }[] = [];
  for (const t of fresh) {
    const key = descriptionKey(t.bank_description ?? "");
    for (const { tx } of missing) {
      if ((tx.amount < 0) !== (t.amount < 0)) continue;
      const days = Math.abs(dayDiff(tx.date, t.date));
      if (days > MATCH.windowPending) continue;
      const sim = Math.max(similarity(descriptionKey(tx.bank_description ?? ""), key), payeeSimilarity(ctx, tx, key));
      const same = tx.amount === t.amount;
      // A changed amount only counts when the description also matches.
      if (!same && sim < 0.5) continue;
      // The same amount with an unrelated description only counts when the dates are close.
      if (same && sim < 0.5 && days > 3) continue;
      const reasons = [same ? "same amount" : "different amount"];
      if (sim >= 0.5) reasons.push("similar description");
      if (days > 0) reasons.push(`${days} day${days > 1 ? "s" : ""} apart`);
      reasons.push("changed since an earlier file");
      const score = Math.min(1, (same ? 1 : 0.75) * 0.8 + 0.2 * sim - 0.03 * days);
      if (score >= MATCH.suggestScore) pairs.push({ fresh: t, old: tx, score, reasons });
    }
  }
  const usedNew = new Set<string>();
  const usedOld = new Set<string>();
  for (const p of pairs.sort((a, b) => b.score - a.score)) {
    if (usedNew.has(p.fresh.id) || usedOld.has(p.old.id)) continue;
    usedNew.add(p.fresh.id);
    usedOld.add(p.old.id);
    ctx.ledger.insertRow(
      "match_suggestions",
      {
        id: ctx.ledger.id(),
        kind: "duplicate",
        transaction_id: p.fresh.id,
        other_transaction_id: p.old.id,
        score: round(p.score),
        reasons: JSON.stringify(p.reasons),
        status: "open",
        batch_id: ctx.batchId,
        created_at: ctx.ledger.now(),
      },
      "suggestion.created",
    );
    ctx.summary.duplicateSuggestions++;
  }
}

/** How this merchant's pending rows have behaved when they posted, in this account. */
function merchantHabit(ctx: Ctx, accountId: string, key: string) {
  const cacheKey = `${accountId}|${key}`;
  const hit = ctx.behavior.get(cacheKey);
  if (hit) return hit;
  const rows = q.all(
    ctx.ledger.db,
    `SELECT t.amount AS final, t.bank_description AS d,
       (SELECT r.amount FROM imported_records r WHERE r.transaction_id = t.id AND r.pending = 1 ORDER BY r.first_seen_at LIMIT 1) AS pend
     FROM transactions t WHERE t.account_id = ? AND t.deleted = 0 AND t.pending = 0 ORDER BY t.date DESC LIMIT 2000`,
    accountId,
  );
  const habit = { same: 0, changed: 0 };
  for (const r of rows) {
    if (r.pend == null || descriptionKey(r.d ?? "") !== key) continue;
    if (r.pend === r.final) habit.same++;
    else habit.changed++;
  }
  ctx.behavior.set(cacheKey, habit);
  return habit;
}

/** Two candidates that look identical (two same-day coffees): either one is a correct match. */
function equivalent(a: Row, b: Row) {
  return a.amount === b.amount && a.date === b.date && descriptionKey(a.bank_description ?? "") === descriptionKey(b.bank_description ?? "") && a.pending === b.pending;
}

function payeeSimilarity(ctx: Ctx, tx: Row, key: string): number {
  if (!tx.payee_id) return 0;
  const p = q.get(ctx.ledger.db, "SELECT name FROM payees WHERE id = ?", tx.payee_id);
  return p ? similarity(descriptionKey(p.name), key) : 0;
}

function insertRecord(ctx: Ctx, accountId: string, row: ImportTx, fingerprint: string, txId: string, kind: string, score: number | null): string {
  const id = ctx.ledger.id();
  const now = ctx.ledger.now();
  ctx.ledger.insertRow(
    "imported_records",
    {
      id,
      source: ctx.source,
      external_id: row.externalId,
      account_id: accountId,
      fingerprint,
      date: row.date,
      amount: row.amount,
      description: row.description,
      pending: row.pending ? 1 : 0,
      raw: row.raw == null ? null : JSON.stringify(row.raw),
      transaction_id: txId,
      match_kind: kind,
      match_score: score == null ? null : round(score),
      batch_id: ctx.batchId,
      first_seen_at: now,
      last_seen_at: now,
      source_category: row.category?.text ?? null,
      category_key: row.category?.key ?? null,
    },
    "record.created",
    { transactionId: txId, matchKind: kind },
  );
  return id;
}

function refreshRecord(ctx: Ctx, rec: Row, row: ImportTx) {
  const changed = rec.date !== row.date || rec.amount !== row.amount || rec.description !== row.description || !!rec.pending !== row.pending || rec.gone;
  // The source's own category: a row that doesn't carry one leaves the record's alone.
  const categoryPatch: Row = row.category && (rec.source_category !== row.category.text || rec.category_key !== row.category.key) ? { source_category: row.category.text, category_key: row.category.key } : {};
  const categoryChanged = Object.keys(categoryPatch).length > 0;
  if (!changed) {
    if (categoryChanged) ctx.ledger.updateRow("imported_records", rec.id, { ...categoryPatch, last_seen_at: ctx.ledger.now() }, "record.updated");
    else q.run(ctx.ledger.db, "UPDATE imported_records SET last_seen_at = ? WHERE id = ?", ctx.ledger.now(), rec.id);
    ctx.summary.unchanged++;
    if (rec.transaction_id) {
      ctx.matchedTx.add(rec.transaction_id);
      if (categoryChanged) reguessIfWaiting(ctx, rec.transaction_id);
    }
    return;
  }
  ctx.ledger.updateRow(
    "imported_records",
    rec.id,
    { date: row.date, amount: row.amount, description: row.description, pending: row.pending ? 1 : 0, gone: 0, last_seen_at: ctx.ledger.now(), raw: row.raw == null ? rec.raw : JSON.stringify(row.raw), ...categoryPatch },
    "record.updated",
  );
  if (!rec.transaction_id) return;
  ctx.matchedTx.add(rec.transaction_id);
  const tx = q.get(ctx.ledger.db, "SELECT * FROM transactions WHERE id = ?", rec.transaction_id);
  if (!tx) return;
  if (row.pending) {
    // A pending row the bank still returns after its posted version arrived: keep it, don't apply it.
    const posted = q.get(ctx.ledger.db, "SELECT 1 FROM imported_records WHERE transaction_id = ? AND id != ? AND pending = 0 AND gone = 0", tx.id, rec.id);
    if (posted) return;
  }
  if (tx.deleted && !tx.user_touched) {
    // The row came back after we removed it (for example a pending row that reappeared).
    ctx.ledger.updateRow("transactions", tx.id, { deleted: 0 }, "transaction.restored");
  }
  applyBankUpdate(ctx, q.get(ctx.ledger.db, "SELECT * FROM transactions WHERE id = ?", rec.transaction_id)!, row);
  if (categoryChanged) reguessIfWaiting(ctx, rec.transaction_id);
}

/** A transaction whose record just learned its source's category: redo its guess when it is still an unapproved guess (see reguessImported). */
function reguessIfWaiting(ctx: Ctx, txId: string) {
  const db = ctx.ledger.db;
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", txId);
  if (!t || t.deleted || t.approved || t.is_starting_balance || t.transfer_peer_id || t.bank_description == null) return;
  if (t.category_source != null && t.category_source !== "imported" && t.category_source !== "similar") return;
  if (q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", txId)) return;
  reguessTransaction(ctx.ledger, t, batchSimilar(ctx));
}

/** The bank owns date, amount, description and pending. The user owns everything else. */
function applyBankUpdate(ctx: Ctx, tx: Row, row: ImportTx, matchedManual = false) {
  const patch: Row = {};
  const extra: Row = {};
  if (tx.date !== row.date) patch.date = row.date;
  if (tx.amount !== row.amount) patch.amount = row.amount;
  if (tx.bank_description !== row.description) patch.bank_description = row.description;
  if (!!tx.pending !== row.pending) patch.pending = row.pending ? 1 : 0;
  // A posted bank row that matches a hand-entered one clears it, even when nothing else changes.
  const clearOnMatch = matchedManual && !row.pending && tx.cleared === "uncleared";
  if (Object.keys(patch).length === 0 && !clearOnMatch) {
    ctx.summary.unchanged++;
    return;
  }
  const material = "amount" in patch || "date" in patch;
  if (tx.cleared === "reconciled" && material) {
    ctx.ledger.updateRow("transactions", tx.id, { bank_conflict: JSON.stringify(patch), needs_review: "reconciled_changed" }, "transaction.bank_conflict", {
      extra: { proposed: patch },
    });
    ctx.summary.conflicts++;
    return;
  }
  if (("pending" in patch || clearOnMatch) && !row.pending && tx.cleared === "uncleared") patch.cleared = "cleared";
  if ("bank_description" in patch) {
    patch.transfer_like = readsLikeTransfer(row.description, row.amount, accountType(ctx, tx.account_id)) ? 1 : 0;
    if (!tx.user_touched) {
      // The pending description was often truncated; re-derive payee and category from the full one.
      const key = descriptionKey(row.description);
      const alias = ctx.ledger.findPayeeByAlias(row.description);
      const guess = categorize(ctx.ledger, { description: row.description, key, payeeId: alias?.id ?? null, amount: row.amount, accountId: tx.account_id, imported: row.category ?? importedHint(ctx.ledger.db, tx.id) }, batchSimilar(ctx));
      const resolved = alias ? null : resolvePayee(ctx, row.description, key, guess.payee);
      patch.payee_id = alias?.id ?? resolved!.id;
      extra.payee_by = alias ? "alias" : guess.payee ? "rule" : "name";
      if (resolved?.created && !guess.payee) ctx.newPayees.set(resolved.id, tx.id);
      if (guess.ruleId && (guess.payee || guess.source === "rule")) extra.rule_id = guess.ruleId;
      if (guess.source === "similar" && !patch.transfer_like) extra.similar_count = guess.similarCount;
      // A similar-rows or imported guess never replaces Glen's model guess (its proposal stays open).
      const keepsModel = tx.category_source === "model" && (guess.source === "similar" || guess.source === "imported");
      // A tracking row gets no guess, and keeps the one stored from before.
      if (tx.category_source !== "user" && !tx.transfer_peer_id && !keepsModel && !isTracking(ctx.ledger.db, tx.account_id)) {
        const category = patch.transfer_like && guess.source !== "rule" ? null : guess.categoryId;
        patch.category_id = category;
        patch.category_source = category ? guess.source : null;
        patch.category_confidence = category ? guess.confidence : null;
      }
    }
  }
  if (tx.approved && material) patch.changed_by_bank = 1;
  if ("amount" in patch) {
    const splits = q.all(ctx.ledger.db, "SELECT amount FROM splits WHERE transaction_id = ?", tx.id);
    if (splits.length && splits.reduce((s, x) => s + x.amount, 0) !== row.amount) {
      patch.needs_review = "split_mismatch";
      patch.approved = 0;
    }
  }
  ctx.ledger.updateRow("transactions", tx.id, patch, "transaction.bank_updated", { extra });
  // Keep the starting balance right when an old row posts or changes amount. A row typed by hand was never in a
  // starting balance (a starting balance is as of when it was entered; rows typed afterwards count on their own),
  // so its bank matches and later bank changes leave the starting balance alone, as recomputeStartingBalance does.
  if (!tx.manual) {
    const wasPosted = !tx.pending;
    const isPosted = !row.pending;
    const delta = (isPosted ? row.amount : 0) - (wasPosted ? tx.amount : 0);
    adjustStartingBalance(ctx, tx.account_id, row.date, delta);
  }
  ctx.changed.add(tx.id);
  ctx.summary.updatedByBank++;
}

function accountType(ctx: Ctx, accountId: string): string | null {
  return (q.get(ctx.ledger.db, "SELECT type FROM accounts WHERE id = ?", accountId)?.type as string) ?? null;
}

function createTransaction(ctx: Ctx, accountId: string, row: ImportTx, key: string): string {
  const { ledger } = ctx;
  const id = ledger.id();
  const transferLike = readsLikeTransfer(row.description, row.amount, accountType(ctx, accountId));
  const alias = ledger.findPayeeByAlias(row.description);
  const guess = categorize(ledger, { description: row.description, key, payeeId: alias?.id ?? null, amount: row.amount, accountId, imported: row.category ?? null }, batchSimilar(ctx));
  const resolved = alias ? null : resolvePayee(ctx, row.description, key, guess.payee);
  const payeeId = alias?.id ?? resolved!.id;
  if (resolved?.created && !guess.payee) ctx.newPayees.set(payeeId, id);
  const category = transferLike && guess.source !== "rule" ? null : guess.categoryId;
  const now = ledger.now();
  ledger.insertRow(
    "transactions",
    {
      id,
      account_id: accountId,
      date: row.date,
      amount: row.amount,
      bank_description: row.description,
      pending: row.pending ? 1 : 0,
      payee_id: payeeId,
      category_id: category,
      category_source: category ? guess.source : null,
      category_confidence: category ? guess.confidence : null,
      cleared: row.pending ? "uncleared" : "cleared",
      transfer_like: transferLike ? 1 : 0,
      created_batch_id: ctx.batchId,
      created_at: now,
      updated_at: now,
    },
    "transaction.imported",
    {
      accountId,
      amount: row.amount,
      date: row.date,
      description: row.description,
      pending: row.pending ? 1 : 0,
      payee_id: payeeId,
      payee_by: alias ? "alias" : guess.payee ? "rule" : "name",
      category_id: category,
      category_source: category ? guess.source : null,
      category_confidence: category ? guess.confidence : null,
      rule_id: guess.ruleId && (guess.payee || guess.source === "rule") ? guess.ruleId : null,
      ...(category && guess.source === "similar" ? { similar_count: guess.similarCount } : {}),
    },
  );
  ctx.newTx.push(id);
  ctx.summary.created++;
  if (!row.pending) adjustStartingBalance(ctx, accountId, row.date, row.amount);
  return id;
}

/**
 * A posted amount appeared or changed on a date the starting balance already covers:
 * the bank balance it was computed from already included it, so move it out of the starting balance.
 */
function adjustStartingBalance(ctx: Ctx, accountId: string, date: string, delta: number) {
  if (!delta) return;
  const sb = q.get(ctx.ledger.db, "SELECT * FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId);
  const acct = q.get(ctx.ledger.db, "SELECT starting_balance_from FROM accounts WHERE id = ?", accountId);
  if (!sb || !acct?.starting_balance_from || date >= acct.starting_balance_from) return;
  const patch: Row = { amount: sb.amount - delta };
  // The starting balance stays the account's first row: before the oldest transaction, not after it.
  if (date <= sb.date) patch.date = shift(date, -1);
  ctx.ledger.updateRow("transactions", sb.id, patch, "transaction.starting_balance_adjusted", { extra: { date, delta } });
}

/**
 * Put an account's starting balance right from scratch: the amount it was created with (the bank's balance minus
 * the rows posted then) minus every row from the bank, posted and dated before the bank balance's coverage, that
 * that amount didn't already count: rows that arrived after it was created, and rows that were pending then and
 * posted since. A row it counted stays out even if the bank later moves its date earlier. When two rows it counted
 * turn out to be one (a merged duplicate), the copy that went away is added back (countedCopies). Dated the day before the
 * account's oldest transaction. Run after anything that removes or splits rows (a merged duplicate, an undone
 * import, an unmatched record), which the per-row adjustments don't see. Does nothing when it is already right.
 * Rows typed by hand never count: they were never in a starting balance (see applyBankUpdate). The exception is a
 * row gmoney added as the other side of a transfer the user marked (markTransfer): dated before the balance's
 * coverage, that money was already in it. Migration 10
 * repaired existing data before that rule, except for merged copies; the next recompute of such an account applies it.
 */
export function recomputeStartingBalance(ledger: Ledger, accountId: string) {
  const db = ledger.db;
  const sb = q.get(db, "SELECT * FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId);
  const from = q.get(db, "SELECT starting_balance_from AS f FROM accounts WHERE id = ?", accountId)?.f as string | undefined;
  if (!sb || !from) return;
  const created = q.get(db, "SELECT seq, data FROM events WHERE type = 'transaction.starting_balance' AND entity_id = ? ORDER BY seq LIMIT 1", sb.id);
  const base = created?.data ? (JSON.parse(created.data as string).amount as number | undefined) : undefined;
  if (typeof base !== "number") return;
  const before = q.get(
    db,
    `SELECT COALESCE(SUM(o.amount), 0) AS s FROM transactions o
      WHERE o.account_id = ? AND o.deleted = 0 AND o.pending = 0 AND o.is_starting_balance = 0 AND o.date < ?
        AND ((o.manual = 0 -- a row entered by hand was never in the bank's balance; a later bank match moves nothing
          AND EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = o.id)
          AND ((SELECT MIN(e.seq) FROM events e WHERE e.entity_id = o.id) > ?
            OR EXISTS (SELECT 1 FROM events e WHERE e.entity_id = o.id AND e.seq > ? AND e.type = 'transaction.bank_updated'
                        AND json_extract(e.data, '$.after.pending') = 0
                        AND json_extract(e.data, '$.undo.before.pending') = 1)))
          -- ...except the other side of a transfer the user marked, which gmoney added: it moved money the balance
          -- already held (commands.ts, markTransfer)
          OR (o.manual = 1 AND (SELECT e.type FROM events e WHERE e.entity_id = o.id ORDER BY e.seq LIMIT 1) = ?
            AND (SELECT MIN(e.seq) FROM events e WHERE e.entity_id = o.id) > ?))`,
    accountId,
    from,
    created!.seq,
    created!.seq,
    TRANSFER_SIDE_ADDED,
    created!.seq,
  ) as Row;
  const oldest = q.get(db, "SELECT MIN(date) AS d FROM transactions WHERE account_id = ? AND deleted = 0 AND is_starting_balance = 0", accountId)?.d as string | null;
  const amount = base - (before.s as number) + countedCopies(ledger, accountId, created!.seq as number);
  const date = shift(oldest && oldest < from ? oldest : from, -1);
  const patch: Row = {};
  if (amount !== sb.amount) patch.amount = amount;
  if (date !== sb.date) patch.date = date;
  if (!Object.keys(patch).length) return;
  ledger.updateRow("transactions", sb.id, patch, "transaction.starting_balance_adjusted", { extra: { delta: sb.amount - amount, recomputed: true } });
}

/** The category a new starting balance gets: Ready to Assign for an on-budget account that isn't a card. */
export function startingBalanceCategory(db: Db, account: Row): string | null {
  if (!account.on_budget || account.type === "credit") return null;
  return (q.get(db, "SELECT c.id FROM categories c WHERE c.role = 'ready_to_assign' ORDER BY c.id LIMIT 1")?.id as string | undefined) ?? null;
}

/**
 * What a starting balance created at event `seq` counted twice: copies it counted that were merged, since then, into a
 * row it also counted. Merged into a row that arrived later, that row takes the copy's place, so it isn't one. Nor is
 * a copy whose record has been split off again: the new row stands in for it.
 */
function countedCopies(ledger: Ledger, accountId: string, seq: number): number {
  const db = ledger.db;
  const counted = (id: string) =>
    `((SELECT MIN(e.seq) FROM events e WHERE e.entity_id = ${id}) < :seq
      AND NOT EXISTS (SELECT 1 FROM events e WHERE e.entity_id = ${id} AND e.seq > :seq AND e.type = 'transaction.bank_updated'
                        AND json_extract(e.data, '$.after.pending') = 0 AND json_extract(e.data, '$.undo.before.pending') = 1))`;
  let copies = db
    .prepare(
      `SELECT o.id, o.amount, json_extract(m.data, '$.into') AS into_id FROM transactions o
         JOIN events m ON m.seq = (SELECT MAX(e.seq) FROM events e WHERE e.entity_id = o.id AND e.type = 'transaction.merged')
        WHERE o.account_id = :account AND o.deleted = 1 AND o.pending = 0 AND o.is_starting_balance = 0
          AND m.seq > :seq AND ${counted("o.id")} AND ${counted("json_extract(m.data, '$.into')")}`,
    )
    .all({ account: accountId, seq }) as Row[];
  if (!copies.length) return 0;
  // Live rows split off since then, each with every row its record has been on. Read from the events, since undoing an
  // import deletes the record but keeps the row. One dated before the coverage is already taken out as a new row.
  const split = q.all(
    db,
    `SELECT (SELECT json_group_array(json_extract(e.data, '$.undo.before.transaction_id')) FROM events e
              WHERE e.entity_id = s.entity_id AND e.type = 'record.relinked') AS was_on
       FROM events s
       JOIN transactions t ON t.id = json_extract(s.data, '$.after.transaction_id') AND t.deleted = 0 AND t.pending = 0
       JOIN accounts a ON a.id = t.account_id AND t.date >= a.starting_balance_from
      WHERE t.account_id = ? AND s.type = 'record.relinked' AND s.seq > ? AND json_extract(s.data, '$.after.match_kind') = 'unmatched'`,
    accountId,
    seq,
  );
  for (const r of split) {
    const wasOn = JSON.parse(r.was_on as string) as string[];
    // The copy's own record, or the kept row's (splitting either one leaves two rows again).
    const back = copies.find((c) => wasOn.includes(c.id as string)) ?? copies.find((c) => wasOn.includes(c.into_id as string));
    if (back) copies = copies.filter((c) => c !== back);
  }
  return copies.reduce((sum, c) => sum + (c.amount as number), 0);
}

/**
 * The first time an account is imported, add a starting balance so the ledger balance equals the bank's:
 * bank balance minus the posted transactions just imported (pending rows are not in the bank balance).
 */
function ensureStartingBalance(ctx: Ctx, accountId: string, bankBalance: number, windowStart: string | undefined, balanceDate: string | undefined) {
  const db = ctx.ledger.db;
  if (q.get(db, "SELECT 1 FROM transactions WHERE account_id = ? AND is_starting_balance = 1", accountId)) return;
  const posted = q.get(db, "SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE account_id = ? AND deleted = 0 AND pending = 0", accountId) as Row;
  const amount = bankBalance - posted.s;
  const acct = ctx.ledger.getAccount(accountId)!;
  const earliest = q.get(db, "SELECT MIN(date) AS d FROM transactions WHERE account_id = ? AND deleted = 0", accountId) as Row;
  // Coverage starts at the earliest of: the requested window, the oldest row imported, the balance's own date.
  const from = [windowStart, earliest?.d, balanceDate].filter(Boolean).sort()[0] ?? new Date().toISOString().slice(0, 10);
  const date = shift(from, -1);
  q.run(db, "UPDATE accounts SET starting_balance_from = ? WHERE id = ?", from, accountId);
  ctx.ledger.insertRow(
    "transactions",
    {
      id: ctx.ledger.id(),
      account_id: accountId,
      date,
      amount,
      payee_id: ctx.ledger.ensurePayee("Starting Balance"),
      category_id: startingBalanceCategory(db, acct),
      category_source: "system",
      approved: 1,
      cleared: "reconciled",
      is_starting_balance: 1,
      created_batch_id: ctx.batchId,
      created_at: ctx.ledger.now(),
      updated_at: ctx.ledger.now(),
    },
    "transaction.starting_balance",
    { accountId, amount },
  );
}

/**
 * Pick a payee: a rule's payee, else an existing payee this description is a truncated form of
 * ("LANTERN NOODLE HO" -> Lantern Noodle House) or extends ("FUEL STOP PORTLA" -> Fuel Stop),
 * else a new payee named from the cleaned description.
 */
function resolvePayee(ctx: Ctx, description: string, key: string, rulePayee: string | null): { id: string; created: boolean } {
  if (rulePayee) return ensured(ctx, rulePayee);
  const words = key.split(" ").filter(Boolean);
  if (words.length >= 2) {
    let best: { id: string; name: string; len: number } | null = null;
    // Read once per batch: scanning the table for every row made a large file take minutes.
    for (const p of batchPayees(ctx)) {
      const name = p.name;
      const nameWords = p.words;
      // key is a truncated prefix of an existing name, or an existing multi-word name prefixes the key
      const truncatedOf = name.startsWith(key) && name.length > key.length;
      const extends_ = nameWords >= 2 && (key === name || key.startsWith(name + " "));
      if ((truncatedOf || extends_) && (!best || name.length > best.len)) best = { id: p.id, name, len: name.length };
    }
    // A payee named the older way, straight from this cleaned description, gives way to one already carrying
    // today's readable name ("Luna Taqueria 88" -> "Luna Taqueria"); a longer name found by prefix still wins.
    if (best && best.name === key) {
      const clean = q.get(ctx.ledger.db, "SELECT id FROM payees WHERE name = ? COLLATE NOCASE", payeeNameFromDescription(description));
      if (clean) return { id: clean.id, created: false };
    }
    if (best) return { id: best.id, created: false };
  }
  return ensured(ctx, payeeNameFromDescription(description));
}

function ensured(ctx: Ctx, name: string): { id: string; created: boolean } {
  const existed = !!q.get(ctx.ledger.db, "SELECT 1 FROM payees WHERE name = ? COLLATE NOCASE", name.trim());
  const id = ctx.ledger.ensurePayee(name);
  if (!existed && ctx.payees) {
    const p = q.get(ctx.ledger.db, "SELECT name FROM payees WHERE id = ?", id);
    if (p && p.name !== "Starting Balance") {
      const upper = String(p.name).toUpperCase();
      ctx.payees.push({ id, name: upper, words: upper.split(" ").length });
    }
  }
  return { id, created: !existed };
}

/**
 * After the batch: each payee it created from a bank description is checked against the payees the user already has
 * ("Same as Starbucks?"). Only proposals are written; nothing on a transaction changes. Payees not yet looked at are
 * left out as candidates, so two new look-alikes ask once, the later one about the earlier.
 */
function proposeLookalikes(ctx: Ctx) {
  const db = ctx.ledger.db;
  const waiting = new Set(ctx.newPayees.keys());
  let n = 0;
  for (const [payeeId, txId] of ctx.newPayees) {
    waiting.delete(payeeId);
    if (n >= PAYEE_LOOKALIKE.maxPerBatch) break;
    const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", txId);
    if (!t || t.deleted || t.transfer_like || t.transfer_peer_id || t.is_starting_balance || t.payee_id !== payeeId) continue;
    if (!q.get(db, "SELECT 1 FROM payees WHERE id = ?", payeeId)) continue;
    n++;
    proposeLookalike(ctx.ledger, payeeId, txId, waiting);
  }
}

/** Pending rows from this source, inside the returned window, that did not come back. */
function cleanupPending(ctx: Ctx, accountId: string, window: { start: string; end: string }) {
  const db = ctx.ledger.db;
  const stale = q.all(
    db,
    "SELECT * FROM imported_records WHERE source = ? AND account_id = ? AND pending = 1 AND gone = 0 AND date BETWEEN ? AND ?",
    ctx.source,
    accountId,
    window.start,
    window.end,
  ).filter((r) => !ctx.seenRecords.has(r.id));
  for (const rec of stale) {
    ctx.ledger.updateRow("imported_records", rec.id, { gone: 1 }, "record.gone");
    if (!rec.transaction_id || ctx.matchedTx.has(rec.transaction_id)) continue;
    const tx = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", rec.transaction_id);
    if (!tx || !tx.pending) continue;
    const live = q.get(db, "SELECT COUNT(*) AS n FROM imported_records WHERE transaction_id = ? AND gone = 0", tx.id) as Row;
    if (live.n > 0) continue;
    // A posted row from this same sync was already suggested as this pending row's replacement:
    // with the pending row now gone, that is near certain. Fold the posted row into it.
    const replacement = q
      .all(db, "SELECT * FROM match_suggestions WHERE kind = 'duplicate' AND status = 'open' AND other_transaction_id = ? ORDER BY score DESC", tx.id)
      .find((s) => ctx.newTx.includes(s.transaction_id) && s.score >= 0.7);
    if (replacement) {
      mergeInto(ctx, tx, replacement.transaction_id, replacement.id);
      continue;
    }
    if (!tx.user_touched) {
      ctx.ledger.updateRow("transactions", tx.id, { deleted: 1 }, "transaction.removed", { extra: { reason: "pending_disappeared" } });
      if (tx.transfer_peer_id) unlink(ctx, tx);
      closeSuggestions(ctx, tx.id);
      ctx.summary.pendingRemoved++;
    } else {
      ctx.ledger.updateRow("transactions", tx.id, { needs_review: "pending_disappeared" }, "transaction.flagged");
      ctx.summary.pendingFlagged++;
    }
  }
}

/** Keep `keep` (its id and any user edits), take the bank facts and records of `dropId`, retire `dropId`. */
function mergeInto(ctx: Ctx, keep: Row, dropId: string, suggestionId: string) {
  const db = ctx.ledger.db;
  const drop = q.get(db, "SELECT * FROM transactions WHERE id = ?", dropId)!;
  for (const r of q.all(db, "SELECT id FROM imported_records WHERE transaction_id = ?", dropId)) {
    ctx.ledger.updateRow("imported_records", r.id, { transaction_id: keep.id, match_kind: "pending-replaced" }, "record.relinked");
  }
  ctx.ledger.updateRow("match_suggestions", suggestionId, { status: "accepted" }, "suggestion.auto_accepted");
  ctx.ledger.updateRow("transactions", dropId, { deleted: 1 }, "transaction.merged", { extra: { into: keep.id } });
  closeSuggestions(ctx, dropId);
  ctx.newTx.splice(ctx.newTx.indexOf(dropId), 1);
  ctx.matchedTx.add(keep.id);
  ctx.summary.created--;
  ctx.summary.autoMatched++;
  applyBankUpdate(ctx, keep, { externalId: null, date: drop.date, amount: drop.amount, description: drop.bank_description, pending: !!drop.pending });
  // The dropped row may have been taken out of the starting balance too.
  recomputeStartingBalance(ctx.ledger, keep.account_id as string);
}

/** Open suggestions that involve a transaction that no longer exists are closed. */
function closeSuggestions(ctx: Ctx, txId: string) {
  const db = ctx.ledger.db;
  for (const s of q.all(db, "SELECT * FROM match_suggestions WHERE status = 'open' AND (transaction_id = ? OR other_transaction_id = ?)", txId, txId)) {
    ctx.ledger.updateRow("match_suggestions", s.id, { status: "superseded" }, "suggestion.superseded");
    const other = s.transaction_id === txId ? s.other_transaction_id : s.transaction_id;
    const o = q.get(db, "SELECT * FROM transactions WHERE id = ?", other);
    if (s.kind === "transfer" && o && o.transfer_state === "suggested") {
      ctx.ledger.updateRow("transactions", o.id, { transfer_state: o.transfer_like ? "awaiting" : "none" }, "transfer.state_reset");
    }
  }
}

function unlink(ctx: Ctx, tx: Row) {
  const peer = q.get(ctx.ledger.db, "SELECT * FROM transactions WHERE id = ?", tx.transfer_peer_id);
  if (peer) ctx.ledger.updateRow("transactions", peer.id, { transfer_peer_id: null, transfer_state: peer.transfer_like ? "awaiting" : "none" }, "transfer.unlinked");
  ctx.ledger.updateRow("transactions", tx.id, { transfer_peer_id: null, transfer_state: "none" }, "transfer.unlinked");
}

/** Pair new transactions (and earlier ones still waiting) with their other side in another account. */
function pairTransfers(ctx: Ctx) {
  const db = ctx.ledger.db;
  const waiting = q.all(db, "SELECT id FROM transactions WHERE deleted = 0 AND transfer_state = 'awaiting'").map((r) => r.id as string);
  const ids = [...new Set([...ctx.newTx, ...ctx.changed, ...waiting])];
  for (const id of ids) {
    const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", id);
    if (!t || t.deleted || t.transfer_peer_id || !["none", "awaiting"].includes(t.transfer_state)) continue;
    if (q.get(db, "SELECT 1 FROM match_suggestions WHERE status = 'open' AND kind = 'transfer' AND (transaction_id = ? OR other_transaction_id = ?)", id, id)) continue;
    const cands = q.all(
      db,
      `SELECT t.*, a.last4 AS acct_last4, a.name AS acct_name FROM transactions t JOIN accounts a ON a.id = t.account_id
       WHERE t.deleted = 0 AND t.is_starting_balance = 0 AND t.account_id != ? AND t.amount = ? AND t.transfer_peer_id IS NULL
         AND t.transfer_state IN ('none', 'awaiting') AND t.date BETWEEN ? AND ?`,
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
        if (t.transfer_like) score += 0.15;
        if (c.transfer_like) score += 0.15;
        if (t.transfer_like || c.transfer_like) reasons.push("reads like a transfer");
        const hintT = accountHints(t.bank_description ?? "");
        const hintC = accountHints(c.bank_description ?? "");
        if ((c.acct_last4 && hintT.includes(c.acct_last4)) || (mine?.last4 && hintC.includes(mine.last4))) {
          score += 0.25;
          reasons.push("account number in description");
        }
        // "Harbor Card Payment" in checking, paying the "Harbor Rewards Card". Only when one side already reads like a
        // transfer: a card named after a store ("Amazon Visa") would otherwise pair a refund with a purchase.
        const named =
          t.transfer_like || c.transfer_like ? (namesAccount(t.bank_description ?? "", c.acct_name) ?? namesAccount(c.bank_description ?? "", mine?.name)) : null;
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

    const best = scored[0];
    if (best?.learned) {
      linkTransfer(ctx.ledger, t.id, best.c.id);
      ctx.summary.transfersAutoLinked++;
      continue;
    }
    if (best && best.score >= MATCH.transferSuggest) {
      ctx.ledger.insertRow(
        "match_suggestions",
        {
          id: ctx.ledger.id(),
          kind: "transfer",
          transaction_id: t.id,
          other_transaction_id: best.c.id,
          score: round(best.score),
          reasons: JSON.stringify(best.reasons),
          status: "open",
          batch_id: ctx.batchId,
          created_at: ctx.ledger.now(),
        },
        "suggestion.created",
      );
      for (const x of [t, best.c]) if (x.transfer_state !== "suggested") ctx.ledger.updateRow("transactions", x.id, { transfer_state: "suggested" }, "transfer.suggested");
      ctx.summary.transferSuggestions++;
      continue;
    }
    if (t.transfer_like && t.transfer_state === "none") {
      if (declinedPayee(ctx, t)) {
        // Doesn't wait, but stays 'none': it still pairs if its other side does turn up.
        if (!eventStands(ctx.ledger.db, t.id, "transfer.declined")) {
          ctx.ledger.appendEvent("transfer.declined", "transactions", t.id, { by_payee: true });
        }
        continue;
      }
      ctx.ledger.updateRow("transactions", t.id, { transfer_state: "awaiting" }, "transfer.awaiting");
      ctx.summary.awaitingTransfers++;
    }
  }
}

/** The user said an earlier row of this payee, in this account, wasn't a transfer. */
function declinedPayee(ctx: Ctx, t: Row): boolean {
  if (!t.payee_id) return false;
  return !!q.get(ctx.ledger.db, "SELECT 1 FROM transactions WHERE deleted = 0 AND payee_id = ? AND account_id = ? AND transfer_state = 'declined' AND id != ? LIMIT 1", t.payee_id, t.account_id, t.id);
}

/** Link two transactions as the two sides of one transfer. Transfers carry no category. */
export function linkTransfer(ledger: Ledger, aId: string, bId: string) {
  for (const [x, y] of [[aId, bId], [bId, aId]]) {
    ledger.updateRow("transactions", x, { transfer_peer_id: y, transfer_state: "linked", category_id: null, category_source: null, category_confidence: null }, "transaction.transfer_set");
  }
  ledger.appendEvent("transfer.linked", "transactions", aId, { a: aId, b: bId });
}

export function shift(date: string, days: number) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function dayDiff(a: string, b: string) {
  return Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86_400_000);
}

function round(n: number) {
  return Math.round(n * 1000) / 1000;
}
