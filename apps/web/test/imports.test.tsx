// @vitest-environment happy-dom
/** Settings → Banks and files → Imports. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RoleContext } from "../src/access.ts";
import { Imports } from "../src/settings/Imports.tsx";
import { fromText, phoneLine, type Batch } from "../src/settings/imports.ts";

const sync: Batch = { id: "s", source: "simplefin:abc", started_at: "2026-03-10T12:00:00Z", undone: 0, summary: { created: 12, autoMatched: 3, updatedByBank: 0, transferSuggestions: 1, pendingRemoved: 0 } };
const file: Batch = { id: "f", source: "file:ofx:acct", started_at: "2026-03-09T12:00:00Z", undone: 1, summary: { created: 48, autoMatched: 0, updatedByBank: 0, transferSuggestions: 0, pendingRemoved: 0 } };
const orders: Batch = { id: "o", source: "retail:amazon", started_at: "2026-03-08T12:00:00Z", undone: 0, summary: { orders: { added: 3, updated: 1, unchanged: 0 } } };
let posts: string[];

beforeEach(() => {
  posts = [];
  localStorage.clear();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push(url);
      return new Response(JSON.stringify({ result: { kept: 0 } }));
    }
    return new Response(JSON.stringify([sync, file, orders]));
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = async (role: "owner" | "view-only" = "owner") => {
  render(
    <RoleContext.Provider value={role}>
      <Imports seq={1} notify={() => {}} reload={async () => {}} />
    </RoleContext.Provider>,
  );
  await screen.findByRole("heading", { name: "Imports" });
};
const body = () => screen.getAllByRole("row").slice(1);
const cells = (i: number) => within(body()[i]!).getAllByRole("cell").map((c) => c.textContent);

it("names where each import came from, without ids", () => {
  expect([sync, file, orders].map(fromText)).toEqual(["SimpleFIN", "File", "Amazon orders · 4 orders"]);
  expect(fromText({ ...sync, source: "history:ynab" })).toBe("YNAB");
  expect(fromText({ ...sync, source: "mystery:abc" })).toBe("Other");
});

it("leaves zeros out of a phone's line", () => {
  expect(phoneLine(sync)).toBe("SimpleFIN · 12 new · 3 matched · 1 transfer");
  expect(phoneLine(file)).toBe("File · 48 new · Undone");
});

it("counts in columns, blank for an order import, and undoes", async () => {
  await show();
  expect(cells(0).slice(1, 7)).toEqual(["SimpleFIN", "12", "3", "0", "1", "0"]);
  expect(cells(2).slice(2, 7)).toEqual(["", "", "", "", ""]);
  expect(cells(1).at(-1)).toBe("Undone");
  fireEvent.click(within(body()[0]!).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(posts).toEqual(["/api/batches/s/undo"]));
});

it("offers no Undo to someone who can only look", async () => {
  await show("view-only");
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("searches, reached with /", async () => {
  await show();
  fireEvent.keyDown(document.body, { key: "/" });
  const box = screen.getByRole("textbox", { name: "Search imports" });
  expect(document.activeElement).toBe(box);
  fireEvent.change(box, { target: { value: "amazon" } });
  expect(body()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect((box as HTMLInputElement).value).toBe("");
  expect(body().length).toBeGreaterThan(1);
  expect(document.activeElement).toBe(box);
  expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
});

it("filters by where an import came from, and by day", async () => {
  await show();
  fireEvent.click(screen.getByRole("button", { name: "Filter by from" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /File/ }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(body()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Remove the from filter" }));
  fireEvent.click(screen.getByRole("button", { name: "Filter by when" }));
  fireEvent.change(screen.getByRole("textbox", { name: /From/ }), { target: { value: "03/10/2026" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(body()).toHaveLength(1);
});

it("shares the row height with the other tables", async () => {
  await show();
  fireEvent.click(screen.getByRole("button", { name: "Compact" }));
  expect(localStorage.getItem("gmoney.transactions.density")).toBe("compact");
  expect(screen.getByRole("table").className).toContain("compact");
});
