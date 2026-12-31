// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskGlen } from "../src/AskGlen.tsx";
import { askQuestion, forgetConversation, setConversationHousehold } from "../src/askConversation.ts";
import type { Account, AnswerReport, Category, MoneyReport, ReportSettings } from "../src/api.ts";

let reports: AnswerReport[] = [];
let fixes: { accountId: string; count: number }[] | undefined;
/** The days "this month" means when the tile is drawn. */
let month = { from: "2026-03-01", to: "2026-03-31" };
const asked: ReportSettings[] = [];
const askedAsOf: string[] = [];

const report = (s: ReportSettings): MoneyReport => {
  const range = typeof s.dates === "object" ? s.dates : month;
  const side = { total: 0, amounts: [0], uncategorized: null, categories: [], tracking: [] };
  return {
    ...range, accounts: "on-budget", accountIds: ["chk"], categoryId: s.categoryId ?? null, by: s.by ?? "auto", interval: "month",
    intervals: [{ id: "month", allowed: true }],
    totals: { in: 100000, out: 5162, net: 94838 },
    periods: [{ ...range, in: 100000, out: 5162, running: 5162 }],
    columns: [range], in: side, out: side, counted: 3, unapproved: { count: 0, amount: 0 }, leftOut: { count: 0, amount: 0 },
  };
};

vi.mock("../src/api.ts", async (orig) => ({
  ...(await orig<typeof import("../src/api.ts")>()),
  postEvents: async (_path: string, _body: unknown, on: (type: string, data: unknown) => void) => on("answer", { text: "Here.", citations: [], tools: [], model: "m", location: "network", reports, fixes }),
  api: {
    ai: async () => ({ features: [], providers: [] }),
    transactions: async () => ({ rows: [] }),
    inAndOut: async (s: ReportSettings) => (asked.push(s), report(s)),
    whatChanged: async (s: ReportSettings, today: string) => (
      asked.push(s),
      askedAsOf.push(today),
      { now: typeof s.dates === "object" ? s.dates : month, against: s.against ?? "before", earlier: [{ from: "2026-02-01", to: "2026-02-28" }], accounts: "on-budget", accountIds: ["chk"], nothingBefore: null, totals: { now: 5000, before: 3000, change: 2000 }, categories: [{ id: "food", name: "Groceries", kind: "category", before: 3000, now: 5000, change: 2000, biggest: null, payees: [] }], unapproved: { count: 0, amount: 0 }, leftOut: { count: 0, amount: 0 } }
    ),
  },
}));

afterEach(() => {
  cleanup();
  forgetConversation();
  asked.length = 0;
  askedAsOf.length = 0;
  fixes = undefined;
  month = { from: "2026-03-01", to: "2026-03-31" };
  history.replaceState(null, "", "/");
});

const open = async (answer: AnswerReport) => {
  reports = [answer];
  setConversationHousehold("home");
  await askQuestion("How are we doing?", () => "");
  const props = { onPin: vi.fn(), navigate: vi.fn() };
  const categories = [{ id: "food", name: "Groceries" } as Category];
  render(<AskGlen onClose={() => {}} openTransaction={() => {}} reviewSuggestions={() => {}} settings={() => {}} seq={0} accounts={[]} closedAccounts={[]} categories={categories} {...props} />);
  return props;
};
const march = { from: "2026-03-01", to: "2026-03-31" };

