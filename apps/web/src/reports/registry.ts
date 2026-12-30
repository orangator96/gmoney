/**
 * The reports there are. Today and pinning know only this list, so a new report is an entry here, with its page's case in
 * `route.ts` and `App.tsx`.
 */
import type { ReportName, ReportSettings, ReportTile } from "../api.ts";
import type { Route } from "../route.ts";

export interface ReportKind {
  name: string;
  /** Its page, with these settings. */
  route: (settings: ReportSettings) => Route;
  /** How "Pin to Today" draws it. */
  pinned: Pick<ReportTile, "visual" | "width">;
}

export const REPORTS: Record<ReportName, ReportKind> = {
  "in-and-out": { name: "In and out", route: (settings) => ({ kind: "report", settings }), pinned: { visual: "bars", width: "half" } },
  "money-flow": { name: "Money flow", route: (settings) => ({ kind: "report", report: "money-flow", settings }), pinned: { visual: "flow", width: "half" } },
  "what-changed": { name: "What changed", route: (settings) => ({ kind: "report", report: "what-changed", settings }), pinned: { visual: "changes", width: "half" } },
};

/** The "Available to spend" card, which shows while the household budgets. */
export const BUDGET_TILE: ReportTile = { id: "budget", report: "budget", settings: {}, visual: "available", width: "half" };

/** What Today holds for someone who has never pinned or removed a tile. */
export const DEFAULT_TILES: ReportTile[] = [BUDGET_TILE, { id: "in-and-out", report: "in-and-out", settings: {}, visual: "bars", width: "full" }];
