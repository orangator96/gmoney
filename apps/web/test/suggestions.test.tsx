// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoleContext } from "../src/access.ts";
import type { AssistantSuggestion, AssistantSuggestions, CategoryStepView, SuggestionRow, SuggestionsOutcome } from "../src/api.ts";
import { SuggestionsPage } from "../src/SuggestionsPage.tsx";
import { appliedWords, changes, grouped, stepFlags, stepWords, titleWords } from "../src/suggestions.ts";

const row = (id: string, payee: string, amount: number): SuggestionRow => ({
  id, accountId: "chk", account: "Checking", date: "2026-12-02", amount, payee, bankDescription: payee.toUpperCase(), memo: null, categoryId: null, categoryPath: null, cleared: "uncleared", pending: false, approved: true,
});
const item = (id: string, kind: string, extra: Partial<AssistantSuggestion> = {}): AssistantSuggestion => ({
  id, version: 1, kind, reason: "Said the receipt", origin: { kind: "mcp", name: "Claude", model: null }, stale: null, accountIds: ["chk"],
  row: row(`t${id}`, `Shop ${id}`, -500), other: null, rowPeer: null, otherPeer: null, add: null, from: {}, to: {}, made: null, ...extra,
});
const recategorized = (id: string, extra: Partial<AssistantSuggestion> = {}) =>
  item(id, "change", { from: { categoryId: "d", categoryPath: "Dining out" }, to: { categoryId: "g", categoryPath: "Groceries" }, ...extra });
const step = (n: number, extra: Partial<CategoryStepView>): CategoryStepView => ({
  n, action: "create", reason: null, from: null, to: ["Pets"], transactions: 0, inside: 0, goals: [], income: null, problem: null, ...extra,
});
const set = (steps: CategoryStepView[]) => ({ id: "set", version: 4, summary: null, origin: { name: "Claude", model: null }, basis: "b1", toDistribute: null, steps });

describe("the words and groups", () => {
  it("names the one assistant in the title, and none when there are two", () => {
    expect(titleWords(212, ["Claude", "Claude"])).toBe("212 suggestions from Claude");
    expect(titleWords(2, ["Claude", "Glen"])).toBe("2 suggestions");
  });
  it("says what was left out of an Apply", () => {
    expect(appliedWords(211, 0)).toBe("Applied 211");
    expect(appliedWords(208, 3)).toBe("Applied 208. 3 changed since and were left out.");
    expect(appliedWords(2, 1)).toBe("Applied 2. 1 changed since and was left out.");
  });
  it("keeps the groups in order, one per category change inside Transactions, and only those with something", () => {
    const list = [
      item("1", "delete"),
      recategorized("2"),
      item("3", "change", { to: { payee: "Water" }, from: { payee: "WTR" } }),
      item("4", "split", { to: { split: [] } }),
      item("5", "unlink"),
      recategorized("6", { to: { categoryId: "g", categoryPath: "Groceries", payee: "Corner Market" }, from: { categoryId: "d", categoryPath: "Dining out", payee: "CORNER" } }),
    ];
    const out = grouped(list, [step(1, {})]);
    expect(out.map((g) => g.title)).toEqual(["Categories", "Transactions", "Transfers", "Delete"]);
    expect(out[1]!.groups!.map((g) => [g.title, g.rows!.map((s) => s.id)])).toEqual([["Dining out → Groceries", ["2", "6"]], ["Splits", ["4"]], ["Payee and memo", ["3"]]]);
    expect(changes(list[5]!)).toEqual([{ old: "Dining out", new: "Groceries", title: "Dining out → Groceries" }, { old: "CORNER", new: "Corner Market" }]);
    expect(changes(item("7", "cleared", { to: { cleared: "uncleared" } }))).toEqual([{ old: "Cleared", new: "Uncleared" }]);
  });
  it("names categories by their own name, and whole where that would read the same twice", () => {
    const moved = (from: string, to: string) => item("9", "change", { from: { categoryPath: from }, to: { categoryId: "x", categoryPath: to } });
    expect(grouped([moved("Food › Dining out", "Food › Groceries")], [])[0]!.groups![0]!.title).toBe("Dining out → Groceries");
    expect(changes(moved("Kids › Sports", "Adults › Sports"))).toMatchObject([{ old: "Kids › Sports", new: "Adults › Sports" }]);
  });
  it("says what a category change does", () => {
    expect(stepWords(step(1, { to: ["Home", "Garden"] }))).toBe("New category Home › Garden");
    expect(stepWords(step(1, { action: "rename", from: ["Eating"], to: ["Dining out"] }))).toBe("Rename Eating to Dining out");
    expect(stepWords(step(1, { action: "merge", from: ["Coffee shops"], to: ["Coffee"], transactions: 14 }))).toBe("Merge Coffee shops into Coffee · 14 transactions");
    expect(stepWords(step(1, { action: "move", from: ["Home", "Water"], to: ["Water"] }))).toBe("Move Water from Home to Top level");
    expect(stepWords(step(1, { action: "delete", from: ["Home", "Misc"], to: null }))).toBe("Delete Home › Misc");
    expect(stepFlags(step(1, { from: ["Home"], income: "in", goals: ["Home"], inside: 3 }))).toEqual(["Becomes money in", "Its goal is removed", "With 3 inside it"]);
  });
});

