// Category changes an assistant suggests (docs/specs/2026-12-30-assistant-category-changes): a set of steps, stored in one
// proposal of kind `categories`, which the person applies or drops. Suggesting writes nothing on a category. What a step
// can't do is found by running it (in a dry run, or for real when applying), never by copying the commands' rules.
// Commands are run through `run`, since this file can't import commands.ts.
import { createHash } from "node:crypto";
import { envelopesOnce } from "./budget-commands.ts";
import { budgetRow, loadBudget, toDistribute, usedEnvelopes } from "./budget.ts";
import { categoryPaths, categoryVisible, incomeIds, listCategories, subtreeIds, type CategoryNode } from "./categories.ts";
import { q, type Db, type Row } from "./db.ts";
import type { Ledger } from "./ledger.ts";
import { CommandError, ConflictError, PROPOSAL_LIMITS, type CategoryChange, type Command } from "./types.ts";

type Run = (cmd: Command) => unknown;

/** A category that exists, or the one step `made` (counted from 0) creates. */
type Target = { id: string } | { made: number };

export interface CategoryStep {
  type: CategoryChange["action"];
  /** The category acted on; for `create`, the new one itself. */
  category: Target;
  /** create, move: where it goes; null is the top level. */
  parent?: Target | null;
  into?: Target;
  /** create, rename: the new name. */
  name?: string;
  /** create: the assistant's own name for it, by which suggestions for rows can ask for it. */
  ref?: string;
  reason?: string;
  /** As it was when suggested, at that point in the set. */
  was?: { name: string; parent: Target | null };
  intoWas?: { name: string };
  /** merge, delete, hide: everything under the category then. */
  inside?: Target[];
}

export interface CategorySetParts {
  steps: CategoryStep[];
  leftOut?: number[];
  /** Once applied: the id each `create` made, by step number. */
  made?: Record<string, string>;
}

export interface StepProblem {
  /** Counted from 1. */
  change: number;
  message: string;
}

export const CHANGES_MAX = 100;

const clean = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

const token = (t: Target) => ("id" in t ? t.id : `made:${t.made}`);

interface Node {
  target: Target;
  name: string;
  parent: string | null;
  hidden: boolean;
  gone: boolean;
}

/**
 * The steps a list of changes means, following them over a copy of the tree: refs become step numbers, and each step
 * keeps what it saw. Every change that can't be followed is reported; its step is left out of the result's list.
 */
