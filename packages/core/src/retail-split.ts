import { categoryVisible } from "./categories.ts";
import { q, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { clip, itemLabel, shares, totalled } from "./retail-match.ts";
import { acceptCharge, chargeItemIds } from "./retail-settle.ts";
import { CommandError, ConflictError } from "./types.ts";

/**
 * Filing a store charge item by item (docs/specs/2026-12-23-costco-receipts): the `splitByItem` command. It accepts
 * the match, teaches each product its own category, and says what to store on the row, which the command then does.
 */

export interface ItemChoice {
  itemId: string;
  categoryId: string;
}

export function fileByItem(ledger: Ledger, t: Row, chargeId: string, chargeVersion: number, choices: ItemChoice[]) {
  const db = ledger.db;
  // An import can replace the match without touching the transaction, so a charge that's gone is a stale one too.
  const charge = q.get(db, "SELECT * FROM retail_charges WHERE id = ? AND transaction_id = ? AND state = 'suggested'", chargeId, t.id);
  if (!charge) throw new ConflictError(ledger.getTransaction(t.id));
  if (charge.version !== chargeVersion) throw new ConflictError(charge);
  const ids = chargeItemIds(db, charge.id);
  const given = new Map((Array.isArray(choices) ? choices : []).map((c) => [c?.itemId, c?.categoryId]));
  if (!ids.length || given.size !== ids.length || choices.length !== ids.length || !ids.every((id) => given.has(id))) throw new CommandError("Those aren't this charge's items.");
  if (![...given.values()].every((id) => typeof id === "string" && categoryVisible(db, id))) throw new CommandError("Pick a category for every item first.");
  const rows = q.all(db, `SELECT * FROM retail_items WHERE id IN (${ids.map(() => "?").join(", ")}) ORDER BY rowid`, ...ids);
  if (!totalled(rows)) throw new CommandError("Not every item's price is known.");

  const each = shares(rows.map((i) => i.total as number), t.amount);
  const groups = new Map<string, { categoryId: string; amount: number; names: string[]; items: string[] }>();
  rows.forEach((item, n) => {
    const categoryId = given.get(item.id as string)!;
    const group = groups.get(categoryId) ?? { categoryId, amount: 0, names: [], items: [] };
    groups.set(categoryId, group);
    group.amount += each[n];
    group.names.push(itemLabel(item));
    group.items.push(item.id as string);
  });
  acceptCharge(ledger, t, charge, [...groups.values()]);
  // A free item's category gets no part of the money.
  return [...groups.values()]
    .filter((g) => g.amount !== 0)
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))
    .map((g) => ({ categoryId: g.categoryId, amount: g.amount, memo: clip(g.names.join(", ")) }));
}
