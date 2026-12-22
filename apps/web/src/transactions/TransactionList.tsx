import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { categoryLabel as pathOf, type Account, type Category, type Tx, type TxList, type TxQuery } from "../api.ts";
import { useCanEdit } from "../access.ts";
import { cn } from "../ui/cn.ts";
import { AmountFilter, DateFilter, FunnelButton, NO_FILTERS, OptionsFilter, StatusFilter, type ColumnFilters, type OptionItem } from "../Filters.tsx";

/** The column whose filter popover is open (one at a time). */
export type FilterColumn = "status" | "date" | "payee" | "category" | "account" | "amount";

/**
 * Which column widths the table takes, by the room it has: `docked` beside the details panel, `full` on a wide window,
 * `mid` where the panel floats, `narrow` where the Account column goes too. TransactionsView.tsx decides.
 */
export type TableLayout = "docked" | "full" | "mid" | "narrow";

/** Payee takes what's left. Where Category has no width of its own, it and Payee share the rest 3 to 4. */
const share = (fixed: number) => `calc((max(100cqw, 600px) - ${fixed}px) * 3 / 7)`;
const WIDTHS: Record<TableLayout, { date: number; category: number | string; account: number; amount: number; bank: number }> = {
  docked: { date: 96, category: 168, account: 0, amount: 104, bank: 88 },
  full: { date: 108, category: 208, account: 184, amount: 160, bank: 96 },
  mid: { date: 96, category: share(608), account: 144, amount: 160, bank: 88 },
  narrow: { date: 96, category: share(408), account: 0, amount: 104, bank: 88 },
};

/** The part of the list that is drawn: only the rows near the viewport, with padding standing in for the rest. */
export function useRowWindow(rows: Tx[], compact: boolean) {
  const topRef = useRef<HTMLTableSectionElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    const top = topRef.current ? topRef.current.getBoundingClientRect().top + window.scrollY : 0;
    setScrollMargin((m) => (Math.abs(m - top) > 1 ? top : m));
  });
  const virt = useWindowVirtualizer({
    count: rows.length,
    estimateSize: () => (compact ? 32 : 45),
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
  window: ReturnType<typeof useRowWindow>;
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
  const { setFilter } = p;
  const { virt, items } = p.window;
  const funnel = (column: FilterColumn, label: string, on: boolean) => (
    <FunnelButton label={label} on={on} open={p.open === column} disabled={p.disabled} onClick={() => p.setOpen(p.open === column ? null : column)} />
  );
  const categoryLabel = (id: string) => {
    if (id === "uncategorized") return "Uncategorized";
    if (id.startsWith("transfer:")) return `Transfer with ${p.accountLabel(id.slice(9))}`;
    const c = p.categories.find((x) => x.id === id);
    return c ? pathOf(c) : "(removed)";
  };
  /** Category options: Uncategorized, every visible category, then a transfer with each account that has some. */
  const categoryItems = (facets: { id: string }[]): OptionItem[] => [
    { id: "uncategorized", label: "Uncategorized" },
    ...p.categories.filter((c) => c.visible).map((c) => ({ id: c.id, label: pathOf(c) })),
    ...facets.filter((o) => o.id.startsWith("transfer:")).map((o) => ({ id: o.id, label: `Transfer with ${p.accountLabel(o.id.slice(9))}` })),
  ];

  const width = WIDTHS[p.layout];
  const th = "tw:relative tw:h-9 tw:border-b-0 tw:px-2 tw:py-0 tw:text-left tw:align-middle tw:text-xs tw:font-semibold tw:whitespace-nowrap tw:text-muted-foreground";

  return (
    // The wrapper is what `cqw` above measures. Under 1024px the page scrolls sideways rather than squeeze the columns.
    <div className="tw:@container">
      <table
        className={cn(
          "register tw:w-full tw:table-fixed tw:border-separate tw:border-spacing-0 tw:rounded-2xl tw:border tw:border-border tw:bg-card tw:max-[1023px]:min-w-[600px]",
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
            {p.open === "status" && <StatusFilter value={p.filters.status} onApply={(status) => setFilter({ status })} onClose={() => p.setOpen(null)} />}
          </th>
          <th className={cn(th, "d")} style={{ width: `var(--date-width, ${width.date}px)` }}>
            Date
            {funnel("date", "date", !!p.filters.date)}
            {p.open === "date" && <DateFilter value={p.filters.date} onApply={(date) => setFilter({ date })} onClose={() => p.setOpen(null)} />}
          </th>
          <th className={cn(th, "payee-h")}>
            Payee
            {funnel("payee", "payee", p.filters.payees.length > 0)}
            {p.open === "payee" && (
              <OptionsFilter
                column="payee"
                noun="payee"
                query={p.query}
                selected={p.filters.payees.map((x) => ({ id: x.id, label: x.name }))}
                items={(f) => f.map((o) => ({ id: o.id, label: o.name ?? o.id }))}
                onApply={(items) => setFilter({ payees: items.map((i) => ({ id: i.id, name: i.label })) })}
                onClose={() => p.setOpen(null)}
              />
            )}
          </th>
          {/* Indented by a category control's border and padding, to sit over the names. */}
          <th className={cn(th, "cat-h tw:pl-[17px]")} style={{ width: width.category }}>
            Category
            {funnel("category", "category", p.filters.categoryIds.length > 0)}
            {p.open === "category" && (
              <OptionsFilter
                column="category"
                noun="category"
                query={p.query}
                selected={p.filters.categoryIds.map((id) => ({ id, label: categoryLabel(id) }))}
                items={categoryItems}
                onApply={(items) => setFilter({ categoryIds: items.map((i) => i.id) })}
                onClose={() => p.setOpen(null)}
              />
            )}
          </th>
          {p.accountColumn && (
            <th className={cn(th, "acct-h")} style={{ width: width.account }}>
              Account
              {funnel("account", "account", p.filters.accountIds.length > 0)}
              {p.open === "account" && (
                <OptionsFilter
                  column="account"
                  noun="account"
                  align="right"
                  query={p.query}
                  selected={p.filters.accountIds.map((id) => ({ id, label: p.accountLabel(id) }))}
                  items={() => p.accounts.map((a) => ({ id: a.id, label: a.name }))}
                  onApply={(items) => setFilter({ accountIds: items.map((i) => i.id) })}
                  onClose={() => p.setOpen(null)}
                />
              )}
            </th>
          )}
          <th className={cn(th, "r tw:text-right")} style={{ width: width.amount }}>
            Amount
            {funnel("amount", "amount", !!p.filters.amount)}
            {p.open === "amount" && <AmountFilter value={p.filters.amount} onApply={(amount) => setFilter({ amount })} onClose={() => p.setOpen(null)} />}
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
              <p>
                {p.filtered ? (
                  <>
                    Nothing matches these filters.{" "}
                    <button className="link" onClick={() => p.onFilters(NO_FILTERS)}>
                      Clear filters
                    </button>
                  </>
                ) : p.searching
                  ? `Nothing matches “${p.search}”.`
                  : p.tab === "uncategorized"
                    ? "Everything has a category."
                    : p.tab === "transfers"
                      ? "No transfers between your accounts yet."
                      : canEdit
                        ? "No transactions yet. Add one with the Add button, connect a bank under Settings, or drop in a file from your bank."
                        : "No transactions yet."}
              </p>
            </td>
          </tr>
        )}
      </tbody>
      </table>
    </div>
  );
}
