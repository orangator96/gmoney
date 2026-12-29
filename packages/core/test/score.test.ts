import { expect, it } from "vitest";
import { score, type Evidence } from "../src/score.ts";

const row = (label: string, day: number, cents: number, account = "card"): Evidence => ({ label, day, cents, account, words: new Set(["HARBOR"]) });

it("barely moves toward the payee with fewer rows for an account new to all of them", () => {
  const rows = [...Array.from({ length: 6 }, (_, i) => row("bill", i * 30, -9000)), row("other", 170, -8000)];
  const share = (account: string) => score(rows, row("", 185, -8500, account)).find((s) => s.label === "other")!.share;
  expect(share("new")).toBeCloseTo(share("card"), 1);
});
