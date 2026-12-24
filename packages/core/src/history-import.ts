/**
 * Bring in another app's full history of some accounts (docs/specs/2026-12-22-ynab-import). Unlike the importer, which
 * decides row by row and asks when unsure, this one has both complete lists in hand and settles pairs together. A row
 * it has seen before is left alone, a row that pairs with one in gmoney only fills what the user hasn't set, an older
 * one is added approved with the user's own past choices, and anything the bank's history doesn't have is a leftover.
 * Dates, amounts and bank descriptions of existing rows never change. Written under the actor `sync`, like every import.
 *
 * Imports Ledger as a type only; importer.ts never imports this file.
 */
import { isWaiting, WAITING_SQL } from "./transfer-wait.ts";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { reguessWaiting } from "./categorize.ts";
import { fingerprintFor } from "./importer.ts";
import { dayDiff, round, shift } from "./match.ts";
import { descriptionKey, similarity } from "./payee.ts";
import { settleProposals } from "./proposals.ts";
import { releaseSuggested } from "./retail-settle.ts";
import { isFromHistory, recomputeStartingBalance, startingBalanceCategory } from "./starting-balance.ts";
import { linkTransfer } from "./transfers.ts";
import { isTracking } from "./txquery.ts";
import { MERGE_MOVES, payeeSetByUser } from "./undo.ts";
import { addedByHistory, HISTORY_PREFIX, notUndone } from "./history-records.ts";
import { isPersonActor } from "./users.ts";
import { CommandError, type HistoryAccount, type HistoryInput, type HistoryPlan, type HistoryPlanAccount, type HistoryResult, type HistoryRow, type ImportSummary } from "./types.ts";

/** How far apart the two lists' dates may be for one transaction. */
const WINDOW = { alike: 10, byCount: 3, changed: 10, suggest: 3, transfer: 7 };
const ALIKE = 0.5;

/** What gmoney already has for one row of the history: one transaction, or the pieces of a split taken apart earlier. */
interface Existing {
  ids: string[];
  date: string;
  amount: number;
  createdAt: string;
  texts: string[];
}

type Kind =
  | { kind: "known" }
  | { kind: "matched"; txIds: string[] }
  | { kind: "changed"; earlier: string[] }
  | { kind: "older" }
  | { kind: "leftover" };

interface Sorted {
  account: HistoryAccount;
  source: string;
  rows: { row: HistoryRow; fingerprint: string; is: Kind }[];
  /** gmoney rows nothing paired with, for the duplicate question on an added row */
  unpaired: Existing[];
}

/** Read only: how each row of the history would be treated. */
export function planHistory(ledger: Ledger, input: HistoryInput): HistoryPlan {
  check(ledger, input, false);
  return { accounts: input.accounts.map((a) => counts(sortAccount(ledger.db, input.origin, a))) };
}

export function importHistory(ledger: Ledger, input: HistoryInput): HistoryResult {
  check(ledger, input, true);
  const batchId = ledger.id();
  const source = HISTORY_PREFIX + input.origin;
  const summary: ImportSummary = {
    batchId,
    dryRun: false,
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
  let plan: HistoryPlanAccount[] = [];
  let unpairedTransfers = 0;
  ledger.transaction(
    () => {
      // Sorted before anything is written, each account on its own.
      const sorted = input.accounts.map((a) => sortAccount(ledger.db, input.origin, a));
      plan = sorted.map(counts);
      q.run(ledger.db, "INSERT INTO import_batches (id, source, started_at) VALUES (?, ?, ?)", batchId, source, ledger.now());
      ledger.appendEvent("batch.started", "import_batches", batchId, { source, ...(input.label ? { file_name: input.label } : {}), ...(input.startedBy ? { started_by: input.startedBy } : {}) });

      const w: Writer = { ledger, input, batchId, summary, payees: payeeIds(ledger.db), sides: [], matched: [] };
      sorted.forEach((s, i) => writeAccount(w, s, i));
      pairSides(w);
      approveMatched(w);
      unpairedTransfers = leaveUnpaired(w);
      for (const s of sorted) startingBalance(w, s);
      learnNames(w);
      if (summary.created || summary.autoMatched) reguessWaiting(ledger);

      q.run(ledger.db, "UPDATE import_batches SET finished_at = ?, summary = ? WHERE id = ?", ledger.now(), JSON.stringify(summary), batchId);
      ledger.appendEvent("batch.finished", "import_batches", batchId, summary);
    },
    { actor: "sync", batchId },
  );
  return { accounts: plan, batchId, added: summary.created, unpairedTransfers, summary };
}

/** The account each name in an earlier import of this origin went to, from the account name its records kept. */
export function historyAccounts(db: Db, origin: string): { accountId: string; name: string }[] {
  return q.all(
    db,
    `SELECT DISTINCT account_id AS accountId, json_extract(raw, '$.account') AS name FROM imported_records
      WHERE source LIKE ? AND json_extract(raw, '$.account') IS NOT NULL ORDER BY rowid`,
    `${HISTORY_PREFIX}${origin}:%`,
  ) as { accountId: string; name: string }[];
}

// ---------- checking ----------

const isDay = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + "T12:00:00Z")) && shift(v, 0) === v;
const isCents = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v);

