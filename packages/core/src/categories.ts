import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { CommandError, ConflictError } from "./types.ts";
import { categoryScheme, flattenScheme } from "./category-schemes.ts";

/**
 * Categories are one tree of any depth. Any category can hold transactions, splits and rules; the ones below it are
 * optional detail. `hidden` is a category's own flag; whether it is visible also depends on its ancestors.
 */

export interface CategoryNode {
  id: string;
  name: string;
  parent_id: string | null;
  sort: number;
  /** Its own flag. */
  hidden: boolean;
  /** Not hidden itself and no ancestor is hidden. */
  visible: boolean;
  /** 1 for top level, no upper bound. */
  depth: number;
  /** Names from the top. */
  path: string[];
  /** No children (for display only). */
  leaf: boolean;
  role: string | null;
  /** Ready to Assign or anywhere under it: what is filed here is money in, and it is never an envelope. */
  income: boolean;
  version: number;
}

export const READY_TO_ASSIGN = "ready_to_assign";
const READY_MESSAGE = "Ready to Assign is needed for starting balances";
export const MAX_NAME = 60;

/** SQL for the ids of the income categories: Ready to Assign and everything under it. */
export const INCOME_IDS = `WITH RECURSIVE income(id) AS (SELECT id FROM categories WHERE role = '${READY_TO_ASSIGN}'
  UNION SELECT c.id FROM categories c JOIN income ON c.parent_id = income.id) SELECT id FROM income`;

/** Every column that points at a category, and the event written when a merge moves it. */
export const CATEGORY_REFS = [
  { table: "transactions", column: "category_id", event: "transaction.category_moved" },
  { table: "splits", column: "category_id", event: "split.category_moved" },
  { table: "rules", column: "set_category_id", event: "rule.category_moved" },
  { table: "proposals", column: "category_id", event: "proposal.category_moved" },
  // What an order's product was filed under; with nowhere to move it, it is forgotten (the column can't be empty).
  { table: "retail_product_categories", column: "category_id", event: "retail_product.category_moved", forget: "retail_product.removed" },
  { table: "import_category_maps", column: "category_id", event: "import_category_map.category_moved" },
  // Budget money put in or taken out of a category that goes away is in To distribute (no column set).
  { table: "envelope_moves", column: "from_category_id", event: "budget.move_repointed" },
  { table: "envelope_moves", column: "to_category_id", event: "budget.move_repointed" },
] as const;

const byOrder = (a: Row, b: Row) => a.sort - b.sort || String(a.name).localeCompare(String(b.name), undefined, { sensitivity: "base" });

/** The whole tree, depth first, each level by `sort` then name. */
export function listCategories(db: Db): CategoryNode[] {
  const rows = q.all(db, "SELECT id, parent_id, name, sort, hidden, role, version FROM categories");
  const kids = new Map<string | null, Row[]>();
  const ids = new Set(rows.map((r) => r.id as string));
  for (const r of rows) {
    // A row whose parent is missing is shown at the top rather than lost.
    const p = r.parent_id && ids.has(r.parent_id) ? (r.parent_id as string) : null;
    (kids.get(p) ?? kids.set(p, []).get(p)!).push(r);
  }
  const out: CategoryNode[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, path: string[], parentVisible: boolean, parentIncome: boolean) => {
    for (const r of (kids.get(parent) ?? []).sort(byOrder)) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      const p = [...path, r.name as string];
      const visible = parentVisible && !r.hidden;
      const income = parentIncome || r.role === READY_TO_ASSIGN;
      out.push({
        id: r.id,
        name: r.name,
        parent_id: parent,
        sort: r.sort,
        hidden: !!r.hidden,
        visible,
        depth: p.length,
        path: p,
        leaf: !kids.has(r.id),
        role: r.role ?? null,
        income,
        version: r.version,
      });
      walk(r.id, p, visible, income);
    }
  };
  walk(null, [], true, false);
  return out;
}

/** Id to path ("Food › Dining out › Coffee"), for text that names categories. */
export function categoryPaths(db: Db): Map<string, string> {
  return new Map(listCategories(db).map((c) => [c.id, c.path.join(" › ")]));
}

