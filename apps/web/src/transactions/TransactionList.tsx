import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { type Account, type Category, type Tx, type TxList, type TxQuery } from "../api.ts";
import { useCanEdit } from "../access.ts";
import { cn } from "../ui/cn.ts";
import { FunnelButton, type ColumnFilters } from "../Filters.tsx";
import { ColumnFilter, type FilterColumn } from "./ColumnFilter.tsx";
import { EmptyText } from "./EmptyText.tsx";

/**
 * Which column widths the table takes, by the room it has: `docked` beside the details panel, `full` on a wide window,
 * `mid` where the panel floats, `narrow` where the Account column goes too. TransactionsView.tsx decides.
 */
export type TableLayout = "docked" | "full" | "mid" | "narrow";

/** Payee takes what's left. Where Category has no width of its own, it and Payee share the rest 3 to 4. */
const share = (fixed: number) => `calc((max(100cqw, 600px) - ${fixed}px) * 3 / 7)`;
const WIDTHS: Record<TableLayout, { date: number; category: number | string; account: number; amount: number; bank: number }> = {
  docked: { date: 96, category: 168, account: 0, amount: 104, bank: 56 },
  full: { date: 108, category: 208, account: 184, amount: 160, bank: 56 },
  mid: { date: 96, category: share(608), account: 144, amount: 160, bank: 56 },
  narrow: { date: 96, category: share(408), account: 0, amount: 104, bank: 56 },
};

/** The part of the list that is drawn: only the rows near the viewport, with padding standing in for the rest. */
export function useRowWindow<E extends HTMLElement = HTMLTableSectionElement>(rows: Tx[], rowHeight: number) {
  const topRef = useRef<E>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    const top = topRef.current ? topRef.current.getBoundingClientRect().top + window.scrollY : 0;
    setScrollMargin((m) => (Math.abs(m - top) > 1 ? top : m));
  });
  const virt = useWindowVirtualizer({
    count: rows.length,
    estimateSize: () => rowHeight,
    overscan: 10,
    scrollMargin,
    getItemKey: (i) => rows[i]?.id ?? i,
  });
  const items = virt.getVirtualItems();
  const padTop = items.length ? items[0].start - scrollMargin : 0;
  const padBottom = items.length ? virt.getTotalSize() - (items[items.length - 1].end - scrollMargin) : 0;
  return { virt, items, topRef, padTop, padBottom };
}

