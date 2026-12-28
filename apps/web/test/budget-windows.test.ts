import { describe, expect, it } from "vitest";
import { period, type ShowBy } from "../src/budget/windows.ts";

const range = (showBy: ShowBy, today: string, back = 0) => {
  const { from, to } = period(showBy, today, back);
  return [from, to];
};

describe("the budget's periods", () => {
  it("finds the one a day is in", () => {
    // 12/28/2026 is a Monday.
    expect(range("30-days", "2026-12-28")).toEqual(["2026-11-29", "2026-12-28"]);
    expect(range("week", "2026-12-28")).toEqual(["2026-12-27", "2027-01-02"]);
    expect(range("two-weeks", "2026-12-28")).toEqual(["2026-12-21", "2027-01-03"]);
    expect(range("half-month", "2026-12-28")).toEqual(["2026-12-16", "2026-12-31"]);
    expect(range("month", "2026-02-10")).toEqual(["2026-02-01", "2026-02-28"]);
    expect(range("quarter", "2026-05-10")).toEqual(["2026-04-01", "2026-06-30"]);
    expect(range("year", "2026-05-10")).toEqual(["2026-01-01", "2026-12-31"]);
  });

  it("steps back without gaps or overlaps, across a year's end", () => {
    expect(range("half-month", "2027-01-05", 1)).toEqual(["2026-12-16", "2026-12-31"]);
    expect(range("month", "2027-01-05", 1)).toEqual(["2026-12-01", "2026-12-31"]);
    expect(range("quarter", "2027-01-05", 1)).toEqual(["2026-10-01", "2026-12-31"]);
    expect(range("year", "2027-01-05", 2)).toEqual(["2025-01-01", "2025-12-31"]);
    for (const showBy of ["30-days", "week", "two-weeks", "half-month", "month", "quarter", "year"] as const) {
      for (let back = 0; back < 30; back++) {
        const before = new Date(Date.parse(period(showBy, "2026-03-15", back).from) - 86_400_000).toISOString().slice(0, 10);
        expect(period(showBy, "2026-03-15", back + 1).to, `${showBy} ${back}`).toBe(before);
      }
    }
  });

  it("names each", () => {
    expect(period("month", "2026-12-28").label).toBe("December 2026");
    expect(period("quarter", "2026-12-28").label).toBe("Oct to Dec 2026");
    expect(period("week", "2026-12-28").label).toBe("12/27/2026 to 01/02/2027");
  });
});
