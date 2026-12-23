import { toolSpecs } from "@gmoney/mcp";
import type { DataClassId } from "./data-classes.ts";

export interface FeatureDef {
  id: string;
  name: string;
  purpose: string;
  /** The data classes a request can carry. A request with anything else is refused by the runner. */
  dataClasses: DataClassId[];
  /** Raised whenever dataClasses (or what a request carries) grows, so consent given earlier is asked for again. */
  manifestVersion: number;
  /** "auto" runs by itself (after a sync); "ask" only when the user asks. */
  trigger: "ask" | "auto";
  /** False until the feature is built: listed, never switchable. */
  available: boolean;
  /** Short note shown on an unavailable feature. */
  note?: string;
}

/** What Ask Glen's tools can return, in the app's words: the union of its tools' data classes, so a new tool widens it. */
const ASK_CLASSES = [...new Set(toolSpecs({ kind: "feature", feature: "ask" }).flatMap((t) => t.dataClasses))] as DataClassId[];

export const FEATURES: FeatureDef[] = [
  {
    id: "ask",
    name: "Ask Glen",
    purpose: "Ask questions about your money in plain words. Glen answers from your own transactions and shows where each number came from.",
    dataClasses: ASK_CLASSES,
    manifestVersion: 2,
    trigger: "ask",
    available: true,
  },
  {
    id: "categorize",
    name: "Category guesses",
    purpose: "A model guesses a category for new transactions that gmoney couldn't. Guesses wait for your review.",
    dataClasses: ["categories", "descriptions", "payees", "amounts"],
    manifestVersion: 1,
    trigger: "auto",
    // Switched on by the screen, which isn't built yet.
    available: false,
  },
];

export function feature(id: string): FeatureDef | undefined {
  return FEATURES.find((f) => f.id === id);
}
