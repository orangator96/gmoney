import { toEpoch } from "./dates.ts";
import type { Scenario, SfAccountSet, SfTransaction, SourceRow } from "./types.ts";

export function rowVisibleOn(row: SourceRow, day: string): boolean {
  return row.visibleFrom <= day && (row.visibleUntil === null || day < row.visibleUntil);
}

/**
 * What a SimpleFIN server would return for this scenario if asked on `day`,
 * following the protocol's /accounts query options.
 */
export function snapshot(
  scenario: Scenario,
  day: string,
  opts: { startDate?: string; endDate?: string; pending?: boolean; balancesOnly?: boolean; accountIds?: string[] } = {},
): SfAccountSet {
  const accounts = scenario.accounts
    .filter((a) => !opts.accountIds || opts.accountIds.includes(a.id))
    .map((a) => {
      const visible = scenario.rows.filter((r) => r.accountId === a.id && rowVisibleOn(r, day));
      const posted = visible.filter((r) => !r.pending).reduce((sum, r) => sum + r.amount, 0);
      const pendingSum = visible.filter((r) => r.pending).reduce((sum, r) => sum + r.amount, 0);
      const balance = a.openingBalance + posted;
      const txs: SfTransaction[] = opts.balancesOnly
        ? []
        : visible
            .filter((r) => (opts.pending ?? false) || !r.pending)
            .filter((r) => !opts.startDate || r.date >= opts.startDate)
            .filter((r) => !opts.endDate || r.date < opts.endDate)
            .sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0))
            .map((r) =>
              r.pending
                ? { id: r.id, posted: 0, amount: money(r.amount), description: r.description, pending: true, transacted_at: toEpoch(r.date) }
                : { id: r.id, posted: toEpoch(r.date), amount: money(r.amount), description: r.description },
            );
      return {
        org: { domain: a.org.domain, name: a.org.name, "sfin-url": "https://sfin.example/simplefin" },
        id: a.id,
        name: a.name,
        currency: a.currency,
        balance: money(balance),
        "available-balance": money(balance + pendingSum),
        "balance-date": toEpoch(day),
        transactions: txs,
      };
    });
  return { errors: [], accounts };
}

/** Signed cents -> SimpleFIN's decimal string ("-12.30"). */
export function money(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function describe(scenario: Scenario) {
  const byKind: Record<string, number> = {};
  for (const t of scenario.truth) byKind[t.kind] = (byKind[t.kind] ?? 0) + 1;
  return {
    name: scenario.name,
    days: Math.round((Date.parse(scenario.endDate) - Date.parse(scenario.startDate)) / 86_400_000) + 1,
    accounts: scenario.accounts.length,
    truthTransactions: scenario.truth.length,
    sourceRows: scenario.rows.length,
    pendingRows: scenario.rows.filter((r) => r.pending).length,
    byKind,
    tags: scenario.tags,
  };
}
