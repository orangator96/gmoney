import { useEffect, useState } from "react";
import { api } from "../api.ts";

export interface DeleteRow {
  id: string;
  version: number;
  transfer_peer_id?: string | null;
}

export interface OtherSides {
  deletable: DeleteRow[];
  /** Other sides that can't be deleted: reconciled, or a starting balance. */
  kept: number;
  /** The account the deletable ones are all in. */
  account: string | null;
}

/** How many other sides are asked for at once. */
const AT_ONCE = 8;

/**
 * The other sides of the linked transfers among `rows` that aren't in `rows` themselves, asked of the server since they
 * are usually in another account than the list's. Null until they have arrived; a side that fails to load isn't offered.
 */
export function useOtherSides(rows: DeleteRow[]): OtherSides | null {
  const [sides, setSides] = useState<OtherSides | null>(null);
  const picked = new Set(rows.map((r) => r.id));
  const wanted = rows.flatMap((r) => (r.transfer_peer_id && !picked.has(r.transfer_peer_id) ? [r.transfer_peer_id] : [])).join(",");
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    void (async () => {
      const ids = wanted.split(",");
      const found = [];
      for (let i = 0; i < ids.length && current; i += AT_ONCE)
        found.push(...(await Promise.all(ids.slice(i, i + AT_ONCE).map((id) => api.transactionDetail(id).then((d) => d.transaction, () => null)))));
      const there = found.filter((t) => t !== null && !t.deleted);
      const deletable = there.filter((t) => t!.cleared !== "reconciled" && !t!.is_starting_balance).map((t) => t!);
      const accounts = new Set(deletable.map((t) => t.account));
      if (current) setSides({ deletable: deletable.map((t) => ({ id: t.id, version: t.version })), kept: there.length - deletable.length, account: accounts.size === 1 ? [...accounts][0]! : null });
    })();
    return () => {
      current = false;
    };
  }, [wanted]);
  return wanted ? sides : null;
}
