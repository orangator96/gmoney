import { useState } from "react";
import { money, type Tx } from "../api.ts";
import { showDate } from "../dates.ts";
import { Icon } from "../Icons.tsx";
import { Button } from "../ui/button.tsx";
import { Modal } from "../ui/modal.tsx";
import { payeeName } from "./rowState.ts";
import type { Run } from "./types.ts";

/** How much would be lost by removing a row: the more, the better it is as the one that stays. */
const weight = (t: Tx) =>
  (t.manual ? 0 : 64) +
  (t.cleared === "reconciled" ? 32 : 0) +
  (t.transfer_peer_id ? 16 : 0) +
  (t.pending ? 0 : 8) +
  (t.approved ? 4 : 0) +
  (t.splits.length || t.category_source === "user" ? 2 : 0) +
  (t.memo ? 1 : 0);

/** Two checked rows that look like one transaction: pick the one that stays. The server refuses what can't merge. */
export function MergeDialog(p: { rows: [Tx, Tx]; run: Run; onClose: () => void; onMerged: () => void }) {
  // Held from when it opened: the list behind may change while it is open.
  const [rows] = useState(() => [...p.rows].sort((a, b) => weight(b) - weight(a) || a.date.localeCompare(b.date)) as [Tx, Tx]);
  const [keep, setKeep] = useState(rows[0].id);
  const [busy, setBusy] = useState(false);

  const merge = async () => {
    setBusy(true);
    const kept = rows.find((t) => t.id === keep)!;
    const dropped = rows.find((t) => t.id !== keep)!;
    const done = await p.run({ type: "mergeTransactions", keepId: kept.id, keepVersion: kept.version, dropId: dropped.id, dropVersion: dropped.version }, "Merged into one");
    if (done) p.onMerged();
    // A refusal has been said, over newer data than these rows: start over.
    p.onClose();
  };

  return (
    <Modal label="Merge transactions" onClose={p.onClose} locked={busy}>
      <div className="tw:box-border tw:flex tw:w-full tw:max-w-[440px] tw:flex-col tw:gap-4 tw:rounded-2xl tw:bg-card tw:p-6 tw:text-sm tw:shadow-lg">
        <div className="tw:flex tw:items-center">
          <h1 className="tw:m-0 tw:flex-1 tw:text-xl tw:font-bold">Merge transactions</h1>
          <Button variant="icon" size="icon" className="tw:-mr-2" aria-label="Close" title="Close (Esc)" disabled={busy} onClick={p.onClose}>
            <Icon name="close" />
          </Button>
        </div>
        <fieldset className="tw:m-0 tw:flex tw:flex-col tw:gap-2 tw:border-0 tw:p-0" disabled={busy}>
          <legend className="tw:mb-2 tw:text-xs tw:font-semibold tw:text-muted-foreground">Keep</legend>
          {rows.map((t) => (
            <label key={t.id} className="tw:flex tw:cursor-pointer tw:items-start tw:gap-3 tw:rounded-lg tw:border tw:border-border tw:px-3 tw:py-2 tw:has-checked:border-primary">
              <input type="radio" name="keep" className="tw:mt-1" checked={keep === t.id} onChange={() => setKeep(t.id)} />
              <span className="tw:min-w-0 tw:flex-1 tw:[overflow-wrap:anywhere]">
                <span className="tw:block tw:font-semibold">{payeeName(t)}</span>
                <span className="tw:block tw:text-xs tw:text-muted-foreground">
                  {[
                    showDate(t.date),
                    t.transfer_peer_id ? `Transfer (${t.transfer_account})` : t.splits.length ? "Split" : (t.category ?? "Uncategorized"),
                    t.memo,
                    t.pending ? "Pending" : null,
                    t.approved ? "Approved" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <span className="tw:tabular-nums">{money(t.amount)}</span>
            </label>
          ))}
        </fieldset>
        <p className="tw:m-0 tw:text-muted-foreground">The other one is removed. Two real charges should stay two.</p>
        <div className="tw:flex tw:justify-end tw:gap-2">
          <Button variant="ghost" size="control" disabled={busy} onClick={p.onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="control" disabled={busy} onClick={merge}>
            Merge
          </Button>
        </div>
      </div>
    </Modal>
  );
}
