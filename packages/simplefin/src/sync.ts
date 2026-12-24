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

/** Read [from, to) in pieces SimpleFIN accepts, newest first. Its end-date is exclusive, so they meet without overlapping. */
async function readRange(accessUrl: string, from: string, to: string, fetchImpl?: FetchLike): Promise<SfAccountSet[]> {
  const sets: SfAccountSet[] = [];
  let end = to;
  do {
    const start = later(shift(end, -SYNC.maxDays), from);
    sets.push(await fetchAccounts(accessUrl, { startDate: start, endDate: end, pending: true, fetch: fetchImpl }));
    end = start;
  } while (end > from);
  return sets;
}

/**
 * One answer from several, newest first. An account's facts come from the newest that has it. A row is left out when a
 * newer piece had it; rows within one piece are never compared, since two alike without ids are two purchases.
 */
function merge(sets: SfAccountSet[]): SfAccountSet {
  const key = (t: SfTransaction) => (t.id ? `id:${t.id}` : JSON.stringify(t));
  const accounts = new Map<string, SfAccount & { transactions: SfTransaction[] }>();
  for (const a of sets.flatMap((s) => s.accounts)) {
    const rows = a.transactions ?? [];
    const known = accounts.get(a.id);
    if (!known) {
      accounts.set(a.id, { ...a, transactions: [...rows] });
      continue;
    }
    const seen = new Set(known.transactions.map(key));
    known.transactions.unshift(...rows.filter((t) => !seen.has(key(t))));
  }
  return { errors: [...new Set(sets.flatMap((s) => s.errors))], accounts: [...accounts.values()] };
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
  // A last-sync date later than "today" (a clock change, or replaying past days) is ignored.
  const last = lastRaw && lastRaw <= today ? lastRaw : null;
  const oldest = shift(today, -SYNC.initialDays);
  let start = opts.startDate ?? (last ? later(shift(last, -SYNC.overlapDays), oldest) : oldest);
  const source = `simplefin:${dataSourceId}`;
  const accountOf = (a: SfAccount) => {
    const info = normalizeAccount(a);
    return ledger.ensureSourceAccount(dataSourceId, { id: info.externalId, name: info.name, institution: info.institution });
  };
  /** The day this account has to be read from, which the last sync's date doesn't show. */
  const neededFrom = (a: SfAccount) => {
    const reported = ledger.lastReportedBalance(source, accountOf(a));
    if (!reported) return oldest;
    // Its balance day has moved on from an old one: the bank was cut off, and what it kept back is older than `start`.
    const { balanceDate } = normalizeAccount(a);
    if (!reported.date || !balanceDate || balanceDate <= reported.date || shift(reported.date, -SYNC.lateDays) >= start) return start;
    return later(shift(reported.date, -SYNC.overlapDays), oldest);
  };
  try {
    // SimpleFIN's end-date is a moment (midnight UTC of that day). Two days past the local date keeps it ahead of
    // now in every time zone, so an evening sync in the Americas doesn't stop at a midnight UTC that already passed.
    let set = merge(await readRange(accessUrl, start, shift(today, 2), opts.fetch));
    if (!opts.startDate) {
      const need = set.accounts.map(neededFrom).reduce((a, b) => (a < b ? a : b), start);
      if (need < start) {
        set = merge([set, ...(await readRange(accessUrl, need, start, opts.fetch))]);
        start = need;
      }
    }
    opts.onRaw?.(set);
    const window = { start, end: today };
    const batches: ImportAccountBatch[] = set.accounts.map((a) => {
      const info = normalizeAccount(a);
      return {
        accountId: accountOf(a),
        transactions: (a.transactions ?? []).map((t) => normalizeTransaction(t, today)),
        window,
        balance: info.balance,
        balanceDate: info.balanceDate,
      };
    });
    const summary = ledger.importBatch({ source, accounts: batches, dryRun: opts.dryRun });
    if (set.errors.length) summary.notes.push(...set.errors.map((e) => `SimpleFIN: ${e}`));
    if (!opts.dryRun) ledger.recordSyncResult(dataSourceId, set.errors.join(" · ") || null, today);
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