export function planCategorySet(categories: CategoryNode[], changes: unknown): { steps: CategoryStep[]; problems: StepProblem[] } {
  const problems: StepProblem[] = [];
  const steps: CategoryStep[] = [];
  if (!Array.isArray(changes) || !changes.length || changes.length > CHANGES_MAX) {
    return { steps, problems: [{ change: 0, message: `Send 1 to ${CHANGES_MAX} changes.` }] };
  }
  const nodes = new Map<string, Node>(categories.map((c) => [c.id, { target: { id: c.id }, name: c.name, parent: c.parent_id, hidden: c.hidden, gone: false }]));
  const refs = new Map<string, string>();
  const under = (id: string): string[] => [...nodes].filter(([, n]) => !n.gone && n.parent === id).flatMap(([k]) => [k, ...under(k)]);

  changes.forEach((raw, i) => {
    const change = raw as Partial<Record<"action" | "ref" | "category" | "parent" | "into" | "name" | "reason", unknown>>;
    const bad = (message: string) => void problems.push({ change: i + 1, message });
    const find = (v: unknown, field: string): [string, Node] | null => {
      const key = typeof v === "string" ? (refs.get(v) ?? v) : "";
      const node = nodes.get(key);
      if (!node) return bad(`${field}: there's no category ${typeof v === "string" ? `"${clean(v, 80)}"` : "given"}. Use an id from list_categories, or the ref of an earlier create.`), null;
      if (node.gone) return bad(`${field}: ${node.name} was merged or deleted by an earlier change.`), null;
      return [key, node];
    };
    const parentOf = (v: unknown): { key: string | null; target: Target | null } | null => {
      if (v === null) return { key: null, target: null };
      const found = find(v, "parent");
      return found && { key: found[0], target: found[1].target };
    };
    const reason = clean(change?.reason, PROPOSAL_LIMITS.reasonMax);
    const extra = reason ? { reason } : {};
    const action = change?.action;
    // The step's number is its place among the changes, so that a ref means the same step whatever fails before it.
    const place = (step: CategoryStep) => void (steps[i] = step);

    if (action === "create") {
      const ref = typeof change.ref === "string" ? change.ref : "";
      const name = clean(change.name, 200);
      if (!ref.startsWith("new:") || refs.has(ref)) return bad("ref is a name of your own for the new category, starting with new:, used once.");
      if (!name) return bad("A category needs a name.");
      const parent = parentOf(change.parent);
      if (!parent) return;
      const key = `made:${i}`;
      nodes.set(key, { target: { made: i }, name, parent: parent.key, hidden: false, gone: false });
      refs.set(ref, key);
      return place({ type: action, category: { made: i }, parent: parent.target, name, ref, ...extra });
    }
    if (action !== "rename" && action !== "move" && action !== "merge" && action !== "delete" && action !== "hide" && action !== "show") {
      return bad("action is create, rename, move, merge, delete, hide or show.");
    }
    const found = find(change.category, "category");
    if (!found) return;
    const [key, node] = found;
    const was = { name: node.name, parent: node.parent === null ? null : nodes.get(node.parent)!.target };
    const step: CategoryStep = { type: action, category: node.target, was, ...extra };
    if (action === "rename") {
      const name = clean(change.name, 200);
      if (!name) return bad("A category needs a name.");
      if (name === node.name) return bad(`It is already called ${name}.`);
      node.name = step.name = name;
    } else if (action === "move") {
      const parent = parentOf(change.parent);
      if (!parent) return;
      if (parent.key === node.parent) return bad(`${node.name} is already there.`);
      if (parent.key !== null && (parent.key === key || under(key).includes(parent.key))) return bad("A category can't go inside itself.");
      step.parent = parent.target;
      node.parent = parent.key;
    } else {
      if (action !== "show") step.inside = under(key).map((k) => nodes.get(k)!.target);
      if (action === "merge") {
        const into = find(change.into, "into");
        if (!into) return;
        if (into[0] === key || under(key).includes(into[0])) return bad("Choose a category outside the one being merged.");
        step.into = into[1].target;
        step.intoWas = { name: into[1].name };
      }
      if (action === "merge" || action === "delete") {
        for (const k of [key, ...under(key)]) nodes.get(k)!.gone = true;
      } else {
        const hidden = action === "hide";
        if (node.hidden === hidden) return bad(`${node.name} is already ${hidden ? "hidden" : "shown"}.`);
        node.hidden = hidden;
      }
    }
    place(step);
  });
  return { steps: steps.filter(Boolean), problems };
}

/** What nothing may forget: a delete is refused while any of these name one of the categories. A merge moves them. */
function otherUses(db: Db, ids: string[]): string | null {
  const marks = ids.map(() => "?").join(",");
  const any = (sql: string, ...a: unknown[]) => !!q.get(db, sql, ...a);
  if (any(`SELECT 1 FROM retail_product_categories WHERE category_id IN (${marks}) LIMIT 1`, ...ids)) return "Store products are filed there. Merge it instead.";
  if (any(`SELECT 1 FROM import_category_maps WHERE category_id IN (${marks}) LIMIT 1`, ...ids)) return "An imported file's categories are matched to it. Merge it instead.";
  const inParts = ids.map(() => "instr(parts, ?) > 0").join(" OR ");
  const inSplit = ids.map(() => "instr(json_extract(parts, '$.split'), ?) > 0").join(" OR ");
  const quoted = ids.map((id) => `"${id}"`);
  if (any(`SELECT 1 FROM proposals WHERE status = 'open' AND kind != 'categories' AND (category_id IN (${marks}) OR (kind = 'split' AND (${inParts})) OR (kind = 'change' AND (${inSplit}))) LIMIT 1`, ...ids, ...quoted, ...quoted)) {
    return "A waiting suggestion names it. Merge it instead.";
  }
  return null;
}

const nameOf = (db: Db, id: string) => q.get(db, "SELECT name FROM categories WHERE id = ?", id)?.name as string | undefined;

/** Names from the top: as things are now, or for one a step would create, as that step says. */
function pathOf(db: Db, steps: CategoryStep[], made: Map<number, string>, t: Target | null, fallback: string): string[] {
  if (t === null) return [];
  const id = "id" in t ? t.id : made.get(t.made);
  if (id) {
    const path = categoryPaths(db).get(id);
    return path ? path.split(" › ") : [fallback];
  }
  const step = steps[(t as { made: number }).made]!;
  return [...pathOf(db, steps, made, step.parent ?? null, "?"), step.name!];
}

