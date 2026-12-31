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
  /** One payee's rows, "none" for the rows without one; the name is what the filter's chip says. */
  payees?: { id: string; name: string }[];
}

type Side = "in" | "out";
type Filter = Pick<ReportList, "categoryIds" | "exactCategory" | "counted" | "payees"> & { accountIds?: string[] };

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
 * Money in, money out by category, and the difference. The columns are the chart's intervals. With one column
 * each category has a bar; on a phone (`totals`) only the range's amount shows. Inside a category (the report's own) it
 * is what's in it, on one `side`, and a category opened there shows its payees.
 */
export function ReportTable({ report, totals, openList, inside, marked }: { report: MoneyReport; totals?: boolean; openList: (l: ReportList) => void; inside?: { name: string; side: Side }; marked?: ReadonlySet<string> }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const single = !totals && report.columns.length === 1;
  const columns = totals || single ? [] : report.columns;
  const names = columns.map((c) => columnLabel(c, report.columns, report.interval));
  const chosen = inside && report.categoryId;
  const below = chosen ? report[inside.side].categories.filter((c) => c.parentId === chosen) : [];
  const largest = Math.max(
    1,
    ...(chosen
      ? below.length
        ? below.map((l) => l.total)
        : (report[inside.side].payees ?? []).map((l) => l.total)
      : [report.out.uncategorized, ...report.out.categories, ...report.out.tracking].map((l) => l?.total ?? 0)),
  );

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
    <tr key={key} className={marked?.has(key) ? "tw:bg-accent" : "tw:bg-card"}>
      <th scope="row" className={cn(CELL, "tw:sticky tw:left-0 tw:z-[1] tw:bg-inherit tw:text-left", opts.strong ? "tw:font-semibold" : "tw:font-normal")} style={{ paddingLeft: 16 + (opts.depth ?? 0) * 24 }}>
        {label}
      </th>
      {single && (
        <td className={CELL} aria-hidden="true">
          {opts.bar && line.total > 0 && <span className={cn("tw:block tw:h-3 tw:rounded-r-[4px]", key === "uncategorized" ? "tw:bg-(--slice-uncategorized)" : opts.bar === "out" ? "tw:bg-spend" : "tw:bg-success")} style={{ width: `${Math.min(1, line.total / largest) * 100}%` }} />}
        </td>
      )}
      {cells(what, line, filter, opts.strong)}
    </tr>
  );

  const name = (text: ReactNode) => <span className="tw:pl-5">{text}</span>;

  const payees = (side: Side, list: ReportLine[], categoryId: string, depth: number): ReactNode =>
    list.map((l) => {
      const id = l.id ?? "none";
      const key = categoryId === chosen ? `payee:${id}` : `${categoryId}:payee:${id}`;
      return row(key, name(l.name), l.name, l, { categoryIds: [categoryId], payees: [{ id, name: l.name }], counted: side }, { depth, bar: side });
    });

  // Over the whole report the bars are on money out's scale, so money in has none.
  const bar = (side: Side) => (chosen || side === "out" ? side : undefined);

  const categories = (side: Side, parentId: string | null, depth: number): ReactNode =>
    report[side].categories
      .filter((c) => c.parentId === parentId)
      .map((c: ReportLine) => {
        const id = c.id!;
        const nested = !!c.own;
        // Inside a category, one with nothing under it opens on its payees.
        const opens = nested || (!!chosen && !!c.payees?.length);
        const shown = opens && open.has(id);
        const toggle = () => setOpen((s) => new Set(s.has(id) ? [...s].filter((x) => x !== id) : [...s, id]));
        const label = opens ? (
          <button type="button" aria-expanded={shown} className="tw:m-0 tw:flex tw:cursor-pointer tw:items-center tw:gap-1 tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:text-foreground tw:pointer-coarse:min-h-11" onClick={toggle}>
            <Icon name={shown ? "chevronDown" : "chevronRight"} size={16} />
            {c.name}
          </button>
        ) : (
          name(c.name)
        );
        return (
          <Fragment key={id}>
            {row(id, label, c.name, c, { categoryIds: [id], counted: side }, { depth, bar: bar(side) })}
            {shown && nested && categories(side, id, depth + 1)}
            {shown && nested && own(side, c, depth + 1)}
            {shown && !nested && payees(side, c.payees!, id, depth + 1)}
          </Fragment>
        );
      });

  /** A parent's own rows, as a line of their own under it. */
  const own = (side: Side, c: ReportLine, depth: number): ReactNode =>
    c.own?.amounts.some(Boolean) && row(`${c.id}:own`, name(`${c.name}, other`), `${c.name}, other`, c.own, { categoryIds: [c.id!], exactCategory: true, counted: side }, { depth, bar: bar(side) });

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
  const self = chosen ? report[inside.side].categories.find((c) => c.id === chosen) : undefined;
  // Money in by category, once an income category has any: they are listed under Money in so the lines add up.
  const income = report.in.categories.find((c) => c.parentId === null);
  const byIncome = !!income && report.in.categories.length > 1;
  return (
    <table className="tw:w-full tw:border-separate tw:border-spacing-0" aria-label={inside ? `In ${inside.name}` : "By category"}>
      <thead className={totals ? "tw:sr-only" : undefined}>
        <tr>
          <th scope="col" className="tw:sticky tw:left-0 tw:z-[1] tw:h-9 tw:border-0 tw:bg-card tw:px-2 tw:pl-4 tw:text-left tw:text-xs tw:font-semibold tw:text-muted-foreground">{inside?.name ?? "Category"}</th>
          {single && <th className="tw:w-1/2 tw:border-0" />}
          {columns.map((c, i) => (
            <th key={c.from} scope="col" className="tw:border-0 tw:px-2 tw:text-right tw:text-xs tw:font-semibold tw:whitespace-nowrap tw:text-muted-foreground">
              {names[i]}
            </th>
          ))}
          <th scope="col" className="tw:border-0 tw:px-2 tw:pr-4 tw:text-right tw:text-xs tw:font-semibold tw:text-muted-foreground">
            {single ? columnLabel(report.columns[0]!, report.columns, report.interval) : "Total"}
          </th>
        </tr>
      </thead>
      {chosen ? (
        <tbody>
          {row("total", inside.side === "out" ? "Money out" : "Money in", inside.side === "out" ? "Money out" : "Money in", report[inside.side], { counted: inside.side }, { strong: true })}
          {below.length ? categories(inside.side, chosen, 1) : payees(inside.side, report[inside.side].payees ?? [], chosen, 1)}
          {below.length > 0 && self && own(inside.side, self, 1)}
        </tbody>
      ) : (
        <tbody>
          {/* A phone shows these two as figures above the chart. */}
          {(!totals || report.in.tracking.length > 0 || byIncome) && row("in", "Money in", "Money in", report.in, { counted: "in" }, { strong: true })}
          {byIncome && categories("in", income.id, 1)}
          {byIncome && own("in", income, 1)}
          {byIncome &&
            report.in.uncategorized &&
            row("in:uncategorized", name("Uncategorized"), "Uncategorized money in", report.in.uncategorized, { categoryIds: ["uncategorized"], counted: "in" }, { depth: 1 })}
          {tracking("in")}
          {/* With income categories listed above, the heading is what tells the spending lines apart. */}
          {(!totals || report.out.tracking.length > 0 || byIncome) && row("out", "Money out", "Money out", report.out, { counted: "out" }, { strong: true })}
          {uncategorized &&
            row(
              "uncategorized",
              <span className="tw:ml-5 tw:inline-block tw:rounded-md tw:border tw:border-(--slice-uncategorized) tw:px-2">Uncategorized</span>,
              "Uncategorized",
              uncategorized,
              { categoryIds: ["uncategorized"], counted: "out" },
              { depth: 1, bar: "out" },
            )}
          {categories("out", null, 1)}
          {tracking("out")}
          {!totals && row("difference", "Difference", "Difference", difference, { counted: "all" }, { strong: true })}
        </tbody>
      )}
    </table>
  );
}
