// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Account, MovePreview, Tx } from "../src/api.ts";
import { MoveDialog } from "../src/transactions/index.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const account = (id: string, name: string, on_budget = 1) => ({ id, name, on_budget, type: "checking" }) as Account;
const accounts = [account("chk", "Everyday Checking"), account("card", "Riverstone Visa"), account("ira", "Old IRA", 0)];
const row = (id: string, payee: string) => ({ id, payee, account_id: "chk", account: "Everyday Checking", date: "2026-03-09", amount: -1250, bank_description: null }) as Tx;

function show(ids: string[], answer: (accountId: string | null) => MovePreview, run = vi.fn(async (_cmd: unknown, done?: unknown) => (typeof done === "function" ? (done({ moved: 1 }), { moved: 1 }) : {}))) {
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => new Response(JSON.stringify(answer(JSON.parse(init.body).accountId))));
  const p = { onClose: vi.fn(), onMoved: vi.fn(), run };
  render(<MoveDialog ids={ids} rows={[row("a", "Corner Grocer"), row("b", "Metro Transit")]} accounts={accounts} closedAccounts={[{ id: "old", name: "Closed one" }]} full={false} {...p} />);
  return p;
}

it("chooses an account, shows both totals and who stays, and moves the rows the preview named", async () => {
  const p = show(["a", "b"], (to) => ({
    rows: [{ id: "a", version: 3 }],
    refused: [{ id: "b", reason: "synced" }],
    possibleDuplicates: to ? 1 : 0,
    accounts: to ? [{ id: "chk", name: "Everyday Checking", before: 10000, after: 11250 }, { id: "card", name: "Riverstone Visa", before: 0, after: -1250 }] : [],
  }));
  const to = await screen.findByRole("combobox", { name: "To" });
  expect(screen.getByRole("button", { name: "Move 1" })).toHaveProperty("disabled", true);
  expect(screen.getByText("Stays in Everyday Checking")).toBeTruthy();
  expect(screen.getByText("Synced from the bank")).toBeTruthy();
  const disabled = [...to.querySelectorAll("option")].filter((o) => o.disabled).map((o) => o.textContent);
  expect(disabled).toEqual(["Choose an account", "Everyday Checking", "Old IRA", "Closed one (closed)"]);

  fireEvent.change(to, { target: { value: "card" } });
  expect(await screen.findByText("$112.50")).toBeTruthy();
  expect(screen.getByText("1 may already be there. You can merge it after.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Move 1" }));
  await waitFor(() => expect(p.onClose).toHaveBeenCalled());
  expect(p.run.mock.calls[0]![0]).toEqual({ type: "moveTransactions", rows: [{ id: "a", version: 3 }], accountId: "card" });
  expect(p.onMoved).toHaveBeenCalled();
});

it("has only Close for a row that can't move", async () => {
  show(["a"], () => ({ rows: [], refused: [{ id: "a", reason: "reconciled" }], possibleDuplicates: 0, accounts: [] }));
  expect(await screen.findByText("Reconciled")).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getAllByRole("button", { name: "Close" }).length).toBe(2);
  expect(screen.queryByRole("button", { name: "Move" })).toBeNull();
});

it("counts the rows that aren't loaded by their reason", async () => {
  show(["x", "y", "z"], () => ({ rows: [], refused: [{ id: "x", reason: "synced" }, { id: "y", reason: "synced" }, { id: "z", reason: "pending" }], possibleDuplicates: 0, accounts: [] }));
  expect(await screen.findByText("3 stay where they are")).toBeTruthy();
  expect(screen.getByText("2 more")).toBeTruthy();
});

it("drops a late answer for an account that is no longer chosen", async () => {
  const waiting = new Map<string | null, (r: MovePreview) => void>();
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => new Promise((done) => waiting.set(JSON.parse(init.body).accountId, (r) => done(new Response(JSON.stringify(r))))));
  const run = vi.fn(async (_cmd: unknown) => ({}));
  render(<MoveDialog ids={["a"]} rows={[row("a", "Corner Grocer")]} accounts={[...accounts, account("sav", "Savings")]} closedAccounts={[]} full={false} run={run} onClose={() => {}} onMoved={() => {}} />);
  const answer = (version: number): MovePreview => ({ rows: [{ id: "a", version }], refused: [], possibleDuplicates: 0, accounts: [] });
  waiting.get(null)!(answer(1));
  const to = await screen.findByRole("combobox", { name: "To" });
  fireEvent.change(to, { target: { value: "card" } });
  fireEvent.change(to, { target: { value: "sav" } });
  waiting.get("sav")!(answer(2));
  await waitFor(() => expect(screen.getByRole("button", { name: "Move" })).toHaveProperty("disabled", false));
  waiting.get("card")!(answer(3));
  await new Promise((r) => setTimeout(r, 20));
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  expect(run.mock.calls[0]![0]).toEqual({ type: "moveTransactions", rows: [{ id: "a", version: 2 }], accountId: "sav" });
});

it("keeps Move off when the preview fails", async () => {
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) =>
    JSON.parse(init.body).accountId
      ? new Response(JSON.stringify({ error: "That account is closed" }), { status: 400 })
      : new Response(JSON.stringify({ rows: [{ id: "a", version: 1 }], refused: [], possibleDuplicates: 0, accounts: [] })),
  );
  render(<MoveDialog ids={["a"]} rows={[row("a", "Corner Grocer")]} accounts={accounts} closedAccounts={[]} full={false} run={vi.fn()} onClose={() => {}} onMoved={() => {}} />);
  fireEvent.change(await screen.findByRole("combobox", { name: "To" }), { target: { value: "card" } });
  expect(await screen.findByText("That account is closed")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Move" })).toHaveProperty("disabled", true);
});
