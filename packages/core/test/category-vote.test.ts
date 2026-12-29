// The vote on random histories: a few odd rows mustn't beat a well-supported usual category (design/categories.md, "The vote").
import { describe, expect, it } from "vitest";
import { defaultOf } from "../src/categorize.ts";
import { voteCategory, type Vote } from "../src/category-vote.ts";

let seed = 1;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const between = (a: number, b: number) => a + rand() * (b - a);
const whole = (a: number, b: number) => Math.floor(between(a, b + 1));
const pick = (rows: Vote[], x: Vote) => voteCategory(rows, x, defaultOf(rows.map((r) => r.categoryId))!.categoryId).categoryId;

/** How each history's amounts come about, around its own size. */
const AMOUNTS: Record<string, (size: number) => number> = {
  varied: (size) => Math.round(size * Math.exp(between(-1.1, 1.1))),
  "close together": (size) => Math.round(size * between(0.85, 1.15)),
  round: () => whole(1, 12) * 500,
  "all the same": (size) => size,
};

/** The share of rows guessed wrong among the usual ones, each from the rows before it. */
function usualWrong(amount: (size: number) => number, oddRate: number, cards: number) {
  let wrong = 0, all = 0;
  for (let i = 0; i < 150; i++) {
    seed = i * 7919 + 11;
    const size = -whole(1000, 20000);
    const rows: Vote[] = [];
    for (let j = 0; j < 40; j++) {
      const x = { categoryId: rand() < oddRate ? (rand() < 0.5 ? "odd" : "other") : "usual", cents: -Math.abs(amount(size)), account: `card ${whole(1, cards)}` };
      if (j >= 8 && x.categoryId === "usual") (all++, (wrong += Number(pick(rows, x) !== "usual")));
      rows.push(x);
    }
  }
  return wrong / all;
}

describe("odd rows at random", () => {
  // The limits are what the fixed rules before the vote got wrong on such histories, or a little above.
  for (const [rate, most] of [[0.05, 0.02], [0.1, 0.04]] as const)
    it.each(Object.keys(AMOUNTS).flatMap((k) => [1, 3].map((cards) => [k, cards] as const)))(`${rate * 100}% of them, %s amounts, %i card(s)`, (kind, cards) => {
      expect(usualWrong(AMOUNTS[kind], rate, cards)).toBeLessThanOrEqual(most);
    });
});

describe("one odd row among many, anywhere", () => {
  const NEXT: Record<string, (x: Vote, odd: Vote) => Vote> = {
    "on the odd row's card": (x, odd) => ({ ...x, account: odd.account }),
    "on a new card": (x) => ({ ...x, account: "new" }),
    "a first refund": (x) => ({ ...x, cents: -x.cents }),
    "a far amount": (x) => ({ ...x, cents: x.cents * 30 }),
  };
  it.each(Object.keys(NEXT))("%s", (kind) => {
    let wrong = 0;
    for (let i = 0; i < 600; i++) {
      seed = i * 7919 + 5;
      const row = (categoryId: string): Vote => ({ categoryId, cents: -Math.round(3000 * Math.exp(between(-1.1, 1.1))), account: `card ${whole(1, 3)}` });
      const rows = Array.from({ length: whole(6, 60) }, () => row("usual"));
      const odd = row("odd");
      rows.splice(whole(0, rows.length), 0, odd);
      wrong += Number(pick(rows, NEXT[kind](row("usual"), odd)) !== "usual");
    }
    expect(wrong / 600).toBeLessThanOrEqual(0.01);
  });
});

it("keeps the usual one of two single rows at an amount like neither", () => {
  const rows: Vote[] = [{ categoryId: "old", cents: -1250, account: "card" }, { categoryId: "new", cents: -1250, account: "card" }];
  expect(pick(rows, { categoryId: "", cents: -90000, account: "card" })).toBe("old");
});
