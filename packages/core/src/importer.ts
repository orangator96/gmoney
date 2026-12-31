import { hasOrderSuggestion } from "./retail-settle.ts";
import { createHash } from "node:crypto";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { datedByRecord, declinedDate } from "./bank-date.ts";
import { exportOf, takesText } from "./bank-text.ts";
import { ATM_PAYEE, bankPayeeName, descriptionKey, payeeNameFromDescription, readsLikeTransfer, similarity, withoutAplPay } from "./payee.ts";
import { bankPayee, categorize, nameAtmWithdrawals, categorizeMemo, type CategorizeMemo } from "./categorize.ts";
import { isTracking } from "./txquery.ts";
import { keepsSuggestion, supersedeGuess } from "./guess-rank.ts";
import { reguessTransaction } from "./import-categories.ts";
import { importedHint } from "./import-hints.ts";
import { similarModel, type SimilarModel } from "./similar.ts";
import { PAYEE_LOOKALIKE, proposeLookalike } from "./lookalike.ts";
import { dayDiff, MATCH, round, shift, statedPurchaseDay } from "./match.ts";
import { recordBankBalance } from "./bank-balances.ts";
import { adjustStartingBalance, ensureStartingBalance, recomputeStartingBalance } from "./starting-balance.ts";
import { deletedByPerson } from "./delete.ts";
import { amountChanged, pairTransfers, resting } from "./transfers.ts";
import { PayeeLookup, renamedSince } from "./payee-split.ts";
import { reopenDropped, settleProposals } from "./proposals.ts";
import { hasHistoryRecord, isHistorySource, notUndone } from "./history-records.ts";
import type { ImportOptions, ImportSummary, ImportTx } from "./types.ts";

/**
 * `imported_records` looked up by fingerprint. Left to itself SQLite takes the index on (source, external_id) for
 * `external_id IS NULL` and reads every row a source without ids ever brought, for each row of a file.
 */
const BY_FINGERPRINT = "imported_records INDEXED BY idx_records_fp";

/** A row of the account being imported; `done` once it has been read. */
interface Incoming {
  row: ImportTx;
  key: string;
  fingerprint: string;
  done: boolean;
}

interface Ctx {
  /** Records are being reread after a setting was corrected: nothing is news from the source. */
  reread?: boolean;
  ledger: Ledger;
  source: string;
  /** The column layout of the account being read, and the export that makes it (`exportOf`): what "this source already has it" means. */
  layout: string | null;
  export: string;
  /** New rows that may be another source's transaction, asked about once the whole account is read. */
  unclear: Pair[];
  /** rows and transactions this batch has asked about */
  asked: Set<string>;
  batchId: string;
  summary: ImportSummary;
  seenRecords: Set<string>;
  matchedTx: Set<string>;
  newTx: string[];
  /** payees this batch created from a bank description, with the transaction that made each (creation order) */
  newPayees: Map<string, string>;
  /** external ids present anywhere in the current response for the account being imported */
  incoming: Set<string>;
  /** the account being imported came with a window: a feed that lists what it has, not a file of some rows */
  feed?: boolean;
  /** this source's records in the account being imported that the response no longer has by id, built when first needed */
  unlisted?: Map<string, Row[]>;
  /** transactions whose bank facts changed in this batch: re-check them for transfers */
  changed: Set<string>;
  /** transactions this batch took from pending to posted, or gave a new posted amount */
  posted: Set<string>;
  /** accounts whose starting balance is worked out afresh: an undone row is back, or the bank changed a row before its coverage */
  staleBalance: Set<string>;
  /** the posted rows of the account being imported, by amount and date: what may claim a transaction later */
  claimants: Map<string, Incoming[]>;
  /** per-merchant memory of whether pending amounts change when they post */
  behavior: Map<string, { same: number; changed: number }>;
  /** the similar-rows guesser, built the first time a row needs it and kept for the batch */
  similar?: SimilarModel;
  /** accounts found to have no starting balance; taken back out when one is made (adjustStart) */
  noStart: Set<string>;
  /** payee names, and payee defaults worked out so far; `history` is emptied by every change to a row that may count */
  memo: CategorizeMemo;
  /** bank description to payee; reads the rows of split descriptions once per batch */
  lookup?: PayeeLookup;
}

function batchPayeeLookup(ctx: Ctx): PayeeLookup {
  return (ctx.lookup ??= new PayeeLookup(ctx.ledger));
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
      const ctx: Ctx = { ledger, source: opts.source, layout: null, export: opts.source, unclear: [], asked: new Set(), batchId, summary, seenRecords: new Set(), matchedTx: new Set(), newTx: [], newPayees: new Map(), incoming: new Set(), changed: new Set(), posted: new Set(), behavior: new Map(), staleBalance: new Set(), claimants: new Map(), noStart: new Set(), memo: categorizeMemo(ledger.db) };

      for (const acct of opts.accounts) {
        if (!ledger.getAccount(acct.accountId)) throw new Error(`unknown account ${acct.accountId}`);
        // Posted rows first, oldest first: a posted row should claim its pending row before
        // anything else does, and identical same-day rows get stable occurrence numbers.
        const rows = [...acct.transactions].sort((a, b) => Number(a.pending) - Number(b.pending) || a.date.localeCompare(b.date) || (a.externalId ?? "").localeCompare(b.externalId ?? ""));
        ctx.incoming = new Set(rows.map((r) => r.externalId).filter(Boolean) as string[]);
        const occurrences = new Map<string, number>();
        const newBefore = ctx.newTx.length;
        const incoming: Incoming[] = rows.map((row) => {
          const key = descriptionKey(row.description);
          const occKey = `${row.date}|${row.amount}|${key}|${row.pending ? "p" : "c"}`;
          const occ = (occurrences.get(occKey) ?? 0) + 1;
          occurrences.set(occKey, occ);
          return { row, key, fingerprint: fingerprintFor(acct.accountId, row, occ), done: false };
        });
        setExport(ctx, rows[0]?.raw);
        ctx.unclear = [];
        ctx.feed = !!acct.window;
        ctx.unlisted = undefined;
        ctx.claimants = new Map();
        for (const i of incoming) {
          if (i.row.pending) continue;
          const at = `${i.row.amount}|${i.row.date}`;
          if (!ctx.claimants.has(at)) ctx.claimants.set(at, []);
          ctx.claimants.get(at)!.push(i);
        }
        for (const item of incoming) {
          summary.received++;
          item.done = true;
          importRow(ctx, acct.accountId, item.row, item.key, item.fingerprint);
        }
        askUnclear(ctx);
        restatedRows(ctx, acct.accountId, rows, ctx.newTx.slice(newBefore));
        if (acct.window) reissuedRows(ctx, acct.accountId, acct.window, ctx.newTx.slice(newBefore));
        // After the cleanup, so a row is asked about as what it ends up: folded into, or freed of a question.
        const freed = acct.window ? cleanupPending(ctx, acct.accountId, acct.window) : [];
        askAcrossSources(ctx, acct.accountId, ctx.newTx.slice(newBefore), freed);
        if (acct.balance != null) {
          q.run(ledger.db, "UPDATE accounts SET bank_balance = ?, bank_balance_date = ? WHERE id = ?", acct.balance, acct.balanceDate ?? null, acct.accountId);
          recordBankBalance(ledger, batchId, acct.accountId, acct.balanceDate ?? null, acct.balance);
          // A balance that arrives with no rows for an account that already has history may belong
          // to a different moment than those transactions, so it isn't used to set the starting point.
          const hasHistory = !!q.get(ledger.db, "SELECT 1 FROM transactions WHERE account_id = ? LIMIT 1", acct.accountId);
          const balanceInWindow = !acct.window || !acct.balanceDate || acct.balanceDate >= acct.window.start;
          if (rows.length || (!hasHistory && balanceInWindow)) {
            ensureStartingBalance(ledger, batchId, acct.accountId, acct.balance, acct.window?.start ?? rows[0]?.date, acct.balanceDate, rows.filter((r) => !r.pending).map((r) => r.date), [...ctx.seenRecords]);
            ctx.noStart.delete(acct.accountId);
          }
        }
      }
      // After every account: a row refreshed here may since have been moved to another one.
      for (const id of ctx.staleBalance) recomputeStartingBalance(ledger, id);

      pairTransfers(ledger, batchId, [...ctx.newTx, ...ctx.changed], summary);
      proposeLookalikes(ctx);

      q.run(ledger.db, "UPDATE import_batches SET finished_at = ?, summary = ? WHERE id = ?", ledger.now(), JSON.stringify(summary), batchId);
      ledger.appendEvent("batch.finished", "import_batches", batchId, summary);
    },
    { actor: "sync", batchId, dryRun: opts.dryRun },
  );
  // Outside the batch: it renames rows other imports brought in, and undoing this one must not take that back from a row
  // approved since.
  if (!opts.dryRun) ledger.transaction(() => nameAtmWithdrawals(ledger), { actor: "sync", actionId: ledger.id() });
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
      const ctx: Ctx = { ledger, source, layout: null, export: source, unclear: [], asked: new Set(), batchId: summary.batchId, summary, seenRecords: new Set(), matchedTx: new Set(), newTx: [], newPayees: new Map(), incoming: new Set(), changed: new Set(), posted: new Set(), behavior: new Map(), staleBalance: new Set(), claimants: new Map(), noStart: new Set(), memo: categorizeMemo(ledger.db), reread: true };
      const occurrences = new Map<string, number>();
      for (const { recordId, row } of items) {
        const rec = q.get(ledger.db, "SELECT * FROM imported_records WHERE id = ? AND source = ?", recordId, source);
        // A record whose import was undone has nothing to reread: its row is hidden, or belongs to another source now.
        if (!rec || isUndone(ledger.db, rec)) continue;
        summary.received++;
        const occKey = `${rec.account_id}|${row.date}|${row.amount}|${descriptionKey(row.description)}`;
        const occ = (occurrences.get(occKey) ?? 0) + 1;
        occurrences.set(occKey, occ);
        const fingerprint = fingerprintFor(rec.account_id, row, occ);
        if (fingerprint !== rec.fingerprint) ledger.updateRow("imported_records", rec.id, { fingerprint }, "record.refingerprinted");
        setExport(ctx, row.raw);
        refreshRecord(ctx, { ...rec, fingerprint }, row);
      }
      for (const id of ctx.staleBalance) recomputeStartingBalance(ledger, id);
      pairTransfers(ledger, summary.batchId, [...ctx.newTx, ...ctx.changed], summary);
      proposeLookalikes(ctx);
      q.run(ledger.db, "UPDATE import_batches SET finished_at = ?, summary = ? WHERE id = ?", ledger.now(), JSON.stringify(summary), summary.batchId);
      ledger.appendEvent("batch.reapplied", "import_batches", summary.batchId, summary);
    },
    { actor, batchId: summary.batchId },
  );
  return summary;
}

