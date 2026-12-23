import { Fragment, useState, type ReactNode } from "react";
import { dollars, money, type DayRange, type MoneyReport, type ReportLine, type TxQuery } from "../api.ts";
import { Icon } from "../Icons.tsx";
import { cn } from "../ui/cn.ts";
import { columnLabel } from "./labels.ts";

/** The list behind a number: what Transactions is filtered to. */
export interface ReportList extends DayRange {
  accountIds: string[];
  categoryIds?: string[];
  counted: NonNullable<TxQuery["counted"]>;
  exactCategory?: boolean;
}

type Side = "in" | "out";
type Filter = Pick<ReportList, "categoryIds" | "exactCategory" | "counted"> & { accountIds?: string[] };

/** One amount, in whole dollars, that opens its rows. */
function Amount(p: { cents: number; what: string; open: () => void; strong?: boolean }) {
  if (p.cents === 0) return <span className="tw:text-muted-foreground">–</span>;
  return (
    <button
      type="button"
      className={cn("tw:m-0 tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:text-foreground tw:tabular-nums tw:hover:underline tw:pointer-coarse:min-h-11", p.strong && "tw:font-semibold")}
      title={money(p.cents)}
      aria-label={`${p.what}: ${money(p.cents)}`}
      onClick={p.open}
    >
      {dollars(p.cents)}
    </button>
  );
}

const CELL = "tw:border-t tw:border-b-0 tw:border-border tw:px-2 tw:py-1 tw:align-middle tw:text-sm tw:whitespace-nowrap tw:h-8";

/**
 * Money in, money out by category, and the difference. The columns are months, or years past 12 months. With one column
 * each category has a bar; on a phone (`totals`) only the range's amount shows.
 */
