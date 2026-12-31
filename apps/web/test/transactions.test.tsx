// @vitest-environment happy-dom
/**
 * What the Transactions screen does with its rows: the keyboard, the category picker, bulk actions, splits, the
 * questions on a row, adding by hand and the details panel. Each test checks what is sent to the server, which is
 * stood in for by canned answers.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import { PHONE } from "../src/layout.ts";
import { formatRoute } from "../src/route.ts";
import { peekStacks, putRedo } from "../src/undo.ts";
import type { Account, Category, Review, State, Tx } from "../src/api.ts";

const account = (id: string, name: string, extra: Partial<Account> = {}): Account => ({
  id, name, type: "checking", version: 1, sort_order: null, on_budget: 1, balance: 123456, posted_balance: 123456,
  bank_balance: null, bank_balance_date: null, bank_check: null, unapproved: 1, synced: 0, has_files: 0, ...extra,
});
const category = (id: string, name: string): Category => ({ id, parent_id: null, name, path: [name], depth: 1, sort: 0, hidden: false, visible: true, leaf: true, version: 1, role: null, income: false });
const tx = (id: string, payee: string, amount: number, extra: Partial<Tx> = {}): Tx => ({
  id, account_id: "chk", account: "Everyday Checking", date: "2025-03-09", amount, version: 1, payee, category_id: "food",
  category: "Groceries", category_source: "history", category_confidence: null, memo: null, bank_description: payee.toUpperCase(),
  created_at: "2025-03-09T12:00:00Z", pending: false, approved: false, changed_by_bank: false, date_before_bank: null, needs_review: null, bank_conflict: null,
  transfer_state: "none", transfer_peer_id: null, transfer_account: null, user_touched: false, payee_by_user: false,
  is_starting_balance: 0, cleared: "cleared", manual: false, hand_entered: false, splits: [], ...extra,
});

let rows: Tx[];
/** Rows in other accounts, which the list doesn't show. */
let elsewhere: Tx[];
let review: Review;
let commands: Record<string, any>[];
let detailHistory: object[];
/** What the server adds to a command's result. */
let commandResult: object;
let undoable: boolean;
/** Makes the server refuse commands as stale. */
let stale: boolean;
/** The ids each move preview asked about, and what holds a move command back until a test lets it go. */
let previewed: string[][];
let holdMove: Promise<void> | null;
let role: string;
/** What the server says linking the checked rows would do. */
let linkPlan: { pairs: object[]; linked: number; left: object[] };
/** Ids the list matches but hasn't loaded. */
let unloaded: string[];

const state: State = {
  seq: 1,
  accounts: [account("chk", "Everyday Checking", { institution: "Northwind Bank", last4: "1234" }), account("sav", "Rainy Day", { type: "savings" })],
  closedAccounts: [],
  categories: [category("food", "Groceries"), category("fun", "Eating out")],
  sources: [],
  fileAccounts: [],
  reviewCounts: { toReview: 2 },
};

function answer(path: string, body: any): unknown {
  if (path === "/state") return state;
  if (path === "/reports/settings") return { for: "home/u1", last: null, tiles: [] };
  if (path === "/transactions") return { rows, total: rows.length + unloaded.length, approvable: rows.length, next: unloaded.length ? "more" : null, end: "end" };
  if (path === "/accounts/chk/detail") return { account: state.accounts[0], connections: [], files: [], transactions: rows.length, firstDate: null, lastDate: null, balance: 0 };
  if (path.endsWith("/detail")) return { transaction: elsewhere.find((t) => path === `/transactions/${t.id}/detail`) ?? rows[0], mergedInto: null, records: [], history: detailHistory };
  if (path === "/review") return review;
  if (path === "/transactions/counts") return { review: rows.length, uncategorized: 0 };
  if (path === "/transactions/transfer-preview") return linkPlan;
  if (path === "/transactions/move-preview") {
    previewed.push(body.ids);
    return { rows: body.ids.map((id: string) => ({ id, version: 1 })), refused: [], possibleDuplicates: 0, accounts: [] };
  }
  if (path === "/transactions/resolve") return { rows: [...rows.map((t) => t.id), ...unloaded].map((id) => ({ id, version: 1 })) };
  if (path === "/households") return { current: "home", households: [{ role, id: "home", name: "Home", autoSync: true, createdAt: "2026-01-01T00:00:00Z" }] };
  if (path === "/payees") return [];
  if (path === "/ai") return { providers: [], features: [], neverSent: [], settings: {}, serverOwner: true };
  if (path === "/commands") {
    commands.push(body);
    return { result: { id: "new", version: body.version + 1, ...commandResult }, actionId: "a", undoable };
  }
  if (path === "/commands/batch") {
    commands.push(...body.commands);
    return { results: body.commands.map((c: any) => ({ ok: true, result: { version: c.version + 1 } })), undoable: false };
  }
  return [];
}

beforeEach(() => {
  rows = [tx("t1", "Corner Grocer", -4512), tx("t2", "Riverside Coffee", -650)];
  elsewhere = [];
  review = { suggestions: [], unapproved: 2, proposals: [] };
  commands = [];
  detailHistory = [];
  commandResult = {};
  undoable = false;
  stale = false;
  previewed = [];
  holdMove = null;
  role = "owner";
  unloaded = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body?.type === "moveTransactions" && holdMove) await holdMove;
    if (stale && url.endsWith("/commands")) return new Response(JSON.stringify({ error: "stale" }), { status: 409 });
    return new Response(JSON.stringify(answer(url.replace(/^\/api/, "").split("?")[0], body)));
  });
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  // The transaction table only draws the rows that fit, and nothing has a size here.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  history.replaceState(null, "", "/transactions");
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = async () => {
  render(<App />);
  await screen.findByText("Corner Grocer");
};
const row = (payee: string) => within(screen.getByText(payee, { selector: "button" }).closest("tr")!);
const press = (key: string) => fireEvent.keyDown(document.body, { key });
/** The row with the lines under it. */
const underRow = (payee: string) => within(screen.getByText(payee, { selector: "button" }).closest("tbody")!);
const current = () => document.querySelector('tr[aria-current="true"] td.payee button')?.textContent;
const sent = (...expected: object[]) => vi.waitFor(() => expect(commands).toEqual(expected.map((c) => expect.objectContaining(c))));

