import { describe, expect, it } from "vitest";
import { guessAccountType } from "../src/account-type.ts";

const tx = (amount: number, description: string, category?: string) => ({ externalId: null, date: "2026-03-01", amount, description, pending: false, ...(category ? { category: { key: category.toLowerCase(), text: category } } : {}) });

describe("guessing an account's kind", () => {
  it.each([
    ["Freedom Visa - Ending in 1234", "credit"],
    ["Platinum Card", "credit"],
    ["Blue Cash Everyday (American Express)", "credit"],
    ["Visa Debit Card", "checking"],
    ["Joint Checking ...5521", "checking"],
    ["2019 Odyssey Auto Loan", "loan"],
    ["Home Mortgage", "loan"],
    ["Roth IRA", "investment"],
    ["Acme 401(k)", "investment"],
    ["Individual Brokerage", "investment"],
    ["High Yield Savings", "savings"],
    ["12 Month CD", "savings"],
    ["Credit Union Share Savings", "savings"],
    ["Discover Online Savings", "savings"],
    ["Amex High Yield Savings", "savings"],
    ["Credit Union Money Market", "savings"],
    ["Credit Union Share Draft", "checking"],
  ])("%s is %s", (name, type) => expect(guessAccountType(name, [])?.type).toBe(type));

  it("says nothing from a plain name and no rows, and leaves a name that could go either way to the rows", () => {
    expect(guessAccountType("Everyday", [])).toBeNull();
    expect(guessAccountType("Riverbend Credit Union", [])).toBeNull();
    expect(guessAccountType("Active Cash Card", [tx(-10, "COFFEE"), tx(-20, "GAS")])).toBeNull();
    expect(guessAccountType("Active Cash Card", [tx(-10, "COFFEE"), tx(-20, "GAS"), tx(30, "AUTOPAY PAYMENT - THANK YOU")])?.type).toBe("credit");
  });

  it("a checking account that pays a card is not a card", () => {
    expect(guessAccountType("Main", [tx(2000, "PAYROLL", "Paychecks"), tx(-300, "CARD PAYMENT", "Credit Card Payments"), tx(-50, "GROCER")])).toBeNull();
  });
});