describe("the report under one of Glen's answers", () => {
  it("is named by its preset, opens the report, and pins as it was asked", async () => {
    const p = await open({ report: "in-and-out", settings: {}, days: march, visual: "bars" });
    const tile = within(await screen.findByRole("group", { name: "In and out, This month · On budget" }));
    await tile.findAllByText("+$948");
    fireEvent.click(tile.getByRole("button", { name: "Pin to Today" }));
    expect(p.onPin).toHaveBeenCalledWith({}, "bars", "in-and-out");
    fireEvent.click(tile.getByRole("link", { name: "In and out" }));
    expect(p.navigate).toHaveBeenCalledWith({ kind: "report", settings: {} });
  });

  it("keeps the days it was asked about once the preset means others, and still pins the preset", async () => {
    month = { from: "2026-04-01", to: "2026-04-30" };
    const p = await open({ report: "in-and-out", settings: {}, days: march, visual: "bars" });
    const tile = within(await screen.findByRole("group", { name: "In and out, 03/01/2026 – 03/31/2026 · On budget" }));
    await waitFor(() => expect(asked.at(-1)).toEqual({ dates: march }));
    expect(tile.getByRole("link", { name: "In and out" }).getAttribute("href")).toBe("/reports/in-and-out?dates=2026-03-01..2026-03-31");
    fireEvent.click(tile.getByRole("button", { name: "Pin to Today" }));
    expect(p.onPin).toHaveBeenCalledWith({}, "bars", "in-and-out");
  });

  it("is one category's name, total and money out", async () => {
    await open({ report: "in-and-out", settings: { categoryId: "food", by: "month" }, days: march, visual: "over-time" });
    const tile = within(await screen.findByRole("group", { name: "Groceries, This month · On budget · by month" }));
    expect(tile.getAllByText("$52").length).toBeGreaterThan(0);
    expect(tile.queryByText("In")).toBeNull();
    expect(tile.getByRole("img").getAttribute("aria-label")).toBe("Mar 2026: out $51.62");
  });
});

describe("fixes Glen left", () => {
  const acct = (suggestions: number) => ({ id: "chk", name: "Everyday Checking", type: "checking", suggestions }) as Account;
  const panel = (accounts: Account[], reviewFixes: (id: string) => void) => (
    <AskGlen onClose={() => {}} openTransaction={() => {}} reviewSuggestions={reviewFixes} settings={() => {}} seq={0} accounts={accounts} closedAccounts={[]} categories={[]} navigate={() => {}} />
  );

  it("have a button to their account's suggestions, which counts what waits now and goes once nothing does", async () => {
    fixes = [{ accountId: "chk", count: 6 }];
    reports = [];
    setConversationHousehold("home");
    await askQuestion("Why is checking off?", () => "");
    const reviewFixes = vi.fn();
    const drawn = render(panel([acct(5)], reviewFixes));
    fireEvent.click(screen.getByRole("button", { name: "Review 5 suggestions in Everyday Checking" }));
    expect(reviewFixes).toHaveBeenCalledWith("chk");
    drawn.rerender(panel([acct(0)], reviewFixes));
    expect(screen.queryByRole("button", { name: /^Review/ })).toBeNull();
  });

  it("counts why spending changed as of the day asked, and names the days once the month turns", async () => {
    month = { from: "2026-04-01", to: "2026-04-30" };
    const p = await open({ report: "what-changed", settings: {}, days: march, earlier: { from: "2026-02-01", to: "2026-02-28" }, asked: "2026-03-31", visual: "changes" });
    const tile = within(await screen.findByRole("group", { name: "What changed, 03/01/2026 – 03/31/2026 against 02/01/2026 – 02/28/2026 · On budget" }));
    await tile.findByText("Groceries");
    await waitFor(() => expect(askedAsOf.at(-1)).toBe("2026-03-31"));
    expect(asked.at(-1)).toEqual({});
    expect(tile.getByRole("link", { name: "What changed" }).getAttribute("href")).toBe("/reports/what-changed?dates=2026-03-01..2026-03-31&against=2026-02-01..2026-02-28");
    fireEvent.click(tile.getByRole("button", { name: "Pin to Today" }));
    expect(p.onPin).toHaveBeenCalledWith({}, "changes", "what-changed");
  });

  it("keeps an average's ranges on a later day, and opens it by its preset", async () => {
    month = { from: "2026-03-01", to: "2026-03-24" };
    const p = await open({ report: "what-changed", settings: { against: "average-3" }, days: { from: "2026-03-01", to: "2026-03-23" }, asked: "2026-03-23", visual: "changes" });
    const tile = within(await screen.findByRole("group", { name: "What changed, 03/01/2026 – 03/23/2026 against average of 1 · On budget" }));
    await waitFor(() => expect(askedAsOf.at(-1)).toBe("2026-03-23"));
    expect(asked.at(-1)).toEqual({ against: "average-3" });
    // Also where the browser follows the link itself, as on a cmd-click.
    expect(tile.getByRole("link", { name: "What changed" }).getAttribute("href")).toBe("/reports/what-changed?against=average-3");
    fireEvent.click(tile.getByRole("link", { name: "What changed" }));
    expect(p.navigate).toHaveBeenCalledWith({ kind: "report", report: "what-changed", settings: { against: "average-3" } });
  });
});
