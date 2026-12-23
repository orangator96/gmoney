// What an upload of a store's order files would add, asked before it's added (board AmazonImport). A bank file has
// its own dialog (ImportDialog.tsx); the two share nothing but the look.
import { useState } from "react";
import { money, type RetailPreview } from "./api.ts";
import { showDate } from "./dates.ts";
import { storeName } from "./orders/stores.ts";
import { Button } from "./ui/button.tsx";
import { Modal } from "./ui/modal.tsx";

/** "Phone stand, Dish soap refill and 2 more" */
const names = (items: string[]) => (items.length > 2 ? `${items.slice(0, 2).join(", ")} and ${items.length - 2} more` : items.join(", "));

export function RetailImportDialog(p: { preview: RetailPreview; /** A pasted order page's prices didn't add up. */ pricesOff?: boolean; onClose: () => void; onImport: () => Promise<void>; /** Go to the list of orders already imported. */ onList: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const v = p.preview;
  const count = v.added + v.updated;
  const title = `Import ${storeName(v.retailer)} orders`;
  const label = count || !v.payments ? `Import ${count} ${count === 1 ? "order" : "orders"}` : `Import ${v.payments} ${v.payments === 1 ? "payment" : "payments"}`;
  const stats: [number, string][] = [[v.added, "New"], [v.updated, "Updated"], [v.unchanged, "Already here"], [v.cancelled, "Cancelled, left out"]];
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.onImport();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal label={title} onClose={p.onClose} locked={busy}>
      <div className="tw:flex tw:w-[min(720px,100%)] tw:flex-col tw:gap-4 tw:rounded-xl tw:bg-card tw:p-6 tw:shadow-lg">
        <div className="tw:flex tw:flex-wrap tw:items-baseline tw:gap-3">
          <h1 className="tw:m-0 tw:text-xl tw:font-bold">{title}</h1>
          {v.from && v.to && (
            <span className="tw:text-xs tw:text-muted-foreground">
              {showDate(v.from)} to {showDate(v.to)}
            </span>
          )}
        </div>
        <dl className="tw:m-0 tw:grid tw:grid-cols-2 tw:overflow-hidden tw:rounded-xl tw:border tw:border-border tw:sm:grid-cols-4">
          {stats.map(([n, label]) => (
            <div key={label} className="tw:flex tw:flex-col-reverse tw:px-3 tw:py-2">
              <dt className="tw:text-xs tw:text-muted-foreground">{label}</dt>
              <dd className="tw:m-0 tw:text-xl tw:font-bold tw:tabular-nums">{n}</dd>
            </div>
          ))}
        </dl>
        {v.newest.length > 0 && (
          <ul className="tw:m-0 tw:list-none tw:overflow-hidden tw:rounded-xl tw:border tw:border-border tw:p-0">
            {v.newest.map((o, i) => (
              <li key={i} className="tw:flex tw:min-h-9 tw:items-center tw:gap-4 tw:border-t tw:border-border tw:px-3 tw:first:border-t-0">
                <span className="tw:text-muted-foreground tw:tabular-nums">{showDate(o.date)}</span>
                <span className="tw:min-w-0 tw:flex-1 tw:truncate">{names(o.items)}</span>
                <span className="tw:tabular-nums">{money(o.total)}</span>
              </li>
            ))}
          </ul>
        )}
        {v.wholeFoods > 0 && <p className="tw:m-0 tw:text-sm tw:text-muted-foreground">{v.wholeFoods === 1 ? "1 Whole Foods order left out" : `${v.wholeFoods} Whole Foods orders left out`}</p>}
        {p.pricesOff && <p className="tw:m-0 tw:text-sm tw:text-destructive">These prices don't add up to the total, so they are left out.</p>}
        {v.skipped.length > 0 && (
          <p className="tw:m-0 tw:text-sm tw:text-destructive" title={v.skipped.map((s) => s.reason).join("\n")}>
            {v.skipped.length === 1 ? "1 row couldn't be read and is left out." : `${v.skipped.length} rows couldn't be read and are left out.`}
          </p>
        )}
        {error && <p role="alert" className="tw:m-0 tw:text-sm tw:text-destructive">{error}</p>}
        <div className="tw:flex tw:flex-wrap tw:justify-end tw:gap-2">
          <Button variant="link" className="tw:mr-auto" onClick={p.onList} disabled={busy}>
            Imported orders
          </Button>
          <Button variant="ghost" size="control" onClick={p.onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" size="control" onClick={run} disabled={busy || !(count || v.payments)}>
            {busy ? "Importing…" : label}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