/** The category and everything under it, parents before children. */
export function subtreeIds(db: Db, id: string): string[] {
  return q
    .all(
      db,
      `WITH RECURSIVE sub(id, d) AS (SELECT id, 0 FROM categories WHERE id = ? UNION SELECT c.id, sub.d + 1 FROM categories c JOIN sub ON c.parent_id = sub.id)
       SELECT id FROM sub ORDER BY d`,
      id,
    )
    .map((r) => r.id as string);
}

/** Not hidden itself and no ancestor is. An unknown id isn't visible. */
export function categoryVisible(db: Db, id: string | null | undefined): boolean {
  let cur: string | null | undefined = id;
  for (let i = 0; cur && i < 1000; i++) {
    const c = q.get(db, "SELECT parent_id, hidden FROM categories WHERE id = ?", cur);
    if (!c) return false;
    if (c.hidden) return false;
    cur = c.parent_id;
  }
  return !!id;
}

export function readyToAssignId(db: Db): string | null {
  return (q.get(db, "SELECT id FROM categories WHERE role = ? ORDER BY id LIMIT 1", READY_TO_ASSIGN)?.id as string | undefined) ?? null;
}

export function incomeIds(db: Db): Set<string> {
  return new Set(q.all(db, INCOME_IDS).map((r) => r.id as string));
}

export function categoryUsage(db: Db): Map<string, { transactions: number; splits: number; rules: number }> {
  const out = new Map<string, { transactions: number; splits: number; rules: number }>();
  const slot = (id: string) => out.get(id) ?? out.set(id, { transactions: 0, splits: 0, rules: 0 }).get(id)!;
  for (const r of q.all(db, "SELECT category_id AS id, COUNT(*) AS n FROM transactions WHERE deleted = 0 AND category_id IS NOT NULL GROUP BY category_id")) slot(r.id).transactions = r.n;
  for (const r of q.all(db, "SELECT category_id AS id, COUNT(*) AS n FROM splits WHERE category_id IS NOT NULL GROUP BY category_id")) slot(r.id).splits = r.n;
  for (const r of q.all(db, "SELECT set_category_id AS id, COUNT(*) AS n FROM rules WHERE set_category_id IS NOT NULL GROUP BY set_category_id")) slot(r.id).rules = r.n;
  return out;
}

// ---------- commands ----------

type CatRow = Row & { id: string; parent_id: string | null; name: string; sort: number; hidden: number; role: string | null; version: number };

function getCat(db: Db, id: string): CatRow {
  const c = q.get(db, "SELECT * FROM categories WHERE id = ?", id) as CatRow | undefined;
  if (!c) throw new CommandError("Category not found", "not_found");
  return c;
}

function checkVersion(c: CatRow, version: number) {
  if (c.version !== version) throw new ConflictError(c);
}

function siblings(db: Db, parentId: string | null, except?: string): CatRow[] {
  const rows = parentId ? q.all(db, "SELECT * FROM categories WHERE parent_id = ?", parentId) : q.all(db, "SELECT * FROM categories WHERE parent_id IS NULL");
  return (rows as CatRow[]).filter((r) => r.id !== except).sort(byOrder);
}

function cleanName(raw: unknown): string {
  if (typeof raw !== "string") throw new CommandError("A category needs a name");
  const name = raw.trim();
  if (!name) throw new CommandError("A category needs a name");
  if (name.length > MAX_NAME) throw new CommandError(`Keep category names to ${MAX_NAME} characters`);
  return name;
}

function checkSiblingName(db: Db, parentId: string | null, name: string, except?: string) {
  const clash = siblings(db, parentId, except).find((s) => s.name.trim().toLowerCase() === name.toLowerCase());
  if (clash) {
    const where = parentId ? getCat(db, parentId).name : null;
    throw new CommandError(where ? `There's already a ${clash.name} under ${where}` : `There's already a ${clash.name} at the top level`);
  }
}

