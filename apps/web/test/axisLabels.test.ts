import { describe, expect, it } from "vitest";
import { axisLabels } from "../src/reports/labels.ts";

const quarters = Array.from({ length: 11 }, (_, i) => {
  const month = ((i + 1) % 4) * 3 + 1;
  const from = `${2024 + Math.floor((i + 1) / 4)}-${String(month).padStart(2, "0")}-01`;
  return { from, to: from };
});

describe("the labels under a chart", () => {
  it("are all written when there's room", () => {
    expect(axisLabels(quarters, "quarter", 900).filter(Boolean)).toHaveLength(11);
    expect(axisLabels(quarters, "quarter").filter(Boolean)).toHaveLength(11);
  });

  it("are thinned on a narrow chart, keeping the first quarter of a year", () => {
    expect(axisLabels(quarters, "quarter", 320)).toEqual(["", "Q3 ’24", "", "Q1 ’25", "", "Q3 ’25", "", "Q1 ’26", "", "Q3 ’26", ""]);
  });

  it("drop only the stub of a first month that has no room beside the next", () => {
    const days = Array.from({ length: 85 }, (_, i) => new Date(Date.UTC(2026, 8, 30 + i)).toISOString().slice(0, 10)).map((day) => ({ from: day, to: day }));
    for (const width of [300, 700, 1000]) expect(axisLabels(days, "day", width).filter(Boolean)).toEqual(["Oct", "Nov", "Dec"]);
    expect(axisLabels(days, "day").filter(Boolean)).toEqual(["Sep", "Oct", "Nov", "Dec"]);
  });
});
