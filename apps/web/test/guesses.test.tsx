// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Category, Tx, WayResult } from "../src/api.ts";
import { Guesses } from "../src/transactions/Guesses.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const categories = [
  { id: "dining", path: ["Food", "Dining out"] },
  { id: "groceries", path: ["Food", "Groceries"] },
] as unknown as Category[];
const t = { id: "t1", version: 1, category_id: "groceries" } as Tx;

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
  render(<Guesses t={t} categories={categories} />);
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

it("shows the numbers the server sent", async () => {
  answer([
    { way: "similar", categoryId: "groceries", used: true, confidence: 0.94, similarCount: 12 },
    { way: "order", categoryId: null, used: false, why: "too_few_rows", detail: { have: 18, need: 30 } },
  ]);
  render(<Guesses t={t} categories={categories} />);
  open();
  await screen.findByText("94%, 12 rows");
  expect(screen.getByText("18 of 30")).toBeTruthy();
});

it("keeps the second line in a title when a used similar guess has moved on", async () => {
  answer([{ way: "similar", categoryId: "dining", used: true, confidence: 0.9, similarCount: 4 }]);
  render(<Guesses t={t} categories={categories} />);
  open();
  await screen.findByText("Was Food › Groceries");
  expect(screen.queryByText("90%, 4 rows")).toBeNull();
  expect(screen.getByTitle("90%, 4 rows")).toBeTruthy();
});

it("fetches again when the row changes, and says when it can't", async () => {
  const fetch = answer([{ way: "rule", categoryId: null, used: false, why: "no_match" }]);
  const view = render(<Guesses t={t} categories={categories} />);
  open();
  await screen.findByText("No match");
  answer(null);
  view.rerender(<Guesses t={{ ...t, version: 2 }} categories={categories} />);
  await screen.findByText("Couldn't load the guesses");
  expect(fetch).toHaveBeenCalledTimes(1);
});