function checkParent(db: Db, parentId: string | null, movingId?: string) {
  if (!parentId) return;
  if (!q.get(db, "SELECT 1 FROM categories WHERE id = ?", parentId)) throw new CommandError("Parent category not found", "not_found");
  if (movingId && subtreeIds(db, movingId).includes(parentId)) throw new CommandError("A category can't go inside itself");
}

/** Puts the siblings' `sort` in the order given (without a version check, like reorderAccounts). */
function renumber(ledger: Ledger, order: CatRow[], skip?: string) {
  order.forEach((s, i) => {
    if (s.id !== skip && s.sort !== i) ledger.updateRow("categories", s.id, { sort: i }, "category.reordered");
  });
}

const clampIndex = (index: number | undefined, n: number) => (index == null || !Number.isFinite(index) ? n : Math.max(0, Math.min(n, Math.trunc(index))));

export function createCategory(ledger: Ledger, cmd: { parentId: string | null; name: string; index?: number }): CategoryNode {
  const db = ledger.db;
  const name = cleanName(cmd.name);
  const parentId = cmd.parentId ?? null;
  checkParent(db, parentId);
  checkSiblingName(db, parentId, name);
  const sibs = siblings(db, parentId);
  const at = clampIndex(cmd.index, sibs.length);
  const id = ledger.id();
  const now = ledger.now();
  ledger.insertRow("categories", { id, parent_id: parentId, name, sort: at, hidden: 0, role: null, created_at: now, updated_at: now, version: 1 }, "category.created", { name });
  renumber(ledger, [...sibs.slice(0, at), { id, sort: at } as CatRow, ...sibs.slice(at)], id);
  return listCategories(db).find((c) => c.id === id)!;
}

export function renameCategory(ledger: Ledger, cmd: { id: string; version: number; name: string }): CategoryNode {
  const db = ledger.db;
  const c = getCat(db, cmd.id);
  checkVersion(c, cmd.version);
  const name = cleanName(cmd.name);
  if (name !== c.name) {
    checkSiblingName(db, c.parent_id, name, c.id);
    ledger.updateRow("categories", c.id, { name }, "category.renamed", { expectedVersion: cmd.version, extra: { from: c.name, name } });
  }
  return listCategories(db).find((x) => x.id === c.id)!;
}

export function moveCategory(ledger: Ledger, cmd: { id: string; version: number; parentId: string | null; index: number }): CategoryNode {
  const db = ledger.db;
  const c = getCat(db, cmd.id);
  checkVersion(c, cmd.version);
  const parentId = cmd.parentId ?? null;
  checkParent(db, parentId, c.id);
  const reparent = parentId !== c.parent_id;
  if (reparent) checkSiblingName(db, parentId, c.name, c.id);
  const sibs = siblings(db, parentId, c.id);
  const at = clampIndex(cmd.index, sibs.length);
  if (reparent) {
    ledger.updateRow("categories", c.id, { parent_id: parentId, sort: at }, "category.moved", { expectedVersion: cmd.version, extra: { from: c.parent_id, to: parentId } });
    renumber(ledger, [...sibs.slice(0, at), { id: c.id, sort: at } as CatRow, ...sibs.slice(at)], c.id);
    renumber(ledger, siblings(ledger.db, c.parent_id));
  } else {
    const order = [...sibs.slice(0, at), c, ...sibs.slice(at)];
    if (c.sort !== at || order.some((s, i) => s.sort !== i)) {
      // The moved row's own change is checked against its version; the others are plain renumbering.
      if (c.sort !== at) ledger.updateRow("categories", c.id, { sort: at }, "category.reordered", { expectedVersion: cmd.version });
      renumber(ledger, order, c.id);
    }
  }
  return listCategories(db).find((x) => x.id === c.id)!;
}