function setExport(ctx: Ctx, raw: unknown) {
  ctx.layout = ((raw as { layout?: unknown } | null | undefined)?.layout as string | undefined) || null;
  ctx.export = exportOf(ctx.source, raw);
}

/** Whether a record is from the export being read. Another layout of a CSV counts as another source for matching. */
function sameExport(ctx: Ctx, record: Row): boolean {
  return exportOf(record.source, record.raw) === ctx.export;
}

/** One question at most for each new row and each transaction, the best fits first, and none once a later row matched it. */
function askUnclear(ctx: Ctx) {
  const open = ctx.unclear.filter((p) => !ctx.matchedTx.has(p.otherId) && !hasOpenDuplicate(ctx, p.txId));
  suggestPairs(ctx, open.sort((a, b) => b.score - a.score));
}

function importRow(ctx: Ctx, accountId: string, row: ImportTx, key: string, fingerprint: string) {
  const { ledger, source } = ctx;
  const db = ledger.db;

  // A. Seen before under the same external id: refresh it and pass bank changes through.
  if (row.externalId) {
    const rec = q.get(db, "SELECT * FROM imported_records WHERE source = ? AND external_id = ?", source, row.externalId);
    // A record whose import was undone doesn't mean "already imported".
    if (rec && !isUndone(db, rec)) {
      ctx.seenRecords.add(rec.id);
      claim(ctx, rec);
      refreshRecord(ctx, rec, row);
      return;
    }
    // A feed's same row under a new id (SimpleFIN hands them out for rows it already sent). An id some record has,
    // an undone one included, is not new. A file that lacks an id says nothing about it, so files are left out.
    const old = rec || !ctx.feed || row.pending ? undefined : unlistedRecord(ctx, accountId, row);
    if (old) {
      const raw = row.raw == null ? old.raw : JSON.stringify(row.raw);
      ledger.updateRow("imported_records", old.id, { external_id: row.externalId, raw }, "record.reissued");
      ctx.seenRecords.add(old.id);
      claim(ctx, old);
      refreshRecord(ctx, { ...old, external_id: row.externalId, raw }, row);
      return;
    }
  }

  // B. Same fingerprint already recorded for this account (same row from a source without ids,
  //    or the same row arriving through a second source). This source's own comes first, so a file finds its rows again.
  const fpRec = q.get(db, "SELECT * FROM imported_records WHERE account_id = ? AND fingerprint = ? AND gone = 0 ORDER BY source = ? AND external_id IS NULL DESC", accountId, fingerprint, source);
  if (fpRec && !ctx.seenRecords.has(fpRec.id) && (fpRec.source !== source || !fpRec.external_id)) {
    if (fpRec.source === source) {
      ctx.seenRecords.add(fpRec.id);
      claim(ctx, fpRec);
      refreshRecord(ctx, fpRec, row);
      return;
    }
    // Another source's row that this batch already matched is not this one too: keep looking, so it isn't lost.
    // A deleted row is left for now, so that a live twin is matched first (C); with none, it comes back (D).
    const gone = !!fpRec.transaction_id && !!q.get(db, "SELECT 1 FROM transactions WHERE id = ? AND deleted = 1", fpRec.transaction_id) && deletedByPerson(db, fpRec.transaction_id);
    if (!gone && (!fpRec.transaction_id || !ctx.matchedTx.has(fpRec.transaction_id))) {
      ctx.seenRecords.add(fpRec.id);
      if (!fpRec.transaction_id) return;
      const held = q.get(db, "SELECT * FROM transactions WHERE id = ?", fpRec.transaction_id)!;
      const recId = insertRecord(ctx, accountId, row, fingerprint, fpRec.transaction_id, "fingerprint", 1);
      ctx.seenRecords.add(recId);
      ctx.matchedTx.add(fpRec.transaction_id);
      // Left pending by a feed that lags the source which first had it posted: nothing else would post it. And a file's
      // record can hold a date the row didn't take, which a connected bank now says itself.
      if (!row.pending && (held.pending || (ctx.feed && held.date !== row.date && String(fpRec.source).startsWith("file:")))) applyBankUpdate(ctx, held, row);
      ctx.summary.autoMatched++;
      if (row.category) reguessIfWaiting(ctx, fpRec.transaction_id);
      return;
    }
  }

  // C. Something already in the ledger that this row probably is. A posted row may also be a purchase already here
  //    under its other date (purchaseDayMatch), which goes before a match on dates that are only near.
  const bought = row.pending ? undefined : purchaseDayMatch(ctx, accountId, row, key);
  const fit = bought?.fit && !bought.fit.tied ? bought.fit : undefined;
  const candidates = findCandidates(ctx, accountId, row, key);
  const best = candidates[0];
  const second = candidates[1];
  const interchangeable = !!second && equivalent(best.tx, second.tx);
  // Another row of this batch is dated like it, so this one doesn't take it. It stays a candidate, as a rival.
  const claimed = best?.kind === "cross-source" && !!bought?.claimed.has(best.tx.id);
  const sure = !!best && !claimed && !best.unlike && best.score >= MATCH.autoScore && (!second || interchangeable || best.score - second.score >= MATCH.uniqueMargin);
  // A row of its own from an undone import comes back (D) before any purchase day is looked at.
  const own = ownUndone(ctx, accountId, row.externalId, fingerprint);
  if (fit && !own && !(sure && (best.kind !== "cross-source" || best.tx.date === row.date))) return joinByPurchase(ctx, accountId, row, fingerprint, fit);
  if (sure) {
    const recId = insertRecord(ctx, accountId, row, fingerprint, best.tx.id, `auto:${best.kind}`, best.score);
    ctx.seenRecords.add(recId);
    ctx.matchedTx.add(best.tx.id);
    applyBankUpdate(ctx, best.tx, row, best.kind === "manual");
    ctx.summary.autoMatched++;
    if (row.category) reguessIfWaiting(ctx, best.tx.id);
    return;
  }

  // D. A row an undone import left behind: the same one comes back.
  const ownRow = own?.transaction_id ? q.get(db, "SELECT * FROM transactions WHERE id = ? AND account_id = ?", own.transaction_id, accountId) : undefined;
  // Still there, kept by another source, and nothing else matched: it is that row, not a second one.
  if (ownRow && !ownRow.deleted && !ctx.matchedTx.has(ownRow.id)) {
    // Read before the record takes the new facts. Unchanged since it was last read, it has nothing to tell the row,
    // which may have been corrected by another source since. A pending copy never takes back a posted row, and a posted
    // one posts a row that is pending, unchanged or not: an undo may have put it back.
    const changed = own!.date !== row.date || own!.amount !== row.amount || own!.description !== row.description || !!own!.pending !== row.pending;
    ctx.seenRecords.add(insertRecord(ctx, accountId, row, fingerprint, ownRow.id, "new", null));
    ctx.matchedTx.add(ownRow.id);
    if ((changed || (ownRow.pending && !row.pending)) && !(row.pending && !ownRow.pending)) applyBankUpdate(ctx, ownRow, row, false, { earlier: own!.description, earlierDate: own!.date });
    ctx.summary.autoMatched++;
    return;
  }
  // A row the person deleted, reported now by another source or by this one anew, comes back as it was.
  const ownDeleted = ownRow?.deleted && !ctx.matchedTx.has(ownRow.id) && deletedByPerson(db, ownRow.id) ? (ownRow.id as string) : undefined;
  // A live row worded unlike this one is asked about below; a deleted or undone one mustn't take the row over it
  // on wording just as unlike.
  const alike = !!best?.unlike;
  const deletedId = ownDeleted ?? deletedRow(ctx, accountId, row, key, alike);
  if (deletedId) {
    const t = bringBack(ctx, deletedId);
    ctx.seenRecords.add(insertRecord(ctx, accountId, row, fingerprint, deletedId, "new", null));
    ctx.matchedTx.add(deletedId);
    if (!(row.pending && !t.pending)) applyBankUpdate(ctx, t, row);
    ctx.summary.autoMatched++;
    return;
  }
  const back = ownRow?.deleted && !ctx.matchedTx.has(ownRow.id) ? ownRow.id : hiddenRow(ctx, accountId, row, key, alike);
  if (fit && own && !back) return joinByPurchase(ctx, accountId, row, fingerprint, fit);

  // E. A new transaction. What to ask about it: two rows fit its purchase day equally well, or the one that does is
  //    claimed by another row of this batch, or already has a row of this source that fits it less well.
  const ask = (bought?.fit?.tied ? bought.fit : undefined) ?? bought?.blocked ?? (row.pending ? undefined : takenFit(ctx, accountId, row, key));
  const txId = createTransaction(ctx, accountId, row, key, back);
  const recId = insertRecord(ctx, accountId, row, fingerprint, txId, "new", null);
  ctx.seenRecords.add(recId);
  ctx.matchedTx.add(txId);
  if (ask) suggestDuplicate(ctx, txId, ask.tx.id, ask.score, ask.reasons);
  else if (best?.kind === "cross-source") {
    for (const c of candidates) {
      if (c.kind !== "cross-source" || c.score < MATCH.suggestScore || c.tx.amount !== row.amount) continue;
      ctx.unclear.push({ txId, otherId: c.tx.id, score: c.score, reasons: c.reasons });
    }
  } else if (best && best.score >= MATCH.suggestScore) suggestDuplicate(ctx, txId, best.tx.id, best.score, best.reasons);
}

