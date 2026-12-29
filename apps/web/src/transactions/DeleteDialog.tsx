import { useState } from "react";
import { num, type Tx } from "../api.ts";
import { Button } from "../ui/button.tsx";
import { Modal } from "../ui/modal.tsx";

/** Asked before deleting what a bank or a file brought: the next sync leaves it deleted. */
export function DeleteDialog(p: {
  count: number;
  /** The one row, when there is only one: a pending charge and a transfer each need a word more. */
  row?: Tx;
  onDelete: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const one = p.count === 1;
  const title = one ? "Delete this transaction?" : `Delete ${num(p.count)} transactions?`;
  return (
    <Modal label={title} onClose={p.onClose} locked={busy}>
      <div className="tw:box-border tw:flex tw:w-full tw:max-w-[440px] tw:flex-col tw:gap-4 tw:rounded-2xl tw:bg-card tw:p-6 tw:text-sm tw:shadow-lg">
        <h1 className="tw:m-0 tw:text-xl tw:font-bold">{title}</h1>
        <p className="tw:m-0">
          The next sync or import won't bring {one ? "it" : "them"} back.
          {p.row?.pending && " If it posts, it comes back."}
          {p.row?.transfer_peer_id && " The other side of the transfer stays."}
        </p>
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
              await p.onDelete();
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
