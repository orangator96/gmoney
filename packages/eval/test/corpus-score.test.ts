import { describe, expect, it } from "vitest";
import { edgeCases, household, storeOrders } from "@gmoney/corpus";
import { headline, replay } from "../src/index.ts";
import { truthMap } from "../src/score.ts";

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

  describe("with files dated by the day of purchase beside the bank", () => {
    // The score reads only bank rows, so a row only a file made shows in the count.
    // The score counts only bank records as a purchase's own, so a row only a file made shows in the count.
    const count = (r: Awaited<ReturnType<typeof replay>>) => r.ledger.db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE deleted = 0 AND is_starting_balance = 0").get() as { n: number };
    const clean = (r: Awaited<ReturnType<typeof replay>>) => {
      expect(perfect(headline(r.score))).toEqual(zero);
      expect(r.score.duplicateSuggestions.wrong).toBe(0);
      expect(count(r).n).toBe(r.score.expected);
    };
    for (const every of [1, 5]) {
      for (const s of edgeCases()) it(`${s.name}, synced every ${every} day(s)`, async () => clean(await replay(s, { tailDays: 7, every, files: true })));
      it(`household synced every ${every} day(s), answering what is asked`, async () => {
        const r = await replay(household(2026), { tailDays: 7, every, files: true, oracleUser: true });
        if (every !== 5) return clean(r);
        // The pre-authorization rule leaves one fuel stop's pending record on the other's row, so the two read as merged.
        expect(perfect(headline(r.score))).toEqual({ ...zero, merged: 1, missing: 1, duplicated: 1 });
        expect([r.score.missing, r.score.duplicated]).toEqual([["tr-00089"], ["tr-00074"]]);
        expect(count(r).n).toBe(r.score.expected);
      }, 60_000);
      it(`household synced every ${every} day(s), unanswered: every extra row has a right question`, async () => {
        const r = await replay(household(2026), { tailDays: 7, every, files: true });
        expect(r.score.duplicateSuggestions.wrong).toBe(0);
        const { txToTruth, truthToTx } = truthMap(r.ledger, household(2026));
        const asked = new Set((r.ledger.db.prepare("SELECT transaction_id AS id FROM match_suggestions WHERE kind = 'duplicate' AND status = 'open'").all() as { id: string }[]).map((s) => txToTruth.get(s.id)));
        // Every 5 days tr-00074 also reads as doubled: the fuel stop's stale pending record, as above.
        expect([...truthToTx].filter(([t, txs]) => txs.length > 1 && !asked.has(t)).map(([t]) => t)).toEqual(every === 5 ? ["tr-00074"] : []);
        expect(count(r).n - r.score.duplicateSuggestions.right).toBe(r.score.expected);
      }, 60_000);
    }
  });

  it("links every transfer automatically once a user has confirmed the patterns", async () => {
    const r = await replay(household(7), { tailDays: 7, oracleUser: true });
    expect(r.score.transfers.linked).toBe(r.score.transfers.expected);
    expect(r.score.oneSided.wronglyPaired).toBe(0);
  }, 60_000);
});
