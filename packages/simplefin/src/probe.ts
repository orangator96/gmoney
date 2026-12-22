import { localDay } from "./sync.ts";
import { epochToDate, fetchAccounts, toCents, type FetchLike, type SfAccountSet } from "./protocol.ts";

/**
 * Probe: fetch what SimpleFIN returns for your real accounts and report on its quality.
 * Run it daily and keep the raw snapshots; comparing them shows how each bank turns
 * pending rows into posted ones, which is what the matching engine has to handle.
 */

export interface AccountReport {
  id: string;
  name: string;
  institution: string;
  currency: string;
  balance: string;
  availableBalance: string | null;
  balanceDate: string | null;
  transactions: number;
  pending: number;
  earliest: string | null;
  latest: string | null;
  issues: string[];
  /** Names (never values) of fields SimpleFIN sent in the account's and its transactions' optional `extra` objects. */
  extraKeys: string[];
  transactionExtraKeys: string[];
}

export interface ProbeReport {
  fetchedAt: string;
  days: number;
  errors: string[];
  accounts: AccountReport[];
}

export async function probe(accessUrl: string, opts: { days?: number; fetch?: FetchLike; today?: string } = {}): Promise<{ report: ProbeReport; raw: SfAccountSet }> {
  const days = opts.days ?? 90;
  const today = opts.today ?? localDay();
  const start = new Date(Date.parse(today + "T12:00:00Z") - days * 86_400_000).toISOString().slice(0, 10);
  const raw = await fetchAccounts(accessUrl, { startDate: start, pending: true, fetch: opts.fetch });
  return { report: buildReport(raw, days, today), raw };
}

export function buildReport(raw: SfAccountSet, days: number, today: string): ProbeReport {
  const accounts = raw.accounts.map((a): AccountReport => {
    const txs = a.transactions ?? [];
    const issues: string[] = [];
    const dates = txs.map((t) => epochToDate((t.pending ? t.transacted_at || t.posted : t.posted) || 0)).filter((d) => d > "1971");
    const ids = new Map<string, number>();
    for (const t of txs) ids.set(t.id, (ids.get(t.id) ?? 0) + 1);
    const dupIds = [...ids.values()].filter((n) => n > 1).length;
    if (dupIds) issues.push(`${dupIds} transaction id(s) repeated within one response`);
    const blank = txs.filter((t) => !t.description?.trim()).length;
    if (blank) issues.push(`${blank} transaction(s) with no description`);
    const unreadable = txs.filter((t) => {
      try {
        toCents(t.amount);
        return false;
      } catch {
        return true;
      }
    }).length;
    if (unreadable) issues.push(`${unreadable} amount(s) could not be read`);
    const zero = txs.filter((t) => Number(t.amount) === 0).length;
    if (zero) issues.push(`${zero} zero-amount transaction(s)`);
    const future = dates.filter((d) => d > today).length;
    if (future) issues.push(`${future} transaction(s) dated in the future`);
    if (txs.length === 0) issues.push("no transactions returned in the window");
    const earliest = dates.length ? dates.reduce((m, d) => (d < m ? d : m)) : null;
    if (earliest && txs.length > 5) {
      const gap = (Date.parse(earliest) - (Date.parse(today) - days * 86_400_000)) / 86_400_000;
      if (gap > 30) issues.push(`history starts ${Math.round(gap)} days later than requested (only back to ${earliest})`);
    }
    const balanceAge = a["balance-date"] ? Math.round((Date.parse(today) - a["balance-date"] * 1000) / 86_400_000) : null;
    if (balanceAge != null && balanceAge > 3) issues.push(`balance is ${balanceAge} days old`);
    return {
      id: a.id,
      name: a.name,
      institution: a.org?.name ?? a.org?.domain ?? "unknown",
      currency: a.currency,
      balance: a.balance,
      availableBalance: a["available-balance"] ?? null,
      balanceDate: a["balance-date"] ? epochToDate(a["balance-date"]) : null,
      transactions: txs.length,
      pending: txs.filter((t) => t.pending || t.posted === 0).length,
      earliest,
      latest: dates.length ? dates.reduce((m, d) => (d > m ? d : m)) : null,
      issues,
      extraKeys: Object.keys(a.extra ?? {}).sort(),
      transactionExtraKeys: [...new Set(txs.flatMap((t) => Object.keys(t.extra ?? {})))].sort(),
    };
  });
  return { fetchedAt: new Date().toISOString(), days, errors: raw.errors ?? [], accounts };
}

export interface TransitionReport {
  account: string;
  pendingBefore: number;
  postedWithSameId: number;
  vanishedLikelyPostedWithNewId: number;
  vanishedNoMatch: number;
  amountChangedOnPost: number;
  stillPending: number;
}

/** Compare two raw snapshots (earlier, later) to see how pending rows became posted rows. */
export function compareSnapshots(earlier: SfAccountSet, later: SfAccountSet): TransitionReport[] {
  return earlier.accounts.map((a) => {
    const b = later.accounts.find((x) => x.id === a.id);
    const before = (a.transactions ?? []).filter((t) => t.pending || t.posted === 0);
    const afterTx = b?.transactions ?? [];
    const afterIds = new Map(afterTx.map((t) => [t.id, t]));
    const knownBefore = new Set((a.transactions ?? []).map((t) => t.id));
    const newPosted = afterTx.filter((t) => !knownBefore.has(t.id) && !(t.pending || t.posted === 0));
    let same = 0;
    let newId = 0;
    let none = 0;
    let changed = 0;
    let still = 0;
    for (const p of before) {
      const now = afterIds.get(p.id);
      if (now) {
        if (now.pending || now.posted === 0) still++;
        else {
          same++;
          if (now.amount !== p.amount) changed++;
        }
        continue;
      }
      const pc = Math.abs(toCents(p.amount));
      const idx = newPosted.findIndex((n) => {
        const nc = Math.abs(toCents(n.amount));
        return nc === pc || (nc > pc && nc <= pc * 1.35) || pc === 100 || pc === 10000;
      });
      if (idx >= 0) {
        newId++;
        if (newPosted[idx].amount !== p.amount) changed++;
        newPosted.splice(idx, 1);
      } else none++;
    }
    return { account: a.name, pendingBefore: before.length, postedWithSameId: same, vanishedLikelyPostedWithNewId: newId, vanishedNoMatch: none, amountChangedOnPost: changed, stillPending: still };
  });
}

export function formatReport(r: ProbeReport): string {
  const lines: string[] = [];
  lines.push(`SimpleFIN probe, last ${r.days} days`);
  if (r.errors.length) lines.push(`Errors from SimpleFIN:\n  - ${r.errors.join("\n  - ")}`);
  for (const a of r.accounts) {
    lines.push("");
    lines.push(`${a.institution} / ${a.name}  (${a.id})`);
    lines.push(`  balance ${a.balance} ${a.currency}${a.availableBalance ? `, available ${a.availableBalance}` : ""}${a.balanceDate ? `, as of ${a.balanceDate}` : ""}`);
    lines.push(`  ${a.transactions} transactions (${a.pending} pending)${a.earliest ? `, ${a.earliest} to ${a.latest}` : ""}`);
    if (a.extraKeys.length) lines.push(`  extra fields on the account: ${a.extraKeys.join(", ")}`);
    if (a.transactionExtraKeys.length) lines.push(`  extra fields on transactions: ${a.transactionExtraKeys.join(", ")}`);
    if (a.issues.length) for (const i of a.issues) lines.push(`  ! ${i}`);
    else lines.push("  no issues found");
  }
  return lines.join("\n");
}