const targetName = (db: Db, steps: CategoryStep[], made: Map<number, string>, t: Target, fallback: string) =>
  pathOf(db, steps, made, t, fallback).at(-1)!;

/** Runs one step on the ledger as it is now. A returned string says why it can't be used; nothing may then be kept. */
function runStep(ledger: Ledger, steps: CategoryStep[], n: number, made: Map<number, string>, run: Run): string | null {
  const db = ledger.db;
  const step = steps[n]!;
  const resolve = (t: Target): string | null => ("id" in t ? t.id : (made.get(t.made) ?? null));
  const needs = (t: Target) => ("made" in t ? `Needs ${steps[t.made]!.name}` : null);
  const need = (t: Target, was: string): { id: string } | { problem: string } => {
    const id = resolve(t);
    if (id && nameOf(db, id) !== undefined) return { id };
    return { problem: needs(t) ?? `${was} is gone` };
  };
  try {
    if (step.type === "create") {
      let parentId: string | null = null;
      if (step.parent) {
        const parent = need(step.parent, "Its parent");
        if ("problem" in parent) return parent.problem;
        parentId = parent.id;
      }
      made.set(n, (run({ type: "createCategory", parentId, name: step.name! }) as { id: string }).id);
      return null;
    }
    const target = need(step.category, step.was!.name);
    if ("problem" in target) return target.problem;
    const c = q.get(db, "SELECT id, name, parent_id, hidden, version FROM categories WHERE id = ?", target.id)!;
    const base = { id: c.id as string, version: c.version as number };
    const unchanged = () => (c.name === step.was!.name ? null : "It was renamed");
    if (step.type === "rename") {
      const problem = unchanged();
      if (problem) return problem;
      run({ type: "renameCategory", ...base, name: step.name! });
      return null;
    }
    if (step.type === "move") {
      const was = step.was!.parent;
      const before = was === null ? null : resolve(was);
      if (was !== null && before === null) return needs(was) ?? "It was moved";
      if ((c.parent_id ?? null) !== before) return "It was moved";
      let parentId: string | null = null;
      if (step.parent) {
        const parent = need(step.parent, "Its new parent");
        if ("problem" in parent) return parent.problem;
        parentId = parent.id;
      }
      run({ type: "moveCategory", ...base, parentId, index: Number.MAX_SAFE_INTEGER });
      return null;
    }
    if (step.type === "show" || step.type === "hide") {
      const hidden = step.type === "hide";
      if (!!c.hidden === hidden) return hidden ? "It's already hidden" : "It's already shown";
    } else {
      const problem = unchanged();
      if (problem) return problem;
    }
    if (step.type !== "show") {
      // Something added since, or a "move out" that was left out, would go along without being named.
      const known = new Set(step.inside!.map(resolve));
      const extra = subtreeIds(db, c.id as string).find((id) => id !== c.id && !known.has(id));
      if (extra) return `${nameOf(db, extra)} is inside it`;
    }
    if (step.type === "show" || step.type === "hide") {
      run({ type: "setCategoryHidden", ...base, hidden: step.type === "hide" });
      return null;
    }
    const ids = subtreeIds(db, c.id as string);
    if (step.type === "delete") {
      const used = otherUses(db, ids);
      if (used) return used;
      run({ type: "deleteCategory", ...base });
      return null;
    }
    const into = need(step.into!, step.intoWas!.name);
    if ("problem" in into) return into.problem;
    if (ids.includes(into.id)) return "It would be merged into itself";
    if (!categoryVisible(db, into.id)) return `${nameOf(db, into.id)} is hidden`;
    run({ type: "deleteCategory", ...base, mergeInto: into.id });
    return null;
  } catch (e) {
    if (e instanceof CommandError) return e.message;
    throw e;
  }
}

/** Distinct live transactions filed in these categories, whole or by a split. */
function filed(db: Db, ids: string[]): number {
  const marks = ids.map(() => "?").join(",");
  return q.get(
    db,
    `SELECT COUNT(*) AS n FROM (SELECT id FROM transactions WHERE deleted = 0 AND category_id IN (${marks})
       UNION SELECT t.id FROM splits s JOIN transactions t ON t.id = s.transaction_id WHERE t.deleted = 0 AND s.category_id IN (${marks}))`,
    ...ids,
    ...ids,
  )!.n as number;
}

