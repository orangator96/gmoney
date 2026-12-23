import { expect, it } from "vitest";
import type { ReviewProposal, Tx } from "../src/api.ts";
import { splitGuess } from "../src/transactions/StoreOrder.tsx";

const t = { splits: [], category_id: null, approved: 0, tracking: false } as unknown as Tx;
const proposal = (...paths: (string | null)[]) =>
  ({ origin: { kind: "order" }, parts: paths.map((categoryPath) => ({ categoryPath, categoryId: categoryPath && "c", amount: -100 })) }) as unknown as ReviewProposal;

it("says parts that read the same once, with how many", () => {
  expect(splitGuess(t, proposal(null, null))!.label).toBe("Split into 2 · Uncategorized");
  expect(splitGuess(t, proposal("Home › Kitchen", "Home › Kitchen"))!.label).toBe("Split into 2 · Kitchen");
});

it("names different parts, and a single one plainly", () => {
  expect(splitGuess(t, proposal("Home › Kitchen", null))!.label).toBe("Uncategorized · Kitchen");
  expect(splitGuess(t, proposal(null))!.label).toBe("Uncategorized");
});
