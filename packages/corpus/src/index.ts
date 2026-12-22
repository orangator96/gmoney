import { edgeCases } from "./edge-cases.ts";
import { household } from "./household.ts";
import { storeOrders } from "./store-orders.ts";
import type { Scenario } from "./types.ts";

export * from "./types.ts";
export * from "./snapshot.ts";
export * from "./dates.ts";
export { edgeCases } from "./edge-cases.ts";
export { household } from "./household.ts";
export { storeOrders } from "./store-orders.ts";
export { ScenarioBuilder, type BankProfile } from "./build.ts";

/** The full corpus: focused edge cases plus several seeded households. */
export function allScenarios(): Scenario[] {
  return [...edgeCases(), storeOrders(), household(2026), household(7), household(42, "2026-05-04", 182)];
}

export function getScenario(name: string): Scenario | undefined {
  return allScenarios().find((s) => s.name === name);
}