/** Everything wrong with the input is said before anything is written. */
function check(ledger: Ledger, input: HistoryInput, writing: boolean) {
  if (!/^[a-z0-9-]+$/.test(input.origin)) throw new CommandError("Which app is this history from?");
  if (input.leftovers !== "leave" && input.leftovers !== "review") throw new CommandError("Leave the leftovers out, or add them to review");
  const seen = new Set<string>();
  const categories = new Set(q.all(ledger.db, "SELECT id FROM categories").map((c) => c.id as string));
  const category = (c: HistoryRow["category"]) => {
    if (c?.id && !categories.has(c.id)) throw new CommandError("Unknown category");
  };
  const transfer = (to: number | null | undefined, own: number) => {
    if (to != null && (!Number.isInteger(to) || to < 0 || to >= input.accounts.length || to === own)) throw new CommandError("A transfer points at an account that isn't there");
  };
  input.accounts.forEach((a, i) => {
    if (a.accountId === null) {
      if (writing) throw new CommandError("Make the account before importing into it");
    } else {
      if (!ledger.getAccount(a.accountId)) throw new CommandError("Unknown account");
      if (seen.has(a.accountId)) throw new CommandError("Two accounts in the file go to the same account");
      seen.add(a.accountId);
    }
    if (a.startingBalance && (!isDay(a.startingBalance.date) || !isCents(a.startingBalance.amount))) throw new CommandError("The opening balance isn't a date and a whole number of cents");
    for (const r of a.rows) {
      if (!isDay(r.date)) throw new CommandError("That isn't a real date");
      if (!isCents(r.amount)) throw new CommandError("An amount is a whole number of cents");
      if (r.cleared !== "uncleared" && r.cleared !== "cleared" && r.cleared !== "reconciled") throw new CommandError("Cleared is uncleared, cleared or reconciled");
      category(r.category);
      transfer(r.transferTo, i);
      if (r.splits) {
        if (r.splits.some((s) => !isCents(s.amount))) throw new CommandError("An amount is a whole number of cents");
        if (r.splits.reduce((n, s) => n + s.amount, 0) !== r.amount) throw new CommandError("A split's parts don't add up to its amount");
        for (const s of r.splits) {
          category(s.category);
          transfer(s.transferTo, i);
        }
      }
    }
  });
}

// ---------- sorting ----------

const sameSign = (a: number, b: number) => (a < 0) === (b < 0);
const days = (a: string, b: string) => Math.abs(dayDiff(a, b));
const byAge = (a: Existing, b: Existing) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.ids[0].localeCompare(b.ids[0]);

