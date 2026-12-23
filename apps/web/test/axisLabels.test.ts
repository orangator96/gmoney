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
});
