import { api, categoryLabel as pathOf, type Account, type Category, type FacetColumn, type TxQuery } from "../api.ts";
import { AmountFilter, DateFilter, OptionsFilter, StatusFilter, type ColumnFilters, type OptionItem } from "../Filters.tsx";

/** A column with a filter: in the table's headings, and in the phone's filter dialog. */
export type FilterColumn = "status" | "date" | "payee" | "category" | "account" | "amount";

export interface ColumnFilterProps {
  filters: ColumnFilters;
  setFilter: (patch: Partial<ColumnFilters>) => void;
  /** What the list shows, for the filters' counts. */
  query: TxQuery;
  accounts: Account[];
  categories: Category[];
  accountLabel: (id: string) => string;
}

export function categoryFilterLabel(p: Pick<ColumnFilterProps, "categories" | "accountLabel">, id: string) {
  if (id === "uncategorized") return "Uncategorized";
  if (id.startsWith("transfer:")) return `Transfer with ${p.accountLabel(id.slice(9))}`;
  const c = p.categories.find((x) => x.id === id);
  return c ? pathOf(c) : "(removed)";
}

/** One column's filter, ready to pick from and apply. */
export function ColumnFilter(p: ColumnFilterProps & { column: FilterColumn; onClose: () => void }) {
  const { filters, setFilter, onClose } = p;
  /** Category options: Uncategorized, every visible category, then a transfer with each account that has some. */
  const categoryItems = (facets: { id: string }[]): OptionItem[] => [
    { id: "uncategorized", label: "Uncategorized" },
    ...p.categories.filter((c) => c.visible).map((c) => ({ id: c.id, label: pathOf(c) })),
    ...facets.filter((o) => o.id.startsWith("transfer:")).map((o) => ({ id: o.id, label: `Transfer with ${p.accountLabel(o.id.slice(9))}` })),
  ];
  const facets = (column: FacetColumn) => () => api.facets(column, p.query).then((r) => r.options);
  switch (p.column) {
    case "status":
      return <StatusFilter value={filters.status} onApply={(status) => setFilter({ status })} onClose={onClose} />;
    case "date":
      return <DateFilter value={filters.date} onApply={(date) => setFilter({ date })} onClose={onClose} />;
    case "payee":
      return (
        <OptionsFilter
          noun="payee"
          load={facets("payee")}
          selected={filters.payees.map((x) => ({ id: x.id, label: x.name }))}
          items={(f) => f.map((o) => ({ id: o.id, label: o.name ?? o.id }))}
          onApply={(items) => setFilter({ payees: items.map((i) => ({ id: i.id, name: i.label })) })}
          onClose={onClose}
        />
      );
    case "category":
      return (
        <OptionsFilter
          noun="category"
          load={facets("category")}
          selected={filters.categoryIds.map((id) => ({ id, label: categoryFilterLabel(p, id) }))}
          items={categoryItems}
          onApply={(items) => setFilter({ categoryIds: items.map((i) => i.id) })}
          onClose={onClose}
        />
      );
    case "account":
      return (
        <OptionsFilter
          noun="account"
          align="right"
          load={facets("account")}
          selected={filters.accountIds.map((id) => ({ id, label: p.accountLabel(id) }))}
          items={() => p.accounts.map((a) => ({ id: a.id, label: a.name }))}
          onApply={(items) => setFilter({ accountIds: items.map((i) => i.id) })}
          onClose={onClose}
        />
      );
    case "amount":
      return <AmountFilter value={filters.amount} onApply={(amount) => setFilter({ amount })} onClose={onClose} />;
  }
}
