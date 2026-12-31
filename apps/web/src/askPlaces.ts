/**
 * The screens Ask Glen may name. An answer's **bold** name that matches one exactly becomes a link to it. The addresses
 * come from this table only, never from the model's text, so a reply still can't send anything anywhere.
 */
import type { Route } from "./route.ts";
import { SETTINGS_SECTIONS } from "./settings/sections.ts";

const PLACES = new Map<string, Route>([
  ["Today", { kind: "today" }],
  ["Transactions", { kind: "transactions", tab: "review" }],
  ["To review", { kind: "transactions", tab: "review" }],
  ["Uncategorized", { kind: "transactions", tab: "uncategorized" }],
  ["Budget", { kind: "budget" }],
  ["Reports", { kind: "report", settings: {} }],
  ["In and out", { kind: "report", settings: {} }],
  ["Store orders", { kind: "orders", tab: "all" }],
  ["Suggestions", { kind: "suggestions" }],
  ["Settings", { kind: "settings", section: "banks" }],
  ...SETTINGS_SECTIONS.map((s): [string, Route] => [s.label, { kind: "settings", section: s.id }]),
]);

/** The page `name` stands for. "Settings → AI" (or ">", or "Settings, then AI") names its last part; a colon after it is fine. */
export function placeFor(name: string): Route | undefined {
  const parts = name.replace(/:$/, "").split(/\s*[→>]\s*|,\s*then\s+/);
  if (parts.length === 2 && parts[0] === "Settings") return SETTINGS_SECTIONS.some((s) => s.label === parts[1]) ? PLACES.get(parts[1]!) : undefined;
  return parts.length === 1 ? PLACES.get(parts[0]!) : undefined;
}
