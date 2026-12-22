import { describe, expect, it } from "vitest";
import { allScenarios, getScenario, household, snapshot, rowVisibleOn, addDays } from "../src/index.ts";

describe("corpus integrity", () => {
  const scenarios = allScenarios();

  it("has unique scenario names", () => {
    const names = scenarios.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });

  for (const s of scenarios) {
    describe(s.name, () => {
      it("gives every posted truth transaction exactly one posted row, and declined ones none", () => {
        for (const t of s.truth) {
          const posted = s.rows.filter((r) => r.truthId === t.id && !r.pending);
          expect(posted.length, t.id).toBe(t.kind === "declined" ? 0 : 1);
          if (posted[0]) expect(posted[0].amount).toBe(t.amount);
        }
      });

      it("uses unique row ids per version, except banks that keep the id on post", () => {
        const seen = new Map<string, number>();
        for (const r of s.rows) seen.set(r.id, (seen.get(r.id) ?? 0) + 1);
        for (const [id, n] of seen) {
          if (n > 1) {
            const versions = s.rows.filter((r) => r.id === id);
            expect(versions.some((v) => v.pending) && versions.some((v) => !v.pending), id).toBe(true);
          }
        }
      });

      it("pairs transfers with equal and opposite amounts", () => {
        for (const t of s.truth.filter((x) => x.transferPeer)) {
          const peer = s.truth.find((x) => x.id === t.transferPeer)!;
          expect(peer.transferPeer).toBe(t.id);
          expect(peer.amount).toBe(-t.amount);
          expect(peer.accountId).not.toBe(t.accountId);
        }
      });

      it("never shows a pending row and its posted row on the same day", () => {
        for (const t of s.truth) {
          const rows = s.rows.filter((r) => r.truthId === t.id);
          for (let d = s.startDate; d <= addDays(s.endDate, 10); d = addDays(d, 1)) {
            expect(rows.filter((r) => rowVisibleOn(r, d)).length, `${t.id} on ${d}`).toBeLessThanOrEqual(1);
          }
        }
      });
    });
  }

  it("is deterministic for a given seed", () => {
    expect(JSON.stringify(household(99))).toBe(JSON.stringify(household(99)));
  });
});

describe("snapshot", () => {
  it("shows the pre-tip pending amount, then the posted amount with a new id", () => {
    const s = getScenario("tip-changes-amount-and-id")!;
    const before = snapshot(s, "2026-10-06", { pending: true }).accounts[0].transactions;
    const after = snapshot(s, "2026-10-08", { pending: true }).accounts[0].transactions;
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ amount: "-57.00", pending: true, posted: 0 });
    expect(after).toHaveLength(1);
    expect(after[0].amount).toBe("-68.40");
    expect(after[0].pending).toBeUndefined();
    expect(after[0].id).not.toBe(before[0].id);
  });

  it("hides pending rows unless asked for them", () => {
    const s = getScenario("tip-changes-amount-and-id")!;
    expect(snapshot(s, "2026-10-06").accounts[0].transactions).toHaveLength(0);
  });

  it("filters by start-date on the reported date", () => {
    const s = getScenario("backdated-post")!;
    const rows = snapshot(s, "2026-10-12", { startDate: "2026-10-08" }).accounts[0].transactions;
    expect(rows.map((r) => r.amount)).toEqual(["-12.00"]);
  });

  it("drops a declined pending row after it is reversed", () => {
    const s = getScenario("declined-pending-vanishes")!;
    expect(snapshot(s, "2026-10-07", { pending: true }).accounts[0].transactions).toHaveLength(1);
    expect(snapshot(s, "2026-10-08", { pending: true }).accounts[0].transactions).toHaveLength(0);
  });

  it("reports balances from posted rows", () => {
    const s = getScenario("transfer-three-days-apart")!;
    const day1 = snapshot(s, "2026-10-06").accounts;
    const day5 = snapshot(s, "2026-10-12").accounts;
    expect(day1.find((a) => a.id.includes("chk"))!.balance).toBe("2750.00");
    expect(day1.find((a) => a.id.includes("sav"))!.balance).toBe("8000.00");
    expect(day5.find((a) => a.id.includes("sav"))!.balance).toBe("8500.00");
  });
});
