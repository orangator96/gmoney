import { describe, expect, it } from "vitest";
import { FEATURES } from "../src/features.ts";

// People agreed to what Ask Glen shares. A new tool must not widen it without a new manifest version and a new consent.
describe("Ask Glen's data", () => {
  it("is the kinds people agreed to", () => {
    const ask = FEATURES.find((f) => f.id === "ask")!;
    expect([ask.manifestVersion, [...ask.dataClasses].sort()]).toEqual([3, ["accounts", "amounts", "balances", "categories", "dates", "descriptions", "memos", "payees"]]);
  });
});
