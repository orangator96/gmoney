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
    ["/suggestions", { kind: "suggestions" }],
    ["/suggestions/a-1", { kind: "suggestions", accountId: "a-1" }],
  ])("%s is one page, both ways", (path, route) => {
    expect(parseRoute(path)).toEqual(route);
    expect(formatRoute(route)).toBe(path);
  });
});

describe("a report's address", () => {
  it.each<[string, Route]>([
    ["/reports/in-and-out", { kind: "report", settings: {} }],
    ["/reports/in-and-out?dates=last-6-months&by=week", { kind: "report", settings: { dates: "last-6-months", by: "week" } }],
    ["/reports/in-and-out?dates=year-to-date", { kind: "report", settings: { dates: "year-to-date" } }],
    ["/reports/in-and-out?dates=2026-07-01..2026-09-15&accounts=all", { kind: "report", settings: { dates: { from: "2026-07-01", to: "2026-09-15" }, accounts: "all" } }],
    ["/reports/in-and-out?by=month&category=c-1", { kind: "report", settings: { by: "month", categoryId: "c-1" } }],
    ["/reports/money-flow?payees=1&levels=1", { kind: "report", report: "money-flow", settings: { payees: true, levels: true } }],
    ["/reports/in-and-out?category=c-1&payees=1&chart=spending&view=ring", { kind: "report", settings: { categoryId: "c-1", payees: true, chart: "spending" }, view: "ring" }],
    ["/reports/in-and-out?accounts=a-1,a-2&by=2-weeks", { kind: "report", settings: { accounts: ["a-1", "a-2"], by: "2-weeks" } }],
  ])("%s is one page, both ways", (path, route) => {
    expect(parseRoute(path)).toEqual(route);
    expect(formatRoute(route)).toBe(path);
  });

  it("leaves what it can't read, and the defaults, at the default", () => {
    for (const query of ["dates=soon", "dates=2026-09-15..2026-07-01", "dates=2026-02-30..2026-03-01", "dates=this-month", "by=hour", "by=auto", "accounts=on-budget", "accounts=,"])
      expect(parseRoute(`/reports/in-and-out?${query}`)).toEqual({ kind: "report", settings: {} });
    expect(parseRoute("/reports")).toEqual({ kind: "report", settings: {} });
  });
});
