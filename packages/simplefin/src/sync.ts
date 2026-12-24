import type { ImportAccountBatch, ImportSummary, ImportTx, Ledger, Secrets } from "@gmoney/core";
import { claim, epochToDate, fetchAccounts, toCents, type FetchLike, type SfAccount, type SfAccountSet, type SfTransaction } from "./protocol.ts";

export const SYNC = {
  /** first sync looks back this far */
  initialDays: 90,
  /** later syncs re-fetch this much overlap, because banks backdate and rewrite pending rows */
  overlapDays: 14,
  /** SimpleFIN warns above 45 days in one request and gives nothing beyond 90, so a longer range is read in pieces */
  maxDays: 45,
  /** an account whose balance day moved on from one this close to the start may have rows before it */
  lateDays: 5,
};

export function normalizeTransaction(t: SfTransaction, today: string): ImportTx {
  const pending = t.pending === true || t.posted === 0;
  const when = pending ? t.transacted_at || t.posted || null : t.posted || t.transacted_at || null;
  return {
    externalId: t.id ?? null,
    date: when ? epochToDate(when) : today,
    amount: toCents(t.amount),
    description: (t.description || t.payee || t.memo || "").trim(),
    pending,
    raw: t,
  };
}

export function normalizeAccount(a: SfAccount) {
  return {
    externalId: a.id,
    name: a.name,
    institution: a.org?.name ?? undefined,
    balance: toCents(a.balance),
    balanceDate: a["balance-date"] ? epochToDate(a["balance-date"]) : undefined,
  };
}

/** Connect a SimpleFIN source: claim the setup token and store the access URL encrypted. */
export async function connectSimplefin(ledger: Ledger, secrets: Secrets, setupToken: string, opts: { name?: string; fetch?: FetchLike } = {}) {
  const accessUrl = await claim(setupToken, opts.fetch);
  return ledger.createDataSource("simplefin", opts.name ?? "SimpleFIN Bridge", secrets.encrypt(accessUrl));
}

export interface SyncResult {
  summary: ImportSummary | null;
  errors: string[];
  accounts: number;
  window: { start: string; end: string };
}

/**
 * Today's date on this machine's clock (the TZ setting), as YYYY-MM-DD. A sync is recorded on the day it ran where
 * the user is, not in UTC, where an evening sync in the Americas would already be tomorrow.
 */
