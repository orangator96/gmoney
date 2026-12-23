import { describe, expect, it } from "vitest";
import { edgeCases, household, storeOrders } from "@gmoney/corpus";
import { headline, replay } from "../src/index.ts";

// Regression guard: the import engine must stay perfect on the corpus.
// `pnpm eval` prints the full scorecard, including the longer households.

const perfect = (h: ReturnType<typeof headline>) => ({
  missing: h.missing,
  duplicated: h.duplicated,
  merged: h.merged,
  wrongAmount: h.wrongAmount,
  wrongPending: h.wrongPending,
  leftovers: h.leftovers,
  transferMissed: h.transferMissed,
  transferWrong: h.transferWrong,
  balanceOff: h.balanceOff,
});
const zero = { missing: 0, duplicated: 0, merged: 0, wrongAmount: 0, wrongPending: 0, leftovers: 0, transferMissed: 0, transferWrong: 0, balanceOff: 0 };

describe("engine against the corpus", () => {
  for (const s of edgeCases()) {
    it(s.name, async () => {
      const r = await replay(s, { tailDays: 7 });
      expect(perfect(headline(r.score))).toEqual(zero);
      expect(r.score.duplicateSuggestions.wrong).toBe(0);
    });
  }

  for (const every of [1, 2, 3, 5]) {
    it(`store orders matched with no wrong link, synced every ${every} day(s)`, async () => {
      const r = await replay(storeOrders(), { tailDays: 7, every });
      expect(perfect(headline(r.score))).toEqual(zero);
      expect(r.score.orders).toEqual({ expected: 11, linked: 11, wrong: [] });
    });
  }

  for (const every of [1, 2, 3, 5]) {
    for (const paste of ["orders", "listed"] as const) {
      it(`pasted ${paste === "orders" ? "Orders pages" : "Orders and Transactions pages"} link nothing wrong, synced every ${every} day(s)`, async () => {
        const r = await replay(storeOrders(), { tailDays: 7, every, paste });
        expect(perfect(headline(r.score))).toEqual(zero);
        expect(r.score.orders.wrong).toEqual([]);
        expect(r.score.orders.linked).toBeGreaterThanOrEqual(paste === "orders" ? 2 : 4);
      });
    }
  }

  for (const every of [1, 3]) {
    it(`household synced every ${every} day(s)`, async () => {
      const r = await replay(household(2026), { tailDays: 7, every });
      expect(perfect(headline(r.score))).toEqual(zero);
    }, 60_000);
  }

  it("links every transfer automatically once a user has confirmed the patterns", async () => {
    const r = await replay(household(7), { tailDays: 7, oracleUser: true });
    expect(r.score.transfers.linked).toBe(r.score.transfers.expected);
    expect(r.score.oneSided.wronglyPaired).toBe(0);
  }, 60_000);
});