export function ReportTable({ report, totals, openList }: { report: MoneyReport; totals?: boolean; openList: (l: ReportList) => void }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // The server cuts the columns into years once the range touches more than twelve months.
  const months = (Number(report.to.slice(0, 4)) - Number(report.from.slice(0, 4))) * 12 + Number(report.to.slice(5, 7)) - Number(report.from.slice(5, 7)) + 1;
  const byYear = months > 12;
  const single = !totals && report.columns.length === 1;
  const columns = totals || single ? [] : report.columns;
  const names = columns.map((c) => columnLabel(c, report.columns, byYear));
  const largest = Math.max(1, ...[report.out.uncategorized, ...report.out.categories, ...report.out.tracking].map((l) => l?.total ?? 0));

  const cells = (what: string, line: { amounts: number[]; total: number }, filter: Filter, strong?: boolean): ReactNode => {
    // A report about one category lists only its rows, whichever number was pressed.
    const list = (range: DayRange): ReportList => ({ accountIds: report.accountIds, ...(report.categoryId ? { categoryIds: [report.categoryId] } : {}), ...filter, from: range.from, to: range.to });
    return (
      <>
        {columns.map((c, i) => (
          <td key={c.from} className={cn(CELL, "tw:text-right")}>
            <Amount cents={line.amounts[i]!} what={`${what}, ${names[i]}`} strong={strong} open={() => openList(list(c))} />
          </td>
        ))}
        <td className={cn(CELL, "tw:pr-4 tw:text-right")}>
          <Amount cents={line.total} what={what} strong open={() => openList(list(report))} />
        </td>
      </>
    );
  };

  const row = (key: string, label: ReactNode, what: string, line: { amounts: number[]; total: number }, filter: Filter, opts: { depth?: number; strong?: boolean; bar?: Side } = {}) => (
    <tr key={key}>
      <th scope="row" className={cn(CELL, "tw:text-left", opts.strong ? "tw:font-semibold" : "tw:font-normal")} style={{ paddingLeft: 16 + (opts.depth ?? 0) * 24 }}>
        {label}
      </th>
      {single && (
        <td className={CELL} aria-hidden="true">
          {opts.bar && line.total > 0 && <span className={cn("tw:block tw:h-3 tw:rounded-r-[4px]", opts.bar === "out" ? "tw:bg-spend" : "tw:bg-success")} style={{ width: `${Math.min(1, line.total / largest) * 100}%` }} />}
        </td>
      )}
      {cells(what, line, filter, opts.strong)}
    </tr>
  );

  const name = (text: ReactNode) => <span className="tw:pl-5">{text}</span>;

  // In a report about one category, the rows above it hold only its money, so their lists are its rows too.
  const above = new Set<string>();
  const parentOf = new Map(report.out.categories.map((c) => [c.id!, c.parentId]));
  for (let id = report.categoryId && parentOf.get(report.categoryId); id && !above.has(id); id = parentOf.get(id) ?? null) above.add(id);

  const categories = (side: Side, parentId: string | null, depth: number): ReactNode =>
    report[side].categories
      .filter((c) => c.parentId === parentId)
      .map((c: ReportLine) => {
        const id = c.id!;
        const nested = !!c.own;
        const shown = nested && open.has(id);
        const toggle = () => setOpen((s) => new Set(s.has(id) ? [...s].filter((x) => x !== id) : [...s, id]));
        const label = nested ? (
          <button type="button" aria-expanded={shown} className="tw:m-0 tw:flex tw:cursor-pointer tw:items-center tw:gap-1 tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:text-foreground tw:pointer-coarse:min-h-11" onClick={toggle}>
            <Icon name={shown ? "chevronDown" : "chevronRight"} size={16} />
            {c.name}
          </button>
        ) : (
          name(c.name)
        );
        return (
          <Fragment key={id}>
            {row(id, label, c.name, c, { categoryIds: [above.has(id) ? report.categoryId! : id], counted: side }, { depth, bar: side })}
            {shown && categories(side, id, depth + 1)}
            {shown && c.own!.amounts.some(Boolean) && row(`${id}:own`, name(`${c.name}, other`), `${c.name}, other`, c.own!, { categoryIds: [id], exactCategory: true, counted: side }, { depth: depth + 1, bar: side })}
          </Fragment>
        );
      });

  const tracking = (side: Side) =>
    report[side].tracking.length > 0 && (
      <>
        <tr>
          <th scope="rowgroup" colSpan={columns.length + (single ? 3 : 2)} className={cn(CELL, "tw:text-left tw:text-xs tw:font-semibold tw:text-muted-foreground")} style={{ paddingLeft: 36 }}>
            Tracking accounts
          </th>
        </tr>
        {report[side].tracking.map((l) => row(`${side}:${l.id}`, name(l.name), l.name, l, { accountIds: [l.id!], counted: side }, { depth: 1, bar: side }))}
      </>
    );

  const difference = { amounts: report.in.amounts.map((v, i) => v - report.out.amounts[i]!), total: report.totals.net };
  const uncategorized = report.out.uncategorized;
  return (
    <table className="tw:w-full tw:border-separate tw:border-spacing-0" aria-label="By category">
      <thead className={totals ? "tw:sr-only" : undefined}>
        <tr>
          <th scope="col" className="tw:h-9 tw:border-0 tw:px-2 tw:pl-4 tw:text-left tw:text-xs tw:font-semibold tw:text-muted-foreground">Category</th>
          {single && <th className="tw:w-1/2 tw:border-0" />}
          {columns.map((c, i) => (
            <th key={c.from} scope="col" className="tw:border-0 tw:px-2 tw:text-right tw:text-xs tw:font-semibold tw:text-muted-foreground">
              {names[i]}
            </th>
          ))}
          <th scope="col" className="tw:border-0 tw:px-2 tw:pr-4 tw:text-right tw:text-xs tw:font-semibold tw:text-muted-foreground">
            {single ? columnLabel(report.columns[0]!, report.columns, byYear) : "Total"}
          </th>
        </tr>
      </thead>
      <tbody>
        {/* A phone shows these two as figures above the chart. */}
        {(!totals || report.in.tracking.length > 0) && row("in", "Money in", "Money in", report.in, { counted: "in" }, { strong: true })}
        {tracking("in")}
        {(!totals || report.out.tracking.length > 0) && row("out", "Money out", "Money out", report.out, { counted: "out" }, { strong: true })}
        {uncategorized &&
          row(
            "uncategorized",
            <span className="tw:ml-5 tw:inline-block tw:rounded-md tw:border tw:border-input tw:px-2">Uncategorized</span>,
            "Uncategorized",
            uncategorized,
            { categoryIds: ["uncategorized"], counted: "out" },
            { depth: 1, bar: "out" },
          )}
        {categories("out", null, 1)}
        {tracking("out")}
        {!totals && row("difference", "Difference", "Difference", difference, { counted: "all" }, { strong: true })}
      </tbody>
    </table>
  );
}
