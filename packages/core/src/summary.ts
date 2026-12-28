import { q, type Db } from "./db.ts";
import { CommandError, type TransactionQuery } from "./types.ts";
import { waitingFor, walkRows, type ReportPart, type ReportRow, type Waiting } from "./report.ts";
import { TRACKING } from "./txquery.ts";

export type SummaryGroupBy = "category" | "payee" | "account" | "month";

export interface SummaryGroup {
  /** The category, payee or account id, or YYYY-MM; null for rows without one. */
  key: string | null;
  label: string;
  /** Money out and in, integer cents. Money out is net of refunds, so it can be below zero. */
  outflow: number;
  inflow: number;
  net: number;
  count: number;
}

export interface Summary {
  groups: SummaryGroup[];
  totals: { outflow: number; inflow: number; net: number; count: number };
  /** Rows in the query still waiting for approval, which count as uncategorized until then. */
  unapproved: Waiting;
}

/**
 * Sums of money in and out over a filtered set of transactions, exact integer cents, by the same rule as the reports
 * (`walkRows` in report.ts): a split counts by its splits, a refund lowers money out, starting balances and purchases
 * and sales in tracking-only investment accounts never count, and transfers, linked or only likely, are left out unless
 * asked (then they count by their sign). Tracking-only accounts are left out unless the query names accounts, and then
 * their rows count under no category. A row not yet approved counts as uncategorized. Read only; the AI features and MCP tools use this instead of letting a model add
 * up pages of rows.
 */
export function summarize(db: Db, query: TransactionQuery, opts: { groupBy?: SummaryGroupBy; includeTransfers?: boolean } = {}): Summary {
  const named = !!query.accountId || !!query.accountIds?.length;
  const rows = walkRows(db, query, named ? [] : [`NOT ${TRACKING}`]).filter((r) => opts.includeTransfers || r.kind === "counted");
  const cats = new Map<string, { name: string; parent: string | null }>();
  for (const c of q.all(db, "SELECT id, name, parent_id FROM categories")) cats.set(c.id as string, { name: c.name as string, parent: c.parent_id as string | null });
  const path = (id: string) => {
    const parts: string[] = [];
    for (let at: string | null = id, n = 0; at && cats.has(at) && n < 50; n++) {
      parts.unshift(cats.get(at)!.name);
      at = cats.get(at)!.parent;
    }
    return parts.join(" > ");
  };
  // A picked category includes everything under it; with splits, only the splits inside it count.
  const picked = (query.categoryIds ?? []).filter((id) => id !== "uncategorized" && !id.startsWith("transfer:"));
  const uncategorized = !!query.categoryIds?.includes("uncategorized");
  // With "uncategorized" picked, only the parts without one: an approved split with one empty part has others.
  const only = (picked.length || uncategorized) && !query.categoryIds?.some((id) => id.startsWith("transfer:"));
  const within = (id: string | null) => {
    if (id === null) return uncategorized;
    if (query.exactCategory) return picked.includes(id);
    for (let at: string | null = id, n = 0; at && n < 50; n++) {
      if (picked.includes(at)) return true;
      at = cats.get(at)?.parent ?? null;
    }
    return false;
  };

  const groupBy = opts.groupBy;
  const groups = new Map<string, SummaryGroup>();
  const totals = { outflow: 0, inflow: 0, net: 0, count: 0 };
  const seenTotal = new Set<string>();
  const seenGroup = new Map<string, Set<string>>();
  const add = (r: ReportRow, { categoryId, amount, side }: ReportPart) => {
    if (only && !within(categoryId)) return;
    let key: string | null = null;
    let label = "Everything";
    if (groupBy === "category") {
      key = categoryId;
      label = categoryId ? path(categoryId) || "Unknown category" : "Uncategorized";
    } else if (groupBy === "payee") {
      key = r.payeeId;
      label = r.payee ?? "No payee";
    } else if (groupBy === "account") {
      key = r.accountId;
      label = r.account;
    } else if (groupBy === "month") {
      key = r.date.slice(0, 7);
      label = key;
    }
    const k = String(key);
    const g = groups.get(k) ?? { key, label, outflow: 0, inflow: 0, net: 0, count: 0 };
    if (side === "out") {
      g.outflow -= amount;
      totals.outflow -= amount;
    } else {
      g.inflow += amount;
      totals.inflow += amount;
    }
    g.net += amount;
    const tid = r.id;
    const gs = seenGroup.get(k) ?? new Set<string>();
    seenGroup.set(k, gs);
    if (!gs.has(tid)) {
      gs.add(tid);
      g.count++;
    }
    totals.net += amount;
    if (!seenTotal.has(tid)) {
      seenTotal.add(tid);
      totals.count++;
    }
    groups.set(k, g);
  };
  for (const r of rows) for (const p of r.parts) add(r, p);
  if (groupBy && !["category", "payee", "account", "month"].includes(groupBy)) throw new CommandError("Group by category, payee, account or month.", "bad_query");
  const list = [...groups.values()];
  list.sort((a, b) => (groupBy === "month" ? String(a.key).localeCompare(String(b.key)) : Math.abs(b.outflow) + Math.abs(b.inflow) - (Math.abs(a.outflow) + Math.abs(a.inflow)) || a.label.localeCompare(b.label)));
  // Every row not approved is in the uncategorized total, whatever category is saved on it.
  return { groups: groupBy ? list : [], totals, unapproved: waitingFor(db, uncategorized ? { ...query, categoryIds: undefined } : query) };
}
