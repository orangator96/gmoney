import { describe, expect, it } from "vitest";
import { accountLabel } from "../src/accountLabel.ts";

const name = (n: string, institution: string | null = "Northwind Bank", last4: string | null = "1234") => accountLabel({ name: n, institution, last4 }).name;

describe("the sidebar's account label", () => {
  it("drops the bank and number that syncing adds to the name", () => {
    expect(name("Everyday Checking ...1234 (Northwind Bank)")).toBe("Everyday Checking");
    for (const n of ["Card (1234)", "Card - 1234", "Card ··1234", "Card x1234", "Card ****1234", "Card 1234"]) expect(name(n)).toBe("Card");
  });

  it("keeps what doesn't match the account's own bank and number", () => {
    expect(name("Everyday Checking (Joint)")).toBe("Everyday Checking (Joint)");
    expect(name("Savings ...9999")).toBe("Savings ...9999");
    expect(name("Riverstone CU Visa", "Riverstone Credit Union", null)).toBe("Riverstone CU Visa");
    expect(name("Plan1234")).toBe("Plan1234");
    expect(name("1234")).toBe("1234");
  });

  it("has no second line when it knows neither", () => {
    expect(accountLabel({ name: "Wallet" })).toEqual({ name: "Wallet", bank: null, digits: null });
  });
});