/**
 * The oldest posted record of this source that says exactly what this posted row says under an id the response no longer
 * has, on a live row nothing else in the batch matched. A pending row never takes one over: a pending row that drops out
 * goes away by itself, so a new id makes no double (one a person worked on stays and is asked about), while taking it over
 * can lose a second real charge for good. Exactly: a description that is only alike (another check number) may be another
 * purchase, which is asked about. One record per row, so two equal purchases stay two. The account's records are read
 * once per batch: a fingerprint keeps what the row said when it was first seen, so it can't find one that posted since.
 */
function unlistedRecord(ctx: Ctx, accountId: string, row: ImportTx): Row | undefined {
  const db = ctx.ledger.db;
  const facts = (date: string, amount: number, description: string) => `${date}|${amount}|${description}`;
  if (!ctx.unlisted) {
    ctx.unlisted = new Map();
    for (const r of unlistedRecords(ctx, accountId)) {
      const at = facts(r.date, r.amount, r.description ?? "");
      if (!ctx.unlisted.has(at)) ctx.unlisted.set(at, []);
      ctx.unlisted.get(at)!.push(r);
    }
  }
  const free = (ctx.unlisted.get(facts(row.date, row.amount, row.description)) ?? []).filter((r) => !ctx.seenRecords.has(r.id) && !ctx.matchedTx.has(r.transaction_id));
  const live = (r: Row) => !!q.get(db, "SELECT 1 FROM transactions WHERE id = ? AND deleted = 0", r.transaction_id);
  // A deleted row takes its new id too, or it would come back as a new one. Only one the previous answer still had: an
  // id long gone says nothing, and a second real charge of the same must come in.
  const previous = () => q.get(db, "SELECT started_at FROM import_batches WHERE source = ? AND id != ? AND undone = 0 ORDER BY started_at DESC, rowid DESC LIMIT 1", ctx.source, ctx.batchId)?.started_at as string | undefined;
  const found = free.find(live) ?? free.find((r) => deletedByPerson(db, r.transaction_id) && r.last_seen_at >= (previous() ?? ""));
  return found && q.get(db, "SELECT * FROM imported_records WHERE id = ?", found.id);
}

/**
 * This source's standing posted records in the account whose id the response doesn't have, oldest first. A row can hold two
 * of them (two rows the person said were one): only the newest stands for it, and the one it replaced is nobody's to take over.
 */
function unlistedRecords(ctx: Ctx, accountId: string): Row[] {
  return q
    .all(
      ctx.ledger.db,
      `SELECT id, external_id, transaction_id, date, amount, description, last_seen_at FROM imported_records AS r INDEXED BY idx_records_fp
        WHERE account_id = ? AND source = ? AND external_id IS NOT NULL AND gone = 0 AND pending = 0 AND transaction_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM imported_records AS n INDEXED BY idx_records_tx
                           WHERE n.transaction_id = r.transaction_id AND n.source = r.source AND n.pending = 0 AND n.gone = 0
                             AND (n.first_seen_at, n.rowid) > (r.first_seen_at, r.rowid))
        ORDER BY first_seen_at, rowid`,
      accountId,
      ctx.source,
    )
    .filter((r) => !ctx.incoming.has(r.external_id));
}

function joinByPurchase(ctx: Ctx, accountId: string, row: ImportTx, fingerprint: string, fit: PurchaseFit) {
  const recId = insertRecord(ctx, accountId, row, fingerprint, fit.tx.id, "auto:purchase-day", fit.score);
  ctx.seenRecords.add(recId);
  ctx.matchedTx.add(fit.tx.id);
  // The row ends dated the day it posted, so an earlier date never moves it back.
  if (row.date > fit.tx.date) applyBankUpdate(ctx, fit.tx, row, false, { purchaseDay: true });
  ctx.summary.autoMatched++;
  if (row.category) reguessIfWaiting(ctx, fit.tx.id);
}

function suggestDuplicate(ctx: Ctx, txId: string, otherId: string, score: number, reasons: string[]) {
  ctx.asked.add(txId).add(otherId);
  ctx.ledger.insertRow(
    "match_suggestions",
    {
      id: ctx.ledger.id(),
      kind: "duplicate",
      transaction_id: txId,
      other_transaction_id: otherId,
      score: round(score),
      reasons: JSON.stringify(reasons),
      status: "open",
      batch_id: ctx.batchId,
      created_at: ctx.ledger.now(),
    },
    "suggestion.created",
  );
  ctx.summary.duplicateSuggestions++;
}

/** A transaction a new row might be: the pairs are taken in the order given, each transaction once. */
interface Pair {
  txId: string;
  otherId: string;
  score: number;
  reasons: string[];
}

function suggestPairs(ctx: Ctx, pairs: Pair[]) {
  // One question per import for each row and transaction: accepting two about one of them would lose a purchase. One a
  // merge has answered since is free again, and an earlier import's question doesn't count: this row is asked about only now.
  const busy = (id: string) => ctx.asked.has(id) && hasOpenDuplicate(ctx, id);
  for (const p of pairs) {
    if (busy(p.txId) || busy(p.otherId)) continue;
    suggestDuplicate(ctx, p.txId, p.otherId, p.score, p.reasons);
  }
}

function hasOpenDuplicate(ctx: Ctx, txId: string): boolean {
  return !!q.get(ctx.ledger.db, "SELECT 1 FROM match_suggestions WHERE status = 'open' AND kind = 'duplicate' AND (transaction_id = ? OR other_transaction_id = ?)", txId, txId);
}

/**
 * Posted transactions of the same amount and a like description, up to `span` days from `date`, that a bank reported:
 * the same purchase as another source dates it. Without `taken`, ones this source hasn't reported and this batch hasn't
 * used; with it, ones this source already has a record on, beside another's. `history` also counts a row only an imported
 * history knows, a few days away at most, whatever its description.
 */