const rulesFor = (db: Db, ids: string[]) =>
  q.get(db, `SELECT COUNT(*) AS n FROM rules WHERE set_category_id IN (${ids.map(() => "?").join(",")})`, ...ids)!.n as number;

const goalIds = (db: Db) => new Set(q.all(db, "SELECT category_id AS id FROM category_budgets WHERE goal_kind IS NOT NULL").map((r) => r.id as string));

/** What Apply is asked against: the tree, and which categories have a goal or money. New transactions don't change it. */
export function basisOf(db: Db): string {
  const tree = q.all(db, "SELECT id, version FROM categories ORDER BY id").map((r) => `${r.id}:${r.version}`);
  const budget = q.all(db, "SELECT category_id, goal_kind IS NOT NULL AS goal, used_from IS NOT NULL AS used FROM category_budgets ORDER BY category_id").map((r) => `${r.category_id}:${r.goal}${r.used}`);
  return createHash("sha256").update([...tree, "-", ...budget].join("\n")).digest("hex").slice(0, 32);
}

export const budgeted = (db: Db, today: string): number | null => {
  if (budgetRow(db)?.budgeting_on == null) return null;
  return toDistribute(loadBudget(db, today));
};

export interface CategoryStepView {
  /** Counted from 1, as `leaveOut` takes it. */
  n: number;
  action: CategoryChange["action"];
  reason: string | null;
  /** Names from the top, at that point in the set; null for the side that isn't there. */
  from: string[] | null;
  to: string[] | null;
  transactions: number;
  rules: number;
  /** How many categories under it go along. */
  inside: number;
  /** Categories that lose their goal. */
  goals: string[];
  income: "in" | "out" | null;
  problem: string | null;
  leftOut: boolean;
}

/** Runs the steps one by one inside the open transaction, each kept or taken back on its own, describing each. */
function walk(ledger: Ledger, steps: CategoryStep[], leaveOut: ReadonlySet<number>, run: Run): CategoryStepView[] {
  return envelopesOnce(ledger, (mark) => walkEach(ledger, steps, leaveOut, run, mark));
}

function walkEach(ledger: Ledger, steps: CategoryStep[], leaveOut: ReadonlySet<number>, run: Run, mark: () => () => void): CategoryStepView[] {
  const db = ledger.db;
  const made = new Map<number, string>();
  return steps.map((step, i) => {
    const id = "id" in step.category ? step.category.id : made.get(step.category.made);
    const here = !!id && nameOf(db, id) !== undefined;
    const ids = here ? subtreeIds(db, id) : [];
    const from = step.type === "create" ? null : pathOf(db, steps, made, here ? step.category : null, step.was!.name);
    if (from && !from.length) from.push(step.was!.name);
    let to: string[] | null = null;
    if (step.type === "create") to = [...pathOf(db, steps, made, step.parent ?? null, "?"), step.name!];
    else if (step.type === "rename") to = [...from!.slice(0, -1), step.name!];
    else if (step.type === "move") to = [...pathOf(db, steps, made, step.parent ?? null, "?"), from!.at(-1)!];
    else if (step.type === "merge") to = pathOf(db, steps, made, step.into!, step.intoWas!.name);
    const transactions = ids.length ? filed(db, ids) : 0;
    const view = {
      n: i + 1,
      action: step.type,
      reason: step.reason ?? null,
      from,
      to,
      transactions,
      rules: ids.length ? rulesFor(db, ids) : 0,
      inside: Math.max(0, ids.length - 1),
      leftOut: leaveOut.has(i + 1),
    };
    const goalsBefore = goalIds(db);
    const names = new Map([...goalsBefore].map((g) => [g, nameOf(db, g)!]));
    const incomeBefore = incomeIds(db);
    const destination = step.type === "merge" ? step.into! : step.type === "move" ? step.parent : undefined;
    const back = mark();
    db.exec("SAVEPOINT step");
    const problem = runStep(ledger, steps, i, made, run);
    let goals: string[] = [];
    let income: "in" | "out" | null = null;
    if (!problem) {
      const after = goalIds(db);
      goals = [...goalsBefore].filter((g) => !after.has(g)).map((g) => names.get(g)!);
      if (destination !== undefined && ids.length && transactions) {
        const dest = destination === null ? null : "id" in destination ? destination.id : made.get(destination.made)!;
        const was = incomeBefore.has(id!);
        // Ready to Assign stays income wherever it is moved, so a move is read from the category itself.
        const is = step.type === "move" ? incomeIds(db).has(id!) : dest !== null && incomeIds(db).has(dest);
        if (was !== is) income = is ? "in" : "out";
      }
    }
    // A step left out is still tried, to say whether it could be ticked, and then taken back.
    if (problem || leaveOut.has(i + 1)) {
      db.exec("ROLLBACK TO step");
      back();
      made.delete(i);
    }
    db.exec("RELEASE step");
    return { ...view, goals, income, problem };
  });
}