let data: AssistantSuggestions;
let asked: string[];
let outcomes: { leaveOut: string[]; leaveOutSteps: number[]; account?: string }[];
let figures: (body: { leaveOut: string[] }) => SuggestionsOutcome | Promise<SuggestionsOutcome>;
let ran: unknown[];
let said: string | undefined;

const bank = (difference: number) => ({ total: 0, check: { agrees: !difference, through: null, difference } });
beforeEach(() => {
  data = { suggestions: [recategorized("1"), recategorized("2"), item("3", "delete", { stale: "the transaction is gone" })], categories: null };
  asked = [];
  outcomes = [];
  ran = [];
  said = undefined;
  figures = (b) => ({ accounts: [{ accountId: "chk", name: "Card", now: bank(1800), after: bank(b.leaveOut.length ? 1800 : 0) }], toDistribute: null, refused: [] });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const at = new URL(url, "http://x");
    asked.push(at.pathname + at.search);
    if (at.pathname === "/api/suggestions") return Response.json(data);
    if (at.pathname === "/api/categories/changes") {
      const out = at.searchParams.get("leaveOut")!.split(",").map(Number);
      return Response.json({ ...data.categories!, steps: data.categories!.steps.map((s) => (s.n === 2 && out.includes(1) ? { ...s, problem: "Needs Pets" } : s)) });
    }
    const body = JSON.parse(String(init!.body));
    outcomes.push(body);
    return Response.json(await figures(body));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const run = vi.fn(async (cmd: Record<string, unknown>, done?: string | ((r: unknown) => string)) => {
  ran.push(cmd);
  const result = { applied: (cmd.items as unknown[]).length - 1, leftOut: [] };
  said = typeof done === "function" ? done(result) : done;
  return result;
});
const batch = vi.fn(async (work: (exec: (c: Record<string, unknown>) => Promise<unknown>) => Promise<void>, done?: string | (() => string)) => {
  await work(async (c) => void ran.push(c));
  said = typeof done === "function" ? done() : done;
  return true;
});
const page = (seq = 1, role: "owner" | "view-only" = "owner") => (
  <RoleContext.Provider value={role}>
    <SuggestionsPage seq={seq} run={run} batch={batch} />
  </RoleContext.Provider>
);
const button = (name: RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const box = (name: RegExp | string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const ready = () => waitFor(() => expect(button(/^Apply/).disabled).toBe(false));

describe("the suggestions screen", () => {
  it("starts with everything ticked but what is out of date, asks for the figures and applies what is ticked", async () => {
    render(page());
    expect(await screen.findByRole("heading", { name: "3 suggestions from Claude" })).toBeTruthy();
    await ready();
    expect(box(/^Shop 3/).disabled).toBe(true);
    expect(box(/^Shop 3/).checked).toBe(false);
    expect(screen.getByText("The transaction is gone")).toBeTruthy();
    expect(screen.getByText(/Card difference from bank/).textContent).toBe("Card difference from bank: $18.00 → $0.00");
    expect(outcomes).toEqual([{ leaveOut: [], leaveOutSteps: [] }]);
    fireEvent.click(button(/^Apply 2/));
    await waitFor(() => expect(ran).toEqual([{ type: "applySuggestions", items: [{ id: "1", version: 1 }, { id: "2", version: 1 }] }]));
    expect(said).toBe("Applied 1. 1 changed since and was left out.");
  });

  it("keeps Apply off until the figures are for the ticks, one request at a time, and drops a late answer", async () => {
    render(page());
    await screen.findByRole("heading", { name: /suggestions/ });
    await ready();
    const held: (() => void)[] = [];
    const real = figures;
    figures = (b) => new Promise((go) => held.push(() => go(real(b) as SuggestionsOutcome)));
    fireEvent.click(box(/^Shop 1/));
    expect(button(/^Apply 1/).disabled).toBe(true);
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.click(box(/^Shop 1/));
    // Nothing else is asked while one is on its way.
    await act(() => new Promise((r) => setTimeout(r, 450)));
    expect(held).toHaveLength(1);
    await act(async () => held[0]!());
    // Its answer is for one unticked: not shown as these ticks', so Apply stays off.
    expect(button(/^Apply 2/).disabled).toBe(true);
    await waitFor(() => expect(held).toHaveLength(2));
    await act(async () => held[1]!());
    await ready();
    expect(outcomes.map((o) => o.leaveOut)).toEqual([[], ["1"], []]);
  });

  it("ticks a whole group, and leaves Apply off with nothing ticked", async () => {
    render(page());
    await screen.findByRole("heading", { name: /suggestions/ });
    fireEvent.click(box("All of Dining out → Groceries"));
    expect([box(/^Shop 1/).checked, box(/^Shop 2/).checked]).toEqual([false, false]);
    expect(button(/^Apply 0/).disabled).toBe(true);
  });

  it("shows 50 of a long group, and its box covers the rest", async () => {
    data = { suggestions: Array.from({ length: 96 }, (_, i) => recategorized(String(i + 1))), categories: null };
    render(page());
    await screen.findByRole("heading", { name: /96 suggestions/ });
    const section = within(screen.getByRole("region", { name: "Dining out → Groceries" }));
    expect(section.getAllByRole("checkbox")).toHaveLength(51);
    fireEvent.click(box("All of Dining out → Groceries"));
    expect(button(/^Apply 0/)).toBeTruthy();
    fireEvent.click(section.getByRole("button", { name: "46 more" }));
    expect(section.getAllByRole("checkbox")).toHaveLength(97);
  });

  it("folds a group", async () => {
    render(page());
    await screen.findByRole("heading", { name: /suggestions/ });
    const title = screen.getByRole("button", { name: /^Dining out → Groceries/ });
    fireEvent.click(title);
    expect(title.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("checkbox", { name: /^Shop 1/ })).toBeNull();
  });

  it("adds what arrives later unticked, and keeps what was unticked", async () => {
    const drawn = render(page(1));
    await screen.findByRole("heading", { name: /3 suggestions/ });
    fireEvent.click(box(/^Shop 1/));
    data = { ...data, suggestions: [...data.suggestions, recategorized("4")] };
    drawn.rerender(page(2));
    await screen.findByRole("heading", { name: /4 suggestions/ });
    expect([box(/^Shop 1/).checked, box(/^Shop 2/).checked, box(/^Shop 4/).checked]).toEqual([false, true, false]);
  });

  it("leaves out category steps with a problem, asks what unticking one does to the others, and applies the set", async () => {
    data = {
      suggestions: [recategorized("1")],
      categories: set([step(1, {}), step(2, { action: "move", from: ["Home", "Vet"], to: ["Pets", "Vet"] }), step(3, { action: "delete", from: ["Misc"], to: null, problem: "Has 2 things inside it" })]),
    };
    render(page());
    await screen.findByRole("heading", { name: "4 suggestions from Claude" });
    await ready();
    expect(outcomes[0]).toEqual({ leaveOut: [], leaveOutSteps: [3] });
    fireEvent.click(box("New category Pets"));
    expect(await screen.findByText("Needs Pets")).toBeTruthy();
    await ready();
    expect(outcomes.at(-1)).toEqual({ leaveOut: [], leaveOutSteps: [1, 2, 3] });
    fireEvent.click(box("New category Pets"));
    await waitFor(() => expect(button(/^Apply 3/).disabled).toBe(false));
    fireEvent.click(button(/^Apply 3/));
    await waitFor(() => expect(ran).toEqual([{ type: "applySuggestions", items: [{ id: "1", version: 1 }], categories: { id: "set", version: 4, basis: "b1", leaveOut: [3] } }]));
  });

  it("dismisses everything listed, ticked or not", async () => {
    data = { ...data, categories: set([step(1, {})]) };
    render(page());
    await screen.findByRole("heading", { name: /4 suggestions/ });
    fireEvent.click(box(/^Shop 1/));
    fireEvent.click(button(/^Dismiss/));
    await waitFor(() => expect(said).toBe("Dismissed 4"));
    expect(ran).toEqual([{ type: "dismissProposals", ids: ["1", "2", "3", "set"] }]);
  });

  it("shows the list to someone who can only view, with no boxes or bar, and asks for no figures", async () => {
    render(page(1, "view-only"));
    await screen.findByRole("heading", { name: /3 suggestions/ });
    expect(screen.getByText("Shop 1")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Apply|Dismiss)/ })).toBeNull();
    expect(outcomes).toEqual([]);
  });

  it("says when there is nothing", async () => {
    data = { suggestions: [], categories: null };
    render(page());
    expect(await screen.findByRole("heading", { name: "No suggestions" })).toBeTruthy();
  });
});

describe("a category that is only suggested", () => {
  const toPets = () => item("1", "change", { from: { categoryId: null, categoryPath: null }, to: { categoryId: null, categoryPath: "Pets" }, made: { setId: "set", step: 1, name: "Pets" } });

  it("groups under its new name", () => {
    expect(grouped([toPets()], [])[0]!.groups![0]!.title).toBe("Uncategorized → Pets");
    expect(changes(toPets())).toMatchObject([{ old: "Uncategorized", new: "Pets" }]);
  });

  it("says it needs the category while its step is unticked, and isn't applied then", async () => {
    data = { suggestions: [toPets(), recategorized("2")], categories: set([step(1, {})]) };
    render(page());
    await screen.findByRole("heading", { name: /3 suggestions/ });
    await ready();
    expect(box(/^Shop 1/).checked).toBe(true);
    fireEvent.click(box("New category Pets"));
    expect(screen.getByText("Needs Pets")).toBeTruthy();
    expect([box(/^Shop 1/).checked, box(/^Shop 1/).disabled]).toEqual([false, true]);
    await ready();
    expect(outcomes.at(-1)).toEqual({ leaveOut: ["1"], leaveOutSteps: [1] });
    fireEvent.click(button(/^Apply 1/));
    await waitFor(() => expect(ran).toEqual([{ type: "applySuggestions", items: [{ id: "2", version: 1 }] }]));
  });

  it("can't be applied where the set isn't listed", async () => {
    data = { suggestions: [toPets()], categories: null };
    render(page());
    expect(await screen.findByText("Needs Pets")).toBeTruthy();
    expect(box(/^Shop 1/).disabled).toBe(true);
  });
});
