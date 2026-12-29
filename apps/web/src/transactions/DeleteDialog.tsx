import { useState } from "react";
import { num, type Tx } from "../api.ts";
import { Button } from "../ui/button.tsx";
import { Modal } from "../ui/modal.tsx";
import { useOtherSides, type DeleteRow, type OtherSide } from "./otherSides.ts";

/** Asked before deleting what a bank or a file brought (the next sync leaves it deleted), or either side of a transfer. */
export function DeleteDialog(p: {
  /** What is being deleted. A linked transfer whose other side isn't among them offers that side too. */
  rows: DeleteRow[];
  /** The one row, when there is only one: a pending charge needs a word more. */
  row?: Tx;
  /** `others` are the other sides the person asked to delete as well. */
  onDelete: (others: OtherSide[]) => Promise<unknown>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const sides = useOtherSides(p.rows);
  const [tickedFor, setTickedFor] = useState<string | null>(null);
  const both = !!sides && tickedFor === sides.key;
  const count = p.rows.length;
  const one = count === 1;
  const title = one ? "Delete this transaction?" : `Delete ${num(count)} transactions?`;
  const can = sides?.deletable ?? [];
  const kept = sides?.kept ?? 0;
  const unloaded = sides?.unloaded ?? 0;
  const where = sides?.account ? ` in ${sides.account}` : "";
  return (
    <Modal label={title} onClose={p.onClose} locked={busy}>
      <div className="tw:box-border tw:flex tw:w-full tw:max-w-[440px] tw:flex-col tw:gap-4 tw:rounded-2xl tw:bg-card tw:p-6 tw:text-sm tw:shadow-lg">
        <h1 className="tw:m-0 tw:text-xl tw:font-bold">{title}</h1>
        {!p.row?.hand_entered && (
          <p className="tw:m-0">
            The next sync or import won't bring {one ? "it" : "them"} back.
            {p.row?.pending && " If it posts, it comes back."}
          </p>
        )}
        {can.length > 0 && (
          <label className="tw:flex tw:items-start tw:gap-2 tw:pointer-coarse:min-h-11">
            <input type="checkbox" className="tw:m-0 tw:mt-0.5 tw:size-4 tw:accent-primary" checked={both} disabled={busy} onChange={(e) => setTickedFor(e.target.checked ? sides!.key : null)} />
            <span>{can.length === 1 ? `Also delete the other side of the transfer${where}` : `Also delete the other side of ${num(can.length)} transfers${where}`}</span>
          </label>
        )}
        {kept > 0 && (
          <p className="tw:m-0">
            {kept === 1 ? "One other side is" : `${num(kept)} other sides are`} reconciled or a starting balance, so {kept === 1 ? "it stays" : "they stay"}.
          </p>
        )}
        {unloaded > 0 && (
          <p className="tw:m-0">{unloaded === 1 ? "One other side couldn't be loaded, so it stays." : `${num(unloaded)} other sides couldn't be loaded, so they stay.`}</p>
        )}
        <div className="tw:flex tw:justify-end tw:gap-2">
          <Button variant="ghost" size="control" disabled={busy} onClick={p.onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="control"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await p.onDelete(both ? can : []);
              p.onClose();
            }}
          >
            Delete
          </Button>
        </div>
      </div>
    </Modal>
  );
}