function otherSourceRows(ctx: Ctx, accountId: string, amount: number, date: string, key: string, span: number, { taken = false, history = false } = {}) {
  const db = ctx.ledger.db;
  const out: { tx: Row; sim: number; records: Row[] }[] = [];
  const rows = q.all(
    db,
    "SELECT * FROM transactions WHERE account_id = ? AND deleted = 0 AND is_starting_balance = 0 AND pending = 0 AND amount = ? AND date BETWEEN ? AND ?",
    accountId,
    amount,
    shift(date, -span),
    shift(date, span),
  );
  for (const tx of rows) {
    if (!taken && ctx.matchedTx.has(tx.id)) continue;
    const sim = descriptionMatch(ctx, tx, key);
    if (sim < 0.5 && !history) continue;
    const records = q.all(db, "SELECT * FROM imported_records WHERE transaction_id = ? AND " + notUndone("imported_records"), tx.id);
    const standing = records.filter((r) => !r.gone);
    const historyOnly = history && standing.length > 0 && standing.every((r) => isHistorySource(r.source)) && Math.abs(dayDiff(tx.date, date)) <= MATCH.windowCrossSource;
    // Another app's names are the person's own words, so a row only it knows needn't sound like the bank's.
    if (!historyOnly && (sim < 0.5 || !standing.some((r) => !sameExport(ctx, r) && !isHistorySource(r.source)))) continue;
    if (standing.some((r) => sameExport(ctx, r)) !== taken) continue;
    out.push({ tx, sim, records });
  }
  return out;
}

/** A purchase day counts only when it is further before the posting than the direct matching covers. */
function countedDay(day: string | null, posted: string): string | null {
  return day && dayDiff(day, posted) > MATCH.windowPurchase ? day : null;
}

/** The day a transaction posted, as far as its records say. */
function postedDay(tx: Row, records: Row[]): string {
  return [tx.date, ...postedDates(records)].sort().pop()!;
}

function postedDates(records: Row[]): string[] {
  return records.filter((r) => !r.pending && !r.gone && !isHistorySource(r.source)).map((r) => r.date);
}

/**
 * The days a transaction is known to have been bought on: the date of a pending copy (kept on its record, or in the
 * event log when the posted version kept the id and overwrote it), or the day a source states.
 */
function purchaseDays(db: Db, records: Row[], posted: string): string[] {
  const days: (string | null)[] = [];
  for (const r of records) {
    if (isHistorySource(r.source)) continue;
    if (r.pending) days.push(countedDay(r.date, posted));
    for (const e of q.all(db, "SELECT data FROM events WHERE entity_id = ? AND type = 'record.updated'", r.id)) {
      const before = JSON.parse(e.data).undo?.before;
      if (before?.pending === 1 && before.date) days.push(countedDay(before.date, posted));
    }
    days.push(countedDay(statedPurchaseDay(r.raw, r.date), r.date));
  }
  return days.filter((d): d is string => !!d);
}

function within(a: string[], b: string[]): boolean {
  return a.some((x) => b.some((y) => Math.abs(dayDiff(x, y)) <= MATCH.windowPurchase));
}

/**
 * How far a posted row is from a transaction by the day of purchase, known on at least one side. Every pair but posted
 * date against posted date, which is the direct matching.
 */
function purchaseGap(row: ImportTx, theirDates: string[], theirDays: string[]): number {
  const stated = countedDay(statedPurchaseDay(row.raw, row.date), row.date);
  const gaps = theirDays.map((d) => Math.abs(dayDiff(d, row.date)));
  if (stated) gaps.push(...[...theirDates, ...theirDays].map((d) => Math.abs(dayDiff(d, stated))));
  return Math.min(...gaps);
}

interface PurchaseFit {
  tx: Row;
  score: number;
  reasons: string[];
}

function purchaseFit(row: ImportTx, f: { tx: Row; sim: number; gap: number }): PurchaseFit {
  const days = Math.abs(dayDiff(f.tx.date, row.date));
  const reasons = ["same amount", "similar description", ...(days ? [`${days} day${days > 1 ? "s" : ""} apart`] : [])];
  return { tx: f.tx, reasons, score: Math.min(1, 0.8 + 0.2 * f.sim - 0.03 * f.gap) };
}

/**
 * A posted row of this batch, not read yet and new to this source, that is dated like the transaction: it has as good a
 * claim to it as a purchase day gives.
 */
function claimedByAnother(ctx: Ctx, accountId: string, tx: Row): boolean {
  const db = ctx.ledger.db;
  return [-1, 0, 1].some((n) =>
    (ctx.claimants.get(`${tx.amount}|${shift(tx.date, n)}`) ?? []).some((i) => {
      if (i.done || descriptionMatch(ctx, tx, i.key) < 0.5) return false;
      const rec = i.row.externalId
        ? q.get(db, "SELECT * FROM imported_records WHERE source = ? AND external_id = ?", ctx.source, i.row.externalId)
        : q.get(db, `SELECT * FROM ${BY_FINGERPRINT} WHERE source = ? AND account_id = ? AND fingerprint = ? AND external_id IS NULL AND gone = 0`, ctx.source, accountId, i.fingerprint);
      return !rec || isUndone(db, rec);
    }),
  );
}

/**
 * The transaction that is this posted row by the day of purchase. Its `fit` is `tied` when rows that differ fit equally well, so
 * it has to be asked. A transaction another row of the batch claims is in `claimed`, never matched: `blocked` is the best
 * of those, to ask about when nothing else fits.
 */
function purchaseDayMatch(ctx: Ctx, accountId: string, row: ImportTx, key: string) {
  const found: { tx: Row; sim: number; gap: number }[] = [];
  for (const c of otherSourceRows(ctx, accountId, row.amount, row.date, key, MATCH.windowPending)) {
    const gap = purchaseGap(row, [c.tx.date], purchaseDays(ctx.ledger.db, c.records, postedDay(c.tx, c.records)));
    if (gap <= MATCH.windowPurchase) found.push({ tx: c.tx, sim: c.sim, gap });
  }
  if (!found.length) return undefined;
  found.sort((a, b) => a.gap - b.gap || b.sim - a.sim || a.tx.date.localeCompare(b.tx.date));
  const claimed = new Set(found.filter((f) => claimedByAnother(ctx, accountId, f.tx)).map((f) => f.tx.id as string));
  const free = found.filter((f) => !claimed.has(f.tx.id));
  if (!free.length) return { claimed, blocked: purchaseFit(row, found[0]) };
  const tied = free.filter((f) => f.gap === free[0].gap);
  const same = (t: Row) => descriptionKey(t.bank_description ?? "");
  const interchangeable = tied.every((f) => same(f.tx) === same(free[0].tx));
  const best = interchangeable ? tied.reduce((a, b) => (b.tx.date < a.tx.date ? b : a)) : free[0];
  return { claimed, fit: { ...purchaseFit(row, best), tied: !interchangeable } };
}

/**
 * A transaction this row fits by purchase day but that already has a row of this source, which doesn't itself fit it
 * that way: matched by date alone, it may belong to another purchase, and this row be the one that goes there.
 */
function takenFit(ctx: Ctx, accountId: string, row: ImportTx, key: string): PurchaseFit | undefined {
  const db = ctx.ledger.db;
  const found: { tx: Row; sim: number; gap: number }[] = [];
  for (const c of otherSourceRows(ctx, accountId, row.amount, row.date, key, MATCH.windowPending, { taken: true })) {
    const posted = postedDay(c.tx, c.records);
    const mine = c.records.filter((r) => sameExport(ctx, r));
    const theirs = c.records.filter((r) => !sameExport(ctx, r));
    const theirDates = postedDates(theirs);
    const theirDays = purchaseDays(db, theirs, posted);
    const gap = purchaseGap(row, theirDates, theirDays);
    if (gap > MATCH.windowPurchase) continue;
    if (within(purchaseDays(db, mine, posted), [...theirDates, ...theirDays]) || within(theirDays, postedDates(mine))) continue;
    found.push({ tx: c.tx, sim: c.sim, gap });
  }
  found.sort((a, b) => a.gap - b.gap || b.sim - a.sim || a.tx.date.localeCompare(b.tx.date));
  return found.length ? purchaseFit(row, found[0]) : undefined;
}

/**
 * With no purchase day, the same amount a few days apart may be one purchase dated two ways, or two purchases. Each
 * posted row this batch made, took from pending to posted or gave a new amount is asked about, never merged. So is one left (`freed`) by
 * a question that closed because its other row went. Run after the whole account, so rows the batch matched are out.
 */
