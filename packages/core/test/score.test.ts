// What is new to every answer mustn't favor the one with the fewest rows (design/payees.md, "The scorer").
import { describe, expect, it } from "vitest";
import { score, type Asked, type Evidence } from "../src/score.ts";

const row = (label: string, day: number, cents: number, { account = "card", words = ["SHOP"] } = {}): Evidence => ({ label, day, cents, account, words: new Set(words) });
const next = (cents: number, day: number, more = {}): Asked => row("", day, cents, more);
const AMOUNTS = [-1800, -6200, -2500, -11000, -4100, -3300, -7400, -2100, -5200, -9000];
/** Ten rows of one answer with no rhythm, then one of another. */
const uneven = [...AMOUNTS.map((c, i) => row("many", i * i * 2, c)), row("one", 190, -3600)];
/** The same amounts every 30 days. */
const steady = [...AMOUNTS.map((c, i) => row("many", i * 30, c)), row("one", 281, -3600)];
const share = (rows: Evidence[], x: Asked, label: string, opts = { recent: true } as Parameters<typeof score>[2]) => score(rows, x, opts).find((s) => s.label === label)!.share;

describe("a row unlike any before it", () => {
  it.each([
    ["on another account", uneven, next(-4000, 200, { account: "other" })],
    ["money in for the first time", uneven, next(1500, 200)],
    ["money in, on another account", uneven, next(1500, 200, { account: "other" })],
    ["a far amount", uneven, next(-90000, 200)],
    ["off the rhythm", steady, next(-4000, 286)],
    ["with a word only a third answer has", [row("third", -9, -300, { words: ["SHOP", "FUEL"] }), row("third", -5, -300, { words: ["SHOP", "FUEL"] }), ...uneven], next(-4000, 200, { words: ["SHOP", "FUEL"] })],
  ] as const)("%s: one newer row of another answer isn't sure to win", (_, rows, x) => {
    expect(share([...rows], x, "one")).toBeLessThan(0.6);
  });

  it("isn't settled by which of two single rows is newer", () => {
    const rows = [row("old", 0, -1250), row("new", 20, -1250)];
    for (const x of [next(-900, 40), next(-1250, 40), next(900, 40, { account: "other" })]) expect(share(rows, x, "new")).toBeLessThan(0.6);
  });

  it("on an account not seen before counts against every payee learned for a bank's name", () => {
    const rows = [...Array.from({ length: 6 }, (_, i) => row("bill", i * 30, -9000)), row("other", 170, -4000)];
    const bank = { elseWeight: 2 };
    expect(share(rows, next(-52000, 185, { account: "other" }), "other", bank)).toBeLessThan(0.1);
    expect(share(rows, next(-52000, 185, { account: "other" }), "bill", bank)).toBeLessThan(0.1);
    expect(share(rows, next(-9000, 180), "bill", bank)).toBeGreaterThan(0.8);
  });
});
