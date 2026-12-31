// @vitest-environment happy-dom
/** The Payees page, and the ways to it and to Categories from a transaction. The server is canned answers. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import type { Account, Category, LookalikePair, PayeeInfo, State, Tx } from "../src/api.ts";

const account: Account = { id: "chk", name: "Everyday Checking", type: "checking", version: 1, sort_order: null, on_budget: 1, balance: 0, posted_balance: 0, bank_balance: null, bank_balance_date: null, bank_check: null, unapproved: 1, synced: 0, has_files: 0 };
const category: Category = { id: "food", parent_id: null, name: "Groceries", path: ["Groceries"], depth: 1, sort: 0, hidden: false, visible: true, leaf: true, version: 1, role: null, income: false };
const tx: Tx = {
  id: "t1", account_id: "chk", account: "Everyday Checking", date: "2026-03-09", amount: -4512, version: 1, payee: "Corner Grocer", category_id: "food",
  category: "Groceries", category_source: "history", category_confidence: null, memo: null, bank_description: "CORNER GROCER 12",
  created_at: "2026-03-09T12:00:00Z", pending: false, approved: false, changed_by_bank: false, date_before_bank: null, needs_review: null, bank_conflict: null,
  transfer_state: "none", transfer_peer_id: null, transfer_account: null, user_touched: false, payee_by_user: false,
  is_starting_balance: 0, cleared: "cleared", manual: false, hand_entered: false, splits: [],
};
const payee = (id: string, name: string, n: number, extra: Partial<PayeeInfo> = {}): PayeeInfo => ({ id, name, version: 1, hidden: false, n, lastUsed: "2026-03-09", descriptions: [], defaultCategoryId: null, ...extra });
const PAYEES = [payee("p1", "Corner Grocer", 148, { descriptions: ["CORNER GROCER", "CRNR GRCR"] }), payee("p2", "Corner Grocr", 2), payee("p3", "Bean Barn", 4), payee("p4", "Old Shop", 1, { hidden: true })];
const PAIR: LookalikePair = { from: { id: "p2", name: "Corner Grocr", version: 1, n: 2 }, into: { id: "p1", name: "Corner Grocer", version: 1, n: 148 }, kind: "close", score: 0.9 };
const state: State = { seq: 1, accounts: [account], closedAccounts: [], categories: [category], sources: [], fileAccounts: [], reviewCounts: { toReview: 1 } };

let role: "owner" | "view-only";
let commands: Record<string, any>[];
/** Every request made, with its query string. */
let asked: string[];
/** Raised by each rename, as the server does. */
let versions: Record<string, number>;
let unanswered: string[];

function answer(path: string): unknown {
  if (path === "/state") return state;
  if (path === "/reports/settings") return { for: "home/u1", last: null, tiles: [] };
  if (path === "/payees") return PAYEES.map((x) => ({ ...x, version: versions[x.id] ?? x.version }));
  if (path === "/payees/lookalikes") return [PAIR];
  if (path === "/transactions") return { rows: [tx], total: 1, approvable: 1, next: null, end: "end" };
  if (path === "/review") return { suggestions: [], unapproved: 1, proposals: [] };
  if (path === "/transactions/counts") return { review: 1, uncategorized: 0 };
  if (path === "/categories") return [category];
  if (path === "/category-schemes") return [];
  if (path === "/households") return { current: "home", households: [{ id: "home", name: "Home", role, autoSync: true, createdAt: "2026-01-01T00:00:00Z" }] };
  if (/^\/households\/[^/]+\/members$/.test(path)) return [];
  if (path === "/auth/methods") return { passkeys: [], hasPassword: true, recoveryCodes: { left: 0, total: 0, createdAt: null }, resets: [] };
  if (path === "/auth/status") return { claimed: true, user: { id: "u1", name: "Alex" }, httpAllowed: false };
  return undefined;
}

