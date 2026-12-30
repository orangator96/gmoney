import { TH } from "../table/cells.ts";
import type { useRowWindow } from "../table/useRowWindow.ts";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { type Account, type Category, type Tx, type Sort, type SortColumn, type TxList, type TxQuery } from "../api.ts";
import { useCanEdit } from "../access.ts";
import { cn } from "../ui/cn.ts";
import { FunnelButton, type ColumnFilters } from "../Filters.tsx";
import { ColumnFilter, type FilterColumn } from "./ColumnFilter.tsx";
import { EmptyText } from "./EmptyText.tsx";
import { ariaSort, SortButton } from "./sorting.tsx";

/**
 * Which column widths the table takes, by the room it has: `docked` beside the details panel, `full` on a wide window,
 * `mid` where the panel floats, `pinned` beside a panel pinned there, `narrow` where the Account column goes too. TransactionsView.tsx decides.
 */
export type TableLayout = "docked" | "pinned" | "full" | "mid" | "narrow";

/** Payee takes what's left. Where Category has no width of its own, it and Payee share the rest 3 to 4. */
const share = (fixed: number) => `calc((max(100cqw, 600px) - ${fixed}px) * 3 / 7)`;
const WIDTHS: Record<TableLayout, { date: number; category: number | string; account: number; amount: number; bank: number }> = {
  docked: { date: 96, category: 168, account: 0, amount: 104, bank: 56 },
  pinned: { date: 96, category: 136, account: 0, amount: 96, bank: 0 },
  full: { date: 108, category: 208, account: 184, amount: 160, bank: 56 },
  mid: { date: 96, category: share(576), account: 144, amount: 160, bank: 56 },
  narrow: { date: 96, category: share(376), account: 0, amount: 104, bank: 56 },
};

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
  sort: Sort | null;
  onSort: (sort: Sort | null) => void;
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
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const canEdit = useCanEdit();
  const { virt, items } = p.window;
  const funnel = (column: FilterColumn, label: string, on: boolean) => (
    <FunnelButton label={label} on={on} open={p.open === column} disabled={p.disabled} onClick={() => p.setOpen(p.open === column ? null : column)} />
  );
  const filter = (column: FilterColumn) => p.open === column && <ColumnFilter {...p} column={column} onClose={() => p.setOpen(null)} />;

  const width = WIDTHS[p.layout];
  const heading = (column: SortColumn) => <SortButton column={column} sort={p.sort} disabled={p.disabled} onSort={p.onSort} />;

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
          <th className={cn(TH, "pick-col tw:pl-4 tw:pr-0")} style={{ width: 40 }}>
            {canEdit && <input
              type="checkbox"
              className="tw:m-0 tw:block tw:size-4 tw:accent-primary"
              aria-label="Select all"
              checked={p.allChecked}
              onChange={p.onCheckAll}
            />}
          </th>
          {/* The status filter is this column's whole heading; on To review there is no status to filter by. */}
          <th className={cn(TH, "status tw:px-0 tw:text-center")} style={{ width: 40 }}>
            {p.tab === "review" ? <span className="sr-only">Status</span> : funnel("status", "status", !!p.filters.status)}
            {filter("status")}
          </th>
          <th className={cn(TH, "d")} style={{ width: `var(--date-width, ${width.date}px)` }} aria-sort={ariaSort("date", p.sort)}>
            {heading("date")}
            {funnel("date", "date", !!p.filters.date)}
            {filter("date")}
          </th>
          <th className={cn(TH, "payee-h")} aria-sort={ariaSort("payee", p.sort)}>
            {heading("payee")}
            {funnel("payee", "payee", p.filters.payees.length > 0)}
            {filter("payee")}
          </th>
          {/* Indented by a category control's border and padding, to sit over the names. */}
          <th className={cn(TH, "cat-h tw:pl-[17px]")} style={{ width: width.category }} aria-sort={ariaSort("category", p.sort)}>
            {heading("category")}
            {funnel("category", "category", p.filters.categoryIds.length > 0)}
            {filter("category")}
          </th>
          {p.accountColumn && (
            <th className={cn(TH, "acct-h")} style={{ width: width.account }} aria-sort={ariaSort("account", p.sort)}>
              {heading("account")}
              {funnel("account", "account", p.filters.accountIds.length > 0)}
              {filter("account")}
            </th>
          )}
          <th className={cn(TH, "r tw:text-right")} style={{ width: width.amount }} aria-sort={ariaSort("amount", p.sort)}>
            {heading("amount")}
            {funnel("amount", "amount", !!p.filters.amount)}
            {filter("amount")}
          </th>
          {p.layout !== "pinned" && (
            <th className={cn(TH, "clr-h tw:px-1 tw:text-center")} style={{ width: width.bank }}>
              Bank
            </th>
          )}
          {p.layout !== "docked" && p.layout !== "pinned" && (
            <th className={cn(TH, "info-col tw:pl-0")} style={{ width: 40 }}>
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
