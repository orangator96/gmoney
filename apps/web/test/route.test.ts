import { describe, expect, it } from "vitest";
import { formatRoute, parseRoute, type Route } from "../src/route.ts";

describe("addresses", () => {
  it.each<[string, Route]>([
    ["/", { kind: "today" }],
    ["/transactions", { kind: "transactions", tab: "review" }],
    ["/transactions/all", { kind: "transactions", tab: "all" }],
    ["/transactions/uncategorized", { kind: "transactions", tab: "uncategorized" }],
    ["/transactions/transfers", { kind: "transactions", tab: "transfers" }],
    ["/accounts/a-1", { kind: "transactions", accountId: "a-1", tab: "all" }],
    ["/accounts/a-1/review", { kind: "transactions", accountId: "a-1", tab: "review" }],
    ["/accounts/a%2Fb%23c", { kind: "transactions", accountId: "a/b#c", tab: "all" }],
    ["/settings", { kind: "settings", section: "banks" }],
    ["/settings/households", { kind: "settings", section: "households" }],
  ])("%s is one page, both ways", (path, route) => {
    expect(parseRoute(path)).toEqual(route);
    expect(formatRoute(route)).toBe(path);
  });
});
