import { describe, expect, it } from "vitest";
import { categoryLabel, shortCategoryLabel, type Category } from "../src/api.ts";

const c = (path: string[]): Category => ({ id: "x", name: path.at(-1)!, parent_id: null, sort: 0, hidden: false, visible: true, depth: path.length, path, leaf: true, role: null, income: false, version: 1 });

describe("category labels", () => {
  it("shows the full path with ›", () => {
    expect(categoryLabel(c(["Food", "Dining out", "Coffee"]))).toBe("Food › Dining out › Coffee");
  });
  it("keeps short paths whole and cuts the middle of long ones", () => {
    expect(shortCategoryLabel(c(["Food", "Coffee"]))).toBe("Food › Coffee");
    expect(shortCategoryLabel(c(["Travel", "Trips", "Summer holiday", "Flights", "Carry-on baggage fees"]))).toBe("Travel › … › Carry-on baggage fees");
    expect(shortCategoryLabel(c(["A", "B", "C"]))).toBe("A › B › C");
  });
});