export function setCategoryHidden(ledger: Ledger, cmd: { id: string; version: number; hidden: boolean }): CategoryNode {
  const db = ledger.db;
  const c = getCat(db, cmd.id);
  checkVersion(c, cmd.version);
  if (cmd.hidden && c.role === READY_TO_ASSIGN) throw new CommandError(READY_MESSAGE);
  if (cmd.hidden && subtreeIds(db, c.id).some((id) => getCat(db, id).role === READY_TO_ASSIGN)) throw new CommandError(READY_MESSAGE);
  if (!!c.hidden !== !!cmd.hidden) {
    ledger.updateRow("categories", c.id, { hidden: cmd.hidden ? 1 : 0 }, cmd.hidden ? "category.hidden" : "category.shown", { expectedVersion: cmd.version });
  }
  return listCategories(db).find((x) => x.id === c.id)!;
}

/** Moves every reference from the categories in `from` to `to` (null clears it), one event per row. Returns how many moved. */
export function moveReferences(ledger: Ledger, from: string[], to: string | null): number {
  const db = ledger.db;
  const marks = from.map(() => "?").join(",");
  let moved = 0;
  for (const ref of CATEGORY_REFS) {
    const rows = q.all(db, `SELECT id, ${ref.column} AS cat FROM ${ref.table} WHERE ${ref.column} IN (${marks})`, ...from);
    for (const r of rows) {
      if (r.cat === to) continue;
      if (to === null && "forget" in ref) {
        ledger.deleteRow(ref.table, r.id, ref.forget);
        continue;
      }
      ledger.updateRow(ref.table, r.id, { [ref.column]: to }, ref.event, { extra: { from: r.cat, to } });
      moved++;
    }
  }
  return moved;
}

export function deleteCategory(ledger: Ledger, cmd: { id: string; version: number; mergeInto?: string | null }): { deleted: number; moved: number } {
  const db = ledger.db;
  const c = getCat(db, cmd.id);
  checkVersion(c, cmd.version);
  const ids = subtreeIds(db, c.id);
  if (ids.some((id) => getCat(db, id).role === READY_TO_ASSIGN)) throw new CommandError(READY_MESSAGE);
  const marks = ids.map(() => "?").join(",");
  const live =
    (q.get(db, `SELECT COUNT(*) AS n FROM transactions WHERE deleted = 0 AND category_id IN (${marks})`, ...ids) as Row).n +
    (q.get(db, `SELECT COUNT(*) AS n FROM splits WHERE category_id IN (${marks})`, ...ids) as Row).n +
    (q.get(db, `SELECT COUNT(*) AS n FROM rules WHERE set_category_id IN (${marks})`, ...ids) as Row).n;
  let target: string | null = null;
  if (live > 0) {
    if (!cmd.mergeInto) throw new CommandError("This category is in use. Choose a category to move its transactions, splits and rules to.");
    if (!q.get(db, "SELECT 1 FROM categories WHERE id = ?", cmd.mergeInto)) throw new CommandError("The category to merge into doesn't exist", "not_found");
    if (ids.includes(cmd.mergeInto)) throw new CommandError("Choose a category outside the one being deleted");
    target = cmd.mergeInto;
  } else if (cmd.mergeInto && !ids.includes(cmd.mergeInto) && q.get(db, "SELECT 1 FROM categories WHERE id = ?", cmd.mergeInto)) {
    target = cmd.mergeInto;
  }
  // Rows that only deleted transactions use go to the target when there is one, else they lose the category.
  const moved = moveReferences(ledger, ids, target);
  for (const id of ids) ledger.deleteRow("category_budgets", id, "budget.envelope_removed", { pk: "category_id" });
  for (const id of [...ids].reverse()) ledger.deleteRow("categories", id, "category.deleted", { extra: { name: getCat(db, id).name } });
  renumber(ledger, siblings(db, c.parent_id));
  return { deleted: ids.length, moved };
}

/**
 * Puts a starter scheme in place. `replace` is a fresh start: refused once anything but Ready to Assign is in use.
 * `add` keeps everything and inserts the scheme's categories whose path (any case) isn't there yet.
 */
