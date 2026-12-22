import { useEffect, useState, type RefObject } from "react";
import { FunnelButton, filtersOn, type ColumnFilters } from "../Filters.tsx";
import { Icon } from "../Icons.tsx";
import { Button } from "../ui/button.tsx";
import { Modal } from "../ui/modal.tsx";
import { ColumnFilter, type ColumnFilterProps, type FilterColumn } from "./ColumnFilter.tsx";

const ICON = "tw:size-11";

/** Search, in the bar: a button that puts the box in the title's place. `into` says which of the two to draw. */
export function PhoneSearch(p: { into: "title" | "actions"; searchBox: RefObject<HTMLInputElement | null>; open: boolean; setOpen: (open: boolean) => void; text: string; setText: (text: string) => void; onSearch: (text: string) => void }) {
  // Asked for by the button or the / key: the box takes the cursor once it's there.
  useEffect(() => {
    if (p.into === "title" && p.open) p.searchBox.current?.focus();
  }, [p.into, p.open, p.searchBox]);
  const close = () => {
    p.setText("");
    p.onSearch("");
    p.setOpen(false);
  };
  if (p.into === "actions")
    return (
      <Button variant="icon" size="icon" className={ICON} aria-label="Search" aria-expanded={p.open} onClick={() => (p.open ? p.searchBox.current?.focus() : p.setOpen(true))}>
        <Icon name="search" size={20} />
      </Button>
    );
  if (!p.open) return null;
  return (
    <label className="tw:flex tw:h-11 tw:items-center tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:bg-card tw:pl-3 tw:focus-within:border-primary">
      <input
        ref={p.searchBox}
        aria-label="Search transactions"
        placeholder="Search"
        enterKeyHint="search"
        className="tw:w-full tw:min-w-0 tw:border-0 tw:bg-transparent tw:p-0 tw:outline-none"
        value={p.text}
        onChange={(e) => p.setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            close();
          }
        }}
      />
      <Button variant="icon" size="icon" className="tw:size-10 tw:flex-none" aria-label="Close search" onClick={close}>
        <Icon name="close" size={16} />
      </Button>
    </label>
  );
}

const COLUMNS: { key: FilterColumn; title: string }[] = [
  { key: "status", title: "Status" },
  { key: "date", title: "Date" },
  { key: "payee", title: "Payee" },
  { key: "category", title: "Category" },
  { key: "account", title: "Account" },
  { key: "amount", title: "Amount" },
];

/** The column headers' filters, all in one full-screen dialog: a tap on a name opens its filter under it. */
export function PhoneFilters(p: Omit<ColumnFilterProps, "setFilter"> & { onFilters: (f: ColumnFilters) => void; columns: FilterColumn[] }) {
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState<FilterColumn | null>(null);
  const on: Record<FilterColumn, boolean> = {
    status: !!p.filters.status,
    date: !!p.filters.date,
    payee: p.filters.payees.length > 0,
    category: p.filters.categoryIds.length > 0,
    account: p.filters.accountIds.length > 0,
    amount: !!p.filters.amount,
  };
  const any = filtersOn(p.filters);
  const setFilter = (patch: Partial<ColumnFilters>) => {
    setOpen(null);
    p.onFilters({ ...p.filters, ...patch });
  };
  const close = () => {
    setOpen(null);
    setShown(false);
  };
  return (
    <>
      <Button variant="icon" size="icon" className={any ? `${ICON} tw:bg-sidebar-accent tw:text-sidebar-accent-foreground` : ICON} aria-label={any ? "Filter (on)" : "Filter"} aria-haspopup="dialog" onClick={() => setShown(true)}>
        <Icon name="filter" size={20} />
      </Button>
      {shown && (
        <Modal label="Filter" className="phone-full" onClose={close}>
          <div className="tw:flex tw:h-14 tw:flex-none tw:items-center tw:gap-1 tw:border-b tw:border-border tw:bg-sidebar tw:px-1">
            <Button variant="icon" size="icon" className={ICON} aria-label="Close" onClick={close}>
              <Icon name="close" size={20} />
            </Button>
            <h2 className="tw:m-0 tw:text-xl tw:font-bold">Filter</h2>
          </div>
          <div className="tw:min-h-0 tw:flex-1 tw:overflow-y-auto tw:p-4">
            {COLUMNS.filter((c) => p.columns.includes(c.key)).map((c) => (
              <div key={c.key} className="tw:border-b tw:border-border">
                <div className="tw:flex tw:min-h-12 tw:items-center tw:justify-between tw:gap-2">
                  <span className="tw:text-sm tw:font-semibold">{c.title}</span>
                  <FunnelButton label={c.title.toLowerCase()} on={on[c.key]} open={open === c.key} onClick={() => setOpen(open === c.key ? null : c.key)} />
                </div>
                {open === c.key && <ColumnFilter {...p} column={c.key} setFilter={setFilter} onClose={() => setOpen(null)} />}
              </div>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
