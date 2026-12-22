import { describe, expect, it } from "vitest";
import { checkNumber, checkPayee } from "../src/checks.ts";

describe("check numbers", () => {
  it("reads the number from the usual ways banks write a check", () => {
    expect(checkNumber("CHECK 1042")).toBe("1042");
    expect(checkNumber("Check # 1042")).toBe("1042");
    expect(checkNumber("CHK #001042")).toBe("1042");
    expect(checkNumber("Check # Xxxxxx7289")).toBe("7289");
    expect(checkNumber("CHECK NO. 315")).toBe("315");
    expect(checkNumber("Check paid #88")).toBe("88");
  });

  it("leaves other descriptions alone", () => {
    expect(checkNumber("CHECKCARD 0412 BLUE BOTTLE")).toBeNull();
    expect(checkNumber("Check")).toBeNull();
    expect(checkNumber("Deposit@mobile")).toBeNull();
    expect(checkNumber("TRANSFER FROM CHECKING 1234")).toBeNull();
    expect(checkNumber(null)).toBeNull();
  });

  it("names a check by its number only while its payee is just Check", () => {
    expect(checkPayee("Check", "Check # Xxxxxx7289")).toBe("Check #7289");
    expect(checkPayee("Check #", "CHECK # XXXXXX7289")).toBe("Check #7289");
    expect(checkPayee(null, "CHECK 1042")).toBe("Check #1042");
    expect(checkPayee("Lawn Care Co", "CHECK 1042")).toBeNull();
    expect(checkPayee("Check", "Check")).toBeNull();
  });
});