function sortAccount(db: Db, origin: string, account: HistoryAccount): Sorted {
  const accountId = account.accountId;
  const source = `${HISTORY_PREFIX}${origin}:${accountId}`;
  // The occurrence number counts over the whole file, so the same file always gives the same keys.
  const occurrences = new Map<string, number>();
  const rows = account.rows.map((row) => {
    const key = `${row.date}|${row.amount}|${descriptionKey(row.payee)}`;
    const occ = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occ);
    const fingerprint = `${origin}:${fingerprintFor(accountId ?? "", { date: row.date, amount: row.amount, description: row.payee, pending: false }, occ)}`;
    return { row, fingerprint, is: null as Kind | null };
  });
  if (!accountId) return { account, source, rows: rows.map((r) => ({ ...r, is: { kind: "older" } })), unpaired: [] };

  const fingerprints = new Set(rows.map((r) => r.fingerprint));
  const records = q.all(
    db,
    `SELECT r.fingerprint, r.date, r.amount, r.description, r.transaction_id, t.deleted
       FROM imported_records r LEFT JOIN transactions t ON t.id = r.transaction_id WHERE r.source = ?`,
    source,
  );
  const knownPrints = new Set(records.map((r) => r.fingerprint as string));
  const knownRows = new Set(records.filter((r) => fingerprints.has(r.fingerprint)).map((r) => r.transaction_id as string));
  for (const r of rows) if (knownPrints.has(r.fingerprint)) r.is = { kind: "known" };

  const single: Existing[] = q
    .all(
      db,
      `SELECT t.id, t.date, t.amount, t.created_at, t.bank_description, p.name AS payee FROM transactions t
         LEFT JOIN payees p ON p.id = t.payee_id
        WHERE t.account_id = ? AND t.deleted = 0 AND t.pending = 0 AND t.is_starting_balance = 0`,
      accountId,
    )
    .filter((t) => !knownRows.has(t.id as string))
    .map((t) => ({
      ids: [t.id as string],
      date: t.date as string,
      amount: t.amount as number,
      createdAt: t.created_at as string,
      texts: [t.bank_description, t.payee].filter(Boolean).map((x) => descriptionKey(x as string)),
    }));

  // The pieces of a split taken apart earlier stand for one row again: their records share its fingerprint.
  const rowsOf = new Map(single.map((t) => [t.ids[0], t]));
  const grouped = new Set<string>();
  const groups: Existing[] = [];
  for (const recs of byFingerprint(records.filter((r) => rowsOf.has(r.transaction_id as string))).values()) {
    const ids = [...new Set(recs.map((r) => r.transaction_id as string))];
    if (ids.length < 2 || ids.some((id) => grouped.has(id))) continue;
    const members = ids.map((id) => rowsOf.get(id)!);
    for (const id of ids) grouped.add(id);
    groups.push({
      ids,
      date: members[0].date,
      amount: members.reduce((n, m) => n + m.amount, 0),
      createdAt: members[0].createdAt,
      texts: members.flatMap((m) => m.texts),
    });
  }
  const existing = [...single.filter((t) => !grouped.has(t.ids[0])), ...groups].sort(byAge);
  const byAmount = new Map<number, Existing[]>();
  for (const t of existing) (byAmount.get(t.amount) ?? byAmount.set(t.amount, []).get(t.amount)!).push(t);

  const used = new Set<string>();
  const taken = (t: Existing) => used.has(t.ids[0]);
  const pair = (i: number, t: Existing) => {
    rows[i].is = { kind: "matched", txIds: t.ids };
    for (const id of t.ids) used.add(id);
  };

  // 1. Alike: the same amount, close in date, and the names say so. Transfers have no name to compare.
  const alike: { i: number; t: Existing; days: number; sim: number }[] = [];
  rows.forEach((r, i) => {
    if (r.is || r.row.transferTo !== undefined) return;
    const key = descriptionKey(r.row.payee);
    for (const t of byAmount.get(r.row.amount) ?? []) {
      const apart = days(r.row.date, t.date);
      if (apart > WINDOW.alike) continue;
      const sim = Math.max(0, ...t.texts.map((x) => similarity(key, x)));
      if (sim >= ALIKE) alike.push({ i, t, days: apart, sim });
    }
  });
  alike.sort((a, b) => a.days - b.days || b.sim - a.sim || byAge(a.t, b.t) || a.i - b.i);
  for (const p of alike) if (!rows[p.i].is && !taken(p.t)) pair(p.i, p.t);

  // 2. By count: what's left, grouped by amount and nearness. Both lists claim to be everything in those days, so when a
  // group has as many rows on each side they pair off in date order, whatever their names say.
  const waiting = new Map<number, number[]>();
  rows.forEach((r, i) => {
    if (!r.is) (waiting.get(r.row.amount) ?? waiting.set(r.row.amount, []).get(r.row.amount)!).push(i);
  });
  for (const [amount, mine] of waiting) {
    const theirs = (byAmount.get(amount) ?? []).filter((t) => !taken(t));
    if (!theirs.length) continue;
    mine.sort((a, b) => rows[a].row.date.localeCompare(rows[b].row.date) || a - b);
    // Union-find over both lists: node i < mine.length is ours, the rest are gmoney's.
    const parent = Array.from({ length: mine.length + theirs.length }, (_, i) => i);
    const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
    const joined = new Set<number>();
    let start = 0;
    mine.forEach((i, m) => {
      const date = rows[i].row.date;
      while (start < theirs.length && theirs[start].date < shift(date, -WINDOW.byCount)) start++;
      for (let t = start; t < theirs.length && theirs[t].date <= shift(date, WINDOW.byCount); t++) {
        parent[root(mine.length + t)] = root(m);
        joined.add(m).add(mine.length + t);
      }
    });
    const groups = new Map<number, { mine: number[]; theirs: Existing[] }>();
    for (const n of [...joined].sort((a, b) => a - b)) {
      const g = groups.get(root(n)) ?? groups.set(root(n), { mine: [], theirs: [] }).get(root(n))!;
      if (n < mine.length) g.mine.push(mine[n]);
      else g.theirs.push(theirs[n - mine.length]);
    }
    for (const g of groups.values()) if (g.mine.length === g.theirs.length) g.mine.forEach((i, k) => pair(i, g.theirs[k]));
  }

  // 3. Changed since an earlier export: it looks like a row of this source that the file no longer has. A row this
  // file already accounts for is not one.
  const gone = [...byFingerprint(records.filter((r) => !fingerprints.has(r.fingerprint) && r.transaction_id && !r.deleted)).values()]
    .map((recs) => {
      const amounts = new Map(recs.map((r) => [r.transaction_id as string, r.amount as number]));
      return { ids: [...amounts.keys()], amount: [...amounts.values()].reduce((n, x) => n + x, 0), date: recs[0].date as string, payee: (recs[0].description as string | null) ?? "" };
    })
    .filter((g) => !g.ids.some((id) => used.has(id) || knownRows.has(id)));
  const changed: { i: number; old: (typeof gone)[number]; days: number }[] = [];
  rows.forEach((r, i) => {
    if (r.is) return;
    const key = descriptionKey(r.row.payee);
    for (const old of gone) {
      const apart = days(r.row.date, old.date);
      if (apart <= WINDOW.changed && sameSign(r.row.amount, old.amount) && similarity(key, descriptionKey(old.payee)) >= ALIKE) changed.push({ i, old, days: apart });
    }
  });
  changed.sort((a, b) => a.days - b.days || a.i - b.i);
  const asked = new Set<string>();
  for (const c of changed) {
    if (rows[c.i].is || c.old.ids.some((id) => asked.has(id))) continue;
    for (const id of c.old.ids) asked.add(id);
    // With a bank record the amount is already settled, so this is only a leftover. So is a split taken apart whose
    // pieces no longer correspond: no set of questions could put it right.
    const banked = c.old.ids.some((id) => !!q.get(db, "SELECT 1 AS x FROM imported_records WHERE transaction_id = ? AND source NOT LIKE 'history:%' AND " + notUndone("imported_records") + " LIMIT 1", id));
    const unlike = c.old.ids.length > 1 && !correspond(db, rows[c.i].row, c.old.ids);
    rows[c.i].is = banked || unlike ? { kind: "leftover" } : { kind: "changed", earlier: c.old.ids };
  }

  // 4. The rest is older than what gmoney knows of the account, or a leftover.
  const boundary = boundaryOf(db, accountId);
  for (const r of rows) if (!r.is) r.is = boundary === null || r.row.date < boundary ? { kind: "older" } : { kind: "leftover" };
  return { account, source, rows: rows as Sorted["rows"], unpaired: existing.filter((t) => !taken(t) && t.ids.length === 1) };
}