export interface CategorySetView {
  id: string;
  version: number;
  summary: string | null;
  createdAt: string;
  origin: { kind: string; name: string; model: string | null };
  basis: string;
  steps: CategoryStepView[];
  /** Null when nothing is budgeted. */
  toDistribute: { now: number; after: number } | null;
}

export function parseSetParts(s: unknown): CategorySetParts {
  try {
    const v = JSON.parse(String(s ?? "{}"));
    return { steps: Array.isArray(v?.steps) ? v.steps : [], ...(Array.isArray(v?.leftOut) ? { leftOut: v.leftOut } : {}), ...(v?.made ? { made: v.made } : {}) };
  } catch {
    return { steps: [] };
  }
}

export const openCategorySet = (db: Db): Row | undefined => q.get(db, "SELECT * FROM proposals WHERE kind = 'categories' AND status = 'open' ORDER BY created_at DESC, rowid DESC LIMIT 1");

/** The open set as it would go now, leaving some out. Changes nothing: it rolls back a dry run. */
export function categoryChanges(ledger: Ledger, leaveOut: number[], run: Run): CategorySetView | null {
  const db = ledger.db;
  const p = openCategorySet(db);
  if (!p) return null;
  const { steps } = parseSetParts(p.parts);
  const basis = basisOf(db);
  const today = ledger.now().slice(0, 10);
  let views: CategoryStepView[] = [];
  let money: CategorySetView["toDistribute"] = null;
  ledger.transaction(
    () => {
      const now = budgeted(db, today);
      views = walk(ledger, steps, new Set(leaveOut), run);
      if (now !== null) money = { now, after: budgeted(db, today) ?? now };
    },
    { dryRun: true },
  );
  return {
    id: p.id as string,
    version: p.version as number,
    summary: (p.reason as string | null) ?? null,
    createdAt: p.created_at as string,
    origin: { kind: p.origin_kind as string, name: p.origin_name as string, model: (p.origin_model as string | null) ?? null },
    basis,
    steps: views,
    toDistribute: money,
  };
}

/** Each change that couldn't be applied, from a dry run of them in order. Outside any other transaction only. */
export function categorySetProblems(ledger: Ledger, changes: unknown, run: Run): StepProblem[] {
  const { steps, problems } = planCategorySet(listCategories(ledger.db), changes);
  // A change that couldn't be followed leaves the ones after it without their footing, so only its own words are said.
  if (problems.length) return problems;
  const found: StepProblem[] = [];
  ledger.transaction(
    () => {
      for (const v of walk(ledger, steps, new Set(), run)) if (v.problem) found.push({ change: v.n, message: v.problem });
    },
    { dryRun: true },
  );
  return found;
}

/** The person applies the open set, but for what they unticked: all or nothing, in this one action. */
export function applyCategoryChanges(ledger: Ledger, cmd: Extract<Command, { type: "applyCategoryChanges" }>, run: Run) {
  const db = ledger.db;
  const p = q.get(db, "SELECT * FROM proposals WHERE id = ? AND kind = 'categories'", String(cmd.id));
  if (!p) throw new CommandError("Suggestion not found", "not_found");
  if (p.version !== cmd.version || p.status !== "open" || basisOf(db) !== cmd.basis) throw new ConflictError(p);
  if (!Array.isArray(cmd.leaveOut)) throw new CommandError("Say which changes to leave out.");
  const { steps } = parseSetParts(p.parts);
  const leftOut = [...new Set(cmd.leaveOut)].filter((n) => Number.isInteger(n) && n >= 1 && n <= steps.length).sort((a, b) => a - b);
  if (leftOut.length === steps.length) throw new CommandError("Choose the changes to apply.");
  const made = new Map<number, string>();
  envelopesOnce(ledger, () =>
    steps.forEach((_, i) => {
      // A throw takes back every step before it.
      if (!leftOut.includes(i + 1) && runStep(ledger, steps, i, made, run) !== null) throw new ConflictError(p);
    }),
  );
  const ids = Object.fromEntries([...made].map(([i, id]) => [i + 1, id]));
  ledger.updateRow("proposals", p.id as string, { status: "accepted", resolved_at: ledger.now(), parts: JSON.stringify({ steps, leftOut, made: ids }) }, "proposal.accepted");
  return { applied: steps.length - leftOut.length, made: ids };
}