it("shows a date from another year with its year", async () => {
  await open();
  expect(row("Corner Grocer").getByText("03/09/2025")).toBeTruthy();
});

it("moves with J and K, and approving with A goes on to the next row", async () => {
  await open();
  press("j");
  expect(current()).toBe("Corner Grocer");
  press("j");
  expect(current()).toBe("Riverside Coffee");
  press("k");
  press("a");
  expect(current()).toBe("Riverside Coffee");
  await sent({ type: "approve", id: "t1", version: 1 });
});

it("stays on a row whose approval was refused as stale", async () => {
  await open();
  press("j");
  stale = true;
  press("a");
  await screen.findByText(/That changed since you loaded it/);
  await vi.waitFor(() => expect(current()).toBe("Corner Grocer"));
});

it("stays on a row whose picked category was refused as stale", async () => {
  await open();
  press("j");
  press("c");
  const box = screen.getByRole("textbox", { name: "Category" });
  fireEvent.change(box, { target: { value: "eat" } });
  stale = true;
  fireEvent.keyDown(box, { key: "Enter" });
  await screen.findByText(/That changed since you loaded it/);
  await vi.waitFor(() => expect(current()).toBe("Corner Grocer"));
});

it("picks a category on the row with C without approving it", async () => {
  await open();
  press("j");
  press("c");
  const box = screen.getByRole("textbox", { name: "Category" });
  fireEvent.change(box, { target: { value: "eat" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await sent({ type: "categorize", id: "t1", categoryId: "fun" });
  expect(commands).toHaveLength(1);
});

it("marks a row as a transfer from the category picker", async () => {
  await open();
  press("j");
  press("c");
  fireEvent.mouseDown(screen.getByRole("option", { name: "Transfer to Rainy Day" }));
  await sent({ type: "markTransfer", id: "t1", accountId: "sav" });
  expect(commands).toHaveLength(1);
});

it("approves the checked rows together", async () => {
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Approve all 2" }));
  await sent({ type: "approve", id: "t1" }, { type: "approve", id: "t2" });
});

it("sets one category on the checked rows", async () => {
  await open();
  press("j");
  press("x");
  fireEvent.click(screen.getByRole("button", { name: "Set category…" }));
  fireEvent.mouseDown(screen.getByRole("option", { name: "Eating out" }));
  await sent({ type: "categorize", id: "t1", categoryId: "fun" });
  await screen.findByText(/Categorized 1/);
  expect(commands).toHaveLength(1);
});

it("splits a row", async () => {
  await open();
  press("j");
  press("s");
  const [first, second] = [...document.querySelectorAll<HTMLInputElement>(".split .part input")];
  fireEvent.change(first!, { target: { value: "40.00" } });
  fireEvent.change(second!, { target: { value: "5.12" } });
  fireEvent.click(screen.getByRole("button", { name: "Save split" }));
  await sent({ type: "split", id: "t1", splits: [{ categoryId: "food", amount: -4000 }, { categoryId: null, amount: -512 }] });
});

it("renames a payee in place and changes the cleared mark", async () => {
  await open();
  fireEvent.click(screen.getByText("Corner Grocer", { selector: "button" }));
  const box = screen.getByRole("combobox", { name: "Payee" });
  fireEvent.change(box, { target: { value: "Corner Market" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await sent({ type: "setPayee", id: "t1", payee: "Corner Market" });
  fireEvent.click(row("Riverside Coffee").getByRole("button", { name: "Cleared: click to mark uncleared" }));
  await sent({ type: "setPayee" }, { type: "setCleared", id: "t2", cleared: "uncleared" });
});

it.each([
  [{ followed: 2, split: false }, "Renamed this and 2 waiting for review"],
  [{ followed: 0, split: false }, "Renamed. New ones will follow"],
  [{ followed: 1, split: true }, "Renamed"],
])("says what followed a rename: %o", async (result, text) => {
  commandResult = result;
  rows = rows.map((t) => ({ ...t, bank_description: "CORNER GROCER" }));
  await open();
  fireEvent.click(screen.getByText("Corner Grocer", { selector: "button" }));
  const box = screen.getByRole("combobox", { name: "Payee" });
  fireEvent.change(box, { target: { value: "Corner Market" } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(await screen.findByText(text, { selector: ".toast span" })).toBeTruthy();
});

const renameFirst = async () => {
  rows = rows.map((t) => ({ ...t, bank_description: "CORNER GROCER" }));
  await open();
  fireEvent.click(screen.getByText("Corner Grocer", { selector: "button" }));
  const box = screen.getByRole("combobox", { name: "Payee" });
  fireEvent.change(box, { target: { value: "Corner Market" } });
  fireEvent.keyDown(box, { key: "Enter" });
};

it("says it shorter on a phone", async () => {
  commandResult = { followed: 2, split: false };
  // The table stays (the phone's list is another component): only the wording asks the window, when the answer comes.
  rows = rows.map((t) => ({ ...t, bank_description: "CORNER GROCER" }));
  await open();
  const media = window.matchMedia.bind(window);
  fireEvent.click(screen.getByText("Corner Grocer", { selector: "button" }));
  const box = screen.getByRole("combobox", { name: "Payee" });
  fireEvent.change(box, { target: { value: "Corner Market" } });
  vi.spyOn(window, "matchMedia").mockImplementation((q) => (q === PHONE ? ({ ...media(q), matches: true } as MediaQueryList) : media(q)));
  fireEvent.keyDown(box, { key: "Enter" });
  expect(await screen.findByText("Renamed this and 2 waiting", { selector: ".toast span" })).toBeTruthy();
});

it("names a rename simply when it's undone", async () => {
  commandResult = { followed: 2, split: false };
  undoable = true;
  await renameFirst();
  const toast = await screen.findByText("Renamed this and 2 waiting for review", { selector: ".toast span" });
  fireEvent.click(within(toast.parentElement!).getByRole("button", { name: "Undo" }));
  expect(await screen.findByText("Undid: Renamed the payee")).toBeTruthy();
});

it("answers a possible duplicate, a look-alike payee and a rule idea", async () => {
  review.suggestions = [{ id: "s1", kind: "duplicate", transaction: rows[0]!, other: rows[1]!, score: 0.9, reasons: ["same amount"] }] as Review["suggestions"];
  review.proposals = [
    { id: "p1", kind: "payee_merge", transactionId: "t2", otherPayee: "Riverside", stale: false, version: 1, matchType: "same" },
    { id: "p2", kind: "rule", pattern: "GROCER", name: "Grocer", stale: false, version: 3, origin: {} },
  ] as unknown as Review["proposals"];
  await open();
  // Both rows of the pair ask, each naming the other.
  expect(screen.getAllByText(/^Same as 03\/09\/2025 · /)).toHaveLength(2);
  fireEvent.click(within(screen.getAllByText(/^Same as 03\/09\/2025 · /)[0]!.closest("div")!).getByRole("button", { name: "Merge" }));
  await sent({ type: "acceptSuggestion", suggestionId: "s1" });
  fireEvent.click(screen.getByRole("button", { name: "Keep separate" }));
  await sent({ type: "acceptSuggestion" }, { type: "dismissProposals", ids: ["p1"] });
  fireEvent.click(screen.getByRole("button", { name: "Make it a rule" }));
  await sent({ type: "acceptSuggestion" }, { type: "dismissProposals" }, { type: "acceptProposal", id: "p2", version: 3 });
});

it("asks an assistant's change under an approved row, which A leaves alone", async () => {
  rows[0] = { ...rows[0]!, approved: true, change_id: "p1" };
  review.proposals = [{ id: "p1", kind: "change", transactionId: "t1", name: "Corner Market", categoryPath: "Home: Insurance", reason: "The receipt says so", stale: null, version: 2, origin: { name: "Assistant", model: "m1" } }] as unknown as Review["proposals"];
  await open();
  const line = () => within(screen.getByText("Rename to Corner Market and move to Home: Insurance?").closest("div")!);
  expect(line().getByRole("img", { name: "The receipt says so · Suggested by m1" })).toBeTruthy();
  press("j");
  press("a");
  fireEvent.click(line().getByRole("button", { name: "Change" }));
  await sent({ type: "acceptProposal", id: "p1", version: 2 });
  fireEvent.click(line().getByRole("button", { name: "Keep" }));
  await sent({ type: "acceptProposal" }, { type: "dismissProposals", ids: ["p1"] });
});

it("takes the change shown on a waiting row with A", async () => {
  rows[0] = { ...rows[0]!, change_id: "p1" };
  await open();
  press("j");
  press("a");
  await sent({ type: "approve", id: "t1", changeId: "p1" });
});

it("words a suggested memo and split under the row", async () => {
  rows[0] = { ...rows[0]!, approved: true, change_id: "p1" };
  const part = (categoryPath: string, amount: number) => ({ categoryId: categoryPath, categoryPath, amount, memo: null });
  review.proposals = [{ id: "p1", kind: "change", transactionId: "t1", name: null, categoryPath: null, parts: [part("Food", -3000), part("Home", -1600)], memo: { from: null, to: "for the party" }, reason: null, stale: null, version: 2, origin: { name: "Assistant", model: null } }] as unknown as Review["proposals"];
  await open();
  expect(screen.getByText("Set the memo to “for the party” and split into Food −$30.00, Home −$16.00?")).toBeTruthy();
});

it("asks what to do about a bank change to a reconciled row", async () => {
  rows[0] = { ...rows[0]!, needs_review: "reconciled_changed", bank_conflict: { amount: -4600 } };
  await open();
  expect(screen.getByText("The bank changed this reconciled transaction: amount is now −$46.00.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
  await sent({ type: "resolveConflict", id: "t1", acceptBank: false });
});

it("adds a transaction by hand from the add row", async () => {
  await open();
  press("n");
  fireEvent.change(screen.getByRole("combobox", { name: "Payee" }), { target: { value: "Night Market" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "12.50" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ type: "addTransaction", accountId: "chk", amount: -1250 })));
});

it("opens the details panel with D, names a transfer's payee there and on the row, and closes it with Escape", async () => {
  rows[0] = { ...rows[0]!, transfer_peer_id: "t9", transfer_account: "Rainy Day" };
  await open();
  expect(row("Corner Grocer").getByRole("button", { name: "To Rainy Day" })).toBeTruthy();
  press("j");
  press("d");
  const panel = await screen.findByRole("complementary", { name: "Transaction details" });
  expect(panel.textContent).toContain("Corner Grocer");
  expect(panel.textContent).toContain("Rainy Day");
  expect(panel.textContent).toContain("03/09/2025");
  press("Escape");
  expect(screen.queryByRole("complementary", { name: "Transaction details" })).toBeNull();
});

it("describes the account above its own list", async () => {
  history.replaceState(null, "", "/accounts/chk");
  await open();
  expect(screen.getByText(/^Northwind Bank · ending 1234 · \$1,234\.56 posted · bank reports no balance$/)).toBeTruthy();
});

it("shows pending apart from posted, so posted sits beside what the bank reports", async () => {
  const chk = state.accounts[0]!;
  chk.posted_balance = 100000;
  history.replaceState(null, "", "/accounts/chk");
  try {
    await open();
    expect(screen.getByText(/· \$1,000\.00 posted · \$234\.56 pending · bank reports no balance$/)).toBeTruthy();
  } finally {
    chk.posted_balance = 123456;
  }
});

it("shows a tracking account's new rows with no category and nothing to approve, and offers to remove a broken split", async () => {
  rows = [
    tx("t1", "Corner Grocer", -4512, { tracking: true }),
    tx("t2", "Riverside Coffee", -650, { tracking: true, needs_review: "split_mismatch", splits: [{ id: "s1", category_id: "food", category: "Groceries", amount: -600, memo: null }] as any }),
  ];
  await open();
  expect(row("Corner Grocer").queryByRole("button", { name: /Approve/ })).toBeNull();
  expect(row("Corner Grocer").queryByText(/Groceries/)).toBeNull();
  expect(screen.queryByText(/Split into/)).toBeNull();
  expect(row("Corner Grocer").getByRole("checkbox").closest("tr")!.className).not.toContain("unapproved");
  expect(row("Corner Grocer").queryByText("Approved")).toBeNull();
  press("j");
  expect(current()).toBe("Corner Grocer");
  press("c");
  expect(screen.queryByRole("textbox", { name: "Category" })).toBeNull();
  press("s");
  expect(document.querySelector("tr.split-row")).toBeNull();
  press("d");
  const panel = await screen.findByRole("complementary", { name: "Transaction details" });
  expect(within(panel).queryByText("Category")).toBeNull();
  expect(within(panel).queryByRole("button", { name: "Approve" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Remove split" }));
  await sent({ type: "categorize", id: "t2", categoryId: null });
});

it("adds a row to a tracking account with no category field, and sends none", async () => {
  // Both, so the add row's default account is a tracking one.
  state.accounts.forEach((a) => (a.on_budget = 0));
  try {
    await open();
    press("n");
    fireEvent.change(await screen.findByRole("combobox", { name: /payee/i }), { target: { value: "Fund fee" } });
    expect(screen.queryByRole("button", { name: "Category" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "1.00" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Amount" }), { key: "Enter" });
    await sent({ type: "addTransaction", categoryId: null });
  } finally {
    state.accounts.forEach((a) => (a.on_budget = 1));
  }
});

it("offers no Approve in the details of a tracking row with an open question", async () => {
  rows = [tx("t1", "Corner Grocer", -4512, { tracking: true, to_review: true })];
  await open();
  press("j");
  press("d");
  const panel = await screen.findByRole("complementary", { name: "Transaction details" });
  expect(within(panel).queryByRole("button", { name: "Approve" })).toBeNull();
});

it("leaves tracking rows out of a bulk category, without calling them left to look at", async () => {
  rows[1] = { ...rows[1]!, tracking: true };
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Set category…" }));
  fireEvent.mouseDown(screen.getByRole("option", { name: "Eating out" }));
  await sent({ type: "categorize", id: "t1" });
  await screen.findByText(/Categorized 1/);
  expect(screen.queryByText(/left for you to look at/)).toBeNull();
});

it("has no Uncategorized tab on a tracking account's list, and leaves that address", async () => {
  state.accounts[0]!.on_budget = 0;
  try {
    history.replaceState(null, "", formatRoute({ kind: "transactions", accountId: "chk", tab: "uncategorized" }));
    await open();
    await vi.waitFor(() => expect(location.pathname + location.search).toBe(formatRoute({ kind: "transactions", accountId: "chk", tab: "all" })));
    expect(screen.queryByRole("tab", { name: /Uncategorized/ })).toBeNull();
  } finally {
    state.accounts[0]!.on_budget = 1;
  }
});

it("moves an account's budget choice with its type until one is picked", async () => {
  history.replaceState(null, "", "/accounts/chk");
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Account details" }));
  const type = await screen.findByLabelText("Type");
  const tracking = () => screen.getByRole("radio", { name: "Tracking only (net worth)" }).getAttribute("aria-checked");
  fireEvent.change(type, { target: { value: "investment" } });
  expect(tracking()).toBe("true");
  fireEvent.change(type, { target: { value: "checking" } });
  expect(tracking()).toBe("false");
  fireEvent.click(screen.getByRole("radio", { name: "On budget" }));
  fireEvent.change(type, { target: { value: "loan" } });
  expect(tracking()).toBe("false");
});

it("lists the shortcuts behind the keyboard icon, which ? opens", async () => {
  const toggled = vi.fn();
  HTMLElement.prototype.togglePopover = toggled;
  await open();
  const list = screen.getByRole("dialog", { name: "Keyboard shortcuts", hidden: true });
  expect([...list.querySelectorAll("dd")].map((d) => d.textContent)).toEqual(["Move", "Add a transaction", "Category", "Approve", "Unapprove", "Split", "Select", "Details", "Edit", "Search", "Shortcuts"]);
  expect(screen.getByRole("button", { name: "Keyboard shortcuts" }).getAttribute("popovertarget")).toBe(list.id);
  press("?");
  expect(toggled).toHaveBeenCalledTimes(1);
});

it("puts a transfer match and the waiting note on a line under the row, with their answers", async () => {
  review.suggestions = [{ id: "s2", kind: "transfer", transaction: rows[0]!, other: { ...rows[1]!, account: "Rainy Day" }, score: 0.9, reasons: ["same amount"] }] as Review["suggestions"];
  rows[1] = { ...rows[1]!, transfer_state: "awaiting" };
  await open();
  const main = screen.getByText("Corner Grocer", { selector: "button" }).closest("tr")!;
  // The category can't be edited while the question is open; it shows as text.
  expect(within(main).queryByRole("button", { name: "Groceries" })).toBeNull();
  const line = main.nextElementSibling as HTMLTableRowElement;
  expect(line.textContent).toContain("Matches −$6.50 in Rainy Day");
  fireEvent.click(within(line).getByRole("button", { name: "Confirm" }));
  await sent({ type: "acceptSuggestion", suggestionId: "s2" });
  fireEvent.click(within(screen.getByText("Transfer? waiting").closest("div")!).getByRole("button", { name: "Not a transfer" }));
  await sent({ type: "acceptSuggestion" }, { type: "notTransfer", id: "t2" });
});

it("offers Approve in the details only while the row needs it, and shows the bank's mark there", async () => {
  rows = [tx("t1", "Corner Grocer", -4512, { approved: true, cleared: "reconciled" })];
  await open();
  press("j");
  press("d");
  const panel = within(await screen.findByRole("complementary", { name: "Transaction details" }));
  expect(panel.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(panel.getByRole("button", { name: "Split" })).toBeTruthy();
  expect(panel.getByRole("img", { name: "Reconciled" })).toBeTruthy();
});

it("tabs through the add row as it reads, with Memo after the category, and saves and keeps adding from its button", async () => {
  // Wide enough for the add row: narrower, adding takes a form.
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({ matches: media.startsWith("(min-width"), media, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
  await open();
  press("n");
  const category = screen.getByRole("button", { name: "Category" });
  const memo = screen.getByRole("textbox", { name: "Memo" });
  category.focus();
  fireEvent.keyDown(category, { key: "Tab" });
  expect(document.activeElement).toBe(memo);
  fireEvent.keyDown(memo, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(category);
  fireEvent.change(screen.getByRole("combobox", { name: "Payee" }), { target: { value: "Night Market" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "3.00" } });
  fireEvent.click(screen.getByRole("button", { name: "Save, add another" }));
  await sent({ type: "addTransaction", amount: -300 });
  expect(screen.getByRole("textbox", { name: "Memo" })).toBeTruthy();
});

it("adds money out unless In is picked, and typing + or - in the amount flips it", async () => {
  // Wide enough for the add row, as above.
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({ matches: media.startsWith("(min-width"), media, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
  await open();
  press("n");
  const amount = () => screen.getByRole("textbox", { name: "Amount" }) as HTMLInputElement;
  const way = () => screen.getByRole("radio", { checked: true }).textContent;
  const type = (value: string) => fireEvent.change(amount(), { target: { value } });
  expect(way()).toBe("Out");
  type("+");
  expect([way(), amount().value]).toEqual(["In", ""]);
  type("24-");
  expect([way(), amount().value]).toEqual(["Out", "24"]);
  type("+24");
  expect([way(), amount().value]).toEqual(["In", "24"]);
  // What a save answers with: the list keeps that row in view.
  commandResult = tx("new", "Night Market", -100);
  fireEvent.change(screen.getByRole("combobox", { name: "Payee" }), { target: { value: "Night Market" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save, add another/ }));
  await sent({ type: "addTransaction", amount: 2400 });
  await vi.waitFor(() => expect([way(), amount().value]).toEqual(["Out", ""]));
});

it("puts Add with the tabs above the list, and marks every row's bank state", async () => {
  rows = [
    tx("t1", "Corner Grocer", -100),
    tx("t2", "Riverside Coffee", -200, { cleared: "uncleared" }),
    tx("t3", "Night Market", -300, { pending: true, cleared: "uncleared" }),
  ];
  await open();
  const tools = screen.getByRole("tablist").parentElement!;
  expect(within(tools).getByRole("button", { name: "Add transaction" })).toBeTruthy();
  const mark = (name: string) => screen.getByText(name).closest("tr")!.querySelector(".bank-mark")!.textContent;
  expect([mark("Corner Grocer"), mark("Riverside Coffee"), mark("Night Market")]).toEqual(["C", "C", "P"]);
});

it("filters to an exact amount, which and the range clear each other", async () => {
  const asked: string[] = [];
  const answered = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (asked.push(url), answered(url, init)));
  await open();
  const funnel = () => fireEvent.click(screen.getByRole("button", { name: /^Filter by amount/ }));
  const box = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
  const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
  funnel();
  type("At least", "10");
  type("At most", "20");
  type("Exactly", "165");
  expect([box("At least").value, box("At most").value]).toEqual(["", ""]);
  type("At most", "20");
  expect(box("Exactly").value).toBe("");
  type("Exactly", "165");
  fireEvent.click(screen.getByRole("button", { name: /Apply/ }));
  await vi.waitFor(() => expect(asked.some((u) => u.includes("min=16500") && u.includes("max=16500"))).toBe(true));
  expect(screen.getByText("Amount: $165")).toBeTruthy();
  // A filter with the same figure at both ends opens in the Exactly box.
  funnel();
  expect([box("Exactly").value, box("At least").value, box("At most").value]).toEqual(["165", "", ""]);
});

/** Long enough for a second command to follow the first. */
const settle = () => new Promise((r) => setTimeout(r, 50));
const uncategorized = (id: string, payee: string) => tx(id, payee, -900, { category_id: null, category: null, category_source: null });

it("approves nothing when the picker is opened and left with Enter or Tab", async () => {
  rows = [uncategorized("t1", "Corner Grocer"), uncategorized("t2", "Riverside Coffee")];
  await open();
  press("j");
  press("c");
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Category" }), { key: "Enter" });
  expect(screen.queryByRole("textbox", { name: "Category" })).toBeNull();
  press("c");
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Category" }), { key: "Tab" });
  // Tab goes on to the next row's picker.
  expect(current()).toBe("Riverside Coffee");
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Category" }), { key: "Tab" });
  await settle();
  expect(commands).toEqual([]);
});

it("clears a category without approving when Uncategorized is chosen", async () => {
  await open();
  press("j");
  press("c");
  fireEvent.mouseDown(screen.getByRole("option", { name: "Uncategorized" }));
  await sent({ type: "categorize", id: "t1", categoryId: null });
  await settle();
  expect(commands).toHaveLength(1);
});

it("clears the category on checked rows without approving them", async () => {
  await open();
  press("j");
  press("x");
  fireEvent.click(screen.getByRole("button", { name: "Set category…" }));
  fireEvent.mouseDown(screen.getByRole("option", { name: "Uncategorized" }));
  await sent({ type: "categorize", id: "t1", categoryId: null });
  await settle();
  expect(commands).toHaveLength(1);
});

it("says what the bank changed under the row, with Approve", async () => {
  rows[0] = { ...rows[0]!, approved: true, changed_by_bank: true, amount: -4600 };
  detailHistory = [
    { kind: "bank_changed", changes: [{ field: "amount", before: -100, after: -200 }] },
    { kind: "approved" },
    { kind: "bank_changed", changes: [{ field: "amount", before: -4512, after: -4600 }, { field: "date", before: "2025-03-08", after: "2025-03-09" }] },
  ];
  await open();
  expect(await screen.findByText("Bank changed the amount from −$45.12 to −$46.00, the date from 03/08/2025 to 03/09/2025")).toBeTruthy();
  fireEvent.click(underRow("Corner Grocer").getByRole("button", { name: "Approve" }));
  await sent({ type: "approve", id: "t1", version: 1 });
});

it("keeps the old date, under one row or for all the checked rows", async () => {
  rows = rows.map((t) => ({ ...t, approved: true, changed_by_bank: true, date_before_bank: "2025-03-08" }));
  await open();
  fireEvent.click(underRow("Corner Grocer").getByRole("button", { name: "Keep old date" }));
  await sent({ type: "keepDate", id: "t1", version: 1 });
  await settle();
  commands.length = 0;
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(within(screen.getByRole("region", { name: "Selected transactions" })).getByRole("button", { name: "Keep old date" }));
  await sent({ type: "keepDate", id: "t1" }, { type: "keepDate", id: "t2" });
});

it("approves nothing from a mouse resting on the picker, or a key held down", async () => {
  rows = [uncategorized("t1", "Corner Grocer")];
  await open();
  press("j");
  press("c");
  fireEvent.mouseEnter(screen.getByRole("option", { name: "Eating out" }));
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Category" }), { key: "Enter" });
  for (const key of ["Enter", "a"]) fireEvent.keyDown(document.body, { key, repeat: true });
  await settle();
  expect(commands).toEqual([]);
});

const moveDialog = () => screen.findByRole("dialog", { name: /^Move transaction/ });
const chooseAndMove = async () => {
  const dialog = within(await moveDialog());
  fireEvent.change(await dialog.findByRole("combobox", { name: "To" }), { target: { value: "sav" } });
  const move = dialog.getByRole("button", { name: /^Move/ }) as HTMLButtonElement;
  await vi.waitFor(() => expect(move.disabled).toBe(false));
  fireEvent.click(move);
};
const checkBoth = async () => {
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Move…" }));
};

it("moves the checked rows", async () => {
  await checkBoth();
  await chooseAndMove();
  await sent({ type: "moveTransactions", accountId: "sav", rows: [{ id: "t1", version: 1 }, { id: "t2", version: 1 }] });
  expect(previewed[0]).toEqual(["t1", "t2"]);
});

it("asks about every row of a whole-list selection, loaded or not", async () => {
  unloaded = ["t3"];
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Select all 3 matching" }));
  fireEvent.click(screen.getByRole("button", { name: "Move…" }));
  await moveDialog();
  await vi.waitFor(() => expect(previewed[0]).toEqual(["t1", "t2", "t3"]));
});

it.each([
  ["the message's Undo", async () => fireEvent.click(within((await screen.findByText("Moved 2 to Rainy Day", { selector: ".toast span" })).parentElement!).getByRole("button", { name: "Undo" }))],
  ["Ctrl+Z", async () => {
    await screen.findByText("Moved 2 to Rainy Day", { selector: ".toast span" });
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
  }],
])("leaves nothing to redo when a move is undone with %s", async (_, undo) => {
  undoable = true;
  commandResult = { moved: 2 };
  await checkBoth();
  await chooseAndMove();
  await screen.findByText("Moved 2 to Rainy Day", { selector: ".toast span" });
  putRedo({ actionId: "earlier", label: "Something undone before" });
  await undo();
  await screen.findByText("Undid: Moved 2 to Rainy Day");
  expect(peekStacks().redo).toBeUndefined();
});

it("leaves the list's keys alone while a move is being sent", async () => {
  let go = () => {};
  holdMove = new Promise((r) => (go = r));
  await open();
  press("j");
  press("x");
  press("d");
  await screen.findByRole("complementary", { name: "Transaction details" });
  fireEvent.click(screen.getByRole("button", { name: "Move…" }));
  await chooseAndMove();
  press("a");
  press("Escape");
  press("j");
  expect(screen.getByRole("complementary", { name: "Transaction details" })).toBeTruthy();
  expect(current()).toBe("Corner Grocer");
  go();
  await sent({ type: "moveTransactions" });
});

it("opens the move dialog from the details' Account field", async () => {
  await open();
  press("j");
  press("d");
  const panel = await screen.findByRole("complementary", { name: "Transaction details" });
  fireEvent.click(within(panel).getByTitle("Move to another account"));
  await moveDialog();
  await vi.waitFor(() => expect(previewed[0]).toEqual(["t1"]));
});

it.each([
  ["to someone who can only view", "view-only", 0],
  ["on a starting balance", "owner", 1],
])("shows the account as plain text %s", async (_, who, starting) => {
  role = who;
  rows[0] = { ...rows[0]!, is_starting_balance: starting };
  await open();
  press("j");
  press("d");
  const panel = await screen.findByRole("complementary", { name: "Transaction details" });
  expect(panel.textContent).toContain("Everyday Checking");
  await vi.waitFor(() => expect(within(panel).queryByTitle("Move to another account")).toBeNull());
});

it("says the parts of a suggested split that read the same once, with how many", async () => {
  const split = (id: string, ...paths: (string | null)[]) => ({
    id: `p-${id}`, kind: "split", transactionId: id, stale: false, version: 1, origin: { kind: "order" },
    parts: paths.map((categoryPath) => ({ categoryPath, categoryId: categoryPath && "food", amount: -100 })),
  });
  rows = rows.map((t) => ({ ...t, category_id: null, category: null, category_source: null }));
  review.proposals = [split("t1", null, null), split("t2", "Home › Kitchen", null)] as unknown as Review["proposals"];
  await open();
  expect(row("Corner Grocer").getByText("Split into 2 · Uncategorized")).toBeTruthy();
  expect(row("Riverside Coffee").getByText("Uncategorized · Kitchen")).toBeTruthy();
});

it("draws no box around the category of an approved row", async () => {
  rows = [tx("t1", "Corner Grocer", -4512, { approved: true }), tx("t2", "Riverside Coffee", -650)];
  await open();
  const control = (payee: string) => row(payee).getByRole("button", { name: /Groceries/ });
  expect(control("Corner Grocer").className).not.toContain("border-dashed");
  expect(control("Riverside Coffee").className).toContain("border-dashed");
});

it("starts renaming from the name on screen, and saves the stored one if it is typed", async () => {
  rows = [tx("t1", "Corner Grocer", -4512), tx("t2", "Card Payment", -650, { payee: null, bank_description: null, transfer_peer_id: "p", transfer_account: "Rainy Day", category_id: null })];
  await open();
  fireEvent.click(screen.getByText("Transfer to Rainy Day", { selector: "button" }));
  const box = screen.getByRole("combobox", { name: "Payee" }) as HTMLInputElement;
  expect(box.value).toBe("Transfer to Rainy Day");
  // With nothing but the move to show, the category cell doesn't say it twice.
  fireEvent.keyDown(box, { key: "Escape" });
  expect(row("Transfer to Rainy Day").getByRole("button", { name: "Transfer" })).toBeTruthy();
  fireEvent.click(screen.getByText("Transfer to Rainy Day", { selector: "button" }));
  const again = screen.getByRole("combobox", { name: "Payee" });
  fireEvent.change(again, { target: { value: "Card Payment" } });
  fireEvent.keyDown(again, { key: "Enter" });
  await sent({ type: "setPayee", id: "t2", payee: "Card Payment" });
});

it("opens the split editor from the category picker", async () => {
  await open();
  press("j");
  press("c");
  fireEvent.click(screen.getByRole("button", { name: "Split between categories…" }));
  expect(screen.getByRole("button", { name: "Save split" })).toBeTruthy();
});

it("goes to the other side of a transfer", async () => {
  rows = [tx("t1", "Corner Grocer", -4512, { transfer_peer_id: "t9", transfer_account: "Rainy Day", category_id: null, payee_by_user: true })];
  await open();
  fireEvent.click(row("Corner Grocer").getByRole("button", { name: "To Rainy Day" }));
  // The stand-in's detail answers with the first row, so the page it lands on is that row's account.
  await vi.waitFor(() => expect(location.pathname).toBe("/accounts/chk"));
});

it("keeps a pinned details panel beside a narrower table", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("1200"), addEventListener() {}, removeEventListener() {} }));
  await open();
  press("j");
  press("d");
  expect(document.querySelector(".tx-body.with-panel")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Pin" }));
  expect(document.querySelector(".tx-body.with-panel.tight")).not.toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Bank" })).toBeNull();
  expect(localStorage.getItem("gmoney.detailsPinned")).toBe("1");
});

it("takes an approval back from the gray check or with U", async () => {
  rows = [tx("t1", "Corner Grocer", -4512, { approved: true }), tx("t2", "Riverside Coffee", -650, { approved: true })];
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Unapprove Corner Grocer" }));
  await sent({ type: "unapprove", id: "t1", version: 1 });
  commands.length = 0;
  press("j");
  press("j");
  press("u");
  await sent({ type: "unapprove", id: "t2", version: 1 });
});

it("offers Unapprove when every checked row is approved", async () => {
  rows = [tx("t1", "Corner Grocer", -4512, { approved: true }), tx("t2", "Riverside Coffee", -650, { approved: true })];
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Unapprove all 2" }));
  await sent({ type: "unapprove", id: "t1" }, { type: "unapprove", id: "t2" });
});

it("sorts from a column heading, and goes back to newest first", async () => {
  const asked: string[] = [];
  const answered = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    asked.push(url);
    return answered(url, init);
  });
  await open();
  const last = () => new URLSearchParams(asked.filter((u) => u.startsWith("/api/transactions?")).at(-1)!.split("?")[1]);
  const click = () => fireEvent.click(screen.getByRole("button", { name: "Sort by amount" }));
  click();
  await vi.waitFor(() => expect([last().get("sort"), last().get("order")]).toEqual(["amount", "desc"]));
  expect(screen.getByRole("button", { name: "Sort by amount" }).closest("th")!.getAttribute("aria-sort")).toBe("descending");
  click();
  await vi.waitFor(() => expect(last().get("order")).toBe("asc"));
  click();
  await vi.waitFor(() => expect(last().get("sort")).toBeNull());
});

it("merges two checked rows of one amount, keeping the one picked", async () => {
  rows = [tx("t1", "Corner Grocer", -4512), tx("t2", "Corner Grocer Again", -4512, { approved: true })];
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Merge…" }));
  const dialog = await screen.findByRole("dialog", { name: "Merge transactions" });
  // The approved one is offered to keep.
  const choices = within(dialog).getAllByRole("radio") as HTMLInputElement[];
  expect(choices[0]!.checked).toBe(true);
  fireEvent.click(choices[1]!);
  fireEvent.click(within(dialog).getByRole("button", { name: "Merge" }));
  await sent({ type: "mergeTransactions", keepId: "t1", dropId: "t2" });
});

it("offers no merge for rows of different amounts", async () => {
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  expect(screen.queryByRole("button", { name: "Merge…" })).toBeNull();
});

it("asks before deleting a bank's row from the details, then deletes it", async () => {
  await open();
  press("j");
  press("d");
  const panel = await screen.findByRole("complementary", { name: "Transaction details" });
  fireEvent.click(await within(panel).findByRole("button", { name: "Delete transaction" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete this transaction?" });
  expect(dialog.textContent).toContain("won't bring it back");
  expect(commands).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await sent({ type: "deleteTransactions" });
});

it("deletes the checked rows in one go once confirmed", async () => {
  commandResult = { deleted: 2, refused: [] };
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete 2 transactions?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await sent({ type: "deleteTransactions", rows: [{ id: "t1", version: 1 }, { id: "t2", version: 1 }] });
});

const transfer = (id: string, other: string, extra: Partial<Tx> = {}) => tx(id, id === "t1" ? "Corner Grocer" : "Riverside Coffee", -650, { transfer_state: "linked", transfer_peer_id: other, category_id: null, category: null, ...extra });
const otherSide = (id: string, peer: string, extra: Partial<Tx> = {}) => tx(id, `From checking ${id}`, 650, { account_id: "sav", account: "Rainy Day", transfer_state: "linked", transfer_peer_id: peer, version: 3, ...extra });

it("offers to delete the other side of a transfer too, off unless ticked", async () => {
  commandResult = { deleted: 1, refused: [] };
  rows = [transfer("t1", "o1")];
  elsewhere = [otherSide("o1", "t1")];
  await open();
  press("j");
  press("d");
  const panel = await screen.findByRole("complementary", { name: "Transaction details" });
  fireEvent.click(await within(panel).findByRole("button", { name: "Delete transaction" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete this transaction?" });
  const box = await within(dialog).findByRole("checkbox", { name: "Also delete the other side of the transfer in Rainy Day" });
  expect((box as HTMLInputElement).checked).toBe(false);
  fireEvent.click(box);
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await sent({ type: "deleteTransactions", rows: [{ id: "t1", version: 1 }] }, { type: "deleteTransactions", rows: [{ id: "o1", version: 3 }] });
});

it("deletes the checked rows' other sides too when asked, and says which stay", async () => {
  commandResult = { deleted: 2, refused: [] };
  rows = [transfer("t1", "o1"), transfer("t2", "o2")];
  elsewhere = [otherSide("o1", "t1"), otherSide("o2", "t2", { cleared: "reconciled" })];
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete 2 transactions?" });
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: "Also delete the other side of the transfer in Rainy Day" }));
  expect(dialog.textContent).toContain("One other side is reconciled or a starting balance, so it stays.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await sent({ type: "deleteTransactions", rows: [{ id: "t1", version: 1 }, { id: "t2", version: 1 }] }, { type: "deleteTransactions", rows: [{ id: "o1", version: 3 }] });
});

it("keeps the other side of a row that couldn't be deleted", async () => {
  commandResult = { deleted: 1, refused: [{ id: "t1", reason: "It changed since you looked." }] };
  rows = [transfer("t1", "o1"), transfer("t2", "o2")];
  elsewhere = [otherSide("o1", "t1"), otherSide("o2", "t2")];
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete 2 transactions?" });
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: /other side of 2 transfers/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await sent({ type: "deleteTransactions" }, { type: "deleteTransactions", rows: [{ id: "o2", version: 3 }] });
});

it("leaves the panel open and says so when its row couldn't be deleted", async () => {
  commandResult = { deleted: 0, refused: [{ id: "t1", reason: "It changed since you looked." }] };
  rows = [transfer("t1", "o1")];
  elsewhere = [otherSide("o1", "t1")];
  await open();
  press("j");
  press("d");
  const panel = await screen.findByRole("complementary", { name: "Transaction details" });
  fireEvent.click(await within(panel).findByRole("button", { name: "Delete transaction" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete this transaction?" });
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: /other side/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
  await screen.findByText(/1 couldn't be deleted; 1 other side stayed/);
  expect(commands).toHaveLength(1);
  expect(screen.getByRole("complementary", { name: "Transaction details" })).toBeTruthy();
});

it("offers no other side that is no longer linked to the row", async () => {
  rows = [transfer("t1", "o1")];
  elsewhere = [otherSide("o1", "someone-else")];
  const asked: string[] = [];
  const answered = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (asked.push(url), answered(url, init)));
  await open();
  press("j");
  press("d");
  const panel = await screen.findByRole("complementary", { name: "Transaction details" });
  fireEvent.click(await within(panel).findByRole("button", { name: "Delete transaction" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete this transaction?" });
  await vi.waitFor(() => expect(asked).toContain("/api/transactions/o1/detail"));
  expect(within(dialog).queryByRole("checkbox")).toBeNull();
});

it("says the move once however the payee is cased, and says which way the money came", async () => {
  rows = [
    tx("t1", "Corner Grocer", 650, { transfer_peer_id: "p", transfer_account: "Rainy Day", category_id: null }),
    tx("t2", "Transfer To Rainy Day", -650, { transfer_peer_id: "q", transfer_account: "Rainy day", category_id: null }),
  ];
  await open();
  expect(row("Corner Grocer").getByRole("button", { name: "From Rainy Day" })).toBeTruthy();
  expect(row("Transfer To Rainy Day").getByRole("button", { name: "Transfer" })).toBeTruthy();
});

const pickTransfer = () => {
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Set category…" }));
  fireEvent.mouseDown(screen.getByRole("option", { name: "Transfer" }));
};

it("says what linking the checked rows would do before sending anything", async () => {
  linkPlan = { pairs: [{ id: "t1", version: 1, otherId: "s1", otherVersion: 1 }], linked: 0, left: [{ id: "t2", reason: "several" }] };
  await open();
  pickTransfer();
  await screen.findByText("1 to link · 1 left: 1 several matches");
  expect(commands).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Link 1" }));
  await sent({ type: "linkTransfers", pairs: linkPlan.pairs });
  await screen.findByText("1 selected");
});

it("sends nothing when the links are cancelled, and offers none without a pair", async () => {
  linkPlan = { pairs: [], linked: 1, left: [{ id: "t2", reason: "none" }] };
  await open();
  pickTransfer();
  await screen.findByText("Nothing to link · 1 left: 1 no match · 1 already linked");
  expect(screen.queryByRole("button", { name: /^Link/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await screen.findByText("2 selected");
  expect(commands).toEqual([]);
});

it("unlocks a reconciled row from its details", async () => {
  rows = [tx("t1", "Corner Grocer", -4512, { cleared: "reconciled", approved: true })];
  await open();
  press("j");
  press("d");
  fireEvent.click(await screen.findByRole("button", { name: "Unlock" }));
  await sent({ type: "unlockTransaction", id: "t1", version: 1 });
});

it.each([["a starting balance", { is_starting_balance: 1 }], ["a waiting bank change", { needs_review: "reconciled_changed" }]] as const)("offers no Unlock on %s", async (_, extra) => {
  rows = [tx("t1", "Corner Grocer", -4512, { cleared: "reconciled", approved: true, ...extra } as Partial<Tx>)];
  await open();
  press("j");
  press("d");
  await screen.findByRole("complementary", { name: "Transaction details" });
  expect(screen.queryByRole("button", { name: "Unlock" })).toBeNull();
});
