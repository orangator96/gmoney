import { describe, expect, it } from "vitest";
import { priceLabel } from "../src/modelPrice.ts";

describe("model prices", () => {
  it("shows dollars per million tokens, free, a missing half, or nothing", () => {
    expect(priceLabel({ id: "a", inPerM: 0.25, outPerM: 2 })).toBe("$0.25 in · $2 out");
    expect(priceLabel({ id: "a", inPerM: 0.27, outPerM: 1.1 })).toBe("$0.27 in · $1.10 out");
    expect(priceLabel({ id: "a", inPerM: 0.075, outPerM: 0.3 })).toBe("$0.075 in · $0.30 out");
    expect(priceLabel({ id: "a", inPerM: 0, outPerM: 0 })).toBe("free");
    expect(priceLabel({ id: "a", inPerM: 3 })).toBe("$3 in · ? out");
    expect(priceLabel({ id: "a" })).toBeNull();
    expect(priceLabel(undefined)).toBeNull();
  });
});