export function localDay(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** One answer of a range read in pieces, with the day it was asked from. */
type Piece = SfAccountSet & { from: string };

/**
 * Read [from, to) in pieces SimpleFIN accepts, returned newest first. Its end-date is exclusive, so they meet without
 * overlapping. The oldest is asked first: an old range that keeps failing then costs one request a retry, not all of them.
 */
async function readRange(accessUrl: string, from: string, to: string, fetchImpl?: FetchLike): Promise<Piece[]> {
  const spans: { from: string; to: string }[] = [];
  let end = to;
  do {
    const start = later(shift(end, -SYNC.maxDays), from);
    spans.unshift({ from: start, to: end });
    end = start;
  } while (end > from);
  const pieces: Piece[] = [];
  for (const s of spans) pieces.unshift({ from: s.from, ...(await fetchAccounts(accessUrl, { startDate: s.from, endDate: s.to, pending: true, fetch: fetchImpl })) });
  return pieces;
}

/** Said when a piece left something out and SimpleFIN didn't say why. */
const LEFT_OUT = "SimpleFIN left out part of an account's history. gmoney asks for it again at the next sync.";

/**
 * One answer from several, newest first. The accounts are those of the newest, with its facts. Older pieces add their
 * rows up to the first that has a hole for the account: it isn't there, or it has no rows and the piece says something
 * the newest doesn't. `from` is the day each account was read from, and `short` says something was left out. A row is
 * left out when a newer piece had it; rows within one piece are never compared, since two alike without ids are two
 * purchases.
 */
function assemble(pieces: Piece[]) {
  const key = (t: SfTransaction) => (t.id ? `id:${t.id}` : JSON.stringify(t));
  const newest = pieces[0]!;
  const older = pieces.slice(1);
  const from = new Map<string, string>();
  let short = older.some((p) => p.accounts.some((a) => !newest.accounts.some((n) => n.id === a.id)));
  const accounts = newest.accounts.map((a) => {
    const rows = [...(a.transactions ?? [])];
    from.set(a.id, newest.from);
    for (const p of older) {
      const there = p.accounts.find((x) => x.id === a.id);
      const more = there?.transactions ?? [];
      if (!there || (!more.length && p.errors.some((e) => !newest.errors.includes(e)))) {
        short = true;
        break;
      }
      const seen = new Set(rows.map(key));
      rows.unshift(...more.filter((t) => !seen.has(key(t))));
      from.set(a.id, p.from);
    }
    return { ...a, transactions: rows };
  });
  // A message only the newest piece has, beside an account it has no rows for, is a hole there too.
  if (older.length && newest.errors.some((e) => !older.some((p) => p.errors.includes(e))) && newest.accounts.some((a) => !a.transactions?.length)) short = true;
  const errors = [...new Set(pieces.flatMap((p) => p.errors))];
  if (short && !errors.length) errors.push(LEFT_OUT);
  return { set: { errors, accounts } satisfies SfAccountSet, from, short };
}

/** Fetch from SimpleFIN and import into the ledger. `today` is injectable so tests can replay days. */
export async function syncSimplefin(
  ledger: Ledger,
  secrets: Secrets,
  dataSourceId: string,
  opts: { today?: string; fetch?: FetchLike; dryRun?: boolean; startDate?: string; onRaw?: (raw: unknown) => void } = {},
): Promise<SyncResult> {
  const ds = ledger.getDataSource(dataSourceId);
  if (!ds || ds.kind !== "simplefin") throw new Error("Not a SimpleFIN data source");
  const accessUrl = secrets.decrypt(ds.credentials);
  const today = opts.today ?? localDay();
  const lastRaw = ds.last_sync_at ? String(ds.last_sync_at).slice(0, 10) : null;
  // A last-sync date later than "today" (a clock change, or replaying past days) is ignored, and so is one whose sync
  // left something out or was followed by a failure.
  const last = lastRaw && lastRaw <= today && ledger.lastSyncComplete(dataSourceId) ? lastRaw : null;
  const oldest = shift(today, -SYNC.initialDays);
  let start = opts.startDate ?? (last ? later(shift(last, -SYNC.overlapDays), oldest) : oldest);
  const source = `simplefin:${dataSourceId}`;
  const accountOf = (a: SfAccount) => {
    const info = normalizeAccount(a);
    return ledger.ensureSourceAccount(dataSourceId, { id: info.externalId, name: info.name, institution: info.institution });
  };
  /** The day this account has to be read from, which the last sync's date doesn't show. `since` is the old balance day that asks for it. */
  const neededFrom = (a: SfAccount): { from: string; since?: string } => {
    const reported = ledger.lastReportedBalance(source, accountOf(a));
    if (!reported) return { from: oldest };
    // Its balance day has moved on from an old one: the bank was cut off, and what it kept back is older than `start`.
    const { balanceDate } = normalizeAccount(a);
    if (!reported.date || !balanceDate || balanceDate <= reported.date || shift(reported.date, -SYNC.lateDays) >= start) return { from: start };
    return { from: later(shift(reported.date, -SYNC.overlapDays), oldest), since: reported.date };
  };
  try {
    // SimpleFIN's end-date is a moment (midnight UTC of that day). Two days past the local date keeps it ahead of
    // now in every time zone, so an evening sync in the Americas doesn't stop at a midnight UTC that already passed.
    let pieces = await readRange(accessUrl, start, shift(today, 2), opts.fetch);
    const usualStart = start;
    /** Accounts read further back because they were cut off, with their old balance day. */
    const cameBack = new Map<string, string>();
    if (!opts.startDate) {
      // Every account is judged against the usual start before any of them moves it.
      const needs = pieces[0]!.accounts.map((a) => ({ id: a.id, ...neededFrom(a) }));
      for (const need of needs) {
        if (need.since && need.since < usualStart) cameBack.set(need.id, need.since);
        if (need.from < start) start = need.from;
      }
      if (start < usualStart) pieces = [...pieces, ...(await readRange(accessUrl, start, usualStart, opts.fetch))];
    }
    const { set, from, short } = assemble(pieces);
    opts.onRaw?.(set);
    const window = { start, end: today };
    let incomplete = short;
    const batches: ImportAccountBatch[] = set.accounts.map((a) => {
      const info = normalizeAccount(a);
      const transactions = a.transactions.map((t) => normalizeTransaction(t, today));
      // Some banks send the new balance a day before the rows, so one that came back with none is asked again.
      const since = cameBack.get(a.id);
      if (since && !transactions.some((t) => t.date > since && t.date < usualStart)) incomplete = true;
      return {
        accountId: accountOf(a),
        transactions,
        window: { start: from.get(a.id)!, end: today },
        balance: info.balance,
        balanceDate: info.balanceDate,
      };
    });
    const summary = ledger.importBatch({ source, accounts: batches, dryRun: opts.dryRun });
    if (set.errors.length) summary.notes.push(...set.errors.map((e) => `SimpleFIN: ${e}`));
    if (!opts.dryRun) ledger.recordSyncResult(dataSourceId, set.errors.join(" · ") || null, today, incomplete);
    return { summary, errors: set.errors, accounts: set.accounts.length, window };
  } catch (e) {
    if (!opts.dryRun) ledger.recordSyncFailure(dataSourceId, (e as Error).message);
    throw e;
  }
}

/** The later of two YYYY-MM-DD days. */
const later = (a: string, b: string) => (a > b ? a : b);

function shift(date: string, days: number) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