function askAcrossSources(ctx: Ctx, accountId: string, created: string[], freed: string[]) {
  const db = ctx.ledger.db;
  const createdNow = new Set(ctx.newTx);
  const pairs: (Pair & { days: number })[] = [];
  for (const id of new Set([...created, ...ctx.posted, ...freed])) {
    const t = q.get(db, "SELECT * FROM transactions WHERE id = ? AND account_id = ? AND deleted = 0 AND pending = 0", id, accountId);
    if (!t || hasOpenDuplicate(ctx, id)) continue;
    const isNew = createdNow.has(id);
    const isFreed = freed.includes(id);
    // A freed row may come from another source than this one: a row sharing one of its sources is another purchase.
    const sources = isFreed ? sourcesOf(db, id) : [];
    const key = descriptionKey(t.bank_description ?? "");
    for (const { tx, sim, records } of otherSourceRows(ctx, accountId, t.amount, t.date, key, MATCH.windowAsk, { history: true })) {
      if (records.some((r) => !r.gone && sources.includes(r.source))) continue;
      const days = Math.abs(dayDiff(tx.date, t.date));
      // A new row of the same day had its chance to match directly.
      if ((isNew && !days && !isFreed) || createdNow.has(tx.id) || askedBefore(ctx, id, tx.id)) continue;
      // Merge keeps `otherId` and gives it the facts of `txId`. A new row is folded into the one already here. A row
      // that just posted gives its posted date to the other source's row, unless the person worked on it.
      const keepT = !isNew && (!!t.user_touched || !!t.approved);
      const [txId, otherId] = keepT ? [tx.id, id] : [id, tx.id];
      const reasons = ["same amount", ...(sim >= 0.5 ? ["similar description"] : []), ...(days ? [`${days} day${days > 1 ? "s" : ""} apart`] : [])];
      pairs.push({ txId, otherId, days, score: 0.8 + 0.2 * sim - 0.03 * days, reasons });
    }
  }
  suggestPairs(ctx, pairs.sort((a, b) => a.days - b.days || b.score - a.score));
}

function sourcesOf(db: Db, txId: string): string[] {
  return q.all(db, "SELECT source FROM imported_records WHERE transaction_id = ? AND gone = 0", txId).map((r) => r.source as string);
}

/** Whether these two are asked about, or the person answered. A question that closed because a row went away doesn't count. */
function askedBefore(ctx: Ctx, a: string, b: string): boolean {
  return !!q.get(ctx.ledger.db, "SELECT 1 FROM match_suggestions WHERE kind = 'duplicate' AND status != 'superseded' AND ((transaction_id = ? AND other_transaction_id = ?) OR (transaction_id = ? AND other_transaction_id = ?))", a, b, b, a);
}

interface Candidate {
  tx: Row;
  score: number;
  kind: "manual" | "pending" | "cross-source";
  reasons: string[];
  /** another source's row worded unlike this one: asked about, never matched alone */
  unlike?: boolean;
}

