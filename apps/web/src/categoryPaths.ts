import { categoryLabel, shortCategoryLabel, type Category } from "./api.ts";

/**
 * A category to create while picking: its parent (null for the top level) and its name. With `newParent`, a new
 * category of that name is made at `parentId` first and this one goes inside it ("Reimbursement › Acme" when there is
 * no Reimbursement yet).
 */
export interface NewCategory {
  parentId: string | null;
  name: string;
  newParent?: string;
}

type CreateCmd = { type: "createCategory"; parentId: string | null; name: string };

/** Make a picked new category (and its new parent, if any) through `run`, which returns the created id. */
export async function makeNewCategory(create: NewCategory, run: (cmd: CreateCmd) => Promise<string>): Promise<string> {
  let parentId = create.parentId;
  if (create.newParent) parentId = await run({ type: "createCategory", parentId, name: create.newParent });
  return run({ type: "createCategory", parentId, name: create.name });
}

/** How a picked new category reads: "Reimbursement › Acme" when its parent is new too. */
export const newCategoryLabel = (c: NewCategory) => (c.newParent ? `${c.newParent} › ${c.name}` : c.name);

export interface UnderOption {
  id: string | null;
  label: string;
  full: string;
  /** Make a new top-level category of this name and put the new one inside it. */
  newParent?: string;
}

/**
 * The choices in the "Under:" step for `query`: Top level and every category a new one can go under, filtered by
 * the words typed. When the text names no category exactly, it also offers to make it as a new top-level parent, and
 * Top level stays on the list so the new category can always go there.
 */
export function underOptions(categories: Category[], query: string): UnderOption[] {
  const top: UnderOption = { id: null, label: "Top level", full: "Top level" };
  const all = [top, ...parentChoices(categories).map((c) => ({ id: c.id as string | null, label: shortCategoryLabel(c), full: categoryLabel(c) }))];
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return all;
  const found = all.filter((o) => words.every((w) => o.full.toLowerCase().includes(w)));
  const name = query.trim();
  const named = parentChoices(categories).some((c) => c.name.trim().toLowerCase() === name.toLowerCase());
  const fresh: UnderOption[] = !named && splitPath(name).length === 1 && name.toLowerCase() !== "top level" ? [{ id: null, label: `New “${name}” at the top level`, full: name, newParent: name }] : [];
  return [...found, ...fresh, ...(found.includes(top) ? [] : [top])];
}

export const MAX_CATEGORY_NAME = 60;
const READY = "ready_to_assign";

/** "Food › Dining out" or "Food > Dining out" to its parts, trimmed, empty ones dropped. */
export const splitPath = (text: string): string[] =>
  text
    .split(/[›>]/)
    .map((s) => s.trim())
    .filter(Boolean);

const lower = (parts: string[]) => parts.map((p) => p.toLowerCase());
const sameParts = (a: string[], b: string[]) => a.length === b.length && lower(a).every((x, i) => x === lower(b)[i]);

/** Categories a new one can go under: visible, and not Ready to Assign (it holds nothing). */
export const parentChoices = (categories: Category[]) => categories.filter((c) => c.visible && c.role !== READY);

/** The row's current category as the default parent, when it can hold one; else the top level. */
export function defaultParent(categories: Category[], currentId: string | null | undefined): string | null {
  const c = currentId ? categories.find((x) => x.id === currentId) : undefined;
  return c && c.visible && c.role !== READY ? c.id : null;
}

export interface ParsedNew {
  name: string;
  /** A visible category with exactly this path (any case): nothing to create. */
  exact: Category | null;
  /** Where it would go; the choice the "Under:" step starts on when it can't be told from the text. */
  parentId: string | null;
  /** The text named one parent ("Dining out › Lunch"), so the "Under:" step is skipped. */
  resolved: boolean;
  /** Parents the text could mean, when more than one fits. */
  candidates: Category[];
  /** The text named one parent that doesn't exist yet: the "Under:" step starts on making it. */
  newParent?: string;
}

/**
 * What typing `text` in a picker means: the part after the last separator is the name, the part before it names the
 * parent (matched against the end of a path, any case). One match skips the "Under:" step.
 */
export function parseNewCategory(text: string, categories: Category[], currentId?: string | null): ParsedNew | null {
  const parts = splitPath(text);
  if (!parts.length) return null;
  const visible = categories.filter((c) => c.visible);
  const exact = visible.find((c) => sameParts(c.path, parts)) ?? null;
  const name = parts.at(-1)!;
  const fallback = defaultParent(categories, currentId);
  const parents = parts.slice(0, -1);
  if (!parents.length) return { name, exact, parentId: fallback, resolved: false, candidates: [] };
  const candidates = parentChoices(categories).filter((c) => c.path.length >= parents.length && sameParts(c.path.slice(-parents.length), parents));
  if (candidates.length === 1) return { name, exact, parentId: candidates[0]!.id, resolved: true, candidates };
  if (!candidates.length && parents.length === 1) return { name, exact, parentId: null, resolved: false, candidates, newParent: parents[0]! };
  return { name, exact, parentId: candidates.length ? candidates[0]!.id : fallback, resolved: false, candidates };
}

/** Why a new category can't be made there, in the server's words, or null. Saves a round trip for the common mistakes. */
export function checkNewCategory(categories: Category[], parentId: string | null, rawName: string): string | null {
  const name = rawName.trim();
  if (!name) return "A category needs a name";
  if (name.length > MAX_CATEGORY_NAME) return `Keep category names to ${MAX_CATEGORY_NAME} characters`;
  const parent = parentId ? categories.find((c) => c.id === parentId) : null;
  if (parentId && !parent) return "Parent category not found";
  if (parent?.role === READY) return "Ready to Assign can't have categories inside it";
  const clash = categories.find((c) => c.parent_id === parentId && c.name.trim().toLowerCase() === name.toLowerCase());
  if (clash) return parent ? `There's already a ${clash.name} under ${parent.name}` : `There's already a ${clash.name} at the top level`;
  return null;
}

/**
 * True while the tree is still exactly a starter scheme's paths with nothing hidden, and no category but Ready to
 * Assign is in use: the time to nudge toward a template.
 */
export function isUntouchedSeed(categories: Category[], seedPaths: string[][]): boolean {
  if (categories.length !== seedPaths.length) return false;
  const want = new Set(seedPaths.map((p) => p.join("\u0000")));
  return categories.every((c) => !c.hidden && want.has(c.path.join("\u0000"))) && categories.every((c) => c.role === READY || usageOf(c) === 0);
}

const usageOf = (c: Category) => (c.usage ? c.usage.transactions + c.usage.splits + c.usage.rules : 0);
