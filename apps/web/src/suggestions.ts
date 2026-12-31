// How what assistants suggested is grouped, counted and worded on the screen that applies it
// (docs/mockups/AssistantSuggestions.dc.html). Plain functions.
import { money, num, type AssistantSuggestion, type CategoryStepView, type SuggestionValues } from "./api.ts";

export const suggestionWord = (n: number) => `${num(n)} ${n === 1 ? "suggestion" : "suggestions"}`;

/** Who left it: Ask Glen is Glen, a connected assistant its own name. */
export const suggester = (o: { kind?: string; name: string }) => (o.kind === "feature" && o.name === "ask" ? "Glen" : o.name);

/** "212 suggestions from Claude", with no name when more than one assistant left them. */
export function titleWords(n: number, names: string[]): string {
  const who = new Set(names);
  return `${suggestionWord(n)}${who.size === 1 ? ` from ${[...who][0]}` : ""}`;
}

/** "Applied 208. 3 changed since and were left out." */
export const appliedWords = (applied: number, left: number) =>
  left ? `Applied ${num(applied)}. ${num(left)} changed since and ${left === 1 ? "was" : "were"} left out.` : `Applied ${num(applied)}`;

export const UNCATEGORIZED = "Uncategorized";
/** A category by its own name; the whole path is for where two would read the same, and for hovering. */
export const leaf = (path: string | null | undefined) => path?.split(" › ").at(-1) ?? UNCATEGORIZED;
/** A category suggestion's two sides as paths, and as they read; an added or removed row has none. */
function categoryChange(s: AssistantSuggestion): { key: string; title: string } | null {
  if (s.to.split || (!s.to.categoryId && !s.made) || s.add) return null;
  const [from, to] = [s.from.categoryPath ?? UNCATEGORIZED, s.to.categoryPath ?? UNCATEGORIZED];
  return { key: `${from} → ${to}`, title: leaf(from) === leaf(to) ? `${from} → ${to}` : `${leaf(from)} → ${leaf(to)}` };
}

export interface Grouped {
  id: string;
  title: string;
  steps?: CategoryStepView[];
  rows?: AssistantSuggestion[];
  groups?: Grouped[];
}

const TRANSACTION_KINDS = new Set(["category", "split", "change"]);

/** The groups, in the screen's order, only those with something in them. Rows keep the order they came in. */
export function grouped(list: AssistantSuggestion[], steps: CategoryStepView[]): Grouped[] {
  const of = (...kinds: string[]) => list.filter((s) => kinds.includes(s.kind));
  const transactions = list.filter((s) => TRANSACTION_KINDS.has(s.kind));
  const changes = new Map<string, { title: string; rows: AssistantSuggestion[] }>();
  const splits: AssistantSuggestion[] = [];
  const other: AssistantSuggestion[] = [];
  for (const s of transactions) {
    const change = categoryChange(s);
    if (change) changes.set(change.key, { title: change.title, rows: [...(changes.get(change.key)?.rows ?? []), s] });
    else (s.to.split ? splits : other).push(s);
  }
  const inside: Grouped[] = [
    ...[...changes].map(([key, g]) => ({ id: `change:${key}`, ...g })),
    { id: "splits", title: "Splits", rows: splits },
    { id: "payees", title: "Payee and memo", rows: other },
  ].filter((g) => g.rows.length);
  return [
    { id: "categories", title: "Categories", steps },
    { id: "transactions", title: "Transactions", groups: inside },
    { id: "transfers", title: "Transfers", rows: of("link", "unlink") },
    { id: "missing", title: "Missing", rows: of("add") },
    { id: "cleared", title: "Cleared", rows: of("cleared") },
    { id: "duplicates", title: "Duplicates", rows: of("duplicate") },
    { id: "delete", title: "Delete", rows: of("delete") },
  ].filter((g) => g.steps?.length || g.rows?.length || g.groups?.length);
}

/** One thing a suggestion changes on its row: what goes (struck through) and what comes. */
export interface Change {
  label?: string;
  old?: string;
  new: string;
  /** Said on hover: the categories' whole paths. */
  title?: string;
}

