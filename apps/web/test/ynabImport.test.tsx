// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { describeImport, historyBatch } from "../src/ImportDialog.tsx";
import { YnabImport } from "../src/YnabImport.tsx";
import type { ImportPreview } from "../src/api.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const account = (name: string, extra: object = {}) => ({ name, accountId: null, type: "checking", onBudget: true, closed: false, skip: false, older: 3, matched: 0, leftovers: 0, ...extra });
const preview = (extra: object = {}): ImportPreview => ({
  token: "t",
  fileName: "Register.csv",
  format: "ynab",
  notes: [],
  ready: false,
  statements: [],
  ynab: {
    range: { start: "2024-08-01", end: "2024-09-01" },
    dateOptions: ["MDY"],
    dateFormat: "MDY",
    accounts: [account("Everyday", { leftovers: 1 }), account("Wallet", { type: "cash", older: 2 })],
    leftovers: [{ account: 0, date: "2024-08-14", payee: "Corner Bakery", amount: -640 }],
    categories: [{ text: "Pets: Food", count: 4, categoryId: null, create: { parent: "Pets", name: "Food", hidden: false } }],
    ...extra,
  },
});

function show(answer: (url: string) => Response = () => new Response(JSON.stringify(preview()))) {
  const sent: { url: string; body: any }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    return answer(url);
  });
  const done = vi.fn();
  render(<YnabImport preview={preview()} accounts={[{ id: "a1", name: "Northwind" }]} categories={[]} onClose={() => {}} onDone={done} />);
  return { sent, done };
}

it("shows leftovers only on request, and sends every choice", async () => {
  const { sent, done } = show();
  expect(screen.getByRole("button", { name: "Import 5 transactions" })).toBeTruthy();
  expect(screen.queryByText("Corner Bakery")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  expect(screen.getByText("Corner Bakery")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Add to review" }));
  fireEvent.change(screen.getByLabelText("Where Everyday goes"), { target: { value: "a1" } });
  fireEvent.click(screen.getByLabelText("Import Wallet"));
  fireEvent.click(screen.getByRole("button", { name: /Categories/ }));
  fireEvent.click(screen.getByRole("button", { name: "Category for Pets: Food" }));
  fireEvent.mouseDown(screen.getByRole("option", { name: "Uncategorized" }));
  const button = await screen.findByRole("button", { name: "Import 4 transactions" });
  await vi.waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  await vi.waitFor(() => expect(done).toHaveBeenCalled());
  expect(sent.at(-1)!.url).toContain("/import/t/commit");
  expect(sent.at(-1)!.body.ynab).toEqual({ leftovers: "review", accounts: { Everyday: { accountId: "a1" }, Wallet: { skip: true } }, categories: { "Pets: Food": null } });
});

it("keeps the choices when something is refused, and says why", async () => {
  show(() => new Response(JSON.stringify({ error: "Two YNAB accounts can't both go into Northwind." }), { status: 400 }));
  fireEvent.change(screen.getByLabelText("Where Everyday goes"), { target: { value: "a1" } });
  expect((await screen.findByRole("alert")).textContent).toContain("can't both go into");
  expect((screen.getByLabelText("Where Everyday goes") as HTMLSelectElement).value).toBe("a1");
});

it("says what was added, or that there was nothing", () => {
  const r = (added: number, matched: number) => describeImport({ fileName: "r.csv", results: [], history: { batchId: "b", added, matched } });
  expect(r(8356, 1908)).toBe("Added 8,356 transactions from YNAB and matched 1,908");
  expect(r(0, 0)).toBe("Nothing new in this YNAB file");
});

it("offers Undo of the batch only when the import brought something", () => {
  const r = (added: number, matched: number) => historyBatch({ fileName: "r.csv", results: [], history: { batchId: "b", added, matched } });
  expect([r(1, 0), r(0, 2), r(0, 0)]).toEqual(["b", "b", null]);
});
