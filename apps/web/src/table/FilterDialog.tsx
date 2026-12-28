import { useState, type ReactNode } from "react";
import { FunnelButton } from "../Filters.tsx";
import { Icon } from "../Icons.tsx";
import { Button } from "../ui/button.tsx";
import { Modal } from "../ui/modal.tsx";

export interface DialogColumn {
  key: string;
  title: string;
  on: boolean;
  /** The column's filter, open under its name; `close` folds it away. */
  render: (close: () => void) => ReactNode;
}

/** The column headers' filters on a phone, all in one full-screen dialog: a tap on a name opens its filter under it. */
export function FilterDialog({ any, columns, top }: { any: boolean; columns: DialogColumn[]; /** Above the columns. */ top?: ReactNode }) {
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const close = () => {
    setOpen(null);
    setShown(false);
  };
  return (
    <>
      <Button variant="icon" size="icon" className={any ? "tw:size-11 tw:bg-sidebar-accent tw:text-sidebar-accent-foreground" : "tw:size-11"} aria-label={any ? "Filter (on)" : "Filter"} aria-haspopup="dialog" onClick={() => setShown(true)}>
        <Icon name="filter" size={20} />
      </Button>
      {shown && (
        <Modal label="Filter" className="phone-full" onClose={close}>
          <div className="tw:flex tw:h-14 tw:flex-none tw:items-center tw:gap-1 tw:border-b tw:border-border tw:bg-sidebar tw:px-1">
            <Button variant="icon" size="icon" className="tw:size-11" aria-label="Close" onClick={close}>
              <Icon name="close" size={20} />
            </Button>
            <h2 className="tw:m-0 tw:text-xl tw:font-bold">Filter</h2>
          </div>
          <div className="tw:min-h-0 tw:flex-1 tw:overflow-y-auto tw:p-4">
            {top}
            {columns.map((c) => (
              <div key={c.key} className="tw:border-b tw:border-border">
                <div className="tw:flex tw:min-h-12 tw:items-center tw:justify-between tw:gap-2">
                  <span className="tw:text-sm tw:font-semibold">{c.title}</span>
                  <FunnelButton label={c.title.toLowerCase()} on={c.on} open={open === c.key} onClick={() => setOpen(open === c.key ? null : c.key)} />
                </div>
                {open === c.key && c.render(() => setOpen(null))}
              </div>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