function findCandidates(ctx: Ctx, accountId: string, row: ImportTx, key: string): Candidate[] {
  const db = ctx.ledger.db;
  const span = Math.max(MATCH.windowManual, MATCH.windowPending, MATCH.windowCrossSource);
  const rows = q.all(
    db,
    `SELECT * FROM transactions WHERE account_id = ? AND deleted = 0 AND is_starting_balance = 0 AND date BETWEEN ? AND ?
       AND ((amount < 0) = (? < 0)) AND created_batch_id IS NOT ?`,
    accountId,
    shift(row.date, -span),
    shift(row.date, span),
    row.amount,
    // What this batch made is in matchedTx already; a large file would otherwise read its own rows over and over.
    ctx.batchId,
  );
  const out: Candidate[] = [];
  for (const tx of rows) {
    if (ctx.matchedTx.has(tx.id)) continue;
    const records = q.all(db, "SELECT * FROM imported_records WHERE transaction_id = ? AND gone = 0", tx.id);
    const fromThisSource = records.filter((r) => sameExport(ctx, r));
    // A row typed by hand stays one until a bank's record arrives: history only says what it was.
    const fromBanks = records.filter((r) => !isHistorySource(r.source));
    let kind: Candidate["kind"];
    let window: number;
    if (fromBanks.length === 0 && tx.manual) {
      kind = "manual";
      window = MATCH.windowManual;
    } else if (!row.pending && (tx.pending || (tx.amount === row.amount && fromBanks.some((r) => !sameExport(ctx, r) && !r.pending))) && fromThisSource.length > 0 && fromThisSource.every((r) => r.pending && !ctx.seenRecords.has(r.id) && !ctx.incoming.has(r.external_id))) {
      // A pending row from this source that was not returned again: the new posted row may be it. So too when another
      // source posted it first, then only for the same amount.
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

    const sim = descriptionMatch(ctx, tx, key);
    // A changed amount only counts when the description also matches. So does a row another source already posted:
    // a dropped pending charge and a new one of the same amount may be two different shops.
    if ((base < 1 || (kind === "pending" && !tx.pending)) && sim < 0.5) continue;
    // The gap between purchase and post is expected for pending rows, so it costs less there.
    let score = base * 0.8 + 0.2 * sim - (kind === "pending" ? 0.01 : 0.03) * days;
    if (kind === "pending") score += 0.05;
    if (sim >= 0.5) reasons.push("similar description");
    if (days > 0) reasons.push(`${days} day${days > 1 ? "s" : ""} apart`);
    // Another export's posted row worded unlike this one is asked about, not merged: a shared town says little.
    const unlike = kind === "cross-source" && sim < 0.5 && !tx.pending && !row.pending && fromBanks.length > 0;
    out.push({ tx, score: Math.min(1, score), kind, reasons, unlike });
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
      const rec = q.get(db, "SELECT * FROM imported_records INDEXED BY idx_records_tx WHERE transaction_id = ? AND source = ? AND batch_id = ? AND external_id IS NULL AND match_kind = 'new'", id, ctx.source, ctx.batchId);
      const tx = rec ? q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0 AND is_starting_balance = 0", id) : null;
      return tx ? tx : null;
    })
    .filter((t): t is Row => !!t)
    .filter((t) => !hasOpenDuplicate(ctx, t.id));
  if (!fresh.length) return;
  const missing = q
    .all(
      db,
      "SELECT * FROM imported_records WHERE source = ? AND json_extract(raw, '$.layout') IS ? AND account_id = ? AND external_id IS NULL AND gone = 0 AND transaction_id IS NOT NULL AND date BETWEEN ? AND ?",
      ctx.source,
      ctx.layout,
      accountId,
      dates[0],
      dates[dates.length - 1],
    )
    .filter((r) => !ctx.seenRecords.has(r.id))
    .map((r) => ({ rec: r, tx: q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0 AND is_starting_balance = 0", r.transaction_id) }))
    .filter((m) => m.tx && !created_.has(m.tx.id) && !ctx.matchedTx.has(m.tx.id)) as { rec: Row; tx: Row }[];
  if (!missing.length) return;

  // By date, so a file that restates many rows doesn't compare every new row with every missing one.
  const onDay = new Map<string, number[]>();
  missing.forEach(({ tx }, i) => {
    const list = onDay.get(tx.date);
    if (list) list.push(i);
    else onDay.set(tx.date, [i]);
  });
  const pairs: Pair[] = [];
  for (const t of fresh) {
    const key = descriptionKey(t.bank_description ?? "");
    const near: number[] = [];
    for (let n = -MATCH.windowPending; n <= MATCH.windowPending; n++) near.push(...(onDay.get(shift(t.date, n)) ?? []));
    // In the order of `missing`: it decides between pairs that score alike.
    for (const i of near.sort((a, b) => a - b)) {
      const { tx } = missing[i];
      if ((tx.amount < 0) !== (t.amount < 0)) continue;
      const days = Math.abs(dayDiff(tx.date, t.date));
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
      if (score >= MATCH.suggestScore) pairs.push({ txId: t.id, otherId: tx.id, score, reasons });
    }
  }
  suggestPairs(ctx, pairs.sort((a, b) => b.score - a.score));
}

/**
 * A feed that gives a row a new id may change it a little at the same time, and the same purchase then comes in twice.
 * A row that is new, or that just posted (a feed that lags sends the copy as pending first), is asked about when the feed
 * no longer lists a like one it should still cover: never merged, since it may as well be a second purchase.
 */
function reissuedRows(ctx: Ctx, accountId: string, window: { start: string; end: string }, created: string[]) {
  const db = ctx.ledger.db;
  const added = created.filter((id) => !!q.get(db, "SELECT 1 FROM imported_records INDEXED BY idx_records_tx WHERE transaction_id = ? AND source = ? AND batch_id = ? AND external_id IS NOT NULL AND match_kind = 'new'", id, ctx.source, ctx.batchId));
  const fresh = [...new Set([...added, ...ctx.posted])]
    .map((id) => q.get(db, "SELECT * FROM transactions WHERE id = ? AND account_id = ? AND deleted = 0 AND pending = 0", id, accountId))
    .filter((t): t is Row => !!t && !hasOpenDuplicate(ctx, t.id));
  if (!fresh.length) return;
  const createdNow = new Set(ctx.newTx);
  const missing = unlistedRecords(ctx, accountId).filter(
    (r) => r.date >= window.start && r.date <= window.end && !ctx.seenRecords.has(r.id) && !createdNow.has(r.transaction_id) && !ctx.matchedTx.has(r.transaction_id),
  );
  const byAmount = new Map<number, Row[]>();
  for (const r of missing) {
    if (!byAmount.has(r.amount)) byAmount.set(r.amount, []);
    byAmount.get(r.amount)!.push(r);
  }
  const pairs: (Pair & { days: number })[] = [];
  for (const t of fresh) {
    const key = descriptionKey(t.bank_description ?? "");
    for (const r of byAmount.get(t.amount) ?? []) {
      const days = Math.abs(dayDiff(r.date, t.date));
      if (days > MATCH.windowCrossSource || askedBefore(ctx, t.id, r.transaction_id)) continue;
      const tx = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0 AND is_starting_balance = 0", r.transaction_id);
      const sim = tx ? descriptionMatch(ctx, tx, key) : 0;
      if (sim < 0.5) continue;
      const reasons = ["same amount", "similar description", ...(days ? [`${days} day${days > 1 ? "s" : ""} apart`] : []), "the bank no longer lists the earlier one"];
      // Merging keeps `otherId`: a row that just posted is that one when only it was worked on.
      const keepT = !createdNow.has(t.id) && (!!t.user_touched || !!t.approved) && !tx!.user_touched && !tx!.approved;
      const [txId, otherId] = keepT ? [tx!.id, t.id] : [t.id, tx!.id];
      pairs.push({ txId, otherId, days, score: 0.8 + 0.2 * sim - 0.03 * days, reasons });
    }
  }
  suggestPairs(ctx, pairs.sort((a, b) => a.days - b.days || b.score - a.score));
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

/** How like a row's description a transaction's bank text or payee is. */
function descriptionMatch(ctx: Ctx, tx: Row, key: string): number {
  return Math.max(similarity(descriptionKey(tx.bank_description ?? ""), key), payeeSimilarity(ctx, tx, key));
}

function isUndone(db: Db, rec: Row): boolean {
  return !!rec.gone && !!q.get(db, "SELECT 1 FROM import_batches WHERE id = ? AND undone = 1", rec.batch_id);
}

/**
 * A record still standing although its import was undone (its row was edited, so it was kept) is seen again: it is
 * this import's now, so the row has a live import behind it even if the edit is taken back.
 */
function claim(ctx: Ctx, rec: Row) {
  if (q.get(ctx.ledger.db, "SELECT 1 FROM import_batches WHERE id = ? AND undone = 1", rec.batch_id)) {
    ctx.ledger.updateRow("imported_records", rec.id, { batch_id: ctx.batchId }, "record.reimported");
  }
}

/** This source's record of the row from an import that was undone: by its id, else by what it looks like. */
function ownUndone(ctx: Ctx, accountId: string, externalId: string | null, fingerprint: string, txId?: string): Row | undefined {
  const db = ctx.ledger.db;
  const recs = externalId
    ? q.all(db, "SELECT * FROM imported_records WHERE source = ? AND external_id = ?", ctx.source, externalId)
    : q.all(db, `SELECT * FROM ${BY_FINGERPRINT} WHERE source = ? AND account_id = ? AND fingerprint = ? AND external_id IS NULL`, ctx.source, accountId, fingerprint);
  return recs.find((r) => isUndone(db, r) && !ctx.seenRecords.has(r.id) && (externalId || !txId || r.transaction_id === txId));
}

/** The best row the person deleted that this source has no standing record of, matched as across sources. */
function deletedRow(ctx: Ctx, accountId: string, row: ImportTx, key: string, alike: boolean): string | undefined {
  const rows = q.all(
    ctx.ledger.db,
    `SELECT * FROM transactions t WHERE account_id = ? AND deleted = 1 AND is_starting_balance = 0 AND amount = ? AND date BETWEEN ? AND ?
       AND EXISTS (SELECT 1 FROM events e WHERE e.entity_id = t.id AND e.type = 'transaction.deleted')
       AND NOT EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = t.id AND r.source = ? AND json_extract(r.raw, '$.layout') IS ? AND r.gone = 0)`,
    accountId,
    row.amount,
    shift(row.date, -MATCH.windowCrossSource),
    shift(row.date, MATCH.windowCrossSource),
    ctx.source,
    ctx.layout,
  );
  return bestHidden(ctx, rows.filter((t) => deletedByPerson(ctx.ledger.db, t.id)), row, key, alike);
}

/** The best hidden row that an undone import reported and this one probably is, matched as across sources. */
function hiddenRow(ctx: Ctx, accountId: string, row: ImportTx, key: string, alike: boolean): string | undefined {
  const rows = q.all(
    ctx.ledger.db,
    `SELECT * FROM transactions t WHERE account_id = ? AND deleted = 1 AND is_starting_balance = 0 AND amount = ? AND date BETWEEN ? AND ?
       AND EXISTS (SELECT 1 FROM imported_records r JOIN import_batches b ON b.id = r.batch_id AND b.undone = 1
                    WHERE r.transaction_id = t.id AND r.gone = 1 AND r.source NOT LIKE 'history:%')`,
    accountId,
    row.amount,
    shift(row.date, -MATCH.windowCrossSource),
    shift(row.date, MATCH.windowCrossSource),
  );
  return bestHidden(ctx, rows, row, key, alike);
}

/** The one of these hidden rows the reported row most likely is, if any is sure enough. */
function bestHidden(ctx: Ctx, rows: Row[], row: ImportTx, key: string, alike: boolean): string | undefined {
  let best: { id: string; score: number } | undefined;
  for (const tx of rows) {
    if (ctx.matchedTx.has(tx.id)) continue;
    const sim = Math.max(similarity(descriptionKey(tx.bank_description ?? ""), key), payeeSimilarity(ctx, tx, key));
    const score = 0.8 + 0.2 * sim - 0.03 * Math.abs(dayDiff(tx.date, row.date));
    if ((!alike || sim >= 0.5) && score >= MATCH.autoScore && (!best || score > best.score)) best = { id: tx.id, score };
  }
  return best?.id;
}

function insertRecord(ctx: Ctx, accountId: string, row: ImportTx, fingerprint: string, txId: string, kind: string, score: number | null): string {
  if (!row.pending) {
    const tx = q.get(ctx.ledger.db, "SELECT account_id, date, cleared FROM transactions WHERE id = ?", txId);
    if (tx && row.date > (tx.date as string)) countingDateChanged(ctx, tx);
  }
  const old = ownUndone(ctx, accountId, row.externalId, fingerprint, txId);
  const id = (old?.id as string | undefined) ?? ctx.ledger.id();
  const now = ctx.ledger.now();
  const facts: Row = {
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
      last_seen_at: now,
      source_category: row.category?.text ?? null,
      category_key: row.category?.key ?? null,
  };
  if (old) {
    // A source id is recorded once, so its undone record is the one to use again.
    ctx.ledger.updateRow("imported_records", id, { ...facts, gone: 0 }, "record.reimported");
    ctx.staleBalance.add(accountId);
  } else {
    ctx.ledger.insertRow("imported_records", { id, source: ctx.source, external_id: row.externalId, ...facts, first_seen_at: now }, "record.created", { transactionId: txId, matchKind: kind });
  }
  return id;
}

/** A row the person deleted comes back unapproved: there is news of it. Its category and split are kept. */
function bringBack(ctx: Ctx, id: string) {
  ctx.ledger.updateRow("transactions", id, { deleted: 0, approved: 0 }, "transaction.restored");
  const t = q.get(ctx.ledger.db, "SELECT * FROM transactions WHERE id = ?", id)!;
  ctx.memo.history.clear();
  ctx.changed.add(id);
  ctx.staleBalance.add(t.account_id);
  return t;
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
  if (rec.date !== row.date) countingDateChanged(ctx, tx);
  if (row.pending) {
    // A pending row the bank still returns after its posted version arrived: keep it, don't apply it.
    const posted = q.get(ctx.ledger.db, "SELECT 1 FROM imported_records WHERE transaction_id = ? AND id != ? AND pending = 0 AND gone = 0", tx.id, rec.id);
    if (posted) return;
  }
  // A row the person deleted comes back only when its charge posts or its posted amount changes. A file setting the
  // person corrected is not news from the bank.
  const deleted = !!tx.deleted && deletedByPerson(ctx.ledger.db, tx.id);
  const news = deleted && !ctx.reread && !row.pending && (!!tx.pending || (rec.amount !== row.amount && tx.amount !== row.amount));
  if (news) bringBack(ctx, tx.id);
  const back = !!tx.deleted && !tx.user_touched && !deleted;
  if (back) {
    // The row came back after we removed it (for example a pending row that reappeared).
    ctx.ledger.updateRow("transactions", tx.id, { deleted: 0 }, "transaction.restored");
    ctx.memo.history.clear();
  }
  applyBankUpdate(ctx, q.get(ctx.ledger.db, "SELECT * FROM transactions WHERE id = ?", rec.transaction_id)!, row, false, { earlier: rec.description, earlierDate: rec.date });
  // After the bank's facts: they can rename the row, which decides whether its payee question still stands.
  if (back) reopenDropped(ctx.ledger, rec.transaction_id);
  if (categoryChanged) reguessIfWaiting(ctx, rec.transaction_id);
}

/** A transaction whose record just learned its source's category: redo its guess when it is still an unapproved guess (see reguessImported). */
function reguessIfWaiting(ctx: Ctx, txId: string) {
  const db = ctx.ledger.db;
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", txId);
  if (!t || t.deleted || t.approved || t.is_starting_balance || t.transfer_peer_id || t.bank_description == null) return;
  if (t.category_source != null && t.category_source !== "imported" && t.category_source !== "similar") return;
  if (q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", txId)) return;
  reguessTransaction(ctx.ledger, t, batchSimilar(ctx), undefined, batchPayeeLookup(ctx));
}

/**
 * Whether a row takes the date an import says. A source restating its own record moves it only when that record's date
 * changed, so a date the person kept isn't set again. Another bank connection's date is the bank's word. A file's moves it
 * only when it is news: the charge posting, the purchase's posting day, or a row no bank or file has dated (typed by
 * hand, or from another app).
 */
function movesDate(ctx: Ctx, tx: Row, row: ImportTx, said: { earlierDate?: string; purchaseDay?: boolean }): boolean {
  if (tx.date === row.date) return false;
  if ((tx.pending && !row.pending) || said.purchaseDay) return true;
  if (said.earlierDate !== undefined) return said.earlierDate !== row.date;
  if (ctx.feed) return !declinedDate(ctx.ledger.db, tx.id as string, row.date);
  return !datedByRecord(ctx.ledger.db, tx.id as string, tx.date as string, notUndone("imported_records"));
}

/**
 * A record's date can count toward the starting balance without the row taking it (design/accounts.md, the counting
 * date), so the balance is worked out again. Not for a reconciled row: a locked period isn't changed unasked.
 */
function countingDateChanged(ctx: Ctx, tx: Row) {
  if (tx.cleared !== "reconciled") ctx.staleBalance.add(tx.account_id as string);
}

/** The bank owns date, amount, description and pending. The user owns everything else. */
function applyBankUpdate(ctx: Ctx, tx: Row, row: ImportTx, matchedManual = false, said: { earlier?: string; from?: string; earlierDate?: string; purchaseDay?: boolean } = {}) {
  const patch: Row = {};
  const extra: Row = {};
  if (movesDate(ctx, tx, row, said)) patch.date = row.date;
  if (tx.amount !== row.amount) patch.amount = row.amount;
  const takes =
    tx.bank_description !== row.description &&
    takesText(ctx.ledger.db, { transactionId: tx.id, held: tx.bank_description, said: row.description, from: said.from ?? exportOf(ctx.source, row.raw), earlier: said.earlier, amount: row.amount, accountType: accountType(ctx, tx.account_id) });
  if (takes) patch.bank_description = row.description;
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
    // Rows with history from another app keep the payee and category the user had there.
    // An approval covers the payee, as a merge holds too.
    if (!tx.user_touched && !tx.approved && !hasHistoryRecord(ctx.ledger.db, tx.id)) {
      // The pending description was often truncated; re-derive payee and category from the full one.
      const key = descriptionKey(row.description);
      const lookup = { id: tx.id, accountId: tx.account_id, description: row.description, date: row.date, amount: row.amount };
      const alias = batchPayeeLookup(ctx).find(lookup);
      const plain = !alias && batchPayeeLookup(ctx).heldBack(lookup) ? renamedSince(ctx.ledger.db, payeeNameFromDescription(row.description)) : null;
      const stated = alias || tx.manual ? null : bankPayeeName(row);
      const bank = stated ? bankPayee(ctx.ledger.db, stated) : null;
      const guess = categorize(ctx.ledger, { id: tx.id, description: row.description, key, payeeId: alias?.id ?? bank?.id ?? null, amount: row.amount, accountId: tx.account_id, imported: row.category ?? importedHint(ctx.ledger.db, tx.id), onePayee: alias?.split, stated: !!stated }, batchSimilar(ctx));
      // A name gmoney read from the replaced text mustn't win again for being the longer one.
      const resolved = alias ? null : resolvePayee(ctx, row.description, key, guess.payee ?? bank?.name ?? plain, tx.bank_description != null && ctx.memo.names.id(payeeNameFromDescription(tx.bank_description)) === tx.payee_id ? (tx.payee_id as string) : undefined);
      patch.payee_id = alias?.id ?? resolved!.id;
      extra.payee_by = alias ? alias.by : guess.payee ? "rule" : bank ? "bank" : "name";
      if (resolved?.created && !guess.payee && stated !== ATM_PAYEE) ctx.newPayees.set(resolved.id, tx.id);
      if (guess.ruleId && (guess.payee || guess.source === "rule")) extra.rule_id = guess.ruleId;
      if (guess.source === "similar" && !patch.transfer_like) extra.similar_count = guess.similarCount;
      // A similar-rows or imported guess never replaces Glen's model guess (its proposal stays open), unless the row
      // now reads like a transfer, which takes no guess.
      const keepsModel = !patch.transfer_like && tx.category_source === "model" && (guess.source === "similar" || guess.source === "imported");
      // A tracking row gets no guess, and keeps the one stored from before.
      if (tx.category_source !== "user" && !tx.transfer_peer_id && tx.transfer_state !== "before_history" && !keepsModel && !isTracking(ctx.ledger.db, tx.account_id) && !hasOrderSuggestion(ctx.ledger.db, tx.id) && !(!patch.transfer_like && keepsSuggestion(ctx.ledger.db, tx, guess.source))) {
        // What is written here takes a suggestion off the row, so none stays open pointing at another category.
        if (tx.category_source === "model") supersedeGuess(ctx.ledger, tx.id as string);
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
  ctx.memo.history.clear();
  if ("amount" in patch) amountChanged(ctx.ledger, tx.id);
  // A change to a row dated before the coverage, or moved there, works the starting balance out again: a difference in
  // amounts can't say what that does to it. A row typed by hand was never in a starting balance (a starting balance is as
  // of when it was entered; rows typed afterwards count on their own), so its bank matches and later bank changes leave
  // it alone, as recomputeStartingBalance does.
  if (!tx.manual) {
    const from = q.get(ctx.ledger.db, "SELECT starting_balance_from AS f FROM accounts WHERE id = ?", tx.account_id)?.f as string | null | undefined;
    if (from && (tx.date < from || (patch.date ?? tx.date) < from)) ctx.staleBalance.add(tx.account_id);
  }
  // A corrected amount is asked about like a row that just posted: it may now be what another source's row has.
  if ((tx.pending || "amount" in patch) && !row.pending) ctx.posted.add(tx.id);
  ctx.changed.add(tx.id);
  ctx.summary.updatedByBank++;
}

/**
 * `adjustStartingBalance` for one row of a batch. An account without a starting balance (every account during its first
 * import) is remembered: finding that out reads all its rows.
 */
function adjustStart(ctx: Ctx, accountId: string, date: string, delta: number) {
  if (ctx.noStart.has(accountId)) return;
  if (!q.get(ctx.ledger.db, "SELECT 1 FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId)) ctx.noStart.add(accountId);
  else adjustStartingBalance(ctx.ledger, accountId, date, delta);
}

function accountType(ctx: Ctx, accountId: string): string | null {
  return (q.get(ctx.ledger.db, "SELECT type FROM accounts WHERE id = ?", accountId)?.type as string) ?? null;
}

function createTransaction(ctx: Ctx, accountId: string, row: ImportTx, key: string, back?: string): string {
  const { ledger } = ctx;
  const id = back ?? ledger.id();
  const transferLike = readsLikeTransfer(row.description, row.amount, accountType(ctx, accountId));
  const lookup = { accountId, description: row.description, date: row.date, amount: row.amount };
  const alias = batchPayeeLookup(ctx).find(lookup);
  const plain = !alias && batchPayeeLookup(ctx).heldBack(lookup) ? renamedSince(ctx.ledger.db, payeeNameFromDescription(row.description)) : null;
  const stated = alias ? null : bankPayeeName(row);
  const bank = stated ? bankPayee(ledger.db, stated) : null;
  const guess = categorize(ledger, { description: row.description, key, payeeId: alias?.id ?? bank?.id ?? null, amount: row.amount, accountId, imported: row.category ?? null, onePayee: alias?.split, stated: !!stated, atm: bankPayeeName(row) === ATM_PAYEE }, batchSimilar(ctx), ctx.memo);
  const resolved = alias ? null : resolvePayee(ctx, row.description, key, guess.payee ?? bank?.name ?? plain);
  const payeeId = alias?.id ?? resolved!.id;
  if (resolved?.created && !guess.payee && stated !== ATM_PAYEE) ctx.newPayees.set(payeeId, id);
  const category = transferLike && guess.source !== "rule" ? null : guess.categoryId;
  const now = ledger.now();
  const fields: Row = {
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
  };
  // What the history and the change-back test read: the same for a new row and one brought back.
  const said: Row = {
    accountId,
    amount: row.amount,
    date: row.date,
    description: row.description,
    pending: row.pending ? 1 : 0,
    payee_id: payeeId,
    payee_by: alias ? alias.by : guess.payee ? "rule" : bank ? "bank" : "name",
    category_id: category,
    category_source: category ? guess.source : null,
    category_confidence: category ? guess.confidence : null,
    rule_id: guess.ruleId && (guess.payee || guess.source === "rule") ? guess.ruleId : null,
    ...(category && guess.source === "similar" ? { similar_count: guess.similarCount } : {}),
  };
  if (back) {
    // The row as a new one would be, under its old id: nothing of its earlier links or review stays.
    ledger.updateRow(
      "transactions",
      id,
      { ...fields, deleted: 0, approved: 0, manual: 0, transfer_peer_id: null, transfer_state: "none", needs_review: null, bank_conflict: null, changed_by_bank: 0 },
      "transaction.reimported",
      { extra: said },
    );
    // A category suggestion left open from before is about a category the row no longer has.
    if (!hasOrderSuggestion(ledger.db, id)) supersedeGuess(ledger, id);
    ctx.memo.history.clear();
    ctx.staleBalance.add(accountId);
  } else {
  ledger.insertRow(
      "transactions",
      { id, ...fields, created_at: now, updated_at: now },
      "transaction.imported",
      said,
    );
  }
  ctx.newTx.push(id);
  ctx.summary.created++;
  // A row brought back is counted when the account is worked out afresh.
  if (!row.pending && !back) adjustStart(ctx, accountId, row.date, row.amount);
  return id;
}

/**
 * Pick a payee: a rule's payee or the bank's own (`bankPayeeName`), else an existing payee this description is a truncated form of
 * ("LANTERN NOODLE HO" -> Lantern Noodle House) or extends ("FUEL STOP PORTLA" -> Fuel Stop),
 * else a new payee named from the cleaned description.
 */
function resolvePayee(ctx: Ctx, description: string, key: string, givenPayee: string | null, replaced?: string): { id: string; created: boolean } {
  if (givenPayee) return ensured(ctx, givenPayee);
  // Names are looked for without "AplPay", as they are made; `key` keeps it.
  const wanted = withoutAplPay(description) === description ? key : descriptionKey(withoutAplPay(description));
  if (wanted.split(" ").filter(Boolean).length >= 2) {
    let best = ctx.memo.names.alike(wanted);
    if (best && best.id === replaced && best.upper.startsWith(`${wanted} `)) best = undefined;
    // A payee named the older way, straight from this cleaned description, gives way to one already carrying
    // today's readable name ("Luna Taqueria 88" -> "Luna Taqueria"); a longer name found by prefix still wins.
    if (best && best.upper === wanted) {
      const clean = ctx.memo.names.id(payeeNameFromDescription(description));
      if (clean) return { id: clean, created: false };
    }
    if (best) return { id: best.id, created: false };
  }
  return ensured(ctx, payeeNameFromDescription(description));
}

/** `ledger.ensurePayee`, looking the name up in the batch's names instead of the table. */
function ensured(ctx: Ctx, name: string): { id: string; created: boolean } {
  const clean = name.trim();
  const existing = ctx.memo.names.id(clean);
  if (existing) return { id: existing, created: false };
  const id = ctx.ledger.id();
  ctx.ledger.insertRow("payees", { id, name: clean, created_at: ctx.ledger.now() }, "payee.created");
  return { id, created: true };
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
  const freed: string[] = [];
  if (stale.length) ctx.memo.history.clear();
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
      freed.push(...mergeInto(ctx, tx, replacement.transaction_id, replacement.id));
      continue;
    }
    if (!tx.user_touched) {
      settleProposals(ctx.ledger, tx.id, { how: "gone", by: "sync" });
      ctx.ledger.updateRow("transactions", tx.id, { deleted: 1 }, "transaction.removed", { extra: { reason: "pending_disappeared" } });
      if (tx.transfer_peer_id) unlink(ctx, tx);
      freed.push(...closeSuggestions(ctx, tx.id));
      ctx.summary.pendingRemoved++;
    } else {
      ctx.ledger.updateRow("transactions", tx.id, { needs_review: "pending_disappeared" }, "transaction.flagged");
      ctx.summary.pendingFlagged++;
    }
  }
  return freed;
}

/** Keep `keep` (its id and any user edits), take the bank facts and records of `dropId`, retire `dropId`. */
function mergeInto(ctx: Ctx, keep: Row, dropId: string, suggestionId: string): string[] {
  const db = ctx.ledger.db;
  const drop = q.get(db, "SELECT * FROM transactions WHERE id = ?", dropId)!;
  for (const r of q.all(db, "SELECT id FROM imported_records WHERE transaction_id = ?", dropId)) {
    ctx.ledger.updateRow("imported_records", r.id, { transaction_id: keep.id, match_kind: "pending-replaced" }, "record.relinked");
  }
  ctx.ledger.updateRow("match_suggestions", suggestionId, { status: "accepted" }, "suggestion.auto_accepted");
  settleProposals(ctx.ledger, dropId, { how: "gone", by: "sync" });
  ctx.ledger.updateRow("transactions", dropId, { deleted: 1 }, "transaction.merged", { extra: { into: keep.id } });
  const freed = closeSuggestions(ctx, dropId);
  ctx.newTx.splice(ctx.newTx.indexOf(dropId), 1);
  ctx.matchedTx.add(keep.id);
  ctx.summary.created--;
  ctx.summary.autoMatched++;
  // The records moved above, so the dropped row's text is from the export of the one that says it.
  const said = q.get(db, "SELECT source, raw FROM imported_records WHERE transaction_id = ? AND description = ? ORDER BY first_seen_at DESC, rowid DESC", keep.id, drop.bank_description);
  applyBankUpdate(ctx, keep, { externalId: null, date: drop.date, amount: drop.amount, description: drop.bank_description, pending: !!drop.pending }, false, { from: said ? exportOf(said.source, said.raw) : ctx.source });
  // The dropped row may have been taken out of the starting balance too.
  recomputeStartingBalance(ctx.ledger, keep.account_id as string);
  return freed;
}

/**
 * Open suggestions that involve a transaction that no longer exists are closed, and no side of a transfer question is left
 * marked as asked about. Returns the other row of each duplicate question.
 */
function closeSuggestions(ctx: Ctx, txId: string): string[] {
  const db = ctx.ledger.db;
  const freed: string[] = [];
  for (const s of q.all(db, "SELECT * FROM match_suggestions WHERE status = 'open' AND (transaction_id = ? OR other_transaction_id = ?)", txId, txId)) {
    ctx.ledger.updateRow("match_suggestions", s.id, { status: "superseded" }, "suggestion.superseded");
    const other = s.transaction_id === txId ? s.other_transaction_id : s.transaction_id;
    if (s.kind === "duplicate") freed.push(other);
    if (s.kind !== "transfer") continue;
    // The row that went too: its feed may report it again.
    for (const side of [other, txId]) {
      const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", side);
      if (t && t.transfer_state === "suggested") ctx.ledger.updateRow("transactions", t.id, resting(ctx.ledger.db, t), "transfer.state_reset");
    }
  }
  return freed;
}

function unlink(ctx: Ctx, tx: Row) {
  const peer = q.get(ctx.ledger.db, "SELECT * FROM transactions WHERE id = ?", tx.transfer_peer_id);
  if (peer) ctx.ledger.updateRow("transactions", peer.id, { transfer_peer_id: null, ...resting(ctx.ledger.db, peer) }, "transfer.unlinked");
  ctx.ledger.updateRow("transactions", tx.id, { transfer_peer_id: null, transfer_state: "none" }, "transfer.unlinked");
}