function byFingerprint(records: Row[]): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const r of records) (out.get(r.fingerprint as string) ?? out.set(r.fingerprint as string, []).get(r.fingerprint as string)!).push(r);
  return out;
}

/** Which earlier piece each piece of a row answers to: transfer to transfer, closest amount first. Null when they differ in number or kind. */
function correspond(db: Db, row: HistoryRow, earlier: string[]): string[] | null {
  const next = pieces(row);
  if (next.length !== earlier.length) return null;
  const left = earlier.map((id) => q.get(db, "SELECT id, amount, transfer_like, transfer_peer_id FROM transactions WHERE id = ?", id)!);
  const out: string[] = [];
  for (const p of next) {
    const transfer = p.transferTo !== undefined;
    const fits = left.filter((t) => !!(t.transfer_like || t.transfer_peer_id) === transfer).sort((a, b) => Math.abs(a.amount - p.amount) - Math.abs(b.amount - p.amount));
    if (!fits.length) return null;
    left.splice(left.indexOf(fits[0]), 1);
    out.push(fits[0].id as string);
  }
  return out;
}

/** The day gmoney's own knowledge of an account begins: rows before it are older. Null when it knows nothing. */
function boundaryOf(db: Db, accountId: string): string | null {
  const sb = q.get(db, "SELECT * FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId);
  if (sb && !isFromHistory(db, sb)) {
    const from = q.get(db, "SELECT starting_balance_from AS f FROM accounts WHERE id = ?", accountId)?.f as string | null | undefined;
    if (from) return from;
  }
  return (
    (q.get(
      db,
      `SELECT MIN(t.date) AS d FROM transactions t WHERE t.account_id = ? AND t.deleted = 0
         AND EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = t.id AND r.source NOT LIKE 'history:%' AND ${notUndone("r")})`,
      accountId,
    )?.d as string | null | undefined) ?? null
  );
}

function counts(s: Sorted): HistoryPlanAccount {
  const of = (kind: Kind["kind"]) => s.rows.filter((r) => r.is.kind === kind);
  return {
    older: of("older").length,
    matched: of("matched").length,
    known: of("known").length,
    changed: of("changed").length,
    leftovers: of("leftover").map(({ row }) => ({ date: row.date, payee: row.payee, amount: row.amount })),
  };
}

// ---------- writing ----------

/** One side of a transfer this import wrote. */
interface Side {
  account: number;
  to: number | null;
  txId: string;
  date: string;
  amount: number;
  /** The source gave it a category (a payment to a tracking account), which linking would clear. */
  categorized: boolean;
  /** Brought in by an earlier import: only ever linked to a side this one wrote. */
  known?: boolean;
}

interface Writer {
  ledger: Ledger;
  input: HistoryInput;
  batchId: string;
  summary: ImportSummary;
  /** payee name, lower case, to id: read once, since a long history names thousands of rows */
  payees: Map<string, string>;
  sides: Side[];
  matched: { txId: string; row: HistoryRow }[];
}

function payeeIds(db: Db): Map<string, string> {
  return new Map(q.all(db, "SELECT id, name FROM payees").map((p) => [String(p.name).toLowerCase(), p.id as string]));
}

function payeeId(w: Writer, name: string): string | null {
  const clean = name.trim();
  if (!clean) return null;
  const hit = w.payees.get(clean.toLowerCase());
  if (hit) return hit;
  const id = w.ledger.ensurePayee(clean);
  w.payees.set(clean.toLowerCase(), id);
  return id;
}

function writeAccount(w: Writer, s: Sorted, index: number) {
  const accountId = s.account.accountId!;
  const tracking = isTracking(w.ledger.db, accountId);
  const asked = new Set<string>();
  for (const r of s.rows) {
    w.summary.received++;
    const { row, is } = r;
    if (is.kind === "known") {
      w.summary.unchanged++;
      knownSides(w, s, index, row, r.fingerprint);
    } else if (is.kind === "matched") {
      if (is.txIds.length === 1) fill(w, s, index, is.txIds[0], row, r.fingerprint, tracking);
      else keepPieces(w, s, is.txIds, row, r.fingerprint);
    } else if (is.kind === "older") {
      add(w, s, index, row, r.fingerprint, tracking, true);
    } else if (is.kind === "changed") {
      // Both stand until the user says which: unapproved, with the question, whatever the leftovers answer is.
      const ids = add(w, s, index, row, r.fingerprint, tracking, tracking);
      // A split taken apart is asked about piece by piece. One row that now comes in pieces takes its non-transfer one.
      const parts = pieces(row);
      const into = is.earlier.length > 1 ? correspond(w.ledger.db, row, is.earlier)! : null;
      if (into) ids.forEach((id, i) => ask(w, id, into[i], 0.8, ["changed since an earlier import"]));
      else ask(w, ids[Math.max(0, parts.findIndex((p) => p.transferTo === undefined))], is.earlier[0], 0.8, ["changed since an earlier import"]);
    } else if (w.input.leftovers === "review") {
      const ids = add(w, s, index, row, r.fingerprint, tracking, tracking);
      const near = ids.length === 1 ? s.unpaired.find((t) => !asked.has(t.ids[0]) && t.amount === row.amount && days(t.date, row.date) <= WINDOW.suggest) : undefined;
      if (near) {
        asked.add(near.ids[0]);
        const apart = days(near.date, row.date);
        ask(w, ids[0], near.ids[0], round(0.8 - 0.05 * apart), ["same amount", ...(apart ? [`${apart} day${apart > 1 ? "s" : ""} apart`] : [])]);
      }
    }
  }
}

function ask(w: Writer, added: string, existing: string, score: number, reasons: string[]) {
  w.ledger.insertRow(
    "match_suggestions",
    { id: w.ledger.id(), kind: "duplicate", transaction_id: added, other_transaction_id: existing, score, reasons: JSON.stringify(reasons), status: "open", batch_id: w.batchId, created_at: w.ledger.now() },
    "suggestion.created",
  );
  w.summary.duplicateSuggestions++;
}

/** A row of the history as gmoney holds it: one transaction, or several when a split holds a transfer. */
interface Piece {
  amount: number;
  memo: string | null;
  category?: HistoryRow["category"];
  splits?: HistoryRow["splits"];
  transferTo?: number | null;
}

/** A split can't hold a transfer in gmoney, so each transfer part becomes a row of its own and the rest stays together. */
function pieces(row: HistoryRow): Piece[] {
  const parts = row.splits;
  if (!parts?.some((p) => p.transferTo !== undefined)) return [row];
  const out: Piece[] = parts.filter((p) => p.transferTo !== undefined).map((p) => ({ amount: p.amount, memo: p.memo ?? row.memo, category: p.category, transferTo: p.transferTo }));
  const rest = parts.filter((p) => p.transferTo === undefined);
  if (rest.length === 1) out.push({ amount: rest[0].amount, memo: rest[0].memo ?? row.memo, category: rest[0].category });
  else if (rest.length > 1) out.push({ amount: rest.reduce((n, p) => n + p.amount, 0), memo: row.memo, splits: rest });
  return out;
}

/** Add one history row. Returns the new transactions' ids. */
function add(w: Writer, s: Sorted, index: number, row: HistoryRow, fingerprint: string, tracking: boolean, approved: boolean): string[] {
  const { ledger } = w;
  const accountId = s.account.accountId!;
  return pieces(row).map((p) => {
    const id = ledger.id();
    const now = ledger.now();
    const splits = !tracking && p.splits && p.splits.length > 1 ? p.splits : undefined;
    // A split of one part is just that part's category.
    const category = tracking || splits ? null : ((p.splits?.length === 1 ? p.splits[0].category : p.category)?.id ?? null);
    ledger.insertRow(
      "transactions",
      {
        id,
        account_id: accountId,
        date: row.date,
        amount: p.amount,
        payee_id: payeeId(w, row.payee),
        category_id: category,
        category_source: category || splits ? "user" : null,
        memo: p.memo?.trim() || null,
        cleared: row.cleared,
        approved: approved ? 1 : 0,
        transfer_like: p.transferTo !== undefined ? 1 : 0,
        created_batch_id: w.batchId,
        created_at: now,
        updated_at: now,
      },
      "transaction.history_added",
    );
    for (const x of splits ?? []) insertSplit(w, id, x);
    record(w, s, row, fingerprint, id, p.amount, p.category?.text ?? null, "new");
    w.summary.created++;
    if (p.transferTo !== undefined) w.sides.push({ account: index, to: p.transferTo, txId: id, date: row.date, amount: p.amount, categorized: !!p.category?.id });
    return id;
  });
}

function insertSplit(w: Writer, txId: string, part: { amount: number; memo: string | null; category?: HistoryRow["category"] }) {
  w.ledger.insertRow("splits", { id: w.ledger.id(), transaction_id: txId, category_id: part.category?.id ?? null, amount: part.amount, memo: part.memo?.trim() || null }, "split.added");
}

function record(w: Writer, s: Sorted, row: HistoryRow, fingerprint: string, txId: string, amount: number, category: string | null, kind: "new" | "history") {
  const now = w.ledger.now();
  w.ledger.insertRow(
    "imported_records",
    {
      id: w.ledger.id(),
      source: s.source,
      external_id: null,
      account_id: s.account.accountId,
      fingerprint,
      date: row.date,
      amount,
      description: row.payee,
      raw: row.raw == null ? null : JSON.stringify(row.raw),
      transaction_id: txId,
      match_kind: kind,
      batch_id: w.batchId,
      first_seen_at: now,
      last_seen_at: now,
      source_category: category,
      category_key: w.input.origin,
    },
    "record.created",
    { transactionId: txId, matchKind: kind },
  );
}

const hasSplits = (db: Db, id: string) => !!q.get(db, "SELECT 1 AS x FROM splits WHERE transaction_id = ? LIMIT 1", id);
const openSuggestions = (db: Db, id: string) => q.all(db, "SELECT * FROM match_suggestions WHERE status = 'open' AND (transaction_id = ? OR other_transaction_id = ?)", id, id);
const current = (db: Db, id: string) => q.get(db, "SELECT * FROM transactions WHERE id = ?", id)!;

/** A row gmoney already has: take only what the user hasn't set here. */
function fill(w: Writer, s: Sorted, index: number, txId: string, row: HistoryRow, fingerprint: string, tracking: boolean) {
  const { ledger } = w;
  const db = ledger.db;
  const takesCategory = (t: Row) => !tracking && !t.transfer_peer_id && t.category_source !== "user" && (!t.approved || !t.category_id) && !hasSplits(db, txId);
  const single = row.splits?.length === 1 ? row.splits[0].category : row.category;
  const gives = !row.splits?.some((p) => p.transferTo !== undefined) && (!!single?.id || (row.splits?.length ?? 0) > 1);
  // The user's category from the source takes the place of an order's undecided suggestion, without accepting it.
  if (gives && takesCategory(current(db, txId))) releaseSuggested(ledger, txId);
  const t = current(db, txId);
  record(w, s, row, fingerprint, txId, row.amount, row.category?.text ?? null, "history");
  w.summary.autoMatched++;
  w.matched.push({ txId, row });

  const patch: Row = {};
  if (!t.transfer_peer_id && row.transferTo === undefined && !payeeSetByUser(ledger, txId)) {
    const id = payeeId(w, row.payee);
    if (id && id !== t.payee_id) patch.payee_id = id;
  }
  if (!row.memo?.trim() || t.memo) {
    // Keeps its own memo.
  } else patch.memo = row.memo.trim();

  const open = gives && takesCategory(t);
  const splits = open && row.splits && row.splits.length > 1 ? row.splits : undefined;
  if (splits) {
    for (const x of splits) insertSplit(w, txId, x);
    Object.assign(patch, { category_id: null, category_source: "user", category_confidence: null });
  } else if (open && single?.id) {
    Object.assign(patch, { category_id: single.id, category_source: "user", category_confidence: null });
  }
  // As choosing a category by hand does: a row waiting for its other side turns out not to be a transfer.
  if (patch.category_source && row.transferTo === undefined && isWaiting(t.transfer_state)) patch.transfer_state = "declined";
  // Only what really changes.
  for (const k of Object.keys(patch)) if ((patch[k] ?? null) === (t[k] ?? null)) delete patch[k];

  if (Object.keys(patch).length) {
    ledger.updateRow("transactions", txId, patch, "transaction.history_matched");
    if ("payee_id" in patch) settleProposals(ledger, txId, { how: "payee" });
    if (splits) settleProposals(ledger, txId, { how: "split", parts: splits.map((p) => ({ categoryId: p.category?.id ?? null, amount: p.amount })) });
    else if ("category_id" in patch) settleProposals(ledger, txId, { how: "categorize", categoryId: patch.category_id });
  }
  if (row.transferTo !== undefined) w.sides.push({ account: index, to: row.transferTo, txId, date: row.date, amount: row.amount, categorized: !!row.category?.id });
}

/** A split taken apart earlier, seen again with another name or date: each piece notes it, and only takes the name. */
function keepPieces(w: Writer, s: Sorted, txIds: string[], row: HistoryRow, fingerprint: string) {
  w.summary.autoMatched++;
  for (const txId of txIds) {
    const t = current(w.ledger.db, txId);
    record(w, s, row, fingerprint, txId, t.amount, null, "history");
    const id = t.transfer_peer_id || payeeSetByUser(w.ledger, txId) ? null : payeeId(w, row.payee);
    if (!id || id === t.payee_id) continue;
    w.ledger.updateRow("transactions", txId, { payee_id: id }, "transaction.history_matched");
    settleProposals(w.ledger, txId, { how: "payee" });
  }
}

/**
 * A transfer side brought in earlier, still waiting for its other side and not decided by anyone (that account was
 * skipped, say). The other side can link to it now; nothing else about it changes.
 */
function knownSides(w: Writer, s: Sorted, index: number, row: HistoryRow, fingerprint: string) {
  const db = w.ledger.db;
  const waiting = pieces(row).filter((p) => typeof p.transferTo === "number");
  if (!waiting.length) return;
  const rows = q.all(
    db,
    `SELECT DISTINCT t.id, t.date, t.amount FROM imported_records r JOIN transactions t ON t.id = r.transaction_id
      WHERE r.source = ? AND r.fingerprint = ? AND t.deleted = 0 AND t.transfer_peer_id IS NULL AND (t.transfer_state = 'none' OR t.transfer_state IN ${WAITING_SQL})
        AND t.transfer_like = 1 AND t.user_touched = 0 AND t.category_id IS NULL`,
    s.source,
    fingerprint,
  );
  for (const p of waiting) {
    const at = rows.findIndex((x) => x.amount === p.amount && !hasSplits(db, x.id as string));
    // Each waiting row stands for one part.
    const t = at < 0 ? undefined : rows.splice(at, 1)[0];
    if (t) w.sides.push({ account: index, to: p.transferTo!, txId: t.id as string, date: t.date as string, amount: p.amount, categorized: false, known: true });
  }
}

/** A payment the source gave a category stays two separate rows: linking would drop it from spending. */
function decline(w: Writer, id: string) {
  if (current(w.ledger.db, id).transfer_state !== "declined") w.ledger.updateRow("transactions", id, { transfer_state: "declined" }, "transaction.history_matched");
}

const hasTransferQuestion = (db: Db, id: string) => openSuggestions(db, id).some((x) => x.kind === "transfer");

/** Link the two sides of each transfer, closest dates first. Nothing is learned from them: the actor is `sync`. */
function pairSides(w: Writer) {
  const db = w.ledger.db;
  const key = (account: number, to: number, amount: number) => `${account}|${to}|${amount}`;
  const at = new Map<string, Side[]>();
  for (const b of w.sides) if (b.to !== null) (at.get(key(b.account, b.to, b.amount)) ?? at.set(key(b.account, b.to, b.amount), []).get(key(b.account, b.to, b.amount))!).push(b);
  const pairs: { a: Side; b: Side; days: number }[] = [];
  for (const a of w.sides) {
    if (a.to === null || a.account > a.to) continue;
    for (const b of at.get(key(a.to, a.account, -a.amount)) ?? []) if (days(a.date, b.date) <= WINDOW.transfer) pairs.push({ a, b, days: days(a.date, b.date) });
  }
  pairs.sort((x, y) => x.days - y.days || x.a.date.localeCompare(y.a.date));
  const used = new Set<Side>();
  for (const { a, b } of pairs) {
    if (used.has(a) || used.has(b) || (a.known && b.known)) continue;
    used.add(a).add(b);
    const [x, y] = [current(db, a.txId), current(db, b.txId)];
    // What gmoney already says about either row stands.
    if (x.transfer_peer_id || y.transfer_peer_id) continue;
    if (a.categorized || b.categorized) {
      if (!hasTransferQuestion(db, x.id) && !hasTransferQuestion(db, y.id)) {
        decline(w, x.id);
        decline(w, y.id);
      }
      continue;
    }
    if ([x, y].some((t) => t.transfer_state === "declined" || t.category_source === "user" || hasSplits(db, t.id))) continue;
    const questions = [...openSuggestions(db, x.id), ...openSuggestions(db, y.id)];
    const same = (s: Row) => s.kind === "transfer" && [s.transaction_id, s.other_transaction_id].sort().join() === [x.id, y.id].sort().join();
    if (questions.some((s) => !same(s))) continue;
    for (const id of new Set(questions.map((s) => s.id as string))) w.ledger.updateRow("match_suggestions", id, { status: "accepted" }, "suggestion.accepted");
    linkTransfer(w.ledger, x.id, y.id);
    w.summary.transfersAutoLinked++;
  }
}

/** Approve the matched rows that now hold the user's own answer, with nothing left to ask. A guess alone doesn't. */
function approveMatched(w: Writer) {
  const db = w.ledger.db;
  for (const { txId } of w.matched) {
    const t = current(db, txId);
    if (t.approved || t.needs_review || openSuggestions(db, txId).length) continue;
    if (!(t.category_source === "user" && t.category_id) && !t.transfer_peer_id && !hasSplits(db, txId)) continue;
    // Approving must not accept an order's match by the way.
    releaseSuggested(w.ledger, txId);
    w.ledger.updateRow("transactions", txId, { approved: 1 }, "transaction.history_matched");
    settleProposals(w.ledger, txId, { how: "approve" });
  }
}

/**
 * A side whose other side wasn't found keeps `transfer_like`, so it pairs by itself if that arrives. Not `awaiting`:
 * every sync would look at thousands of them again. Returns how many count as uncategorized until then.
 */
function leaveUnpaired(w: Writer): number {
  const db = w.ledger.db;
  let n = 0;
  for (const side of w.sides) {
    if (side.known) continue;
    const t = current(db, side.txId);
    if (t.transfer_peer_id) continue;
    if (side.categorized) {
      if (!hasTransferQuestion(db, t.id)) decline(w, t.id);
      continue;
    }
    if (!t.transfer_like) w.ledger.updateRow("transactions", t.id, { transfer_like: 1 }, "transaction.history_matched");
    if (!t.category_id && !isTracking(db, t.account_id) && !hasSplits(db, t.id)) n++;
  }
  return n;
}

/** The account's opening balance, last, so it sees every row (starting-balance.ts has the rule for the source's own). */
function startingBalance(w: Writer, s: Sorted) {
  const { ledger } = w;
  const db = ledger.db;
  const accountId = s.account.accountId!;
  const opening = s.account.startingBalance;
  const sb = q.get(db, "SELECT 1 AS x FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId);
  if (!sb) {
    if (!opening) return;
    const account = ledger.getAccount(accountId)!;
    const from = s.account.rows.reduce((d, r) => (r.date < d ? r.date : d), s.account.rows[0]?.date ?? opening.date);
    const now = ledger.now();
    ledger.insertRow(
      "transactions",
      {
        id: ledger.id(),
        account_id: accountId,
        date: shift(from, -1),
        amount: opening.amount,
        payee_id: payeeId(w, "Starting Balance"),
        category_id: startingBalanceCategory(db, account),
        category_source: "system",
        approved: 1,
        cleared: "reconciled",
        is_starting_balance: 1,
        created_batch_id: w.batchId,
        created_at: now,
        updated_at: now,
      },
      "transaction.starting_balance",
      { accountId, amount: opening.amount },
    );
    ledger.updateRow("accounts", accountId, { starting_balance_from: from }, "account.updated");
  }
  recomputeStartingBalance(ledger, accountId);
}

/**
 * A bank description that two or more matched rows all had the same payee for in the source now means that payee.
 * Written straight to the aliases: setting the payee would mark each row edited and guess again every time.
 */
function learnNames(w: Writer) {
  const db = w.ledger.db;
  const seen = new Map<string, { names: Set<string>; rows: number }>();
  for (const { txId, row } of w.matched) {
    if (row.transferTo !== undefined || !row.payee.trim()) continue;
    const t = current(db, txId);
    if (!t.bank_description || t.transfer_peer_id || t.payee_id !== payeeId(w, row.payee)) continue;
    const key = descriptionKey(t.bank_description);
    const e = seen.get(key) ?? seen.set(key, { names: new Set(), rows: 0 }).get(key)!;
    e.names.add(t.payee_id as string);
    e.rows++;
  }
  for (const [key, e] of seen) {
    if (!key || e.rows < 2 || e.names.size !== 1 || q.get(db, "SELECT 1 AS x FROM payee_aliases WHERE key = ?", key)) continue;
    const [id] = e.names;
    w.ledger.insertRow("payee_aliases", { key, payee_id: id, split_at: null }, "payee.alias_learned", { payee_id: id }, { pk: "key" });
  }
}

// ---------- undo ----------

/**
 * What people did to the row after this event. What undoing a bank import wrote on a row a history added (it stays then),
 * putting a transfer link back included, isn't a person changing it.
 */
function byPeople(db: Db, id: string, seq: number): Row[] {
  return q
    .all(
      db,
      `SELECT seq, type, actor, json_extract(data, '$.undoes') AS undoes FROM events WHERE entity_id = ? AND seq > ? AND type != 'transaction.import_undone'
         AND NOT (type = 'transfer.linked' AND json_extract(data, '$.restored') IS 1)
         AND NOT (action_id IS NULL AND type IN ('transfer.unlinked', 'transfer.state_reset', 'transfer.suggested', 'transaction.transfer_set'))`,
      id,
      seq,
    )
    .filter((e) => isPersonActor(e.actor as string));
}

/**
 * Whether a change a person made to the row after this event still stands: not one they took back, nor one that only
 * took the row along (merging or deleting its payee or category).
 */
function changeStands(db: Db, id: string, seq: number): boolean {
  const events = byPeople(db, id, seq);
  const undos = new Map<number, number[]>();
  for (const e of events) if (e.undoes) undos.set(e.undoes, [...(undos.get(e.undoes) ?? []), e.seq]);
  const stands = (s: number): boolean => !(undos.get(s) ?? []).some(stands);
  // An undo of a change made since only decides whether that change stands.
  return events.some((e) => !MERGE_MOVES.has(e.type) && !(e.undoes > seq) && stands(e.seq));
}

/**
 * Whether a row stands on an imported history alone, so undoing a bank's import leaves it: a history that hasn't been
 * undone added it, or one that has and a person's change to it stands.
 */
export function heldByHistory(db: Db, id: string): boolean {
  const by = addedByHistory(db, id);
  if (!by?.undone) return !!by;
  const last = q.get(db, "SELECT MAX(seq) AS seq FROM events WHERE batch_id = ?", by.batchId)?.seq;
  return changeStands(db, id, Number(last ?? 0));
}

/**
 * Which rows undoing a history import leaves as they are: one a person changed afterwards; one it added that anything
 * else has a record on since (a bank, which a sync wouldn't bring back, or a later import, which would take it as
 * known); and everything tied to such a row by this import, which is the other side of a transfer it linked and the
 * other pieces of a split it took apart. A kept row keeps everything the import gave it. Worked out before anything is
 * reverted.
 */
export function keptByUndo(db: Db, batch: Row, events: Row[]): (txId: string) => boolean {
  const last = events.length ? Number(events[0].seq) : 0;
  const added = new Set<string>();
  const tied = new Map<string, Set<string>>();
  const touched = new Set<string>();
  const tie = (a: string, b: string) => {
    for (const [x, y] of [[a, b], [b, a]]) (tied.get(x) ?? tied.set(x, new Set()).get(x)!).add(y);
  };
  for (const e of events) {
    const data = e.data ? JSON.parse(e.data) : null;
    if (data?.undo?.table !== "transactions") continue;
    touched.add(data.undo.id);
    if (data.undo.op === "insert") added.add(data.undo.id);
    else if (data.after?.transfer_peer_id) tie(data.undo.id, data.after.transfer_peer_id);
  }
  const pieces = new Map<string, string>();
  for (const r of q.all(db, "SELECT fingerprint, source, transaction_id FROM imported_records WHERE batch_id = ?", batch.id)) {
    const key = `${r.source}|${r.fingerprint}`;
    const first = pieces.get(key);
    if (first && first !== r.transaction_id) tie(first, r.transaction_id as string);
    else pieces.set(key, r.transaction_id as string);
  }
  const own = (id: string) =>
    // A row it only matched is reverted column by column, so any later change keeps it; one it added goes or stays whole.
    (added.has(id) ? changeStands(db, id, last) : byPeople(db, id, last).length > 0) ||
    (added.has(id) && !!q.get(db, "SELECT 1 AS x FROM imported_records WHERE transaction_id = ? AND batch_id IS NOT ? AND " + notUndone("imported_records") + " LIMIT 1", id, batch.id));
  const kept = new Set<string>();
  const spread = [...new Set([...touched, ...tied.keys()])].filter(own);
  while (spread.length) {
    const id = spread.pop()!;
    if (kept.has(id)) continue;
    kept.add(id);
    spread.push(...(tied.get(id) ?? []));
  }
  // A row this import didn't write (a question's other end) is kept when the user has since changed it.
  return (id) => kept.has(id) || (!touched.has(id) && own(id));
}
