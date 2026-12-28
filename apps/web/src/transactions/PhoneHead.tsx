import type { ReactNode } from "react";
import { filtersOn, type ColumnFilters } from "../Filters.tsx";
import { FilterDialog } from "../table/FilterDialog.tsx";
import { ColumnFilter, type ColumnFilterProps, type FilterColumn } from "./ColumnFilter.tsx";

const COLUMNS: { key: FilterColumn; title: string }[] = [
  { key: "status", title: "Status" },
  { key: "date", title: "Date" },
  { key: "payee", title: "Payee" },
  { key: "category", title: "Category" },
  { key: "account", title: "Account" },
  { key: "amount", title: "Amount" },
];

/** The register's column filters, for the phone's filter dialog. */
export function PhoneFilters(p: Omit<ColumnFilterProps, "setFilter"> & { onFilters: (f: ColumnFilters) => void; columns: FilterColumn[]; top?: ReactNode }) {
  const on: Record<FilterColumn, boolean> = {
    status: !!p.filters.status,
    date: !!p.filters.date,
    payee: p.filters.payees.length > 0,
    category: p.filters.categoryIds.length > 0,
    account: p.filters.accountIds.length > 0,
    amount: !!p.filters.amount,
  };
  const setFilter = (patch: Partial<ColumnFilters>) => p.onFilters({ ...p.filters, ...patch });
  return (
    <FilterDialog
      any={filtersOn(p.filters)}
      top={p.top}
      columns={COLUMNS.filter((c) => p.columns.includes(c.key)).map((c) => ({
        ...c,
        on: on[c.key],
        render: (close: () => void) => (
          <ColumnFilter
            {...p}
            column={c.key}
            setFilter={(patch) => {
              close();
              setFilter(patch);
            }}
            onClose={close}
          />
        ),
      }))}
    />
  );
}
