import { NO_FILTERS, type ColumnFilters } from "../Filters.tsx";
import { useCanEdit } from "../access.ts";
import type { TxList } from "../api.ts";

export interface EmptyProps {
  tab: TxList;
  onFilters: (f: ColumnFilters) => void;
  filtered: boolean;
  searching: boolean;
  search: string;
}

/** What a list with no rows says, in the table and on the phone. */
export function EmptyText(p: EmptyProps) {
  const canEdit = useCanEdit();
  return (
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
  );
}