/** A set in words, for a list of suggestions: the names are those it was suggested with. */
export function describeSet(db: Db, parts: CategorySetParts): { change: string; leftOut: boolean }[] {
  const { steps, leftOut = [] } = parts;
  return steps.map((s, i) => {
    const name = s.was?.name ?? s.name!;
    const where = (t: Target | null | undefined) => (t ? targetName(db, steps, new Map(), t, "?") : "the top level");
    const words = {
      create: `Create ${s.name} under ${where(s.parent)}`,
      rename: `Rename ${name} to ${s.name}`,
      move: `Move ${name} to ${where(s.parent)}`,
      merge: `Merge ${name} into ${s.intoWas?.name}`,
      delete: `Delete ${name}`,
      hide: `Hide ${name}`,
      show: `Show ${name}`,
    };
    return { change: words[s.type], leftOut: leftOut.includes(i + 1) };
  });
}

export interface CategoryUse {
  id: string;
  /** Distinct live transactions filed here itself, whole or by a split. */
  transactions: number;
  rules: number;
  lastUsed: string | null;
  inBudget: boolean;
  goal: boolean;
}

/** What uses each category, for someone tidying the tree. */
export function categoryUses(db: Db, today: string): CategoryUse[] {
  const used = new Set(usedEnvelopes(loadBudget(db, today)));
  const goals = goalIds(db);
  const rows = new Map(
    q
      .all(
        db,
        `SELECT category_id AS id, COUNT(DISTINCT tx) AS n, MAX(date) AS last FROM (
           SELECT category_id, id AS tx, date FROM transactions WHERE deleted = 0 AND category_id IS NOT NULL
           UNION ALL SELECT s.category_id, t.id, t.date FROM splits s JOIN transactions t ON t.id = s.transaction_id WHERE t.deleted = 0 AND s.category_id IS NOT NULL
         ) GROUP BY category_id`,
      )
      .map((r) => [r.id as string, r]),
  );
  return listCategories(db).map((c) => ({
    id: c.id,
    transactions: (rows.get(c.id)?.n as number | undefined) ?? 0,
    rules: rulesFor(db, [c.id]),
    lastUsed: (rows.get(c.id)?.last as string | undefined) ?? null,
    inBudget: used.has(c.id),
    goal: goals.has(c.id),
  }));
}

/** A category that a step of a set creates, which a suggestion for a row can ask for before it exists. */
export interface MadeBy {
  set: string;
  /** Counted from 1. */
  step: number;
}

/** The `create` of this ref in this assistant's open set, or null. */
export function createByRef(db: Db, origin: { kind: string; name: string }, ref: string): MadeBy | null {
  const p = openCategorySet(db);
  if (!p || p.origin_kind !== origin.kind || p.origin_name !== origin.name) return null;
  const i = parseSetParts(p.parts).steps.findIndex((s) => s.type === "create" && s.ref === ref);
  return i < 0 ? null : { set: p.id as string, step: i + 1 };
}

const setRow = (db: Db, made: MadeBy) => q.get(db, "SELECT status, parts FROM proposals WHERE id = ? AND kind = 'categories'", made.set);

/**
 * Where the step stands: its set still waits, it made this category, or (null) the category won't come from it, being
 * left out, dropped, replaced by a newer set or gone since.
 */
export function madeCategory(db: Db, made: MadeBy): { waiting: true } | { id: string } | null {
  const p = setRow(db, made);
  if (p?.status === "open") return { waiting: true };
  const id = p?.status === "accepted" ? parseSetParts(p.parts).made?.[made.step] : undefined;
  return id && categoryVisible(db, id) ? { id } : null;
}

/** The name the step gives the category, and its names from the top, joined as everywhere. */
export function madeNames(db: Db, made: MadeBy): { name: string; path: string } {
  const steps = parseSetParts(setRow(db, made)?.parts).steps;
  const step = steps[made.step - 1];
  if (!step?.name) return { name: "a new category", path: "a new category" };
  return { name: step.name, path: [...pathOf(db, steps, new Map(), step.parent ?? null, "?"), step.name].join(" › ") };
}
