// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Category, Tx, WayResult } from "../src/api.ts";
import { RoleContext } from "../src/access.ts";
import { Guesses, TransactionDetail } from "../src/transactions/index.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const categories = [
  { id: "dining", path: ["Food", "Dining out"] },
  { id: "groceries", path: ["Food", "Groceries"] },
] as unknown as Category[];
const t = { id: "t1", version: 1, category_id: "groceries", splits: [] } as unknown as Tx;
const run = async () => ({});

function answer(guesses: WayResult[] | null) {
  const fetch = vi.fn(async (_url: string) => (guesses ? new Response(JSON.stringify({ guesses })) : new Response("{}", { status: 500 })));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const line = (way: string) => document.querySelector(`[data-way="${way}"]`)!.textContent;
const open = () => fireEvent.click(screen.getByRole("button", { name: "Compare guesses" }));

it("asks for nothing until opened, then shows each way's answer, and hides again", async () => {
  const fetch = answer([
    { way: "rule", categoryId: null, used: false, why: "no_match" },
    { way: "history", categoryId: "dining", used: true },
    { way: "similar", categoryId: null, used: false, why: "not_sure", detail: { categoryId: "dining", confidence: 0.62, need: 0.8 } },
    { way: "model", categoryId: null, used: false, why: "no_suggestion" },
  ]);
  render(<Guesses t={t} categories={categories} run={run} />);
  expect(fetch).not.toHaveBeenCalled();
  open();
  expect(screen.getByText("Loading…")).toBeTruthy();
  await screen.findByText("No match");
  expect(fetch.mock.calls[0][0]).toContain("/transactions/t1/guesses");
  expect(line("history")).toContain("Food › Dining outWas Food › GroceriesUsed");
  expect(line("similar")).toContain("Not sure enoughFood › Dining out 62%, needs 80%");
  expect(line("model")).toContain("GlenNo suggestion");
  fireEvent.click(screen.getByRole("button", { name: "Hide guesses" }));
  expect(screen.queryByText("No match")).toBeNull();
});

const picks: WayResult[] = [
  { way: "history", categoryId: "dining", used: false },
  { way: "similar", categoryId: "groceries", used: true, confidence: 0.94, similarCount: 12 },
  { way: "model", categoryId: null, used: false, why: "no_suggestion" },
];

it("files the row under a pick it doesn't have yet, once", async () => {
  answer(picks);
  const sent = vi.fn(async (_cmd: Record<string, unknown>) => ({}));
  render(<Guesses t={t} categories={categories} run={sent} />);
  open();
  const use = await screen.findByRole("button", { name: "Use Food › Dining out from Last time" });
  // The row's own category and a way with no pick offer nothing.
  expect(screen.getAllByRole("button", { name: /^Use / })).toEqual([use]);
  fireEvent.click(use);
  fireEvent.click(use);
  expect(sent.mock.calls).toEqual([[{ type: "categorize", id: "t1", version: 1, categoryId: "dining" }]]);
});

it("can be tried again when the change is refused", async () => {
  answer(picks);
  render(<Guesses t={t} categories={categories} run={async () => undefined} />);
  open();
  const use = await screen.findByRole("button", { name: /^Use / });
  fireEvent.click(use);
  await vi.waitFor(() => expect((use as HTMLButtonElement).disabled).toBe(false));
});

it.each([
  ["someone who can only view", "view-only" as const, t],
  ["a split row", "owner" as const, { ...t, splits: [{}, {}] } as unknown as Tx],
])("offers no Use to %s", async (_, role, over) => {
  answer(picks);
  render(
    <RoleContext.Provider value={role}>
      <Guesses t={over} categories={categories} run={run} />
    </RoleContext.Provider>,
  );
  open();
  await screen.findByRole("button", { name: "Hide guesses" });
  await screen.findAllByText("Used");
  expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
});

it("shows the numbers the server sent", async () => {
  answer([
    { way: "similar", categoryId: "groceries", used: true, confidence: 0.94, similarCount: 12 },
    { way: "order", categoryId: null, used: false, why: "too_few_rows", detail: { have: 18, need: 30 } },
  ]);
  render(<Guesses t={t} categories={categories} run={run} />);
  open();
  await screen.findByText("94%, 12 rows");
  expect(screen.getByText("18 of 30")).toBeTruthy();
});

it("keeps the second line in a title when a used similar guess has moved on", async () => {
  answer([{ way: "similar", categoryId: "dining", used: true, confidence: 0.9, similarCount: 4 }]);
  render(<Guesses t={t} categories={categories} run={run} />);
  open();
  await screen.findByText("Was Food › Groceries");
  expect(screen.queryByText("90%, 4 rows")).toBeNull();
  expect(screen.getByTitle("90%, 4 rows")).toBeTruthy();
});

it("fetches again when the row changes, and says when it can't", async () => {
  const fetch = answer([{ way: "rule", categoryId: null, used: false, why: "no_match" }]);
  const view = render(<Guesses t={t} categories={categories} run={run} />);
  open();
  await screen.findByText("No match");
  answer(null);
  view.rerender(<Guesses t={{ ...t, version: 2 }} categories={categories} run={run} />);
  await screen.findByText("Couldn't load the guesses");
  expect(fetch).toHaveBeenCalledTimes(1);
});

const row = { id: "t1", version: 1, account_id: "chk", account: "Checking", date: "2026-03-09", amount: -500, payee: "Corner Grocer", category_id: null, category_source: null, memo: null, bank_description: "CORNER GROCER", pending: false, approved: true, transfer_state: "none", transfer_peer_id: null, is_starting_balance: 0, cleared: "cleared", hand_entered: false, splits: [] } as unknown as Tx;

const panel = (t: Tx) => <TransactionDetail t={t} categories={categories} accounts={[]} run={async () => undefined} batch={async () => true} onDeleteBoth={async () => true} onClose={() => {}} onMove={() => {}} onApprove={() => {}} onSplit={null} onOtherSide={() => {}} onGoto={() => {}} isLoaded={() => false} />;

it.each([
  ["a linked transfer", { transfer_peer_id: "t2" }],
  ["a starting balance", { is_starting_balance: 1 }],
  ["a tracking account", { tracking: true }],
  ["a row the bank didn't describe", { bank_description: null }],
])("isn't offered for %s", (_, over) => {
  answer([]);
  render(panel(row));
  expect(screen.queryByRole("button", { name: "Compare guesses" })).toBeTruthy();
  cleanup();
  render(panel({ ...row, ...over } as Tx));
  expect(screen.queryByRole("button", { name: "Compare guesses" })).toBeNull();
});

it("is closed again when another row is selected", async () => {
  answer([{ way: "rule", categoryId: null, used: false, why: "no_match" }]);
  const view = render(panel(row));
  open();
  await screen.findByRole("button", { name: "Hide guesses" });
  view.rerender(panel({ ...row, id: "t2" }));
  expect(screen.queryByRole("button", { name: "Hide guesses" })).toBeNull();
  expect(screen.getByRole("button", { name: "Compare guesses" })).toBeTruthy();
});

it("offers Ask on Glen's line when category guesses are on, and shows the answer with the model", async () => {
  const fetch = vi.fn(async (url: string, init?: RequestInit) =>
    init?.method === "POST"
      ? new Response(JSON.stringify({ categoryId: "dining", model: "tiny-model" }))
      : new Response(JSON.stringify({ guesses: [{ way: "model", categoryId: null, used: false, why: "not_asked" }], ask: true, url })),
  );
  vi.stubGlobal("fetch", fetch);
  render(<Guesses t={t} categories={categories} run={run} />);
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Ask" }));
  await screen.findByText("tiny-model");
  expect(line("model")).toContain("Food › Dining outtiny-model");
  expect(fetch.mock.calls[1]![0]).toContain("/transactions/t1/ask-guess");
  expect(screen.getByRole("button", { name: "Use Food › Dining out from Glen" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Ask" })).toBeNull();
});

it("shows no Ask to someone who can only view", async () => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ guesses: [{ way: "model", categoryId: null, used: false, why: "not_asked" }], ask: true })));
  render(
    <RoleContext.Provider value="view-only">
      <Guesses t={t} categories={categories} run={run} />
    </RoleContext.Provider>,
  );
  open();
  await screen.findByText("Not asked");
  expect(screen.queryByRole("button", { name: "Ask" })).toBeNull();
});