export function applyCategoryScheme(ledger: Ledger, cmd: { schemeId: string; mode: "replace" | "add" }): { added: number; removed: number } {
  const db = ledger.db;
  const scheme = categoryScheme(cmd.schemeId);
  if (!scheme) throw new CommandError("Unknown template", "not_found");
  if (cmd.mode !== "replace" && cmd.mode !== "add") throw new CommandError("Choose replace or add");
  const entries = flattenScheme(scheme.tree);
  const key = (path: string[]) => path.map((n) => n.trim().toLowerCase()).join("\u0000");
  let removed = 0;
  let added = 0;
  const ids = new Map<string, string>(); // path key to category id
  const nextSort = new Map<string | null, number>();
  const append = (parent: string | null) => {
    const n = nextSort.get(parent) ?? siblings(db, parent).length;
    nextSort.set(parent, n + 1);
    return n;
  };
  const place = (path: string[], role: string | null) => {
    const parent = path.length > 1 ? (ids.get(key(path.slice(0, -1))) ?? null) : null;
    const name = path.at(-1)!;
    const id = ledger.id();
    const now = ledger.now();
    ledger.insertRow("categories", { id, parent_id: parent, name, sort: append(parent), hidden: 0, role, created_at: now, updated_at: now, version: 1 }, "category.created", { name });
    ids.set(key(path), id);
    added++;
  };

  if (cmd.mode === "replace") {
    const rta = readyToAssignId(db);
    const others = listCategories(db).filter((c) => c.id !== rta);
    const marks = others.map(() => "?").join(",");
    const inUse = others.length
      ? (q.get(db, `SELECT COUNT(*) AS n FROM transactions WHERE deleted = 0 AND category_id IN (${marks})`, ...others.map((c) => c.id)) as Row).n +
        (q.get(db, `SELECT COUNT(*) AS n FROM splits WHERE category_id IN (${marks})`, ...others.map((c) => c.id)) as Row).n +
        (q.get(db, `SELECT COUNT(*) AS n FROM rules WHERE set_category_id IN (${marks})`, ...others.map((c) => c.id)) as Row).n
      : 0;
    if (inUse > 0) throw new CommandError("Your categories are in use, so a template can only be added to them, not replace them.");
    // Ready to Assign steps out of its old group so the group can go; it settles into the scheme's place below.
    if (rta) {
      const cur = getCat(db, rta);
      if (cur.parent_id) ledger.updateRow("categories", rta, { parent_id: null, sort: 0 }, "category.moved", { extra: { from: cur.parent_id, to: null } });
    }
    // Rows that only deleted transactions still point at go uncategorized.
    if (others.length) moveReferences(ledger, others.map((c) => c.id), null);
    for (const c of [...others].reverse()) {
      ledger.deleteRow("category_budgets", c.id, "budget.envelope_removed", { pk: "category_id" });
      ledger.deleteRow("categories", c.id, "category.deleted", { extra: { name: c.name } });
      removed++;
    }
    nextSort.set(null, 0);
    for (const e of entries) {
      if (e.role === READY_TO_ASSIGN && rta) {
        const parent = e.path.length > 1 ? (ids.get(key(e.path.slice(0, -1))) ?? null) : null;
        const sort = append(parent);
        const cur = getCat(db, rta);
        if (cur.parent_id !== parent || cur.sort !== sort) ledger.updateRow("categories", rta, { parent_id: parent, sort }, "category.moved", { extra: { from: cur.parent_id, to: parent } });
        ids.set(key(e.path), rta);
      } else place(e.path, e.role);
    }
  } else {
    for (const c of listCategories(db)) ids.set(key(c.path), c.id);
    const rta = readyToAssignId(db);
    const income = incomeIds(db);
    for (const e of entries) {
      if (ids.has(key(e.path))) continue;
      // Ready to Assign renamed to a template group's name: that group's categories aren't income, so leave them out.
      const under = e.path.length > 1 ? ids.get(key(e.path.slice(0, -1))) : undefined;
      if (under && income.has(under) && e.role !== READY_TO_ASSIGN) {
        ids.set(key(e.path), under);
        continue;
      }
      if (e.role === READY_TO_ASSIGN && rta) {
        // Already there under another path; don't make a second one.
        ids.set(key(e.path), rta);
        continue;
      }
      place(e.path, e.role);
    }
  }
  return { added, removed };
}
