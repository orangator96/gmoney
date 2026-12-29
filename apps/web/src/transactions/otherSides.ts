import { useEffect, useState } from "react";
import { api } from "../api.ts";

export interface DeleteRow {
  id: string;
  version: number;
  transfer_peer_id?: string | null;
}

/** The other side of a transfer, and the row asked for that it belongs to: it goes only if that row does. */
export type OtherSide = DeleteRow & { of: string };

export interface OtherSides {
  /** Which rows' other sides these are: a tick given for one answer doesn't carry to another. */
  key: string;
  deletable: OtherSide[];
  /** Other sides that can't be deleted: reconciled, or a starting balance. */
  kept: number;
  /** Other sides the server didn't give. */
  unloaded: number;
  /** The account the deletable ones are all in. */
  account: string | null;
}

/** How many other sides are asked for at once. */
const AT_ONCE = 8;

/**
 * The other sides of the linked transfers among `rows` that aren't in `rows` themselves, asked of the server since they
 * are usually in another account than the list's. Null until they have arrived.
 */
export function useOtherSides(rows: DeleteRow[]): OtherSides | null {
  const [sides, setSides] = useState<OtherSides | null>(null);
  const picked = new Set(rows.map((r) => r.id));
  const wanted = rows.flatMap((r) => (r.transfer_peer_id && !picked.has(r.transfer_peer_id) ? [`${r.id} ${r.transfer_peer_id}`] : [])).join(",");
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    void (async () => {
      const pairs = wanted.split(",").map((p) => p.split(" ") as [string, string]);
      const found: Omit<OtherSides, "key" | "account"> = { deletable: [], kept: 0, unloaded: 0 };
      const accounts = new Set<string>();
      for (let i = 0; i < pairs.length && current; i += AT_ONCE)
        await Promise.all(
          pairs.slice(i, i + AT_ONCE).map(async ([of, id]) => {
            const t = await api.transactionDetail(id).then((d) => d.transaction, () => null);
            if (!t) return void found.unloaded++;
            // Unlinked or linked elsewhere since the list loaded: no longer this row's other side.
            if (t.deleted || t.transfer_peer_id !== of) return;
            if (t.cleared === "reconciled" || t.is_starting_balance) return void found.kept++;
            found.deletable.push({ id: t.id, version: t.version, of });
            accounts.add(t.account);
          }),
        );
      if (current) setSides({ ...found, key: wanted, account: accounts.size === 1 ? [...accounts][0]! : null });
    })();
    return () => {
      current = false;
    };
  }, [wanted]);
  return sides && sides.key === wanted ? sides : null;
}
