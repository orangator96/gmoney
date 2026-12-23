import { afterEach, describe, expect, it } from "vitest";
import { localToday, presetRange, daysAgo, relativeDay, parseDay, showDate, showMoment } from "../src/dates.ts";

describe("presetRange", () => {
  it("this month", () => {
    expect(presetRange("this-month", "2026-01-01")).toEqual({ dateFrom: "2026-01-01", dateTo: "2026-01-31" });
    expect(presetRange("this-month", "2028-02-29")).toEqual({ dateFrom: "2028-02-01", dateTo: "2028-02-29" });
    expect(presetRange("this-month", "2026-12-31")).toEqual({ dateFrom: "2026-12-01", dateTo: "2026-12-31" });
    expect(presetRange("this-month", "2026-12-15")).toEqual({ dateFrom: "2026-12-01", dateTo: "2026-12-31" });
  });
  it("last month", () => {
    expect(presetRange("last-month", "2026-01-01")).toEqual({ dateFrom: "2025-12-01", dateTo: "2025-12-31" });
    expect(presetRange("last-month", "2028-03-31")).toEqual({ dateFrom: "2028-02-01", dateTo: "2028-02-29" });
    expect(presetRange("last-month", "2026-12-31")).toEqual({ dateFrom: "2026-11-01", dateTo: "2026-11-30" });
    expect(presetRange("last-month", "2026-12-15")).toEqual({ dateFrom: "2026-11-01", dateTo: "2026-11-30" });
  });
  it("last 90 days is today minus 89, with no end", () => {
    expect(presetRange("last-90", "2026-12-15")).toEqual({ dateFrom: "2026-09-17" });
    expect(presetRange("last-90", "2026-01-01")).toEqual({ dateFrom: "2025-10-04" });
    expect(presetRange("last-90", "2028-02-29")).toEqual({ dateFrom: "2027-12-02" });
  });
  it("this year", () => {
    expect(presetRange("this-year", "2028-02-29")).toEqual({ dateFrom: "2028-01-01", dateTo: "2028-12-31" });
    expect(presetRange("year-to-date", "2028-02-29")).toEqual({ dateFrom: "2028-01-01", dateTo: "2028-02-29" });
    expect(presetRange("this-year", "2026-12-31")).toEqual({ dateFrom: "2026-01-01", dateTo: "2026-12-31" });
  });
  it("reads today from local getters", () => {
    expect(localToday(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31");
    expect(localToday(new Date(2026, 0, 1, 0, 1))).toBe("2026-01-01");
  });
});

describe("sync times on Today", () => {
  const morning = new Date(2026, 11, 15, 8, 30); // 8:30 AM local, Dec 15
  it("takes a bare date as that local day, never the evening before", () => {
    expect(daysAgo("2026-12-15", morning)).toBe(0);
    expect(relativeDay("2026-12-15", morning)).toBe("today");
    expect(daysAgo("2026-12-14", morning)).toBe(1);
    expect(relativeDay("2026-12-14", morning)).toBe("yesterday");
    expect(relativeDay("2026-12-09", morning)).toBe("12/09/2026");
    expect(relativeDay("2025-12-09", morning)).toBe("12/09/2025");
  });
  it("shows the time for a full timestamp from today, and counts days by the local calendar", () => {
    const early = new Date(2026, 11, 15, 0, 5);
    expect(relativeDay(early.toISOString(), morning)).toMatch(/^12:05\sAM$/);
    const lateYesterday = new Date(2026, 11, 14, 23, 55);
    expect(daysAgo(lateYesterday.toISOString(), morning)).toBe(1);
    expect(relativeDay(lateYesterday.toISOString(), new Date(2026, 11, 15, 0, 1))).toBe("yesterday");
  });
});

describe("typed days", () => {
  const today = "2026-12-16";
  it("reads the forms people type", () => {
    for (const text of ["12/21", "12/21/26", "12/21/2026", "12212026", "2026-12-21", "Dec 21", "21 Dec 2026"]) expect(parseDay(text, today)).toBe("2026-12-21");
    expect(parseDay("12/5/25", today)).toBe("2025-12-05");
  });
  it("gives a day without a year the year closest to today, across a year end", () => {
    expect(parseDay("1/2", "2026-12-30")).toBe("2027-01-02");
    expect(parseDay("12/30", "2027-01-02")).toBe("2026-12-30");
    expect(parseDay("3/3", today)).toBe("2027-03-03");
  });
  it("knows leap days", () => {
    expect(parseDay("2/29", "2028-03-10")).toBe("2028-02-29");
    expect(parseDay("2/29", "2027-12-01")).toBe("2028-02-29");
    expect(parseDay("2/29/2028", today)).toBe("2028-02-29");
    // No leap year next to this one: the year has to be typed.
    expect(parseDay("2/29", "2026-03-01")).toBeNull();
    expect(parseDay("2/29/2027", today)).toBeNull();
  });
  it("refuses what isn't a day", () => {
    for (const bad of ["2026-02-30", "13/1/2026", "4/31", "1221", "122126", "12/21/202", "Foo 3", "", "Dec 0"]) expect(parseDay(bad, today)).toBeNull();
  });
});

describe("shown days never shift", () => {
  const before = process.env.TZ;
  afterEach(() => {
    process.env.TZ = before;
  });
  it.each(["Pacific/Kiritimati", "America/New_York", "Pacific/Pago_Pago"])("in %s", (zone) => {
    process.env.TZ = zone;
    for (const iso of ["2026-12-31", "2027-01-01", "2028-02-29", "2026-03-08", "2026-11-01"]) {
      const [y, m, d] = iso.split("-");
      expect(showDate(iso)).toBe(`${m}/${d}/${y}`);
      expect(parseDay(showDate(iso))).toBe(iso);
    }
    // A timestamp shows as the local day and time it fell on.
    const late = new Date(2026, 11, 31, 23, 30).toISOString();
    expect(showDate(late)).toBe("12/31/2026");
    expect(showMoment(late)).toMatch(/^12\/31\/2026 11:30\sPM$/);
    // A bare day (what a bank sync stores) has no time to make up.
    expect(showMoment("2026-12-22")).toBe("12/22/2026");
  });
});