beforeEach(() => {
  role = "owner";
  commands = [];
  asked = [];
  versions = {};
  unanswered = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked.push(url);
    const path = url.replace(/^\/api/, "").split("?")[0];
    if (path === "/categories/changes") return new Response("null");
    let body = answer(path);
    if (path === "/commands") {
      const cmd = JSON.parse(String(init!.body));
      commands.push(cmd);
      if (cmd.type === "renamePayee") versions[cmd.id] = cmd.version + 1;
      body = { result: {}, actionId: "a", undoable: true, seq: 2 };
    }
    if (path === "/commands/batch") {
      const sent = JSON.parse(String(init!.body)).commands;
      commands.push(...sent);
      body = { results: sent.map(() => ({ ok: true, result: {} })), actionId: "a", undoable: true, seq: 2 };
    }
    if (body === undefined) unanswered.push(url);
    return new Response(JSON.stringify(body ?? { error: "not stubbed" }), { status: body === undefined ? 404 : 200 });
  });
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  expect(unanswered).toEqual([]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const at = async (path: string) => {
  history.replaceState(null, "", path);
  render(<App />);
};
const listed = () => screen.findByRole("button", { name: "Corner Grocer" });
const details = () => within(screen.getByRole("complementary", { name: "Payee details" }));
const sent = async (...expected: object[]) => waitFor(() => expect(commands).toMatchObject(expected));

it("lists the payees by name, opens one, renames it and hides it", async () => {
  await at("/settings/payees");
  await listed();
  expect(screen.queryByText("Old Shop")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Corner Grocer" }));
  expect(location.pathname).toBe("/settings/payees/p1");
  expect(details().getByText("CRNR GRCR")).toBeTruthy();
  const name = details().getByRole("textbox", { name: "Payee name" });
  fireEvent.change(name, { target: { value: "Corner Market" } });
  fireEvent.blur(name);
  await sent({ type: "renamePayee", id: "p1", version: 1, name: "Corner Market" });
  expect(await screen.findByText("Renamed to Corner Market")).toBeTruthy();
  fireEvent.click(details().getByRole("button", { name: "Hide" }));
  await sent({}, { type: "setPayeesHidden", payees: [{ id: "p1", version: 2 }], hidden: true });
});

it("asks to merge on a rename to a name that exists, and Cancel puts the old name back", async () => {
  await at("/settings/payees/p3");
  const name = (await screen.findByRole("textbox", { name: "Payee name" })) as HTMLInputElement;
  fireEvent.change(name, { target: { value: "corner grocer" } });
  fireEvent.blur(name);
  const ask = await screen.findByRole("dialog", { name: "Merge into Corner Grocer?" });
  fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(name.value).toBe("Bean Barn"));
  expect(commands).toEqual([]);
  fireEvent.change(name, { target: { value: "Corner Grocer" } });
  fireEvent.blur(name);
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Merge into Corner Grocer?" })).getByRole("button", { name: "Merge" }));
  await sent({ type: "mergePayees", id: "p3", version: 1, intoId: "p1" });
});

it("merges checked payees into the most used one", async () => {
  await at("/settings/payees");
  await listed();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Corner Grocr" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Corner Grocer" }));
  fireEvent.click(screen.getByRole("button", { name: "Merge…" }));
  const dialog = within(screen.getByRole("dialog", { name: "Merge 2 payees" }));
  expect((dialog.getByRole("radio", { name: /Corner Grocer 148/ }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Merge" }));
  await sent({ type: "mergePayees", id: "p2", intoId: "p1" });
  expect(await screen.findByText("Merged into Corner Grocer")).toBeTruthy();
});

it("waits for a second payee when merging from the details", async () => {
  await at("/settings/payees/p3");
  await screen.findByRole("textbox", { name: "Payee name" });
  fireEvent.click(details().getByRole("button", { name: "Merge…" }));
  const dialog = within(screen.getByRole("dialog", { name: "Merge payees" }));
  const button = dialog.getByRole("button", { name: "Merge" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  const add = dialog.getByRole("combobox", { name: "Add a payee" });
  fireEvent.change(add, { target: { value: "old" } });
  fireEvent.keyDown(add, { key: "Enter" });
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await sent({ type: "mergePayees", id: "p4", intoId: "p3" });
});

it("answers a look-alike either way", async () => {
  await at("/settings/payees");
  await listed();
  fireEvent.click(screen.getByRole("tab", { name: /Look-alikes 1/ }));
  expect(screen.getByText("Same as Corner Grocer?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep separate" }));
  await sent({ type: "keepPayeesApart", id: "p2", otherId: "p1" });
  fireEvent.click(screen.getByRole("button", { name: "Merge" }));
  await sent({}, { type: "mergePayees", id: "p2", intoId: "p1" });
});

it("shows a hidden payee on the Hidden tab, and only the list to someone who can only look", async () => {
  role = "view-only";
  await at("/settings/payees/p4");
  await screen.findByRole("heading", { name: "Old Shop" });
  expect(screen.getByRole("tab", { name: /Hidden 1/ }).getAttribute("aria-selected")).toBe("true");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Payee name" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
});

it("opens Transactions filtered to the payee", async () => {
  await at("/settings/payees/p1");
  fireEvent.click(await screen.findByRole("button", { name: "148 transactions ›" }));
  expect(location.pathname).toBe("/transactions/all");
  expect(await screen.findByRole("button", { name: "Remove the payee filter" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(location.pathname).toBe("/settings/payees/p1"));
});

const editPayee = async () => {
  await at("/transactions");
  fireEvent.click(await screen.findByRole("button", { name: "Corner Grocer" }));
  return screen.getByRole("combobox", { name: "Payee" }) as HTMLInputElement;
};

it("saves what is typed in a row on Enter, and picks a suggestion only when arrowed to", async () => {
  const box = await editPayee();
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Manage payees"]);
  fireEvent.change(box, { target: { value: "corner" } });
  await screen.findByRole("option", { name: "Corner Grocr" });
  fireEvent.keyDown(box, { key: "Enter" });
  await sent({ type: "setPayee", id: "t1", payee: "corner" });
});

it("goes from a row's payee to that payee, dropping what was half typed", async () => {
  const box = await editPayee();
  fireEvent.change(box, { target: { value: "Corn" } });
  await screen.findByRole("option", { name: "Corner Grocr" });
  fireEvent.mouseDown(screen.getByRole("option", { name: "Manage payees" }));
  expect(location.pathname).toBe("/settings/payees/p1");
  expect(await screen.findByRole("complementary", { name: "Payee details" })).toBeTruthy();
  expect(commands).toEqual([]);
});

it("goes from a row's category to that category", async () => {
  await at("/transactions");
  await screen.findByRole("button", { name: "Corner Grocer" });
  fireEvent.click(screen.getByRole("button", { name: /Groceries/ }));
  fireEvent.click(screen.getByRole("button", { name: "Manage categories" }));
  expect(location.pathname).toBe("/settings/categories/food");
  await waitFor(() => expect(screen.getByRole("treeitem", { name: /Groceries/ }).getAttribute("aria-selected")).toBe("true"));
});

it("leaves the merge question open when Enter saves a name that exists", async () => {
  await at("/settings/payees/p3");
  const name = await screen.findByRole("textbox", { name: "Payee name" });
  name.focus();
  fireEvent.change(name, { target: { value: "Corner Grocer" } });
  // False: the press is used up, so it can't go on to the question's Cancel.
  expect(fireEvent.keyDown(name, { key: "Enter" })).toBe(false);
  expect(await screen.findByRole("dialog", { name: "Merge into Corner Grocer?" })).toBeTruthy();
});

it("hides with the new version when the click also saves a new name", async () => {
  await at("/settings/payees/p3");
  const name = await screen.findByRole("textbox", { name: "Payee name" });
  fireEvent.change(name, { target: { value: "Bean Yard" } });
  fireEvent.blur(name);
  fireEvent.click(details().getByRole("button", { name: "Hide" }));
  await sent({ type: "renamePayee", id: "p3", version: 1 }, { type: "setPayeesHidden", payees: [{ id: "p3", version: 2 }] });
});

it("comes back from Settings to the rows it had loaded", async () => {
  await at("/transactions");
  await screen.findByRole("button", { name: "Corner Grocer" });
  fireEvent.click(screen.getByRole("button", { name: /Groceries/ }));
  fireEvent.click(screen.getByRole("button", { name: "Manage categories" }));
  await screen.findByRole("treeitem", { name: /Groceries/ });
  asked = [];
  history.back();
  await waitFor(() => expect(asked.some((u) => /^\/api\/transactions\?.*through=/.test(u))).toBe(true));
});

it("doesn't suggest a hidden payee", async () => {
  const box = await editPayee();
  fireEvent.change(box, { target: { value: "sh" } });
  await waitFor(() => expect(screen.queryByRole("option", { name: "Old Shop" })).toBeNull());
  fireEvent.change(box, { target: { value: "corner" } });
  await screen.findByRole("option", { name: "Corner Grocr" });
  fireEvent.change(box, { target: { value: "old sh" } });
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Manage payees"]);
});

it("offers no way out of the split editor, which would drop the split", async () => {
  await at("/transactions");
  await screen.findByRole("button", { name: "Corner Grocer" });
  fireEvent.keyDown(document.body, { key: "j" });
  fireEvent.keyDown(document.body, { key: "s" });
  const [part] = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(".split .cat-button")];
    expect(found.length).toBeGreaterThan(0);
    return found;
  });
  fireEvent.click(part);
  expect(screen.getByRole("listbox", { name: "Categories" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Manage categories" })).toBeNull();
});