const splitWords = (split: NonNullable<SuggestionValues["split"]>) => split.map((x) => `${leaf(x.categoryPath)} ${money(x.amount)}`).join(", ");

export function changes(s: AssistantSuggestion): Change[] {
  const { from, to } = s;
  if (s.kind === "delete") return [{ new: "Delete" }];
  if (s.kind === "duplicate") return [{ new: "Remove" }];
  if (s.kind === "link") return [{ new: "Link as transfer" }];
  if (s.kind === "unlink") return [{ new: "Unlink transfer" }];
  if (s.add) return [{ new: ["Add", s.add.categoryPath && leaf(s.add.categoryPath), s.add.memo].filter(Boolean).join(" · ") }];
  if (s.kind === "cleared") return [{ old: to.cleared === "cleared" ? "Uncleared" : "Cleared", new: to.cleared === "cleared" ? "Cleared" : "Uncleared" }];
  const out: Change[] = [];
  if (to.split) out.push({ label: "Split", old: from.categoryPath ? leaf(from.categoryPath) : undefined, new: splitWords(to.split) });
  else if (to.categoryId || s.made) {
    const same = leaf(from.categoryPath) === leaf(to.categoryPath);
    const name = (path: string | null | undefined) => (same ? (path ?? UNCATEGORIZED) : leaf(path));
    out.push({ old: name(from.categoryPath), new: name(to.categoryPath), title: `${from.categoryPath ?? UNCATEGORIZED} → ${to.categoryPath ?? UNCATEGORIZED}` });
  }
  if (to.payee !== undefined) out.push({ old: from.payee ?? "No payee", new: to.payee ?? "No payee" });
  if (to.memo !== undefined) out.push({ label: "Memo", old: from.memo ?? undefined, new: to.memo ?? "No memo" });
  return out;
}

/** What a suggestion is about, as its tick box is named. */
export const subject = (s: AssistantSuggestion) => (s.add ? s.add.payee : (s.row?.payee ?? s.row?.bankDescription ?? "Typed by hand"));

// ---- category changes

export interface Part {
  text: string;
  bold?: boolean;
}
const path = (p: string[]) => p.join(" › ");
const name = (p: string[]) => p.at(-1) ?? "";
const above = (p: string[]) => path(p.slice(0, -1)) || "Top level";
const plain = (text: string): Part => ({ text });
const strong = (text: string): Part => ({ text, bold: true });

export function stepParts(s: CategoryStepView): Part[] {
  const count = s.transactions ? [plain(` · ${num(s.transactions)} ${s.transactions === 1 ? "transaction" : "transactions"}`)] : [];
  if (s.action === "create") return [plain("New category "), strong(path(s.to!)), ...count];
  if (s.action === "rename") return [plain("Rename "), strong(name(s.from!)), plain(" to "), strong(name(s.to!)), ...count];
  if (s.action === "merge") return [plain("Merge "), strong(name(s.from!)), plain(" into "), strong(name(s.to!)), ...count];
  if (s.action === "move") return [plain("Move "), strong(name(s.from!)), plain(" from "), strong(above(s.from!)), plain(" to "), strong(above(s.to!)), ...count];
  const verb = s.action === "delete" ? "Delete " : s.action === "hide" ? "Hide " : "Show ";
  return [plain(verb), strong(path(s.from!)), ...count];
}

export const stepWords = (s: CategoryStepView) => stepParts(s).map((p) => p.text).join("");

/** What applying this one would do beyond what its line says. */
export function stepFlags(s: CategoryStepView): string[] {
  const own = s.from && name(s.from);
  return [
    ...(s.income === "in" ? ["Becomes money in"] : s.income === "out" ? ["No longer money in"] : []),
    ...(s.goals.length ? [s.goals.length === 1 && s.goals[0] === own ? "Its goal is removed" : `Goals removed: ${s.goals.join(", ")}`] : []),
    ...(s.inside ? [`With ${num(s.inside)} inside it`] : []),
  ];
}