/** The table: column headings with their filters, rows pinned on top, then the window onto the list. */
export function TransactionList(p: {
  rows: Tx[];
  window: ReturnType<typeof useRowWindow<HTMLTableSectionElement>>;
  compact: boolean;
  layout: TableLayout;
  /** How many columns a full-width line spans. */
  cols: number;
  accountColumn: boolean;
  tab: TxList;
  filters: ColumnFilters;
  onFilters: (f: ColumnFilters) => void;
  setFilter: (patch: Partial<ColumnFilters>) => void;
  open: FilterColumn | null;
  setOpen: (column: FilterColumn | null) => void;
  /** What the list shows, for the filters' counts. */
  query: TxQuery;
  accounts: Account[];
  categories: Category[];
  accountLabel: (id: string) => string;
  /** A bulk action is running. */
  disabled: boolean;
  allChecked: boolean;
  onCheckAll: () => void;
  /** The add row (null while not adding), and the rows to keep on top (just added, or asked for). */
  addRow: ReactNode;
  pinned: Tx[];
  renderRow: (t: Tx) => ReactNode;
  loadingMore: boolean;
  filtered: boolean;
  searching: boolean;
  search: string;
}) {
  const canEdit = useCanEdit();
  const { virt, items } = p.window;
  const funnel = (column: FilterColumn, label: string, on: boolean) => (
    <FunnelButton label={label} on={on} open={p.open === column} disabled={p.disabled} onClick={() => p.setOpen(p.open === column ? null : column)} />
  );
  const filter = (column: FilterColumn) => p.open === column && <ColumnFilter {...p} column={column} onClose={() => p.setOpen(null)} />;

  const width = WIDTHS[p.layout];
  const th = "tw:relative tw:h-9 tw:border-b-0 tw:px-2 tw:py-0 tw:text-left tw:align-middle tw:text-xs tw:font-semibold tw:whitespace-nowrap tw:text-muted-foreground";

  return (
    // The wrapper is what `cqw` above measures.
    <div className="tw:@container">
      <table
        className={cn(
          "register tw:w-full tw:table-fixed tw:border-separate tw:border-spacing-0 tw:rounded-2xl tw:border tw:border-border tw:bg-card",
          p.compact && "compact",
        )}
      >
      <thead>
        <tr>
          <th className={cn(th, "pick-col tw:pl-4 tw:pr-0")} style={{ width: 40 }}>
            {canEdit && <input
              type="checkbox"
              className="tw:m-0 tw:block tw:size-4 tw:accent-primary"
              aria-label="Select all"
              checked={p.allChecked}
              onChange={p.onCheckAll}
            />}
          </th>
          {/* The status filter is this column's whole heading; on To review there is no status to filter by. */}
          <th className={cn(th, "status tw:px-0 tw:text-center")} style={{ width: 40 }}>
            {p.tab === "review" ? <span className="sr-only">Status</span> : funnel("status", "status", !!p.filters.status)}
            {filter("status")}
          </th>
          <th className={cn(th, "d")} style={{ width: `var(--date-width, ${width.date}px)` }}>
            Date
            {funnel("date", "date", !!p.filters.date)}
            {filter("date")}
          </th>
          <th className={cn(th, "payee-h")}>
            Payee
            {funnel("payee", "payee", p.filters.payees.length > 0)}
            {filter("payee")}
          </th>
          {/* Indented by a category control's border and padding, to sit over the names. */}
          <th className={cn(th, "cat-h tw:pl-[17px]")} style={{ width: width.category }}>
            Category
            {funnel("category", "category", p.filters.categoryIds.length > 0)}
            {filter("category")}
          </th>
          {p.accountColumn && (
            <th className={cn(th, "acct-h")} style={{ width: width.account }}>
              Account
              {funnel("account", "account", p.filters.accountIds.length > 0)}
              {filter("account")}
            </th>
          )}
          <th className={cn(th, "r tw:text-right")} style={{ width: width.amount }}>
            Amount
            {funnel("amount", "amount", !!p.filters.amount)}
            {filter("amount")}
          </th>
          <th className={cn(th, "clr-h tw:px-1 tw:text-center")} style={{ width: width.bank }}>
            Bank
          </th>
          {p.layout !== "docked" && (
            <th className={cn(th, "info-col tw:pl-0")} style={{ width: 40 }}>
              <span className="sr-only">Details</span>
            </th>
          )}
        </tr>
      </thead>
      {(p.addRow !== null || p.pinned.length > 0) && (
        <tbody className="adding">
          {p.addRow}
          {p.pinned.map(p.renderRow)}
        </tbody>
      )}
      <tbody ref={p.window.topRef} className="pad">
        <tr>
          <td colSpan={p.cols} style={{ height: p.window.padTop }} />
        </tr>
      </tbody>
      {items.map((vi) => {
        const t = p.rows[vi.index];
        if (!t) return null;
        return (
          <tbody key={t.id} data-index={vi.index} ref={virt.measureElement}>
            {p.renderRow(t)}
          </tbody>
        );
      })}
      <tbody className="pad">
        <tr>
          <td colSpan={p.cols} style={{ height: p.window.padBottom }} />
        </tr>
        {p.loadingMore && (
          <tr className="loading-more">
            <td colSpan={p.cols}>Loading more…</td>
          </tr>
        )}
        {p.rows.length === 0 && (
          <tr>
            <td colSpan={p.cols} className="empty">
              <EmptyText {...p} />
            </td>
          </tr>
        )}
      </tbody>
      </table>
    </div>
  );
}
