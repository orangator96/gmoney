import type { ImportAccountBatch, ImportSummary, ImportTx, Ledger, Secrets } from "@gmoney/core";
import { claim, epochToDate, fetchAccounts, toCents, type FetchLike, type SfAccount, type SfTransaction } from "./protocol.ts";

export const SYNC = {
  /** first sync looks back this far */
  initialDays: 90,
  /** later syncs re-fetch this much overlap, because banks backdate and rewrite pending rows */
  overlapDays: 14,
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
  const lastRaw = ds.last_sync_at && !ds.last_error ? String(ds.last_sync_at).slice(0, 10) : null;
  // A last-sync date later than "today" (a clock change, or replaying past days) is ignored.
  const last = lastRaw && lastRaw <= today ? lastRaw : null;
  const start = opts.startDate ?? shift(last ?? today, -(last ? SYNC.overlapDays : SYNC.initialDays));
  const window = { start, end: today };
  try {
    // SimpleFIN's end-date is a moment (midnight UTC of that day). Two days past the local date keeps it ahead of
    // now in every time zone, so an evening sync in the Americas doesn't stop at a midnight UTC that already passed.
    const set = await fetchAccounts(accessUrl, { startDate: start, endDate: shift(today, 2), pending: true, fetch: opts.fetch });
    opts.onRaw?.(set);
    const batches: ImportAccountBatch[] = set.accounts.map((a) => {
      const info = normalizeAccount(a);
      const accountId = ledger.ensureSourceAccount(dataSourceId, { id: info.externalId, name: info.name, institution: info.institution });
      return {
        accountId,
        transactions: (a.transactions ?? []).map((t) => normalizeTransaction(t, today)),
        window,
        balance: info.balance,
        balanceDate: info.balanceDate,
      };
    });
    const summary = ledger.importBatch({ source: `simplefin:${dataSourceId}`, accounts: batches, dryRun: opts.dryRun });
    if (set.errors.length) summary.notes.push(...set.errors.map((e) => `SimpleFIN: ${e}`));
    if (!opts.dryRun) ledger.recordSyncResult(dataSourceId, null, today);
    return { summary, errors: set.errors, accounts: set.accounts.length, window };
  } catch (e) {
    if (!opts.dryRun) ledger.recordSyncResult(dataSourceId, (e as Error).message, today);
    throw e;
  }
}

function shift(date: string, days: number) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
