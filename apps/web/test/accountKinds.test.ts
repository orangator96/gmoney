import { describe, expect, it } from "vitest";
import { ACCOUNT_SUBTYPES } from "../../../packages/core/src/commands.ts";
import { SUBTYPES } from "../src/AccountDetailsDialog.tsx";

describe("account kinds", () => {
  it("the details dialog offers exactly the kinds the server accepts, with a label for each", () => {
    expect(Object.keys(SUBTYPES).sort()).toEqual(Object.keys(ACCOUNT_SUBTYPES).sort());
    for (const [type, kinds] of Object.entries(ACCOUNT_SUBTYPES)) {
      expect(SUBTYPES[type].map(([v]) => v), type).toEqual(kinds);
      for (const [, label] of SUBTYPES[type]) expect(label.trim(), type).not.toBe("");
    }
  });
});
