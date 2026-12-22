// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ImportCategoriesSettings } from "../src/ImportCategories.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const source = (decided: boolean) => ({
  key: "Empower", label: "Empower", mode: "map", version: 1,
  categories: [{ text: "Groceries", count: 3, categoryId: decided ? "food" : null, decided }],
});

const show = (answer: () => unknown) => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(answer())));
  const card = (seq: number) => <ImportCategoriesSettings seq={seq} categories={[]} notify={() => {}} reload={async () => {}} />;
  const view = render(card(1));
  return (seq: number) => view.rerender(card(seq));
};

it("folds a source with nothing left to decide to one line, which opens it again", async () => {
  show(() => [source(true)]);
  fireEvent.click(await screen.findByRole("button", { name: /Empower: 1 category matched/ }));
  expect(screen.getByRole("button", { name: "Category for Groceries" })).toBeTruthy();
});

it("stays open when the last category is decided while it is being worked on", async () => {
  let decided = false;
  const refetch = show(() => [source(decided)]);
  await screen.findByRole("button", { name: "Category for Groceries" });
  decided = true;
  refetch(2);
  await vi.waitFor(() => expect(screen.getByRole("button", { name: "Category for Groceries" }).textContent).not.toBe("No match yet"));
  expect(screen.queryByRole("button", { name: /Empower: / })).toBeNull();
});
