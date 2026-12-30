/** A What changed tile: the largest changes and the difference. */
import { dollars, money, type ReportSettings } from "../api.ts";
import { ChangeBar } from "./ChangeBar.tsx";
import { againstWords, changeKey } from "./changes.ts";
import { useChanges } from "./useChanges.ts";

export function useChangeTile(settings: ReportSettings, seq: number, full: boolean, asOf?: string) {
  const { result, failed } = useChanges(settings, seq, asOf);
  const shown = [...(result?.categories ?? [])]
    .filter((c) => c.change !== 0)
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
    .slice(0, full ? 5 : 3);
  const largest = Math.max(0, ...shown.map((c) => Math.abs(c.change)));
  const difference = result?.totals.change ?? null;
  const body = failed ? (
    <p role="alert" className="tw:m-0 tw:text-sm tw:text-destructive">{failed}</p>
  ) : !result ? (
    <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Loading…</p>
  ) : difference === null ? (
    <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">{result.totals.now ? "Nothing to compare with" : "Nothing in these dates"}</p>
  ) : !shown.length ? (
    <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">Nothing changed</p>
  ) : (
    <ul className="tw:m-0 tw:flex tw:list-none tw:flex-col tw:gap-2 tw:p-0 tw:text-sm">
      {shown.map((c) => (
        <li key={`${c.kind}:${changeKey(c)}`} className="tw:flex tw:items-center tw:gap-3">
          <span className="tw:w-32 tw:flex-none tw:truncate">{c.name}</span>
          <span className="tw:min-w-0 tw:flex-1">
            <ChangeBar cents={c.change} largest={largest} />
          </span>
          <span className="tw:w-20 tw:flex-none tw:text-right tw:font-semibold tw:tabular-nums" title={money(c.change)}>
            {(c.change > 0 ? "+" : "") + dollars(c.change)}
          </span>
        </li>
      ))}
    </ul>
  );
  return { body, difference, result, words: againstWords(settings, result) };
}
