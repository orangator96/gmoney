// The words for the category changes an assistant suggested (docs/mockups/CategoryChanges.dc.html). Plain functions.
import type { CategoryStepView } from "./api.ts";
import { num } from "./api.ts";

export const GROUPS = [
  ["create", "New"],
  ["move", "Move"],
  ["rename", "Rename"],
  ["merge", "Merge"],
  ["delete", "Delete"],
  ["hide", "Hide"],
  ["show", "Show"],
] as const;

/** The steps under their headings, only those that have any, each in the order the assistant gave. */
export const grouped = (steps: CategoryStepView[]) =>
  GROUPS.map(([action, title]) => ({ title, steps: steps.filter((s) => s.action === action) })).filter((g) => g.steps.length);

export const changeWord = (n: number) => `${num(n)} ${n === 1 ? "change" : "changes"}`;
export const transactionWord = (n: number) => (n ? `${num(n)} ${n === 1 ? "transaction" : "transactions"}` : "");

const path = (p: string[]) => p.join(" › ");
const name = (p: string[]) => p.at(-1) ?? "";
const above = (p: string[]) => path(p.slice(0, -1)) || "Top level";

export function stepWords(s: CategoryStepView): string {
  if (s.action === "create") return path(s.to!);
  if (s.action === "rename" || s.action === "merge") return `${name(s.from!)} → ${name(s.to!)}`;
  if (s.action === "move") return `${name(s.from!)} · ${above(s.from!)} → ${above(s.to!)}`;
  return path(s.from!);
}

/** What applying this one would do beyond what its line says. */
export function stepFlags(s: CategoryStepView): string[] {
  const own = s.from && name(s.from);
  return [
    ...(s.income === "in" ? ["Becomes money in"] : s.income === "out" ? ["No longer money in"] : []),
    ...(s.goals.length ? [s.goals.length === 1 && s.goals[0] === own ? "Its goal is removed" : `Goals removed: ${s.goals.join(", ")}`] : []),
    ...(s.inside ? [`With ${num(s.inside)} inside it`] : []),
  ];
}

/** Ticked unless the person unticked it; one that can't be used never is. */
export const isTicked = (s: CategoryStepView, unticked: ReadonlySet<number>) => !s.problem && !unticked.has(s.n);
