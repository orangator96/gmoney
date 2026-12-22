import type { BankProfile } from "./build.ts";
import type { ScenarioAccount } from "./types.ts";

// Fictional institutions with behaviour modelled on common real-world patterns.

export const CHECKING: ScenarioAccount = {
  id: "ACT-nw-chk-1234",
  name: "Everyday Checking ...1234",
  org: { name: "Northwind Bank", domain: "northwind.example" },
  currency: "USD",
  type: "checking",
  last4: "1234",
  openingBalance: 3_250_00,
};

export const SAVINGS: ScenarioAccount = {
  id: "ACT-nw-sav-4321",
  name: "High Yield Savings ...4321",
  org: { name: "Northwind Bank", domain: "northwind.example" },
  currency: "USD",
  type: "savings",
  last4: "4321",
  openingBalance: 8_000_00,
};

export const CARD: ScenarioAccount = {
  id: "ACT-sm-visa-9876",
  name: "Summit Rewards Visa ...9876",
  org: { name: "Summit Card", domain: "summitcard.example" },
  currency: "USD",
  type: "credit",
  last4: "9876",
  openingBalance: -642_18,
};

export const CU_CARD: ScenarioAccount = {
  id: "ACT-rs-visa-5555",
  name: "Riverstone CU Visa ...5555",
  org: { name: "Riverstone Credit Union", domain: "riverstone.example" },
  currency: "USD",
  type: "credit",
  last4: "5555",
  openingBalance: -118_40,
};

/** Shows pending, issues a new id on post, posts same or next business day, reports the post date. */
export const NORTHWIND_CHECKING: BankProfile = {
  showsPending: true,
  keepsIdOnPost: false,
  postDelay: [0, 1],
  reportsDate: "post",
  pendingStyle: "prefixed",
};

/** Savings: no pending rows, reports the post date. */
export const NORTHWIND_SAVINGS: BankProfile = {
  showsPending: false,
  keepsIdOnPost: false,
  postDelay: [0, 0],
  reportsDate: "post",
  pendingStyle: "same",
};

/** Card: pending with truncated descriptions, new id on post, 1-3 days, reports the purchase date (rows appear backdated). */
export const SUMMIT_CARD: BankProfile = {
  showsPending: true,
  keepsIdOnPost: false,
  postDelay: [1, 3],
  reportsDate: "purchase",
  pendingStyle: "truncated",
};

/** Credit union card: keeps the same id when pending posts, but reports the cleared date. */
export const RIVERSTONE_CARD: BankProfile = {
  showsPending: true,
  keepsIdOnPost: true,
  postDelay: [1, 4],
  reportsDate: "post",
  pendingStyle: "upper-short",
};
