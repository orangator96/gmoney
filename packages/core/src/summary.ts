import { q, type Db } from "./db.ts";
import { CommandError, type TransactionQuery } from "./types.ts";
import { BEFORE_HISTORY } from "./transfer-wait.ts";
import { TRACKING, transactionWhere } from "./txquery.ts";

export type SummaryGroupBy = "category" | "payee" | "account" | "month";

export interface SummaryGroup {
  /** The category, payee or account id, or YYYY-MM; null for rows without one. */
  key: string | null;
  label: string;
  /** Money out and in, as magnitudes, integer cents. */
  outflow: number;
  inflow: number;
  net: number;
  count: number;
}

export interface Summary {
  groups: SummaryGroup[];
  totals: { outflow: number; inflow: number; net: number; count: number };
}

/**
 * Sums of money in and out over a filtered set of transactions, exact integer cents. A split transaction counts by its
 * splits (each under its own category); transfers between accounts and starting balances are left out unless asked.
 * Tracking-only accounts are left out unless the query names accounts, and then their rows count under no category.
 * Read only; the AI features and MCP tools use this instead of letting a model add up pages of rows.
 */
export function summarize(db: Db, query: TransactionQuery, opts: { groupBy?: SummaryGroupBy; includeTransfers?: boolean } = {}): Summary {
  const w = transactionWhere(query);
  const named = !!query.accountId || !!query.accountIds?.length;
  const extra = ["t.is_starting_balance = 0", ...(opts.includeTransfers ? [] : ["t.transfer_peer_id IS NULL", `NOT ${BEFORE_HISTORY}`]), ...(named ? [] : [`NOT ${TRACKING}`])];
  const sql = w.sql ? `${w.sql} AND ${extra.join(" AND ")}` : `WHERE ${extra.join(" AND ")}`;
  const rows = q.all(
    db,
    `SELECT t.id, t.date, t.amount, t.category_id, t.payee_id, t.account_id, p.name AS payee, a.name AS account, a.on_budget
     FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id JOIN accounts a ON a.id = t.account_id ${sql}`,
    ...w.params,
  );
  const splits = new Map<string, { category_id: string | null; amount: number }[]>();
  if (rows.length) {
    for (const s of q.all(db, "SELECT transaction_id, category_id, amount FROM splits ORDER BY rowid")) {
      const list = splits.get(s.transaction_id as string) ?? [];
      list.push({ category_id: s.category_id as string | null, amount: s.amount as number });
      splits.set(s.transaction_id as string, list);
    }
  }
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
  const only = picked.length && !(query.categoryIds ?? []).some((id) => id === "uncategorized" || id.startsWith("transfer:"));
  const within = (id: string | null) => {
    for (let at = id, n = 0; at && n < 50; n++) {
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
  const add = (r: any, amount: number, categoryId: string | null) => {
    if (only && !within(categoryId)) return;
    let key: string | null = null;
    let label = "Everything";
    if (groupBy === "category") {
      key = categoryId;
      label = categoryId ? path(categoryId) || "Unknown category" : "Uncategorized";
    } else if (groupBy === "payee") {
      key = r.payee_id;
      label = r.payee ?? "No payee";
    } else if (groupBy === "account") {
      key = r.account_id;
      label = r.account;
    } else if (groupBy === "month") {
      key = String(r.date).slice(0, 7);
      label = key;
    }
    const k = String(key);
    const g = groups.get(k) ?? { key, label, outflow: 0, inflow: 0, net: 0, count: 0 };
    if (amount < 0) {
      g.outflow -= amount;
      totals.outflow -= amount;
    } else {
      g.inflow += amount;
      totals.inflow += amount;
    }
    g.net += amount;
    const tid = String(r.id);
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
  for (const r of rows) {
    const parts = splits.get(r.id as string);
    if (!r.on_budget) add(r, r.amount as number, null);
    else if (parts?.length) for (const s of parts) add(r, s.amount, s.category_id);
    else add(r, r.amount as number, r.category_id as string | null);
  }
  if (groupBy && !["category", "payee", "account", "month"].includes(groupBy)) throw new CommandError("Group by category, payee, account or month.", "bad_query");
  const list = [...groups.values()];
  list.sort((a, b) => (groupBy === "month" ? String(a.key).localeCompare(String(b.key)) : b.outflow + b.inflow - (a.outflow + a.inflow) || a.label.localeCompare(b.label)));
  return { groups: groupBy ? list : [], totals };
}
