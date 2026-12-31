// @vitest-environment happy-dom
/**
 * The main screens render and the sidebar gets you between them. The server is stood in for by canned answers, typed
 * with the web's own types; a request with no answer here, or anything React complains about, fails the test.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import { pdfText } from "../src/orders/pdfText.ts";
import { Crashed } from "../src/Crashed.tsx";
import { UserContext } from "../src/auth.ts";
import { Gate } from "../src/Gate.tsx";
import type { Account, AiHardware, AiState, Category, InvestmentNews, BudgetView, BudgetSettings, BudgetSuggestion, MoneyReport, SavedReports, State, Tx } from "../src/api.ts";
import type { Methods } from "../src/auth.ts";

vi.mock("../src/orders/pdfText.ts", () => ({ pdfText: vi.fn() }));

const account = (id: string, name: string, extra: Partial<Account> = {}): Account => ({
  id, name, type: "checking", version: 1, sort_order: null, on_budget: 1, balance: 123456, posted_balance: 123456,
  bank_balance: null, bank_balance_date: null, bank_check: null, unapproved: 1, synced: 0, has_files: 0, ...extra,
});
const category = (id: string, name: string): Category => ({ id, parent_id: null, name, path: [name], depth: 1, sort: 0, hidden: false, visible: true, leaf: true, version: 1, role: null, income: false });
const tx = (id: string, payee: string, amount: number): Tx => ({
  id, account_id: "chk", account: "Everyday Checking", date: "2026-03-09", amount, version: 1, payee, category_id: "food",
  category: "Groceries", category_source: "history", category_confidence: null, memo: null, bank_description: payee.toUpperCase(),
  created_at: "2026-03-09T12:00:00Z", pending: false, approved: false, changed_by_bank: false, needs_review: null, bank_conflict: null,
  transfer_state: "none", transfer_peer_id: null, transfer_account: null, user_touched: false, payee_by_user: false,
  is_starting_balance: 0, cleared: "cleared", manual: false, hand_entered: false, splits: [],
});

const BANK_ROWS = [tx("t1", "Corner Grocer", -4512), tx("t2", "Riverside Coffee", -650)];
let rows = BANK_ROWS;
/** Open suggestions, and the order behind the first row. */
let proposals: unknown[];
let order: unknown;
let listed: unknown[] = [];
let orderHistory: unknown[] = [];
let possibleOrder: unknown;
/** What a command does to the canned answers. */
let onCommand: (() => void) | undefined;
/** What the server says an upload of orders would add. */
let upload: Record<string, unknown>;
const UPLOAD = { token: "up", fileNames: ["orders.csv"], from: "2026-03-02", to: "2026-03-09", added: 2, updated: 1, unchanged: 4, cancelled: 1, priced: 0, payments: 0, wholeFoods: 0, newest: [{ date: "2026-03-09", items: ["Lamp", "Ruler", "Pen"], total: 3000 }], skipped: [] };
const full: State = {
  seq: 1,
  accounts: [account("chk", "Everyday Checking"), account("ira", "Retirement Fund", { type: "investment", on_budget: 0, unapproved: 0 })],
  closedAccounts: [],
  categories: [category("food", "Groceries")],
  sources: [],
  fileAccounts: [],
  reviewCounts: { toReview: 2 },
};

const line = (id: string | null, name: string, total: number) => ({ id, name, parentId: null, amounts: [total], total });
const side = (total: number, categories: MoneyReport["out"]["categories"]) => ({ total, amounts: [total], uncategorized: null, categories, tracking: [] });
const REPORT: MoneyReport = {
  from: "2026-03-01", to: "2026-03-31", accounts: "on-budget", accountIds: ["chk"], categoryId: null, by: "auto", interval: "week",
  intervals: [{ id: "day", allowed: true }, { id: "week", allowed: true }],
  totals: { in: 100000, out: 5162, net: 94838 },
  periods: [{ from: "2026-03-01", to: "2026-03-31", in: 100000, out: 5162, running: 5162 }],
  columns: [{ from: "2026-03-01", to: "2026-03-31" }],
  in: side(100000, []), out: side(5162, [line("food", "Groceries", 5162)]),
  counted: 3, unapproved: { count: 2, amount: 4500 }, leftOut: { count: 0, amount: 0 },
};

let report: MoneyReport;
let budgetSettings: { for: string; settings: BudgetSettings };
let budgetSaved: BudgetSettings[];
let shownBudget: BudgetView;
/** The budget answers with the period asked for, unless a test holds it on the fixture's own. */
let settingsFail = false;
let budgetFails = false;
let heldSave: Promise<void> | null = null;
let periodStuck: boolean;
const askedPeriod = () => {
  const query = new URL(asked.findLast((u) => u.startsWith("/api/budget?"))!, "http://x").searchParams;
  return { from: query.get("from")!, to: query.get("to")! };
};
let savedReports: SavedReports;
const suggestion: BudgetSuggestion = {
  until: "2099-01-08", nextPayday: null, toDistribute: 12345, cards: [], left: 0,
  items: [{ categoryId: "food", accountId: null, name: "Groceries", amount: 3000, missing: 0, reason: "bill", due: "2099-01-02" }],
};
let homeAbove: { transactionId: string; version: number; date: string; account: string; payee: string; amount: number }[];
const envelope = { categoryId: "food", name: "Groceries", depth: 1, kind: "envelope" as const, other: false, inUse: true, hidden: false, had: 0, putIn: 5000, allocated: 5000, changed: 0, spent: 6000, earlier: 0, toCard: 0, available: -1000, onDebt: 200, debtCards: ["visa"], ownSpent: 0, aboveEnvelopes: [] as string[], since: null, version: 0, usual: 5500, everyday: true, days: null, goal: null as BudgetView["lines"][number]["goal"], ahead: null as BudgetView["lines"][number]["ahead"] };
const budget: BudgetView = {
  from: "2026-03-01", to: "2026-03-31", unapproved: { count: 2, amount: 4500, from: "2026-01-15" }, budgeting: true, toDistribute: { amount: 12345, onTheWay: [{ transactionId: "t9", account: "Everyday Checking", amount: -5000, toAccountId: "visa" }], filled: null, came: null }, cardDebt: 0, wentOver: [{ categoryId: "food", name: "Groceries", amount: 200, date: "2026-03-10", cards: [{ accountId: "visa", amount: 200, days: [{ date: "2026-03-10", amount: 200 }] }] }], negative: [{ categoryId: "food", accountId: null, name: "Groceries", amount: -1000 }],
  lines: [envelope], cards: [{ accountId: "visa", name: "Summit Card", allocated: 0, available: 0, balance: 2500, setAside: 0, debt: 2500 }], lastMoveId: null,
};
const ai: AiState = { providers: [], features: [], neverSent: [], settings: {}, serverOwner: true };
const hardware: AiHardware = {
  memoryBytes: 16e9, cores: 4, cpuModel: null, gpu: null, class: "small", tooSlow: false, advice: "", suggested: null,
  suggestedInstalled: false, installed: null, ollamaElsewhere: false, ollama: null,
};
/** Who has a reset link waiting for the signed-in person, if anyone. */
let resetBy: string | undefined;
/** Your role in the open household. */
let role: "owner" | "member" | "view-only" = "owner";
const methods: Methods = { passkeys: [], hasPassword: true, recoveryCodes: { left: 0, total: 0, createdAt: null }, resets: [] };

let state: State;
let news: InvestmentNews[];
let unanswered: string[];
let complaints: unknown[];
/** Past imports. */
let batches: unknown[];
/** Every command sent. */
let commands: unknown[];
let reconcile: unknown;
/** The account's fixes, by the `ids` asked for. */
let fixes: (ids: string | null) => unknown;
let statement: unknown;
/** The action id each command was sent with. */
let actions: unknown[];
/** Every request made, with its query string. */
let asked: string[];

function answer(path: string): unknown {
  if (path === "/state") return state;
  if (path === "/accounts/chk/reconcile") return reconcile;
  if (path === "/accounts/chk/fixes") return fixes(new URL(asked.at(-1)!, "http://x").searchParams.get("ids"));
  if (path === "/accounts/chk/statement-check") return statement;
  if (path === "/transactions") return { rows, total: rows.length, approvable: rows.length, next: null, end: "end" };
  if (path === "/transactions/t1/detail") return { transaction: rows[0], mergedInto: null, records: [], history: orderHistory, order, possibleOrder };
  if (path === "/retail/import") return upload;
  if (path === "/retail/import/up/commit") return { batchId: "b9", added: 2, updated: 1, unchanged: 4, cancelled: 1, items: 8, retailer: "costco", skipped: [], toReview: 1 };
  if (path === "/review") return { suggestions: [], unapproved: 2, proposals };
  if (path === "/transactions/facets") return { options: [{ value: "chk", label: "Everyday Checking", n: 2 }] };
  if (path === "/transactions/counts") return { review: 2, uncategorized: 0 };
  if (path === "/households") return { current: "home", households: [{ id: "home", name: "Home", role, autoSync: true, createdAt: "2026-01-01T00:00:00Z" }] };
  if (/^\/households\/[^/]+\/members$/.test(path)) return [];
  if (path === "/payees") return [];
  if (path === "/today/visit") return { accounts: news };
  if (path === "/categories") return state.categories;
  if (path === "/category-schemes") return [];
  if (path === "/batches") return batches;
  if (path === "/reports/settings") return savedReports;
  if (path === "/budget") return periodStuck ? shownBudget : { ...shownBudget, ...askedPeriod() };
  if (path === "/budget/settings") return budgetSettings;
  if (path === "/budget/suggestion") return suggestion;
  if (path === "/budget/cards/visa") return { card: (shownBudget ?? budget).cards[0], activity: [
    { key: "a1", date: "2026-03-09", kind: "purchase", amount: 2000, of: 3020, payee: "Noodle House", other: null },
    { key: "a2", date: "2026-03-08", kind: "to-card", amount: -500, of: null, payee: null, other: "Store Card" },
  ] };
  if (path === "/budget/categories/home") return { months: [], usualMonth: 0, onCards: 0, entries: [], above: homeAbove };
  if (path === "/budget/categories/food") return { months: [{ month: "2026-02", spent: 5500 }, { month: "2026-03", spent: 6000 }], usualMonth: 5500, onCards: 0, entries: [{ transactionId: "t1", date: "2026-03-10", account: "Everyday Checking", payee: "Corner Market", amount: -6000 }], above: [] };
  if (path === "/reports/in-and-out") return report;
  if (path === "/retail/orders") return listed;
  if (path === "/batches/b9/undo") return { result: { reverted: 1, kept: 0 } };
  if (path === "/backups") return { backups: [], server: { every: "day", keep: 7, sameDisk: false, keyFile: true, running: false, lastError: null } };
  if (path === "/import/profiles") return [];
  if (path === "/import/categories") return [];
  if (path === "/ai") return ai;
  if (path === "/ai/hardware") return hardware;
  if (path === "/ai/evals") return { runs: [], benchmarks: { version: 1, results: [] } };
  if (path === "/ai/calls") return [];
  if (path === "/ai/evals/running") return null; // nothing running: 204
  if (path === "/auth/methods") return methods;
  if (path === "/auth/status") return { claimed: true, user: { id: "u1", name: "Alex", ...(resetBy ? { resetLink: { by: resetBy, expiresAt: "" } } : {}) }, httpAllowed: false };
  if (path === "/auth/tokens") return { tokens: [] };
  if (path === "/auth/assistants") return { on: false, locked: false, shares: [] };
  if (path === "/auth/people") return { people: [], invites: [] };
  if (path === "/debug-bundle") return { id: "b", fileName: "bundle.db.gz", bytes: 2048, sha256: "", parts: 1, report: [], download: "/api/debug-bundle/b" };
  return undefined;
}

beforeEach(() => {
  state = full;
  report = REPORT;
  savedReports = { for: "home/u1", last: null, tiles: null };
  budgetSettings = { for: "home/u1", settings: { showBy: "month", toggled: [], seen: {} } };
  budgetSaved = [];
  homeAbove = [];
  shownBudget = budget;
  periodStuck = false;
  settingsFail = budgetFails = false;
  heldSave = null;
  news = [];
  batches = [];
  upload = UPLOAD;
  rows = BANK_ROWS;
  proposals = [];
  order = null;
  possibleOrder = null;
  onCommand = undefined;
  role = "owner";
  unanswered = [];
  complaints = [];
  asked = [];
  commands = [];
  actions = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked.push(url);
    const path = url.replace(/^\/api/, "").split("?")[0];
    if (path === "/budget/settings" && init?.method === "PUT") {
      const sent = JSON.parse(String(init.body)).settings;
      if (heldSave) await heldSave;
      budgetSaved.push(sent);
      budgetSettings = { ...budgetSettings, settings: sent };
    }
    if ((settingsFail && path === "/budget/settings") || (budgetFails && path === "/budget")) return new Response(JSON.stringify({ error: "the server is busy" }), { status: 500 });
    if (path === "/categories/changes") return new Response("null");
    if (path === "/commands") {
      commands.push(JSON.parse(String(init!.body)));
      actions.push((init!.headers as Record<string, string>)["x-gmoney-action"]);
      onCommand?.();
    }
    const body = path === "/commands" ? { result: rows[0] } : answer(path);
    if (body === undefined) unanswered.push(url);
    if (body === null) return new Response(null, { status: 204 });
    return new Response(JSON.stringify(body ?? { error: "not stubbed" }), { status: body === undefined ? 404 : 200 });
  });
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  vi.spyOn(console, "error").mockImplementation((...a) => void complaints.push(a));
  // The transaction table only draws the rows that fit, and nothing has a size here.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  history.replaceState(null, "", "/");
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  expect(unanswered).toEqual([]);
  expect(complaints).toEqual([]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The window's width, for the screens that ask. The returned function resizes it. */
const windowWidth = (start: number) => {
  let px = start;
  const listeners = new Set<() => void>();
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const [, side, at] = /\((min|max)-width: (\d+)px\)/.exec(query) ?? [];
    return {
      get matches() {
        return side === "min" ? px >= Number(at) : side === "max" && px <= Number(at);
      },
      media: query,
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    } as unknown as MediaQueryList;
  });
  return (to: number) =>
    act(async () => {
      px = to;
      listeners.forEach((l) => l());
    });
};
const sidebar = () => within(document.querySelector<HTMLElement>("aside.sidebar")!);
const open = async () => {
  render(<App />);
  await screen.findByRole("heading", { name: "Keeping an eye on your money" });
};

describe("suggested category changes", () => {
  it("says so on Today only while some wait, and leads to Settings, Categories", async () => {
    await open();
    expect(screen.queryByRole("button", { name: /category changes? suggested/ })).toBeNull();
    cleanup();
    state = { ...state, reviewCounts: { ...state.reviewCounts, categoryChanges: 3 } };
    await open();
    fireEvent.click(screen.getByRole("button", { name: /3 category changes suggested/ }));
    await screen.findByRole("tree", { name: "Categories" });
  });
});

describe("view only", () => {
  const look = async () => {
    role = "view-only";
    await open();
    await screen.findByText("View only");
  };

  it("hides adding, importing and editing, and says why", async () => {
    await look();
    expect(screen.getByText("View only").getAttribute("title")).toBe("You can view Home, not change it. An owner can change that.");
    expect(screen.queryByRole("button", { name: "Import a file" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Nothing to undo/ })).toBeNull();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
    expect(screen.queryByRole("button", { name: /Add transaction/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Approve/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Corner Grocer" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /^Select/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /cleared/i })).toBeNull();
    for (const key of ["a", "c", "x", "n"]) fireEvent.keyDown(document.body, { key });
    expect(commands).toEqual([]);
    fireEvent.click(screen.getAllByRole("button", { name: "Details" })[0]);
    const panel = within(await screen.findByRole("complementary", { name: "Transaction details" }));
    expect(panel.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(panel.queryByRole("button", { name: "Split" })).toBeNull();
    expect((panel.getByLabelText("Memo") as HTMLTextAreaElement).closest("fieldset")!.disabled).toBe(true);
  });

  it("shows no category on a tracking row either", async () => {
    const [first] = rows;
    Object.assign(first!, { tracking: true });
    try {
      await look();
      fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
      const cell = (await screen.findByText("Corner Grocer")).closest("tr")!.querySelector("td.cat-cell")!;
      expect(cell.textContent).toBe("");
    } finally {
      delete (first as { tracking?: boolean }).tracking;
    }
  });

  it("can't connect a bank or change categories", async () => {
    await look();
    fireEvent.click(sidebar().getByRole("link", { name: "Settings" }));
    await screen.findByRole("heading", { name: "Bank connections" });
    expect(screen.queryByPlaceholderText("Setup token")).toBeNull();
    expect(screen.queryByRole("button", { name: "Sync now" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose a file" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Categories" }));
    const tree = await screen.findByRole("tree", { name: "Categories" });
    expect(screen.queryByRole("button", { name: "New category" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
    for (const key of ["ArrowDown", "Enter", "n", "h", "Delete"]) fireEvent.keyDown(tree, { key });
    expect(screen.queryByLabelText("Category name")).toBeNull();
    expect(commands).toEqual([]);
    fireEvent.click(screen.getByRole("link", { name: "AI" }));
    await screen.findByText("Only an owner of this household can change its AI features.");
    expect(asked).not.toContain("/api/ai/evals/running");
    fireEvent.click(screen.getByRole("link", { name: "Troubleshooting" }));
    await screen.findByText("Only an owner of this household can make a debug bundle.");
  });

  it("leaves a member everything but the owner's things", async () => {
    role = "member";
    await open();
    await screen.findByRole("button", { name: "Import a file" });
    expect(screen.queryByText("View only")).toBeNull();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByRole("button", { name: "Approve Corner Grocer" });
    expect(screen.getByRole("button", { name: /Add transaction/ })).toBeTruthy();
    fireEvent.click(sidebar().getByRole("link", { name: "Settings" }));
    await screen.findByRole("heading", { name: "Bank connections" });
    expect(screen.getByRole("button", { name: "Choose a file" })).toBeTruthy();
    expect(screen.queryByPlaceholderText("Setup token")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a SimpleFIN connection" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Categories" }));
    await screen.findByRole("button", { name: "New category" });
    fireEvent.click(screen.getByRole("link", { name: "Troubleshooting" }));
    await screen.findByText("Only an owner of this household can make a debug bundle.");
  });

  it("asks for an owner where a member would otherwise decide about an upgrade", async () => {
    role = "member";
    const plain = globalThis.fetch;
    const blocked = { code: "migration_blocked", build: { channel: "dev", commit: "abc" }, issues: [{ kind: "unreleased", message: "A development change." }] };
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url === "/api/state" ? new Response(JSON.stringify(blocked), { status: 409 }) : plain(url, init)));
    render(<App />);
    await screen.findByText("This household needs an owner to open it after an upgrade.");
    expect(screen.queryByRole("button", { name: /Upgrade this data/ })).toBeNull();
  });

  it("closes what was open for editing when you are made view only", async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Corner Grocer" }));
    screen.getByRole("region", { name: "Selected transactions" });
    fireEvent.click(sidebar().getByRole("button", { name: "Edit" }));
    sidebar().getAllByRole("button", { name: /details$/ });
    role = "view-only";
    fireEvent.focus(window);
    await screen.findByText("View only");
    expect(screen.queryByRole("region", { name: "Selected transactions" })).toBeNull();
    expect(sidebar().queryAllByRole("button", { name: /details$/ })).toEqual([]);
    expect(sidebar().queryByRole("button", { name: "Done" })).toBeNull();
  });

  it.each([
    ["rename", "Enter", () => screen.findByLabelText("Category name")],
    ["delete dialog", "Delete", () => screen.findByRole("dialog", { name: "Delete Groceries" })],
  ])("closes an open category %s when you are made view only, and the tree still takes arrows", async (_, key, opened) => {
    const plain = globalThis.fetch;
    const used = state.categories.map((c) => ({ ...c, usage: { transactions: 2, splits: 0, rules: 0 } }));
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.startsWith("/api/categories?") ? new Response(JSON.stringify(used)) : plain(url, init)));
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("link", { name: "Categories" }));
    const tree = await screen.findByRole("tree", { name: "Categories" });
    const row = await within(tree).findByRole("treeitem", { name: /Groceries/ });
    fireEvent.click(row);
    fireEvent.keyDown(tree, { key });
    await opened();
    role = "view-only";
    fireEvent.focus(window);
    await screen.findByText("View only");
    expect(screen.queryByLabelText("Category name")).toBeNull();
    expect(screen.queryByRole("dialog", { name: /^Delete/ })).toBeNull();
    fireEvent.click(tree);
    expect(row.getAttribute("aria-selected")).toBe("false");
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(within(tree).getAllByRole("treeitem")[0]!.getAttribute("aria-selected")).toBe("true");
  });

  it("catches a dropped file and says why, rather than let the browser open it", async () => {
    await look();
    const file = (type: string) => Object.assign(new Event(type, { cancelable: true }), { dataTransfer: { types: ["Files"], files: [new File(["x"], "bank.qfx")] } });
    fireEvent(window, file("dragenter"));
    expect(screen.queryByText("Drop to import")).toBeNull();
    const dropped = file("drop");
    fireEvent(window, dropped);
    expect(dropped.defaultPrevented).toBe(true);
    await screen.findByText("You can view this household, not change it.");
    expect(asked.filter((u) => u.startsWith("/api/import"))).toEqual([]);
  });

  it("offers no Select all, names a starting balance, and keeps the owner's AI setting from others", async () => {
    const first = rows[0]!;
    first.is_starting_balance = 1;
    try {
      await look();
      fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
      fireEvent.click((await screen.findAllByRole("button", { name: "Details" }))[0]!);
      expect(within(await screen.findByRole("complementary", { name: "Transaction details" })).getByText("Starting balance")).toBeTruthy();
      fireEvent.change(screen.getByPlaceholderText("Search"), { target: { value: "grocer" } });
      await screen.findByText(/matching/);
      expect(screen.queryByRole("button", { name: /^Select all/ })).toBeNull();
      fireEvent.click(sidebar().getByRole("link", { name: "Settings" }));
      fireEvent.click(await screen.findByRole("link", { name: "AI" }));
      expect(((await screen.findByLabelText(/Keep request and response text/)) as HTMLSelectElement).disabled).toBe(true);
    } finally {
      first.is_starting_balance = 0;
    }
  });

  it("says nothing when the AI page asked about a test before it knew your role", async () => {
    const plain = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/api/households") return new Promise<Response>(() => {});
      if (url === "/api/ai/evals/running") return new Response(JSON.stringify({ code: "owner_only", error: "Only an owner of this household can do that." }), { status: 403 });
      return plain(url, init);
    });
    history.replaceState(null, "", "/settings/ai");
    try {
      render(<App />);
      await screen.findByRole("heading", { name: "Models" });
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByText("Only an owner of this household can do that.")).toBeNull();
    } finally {
      history.replaceState(null, "", "/");
    }
  });

  it("reads the role again on coming back to the window", async () => {
    await open();
    role = "view-only";
    fireEvent.focus(window);
    await screen.findByText("View only");
  });

  it("reads the role again after a refusal", async () => {
    await open();
    role = "view-only";
    const plain = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.startsWith("/api/commands") ? new Response(JSON.stringify({ code: "view_only", error: "You can view this household, not change it." }), { status: 403 }) : plain(url, init)));
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
    fireEvent.click(screen.getByRole("button", { name: "Approve Corner Grocer" }));
    await screen.findByText("View only");
    expect(screen.getByText("You can view this household, not change it.")).toBeTruthy();
  });
});

describe("main screens", () => {
  it("keeps saying a sign-in reset link is waiting", async () => {
    resetBy = "Alex";
    try {
      await open();
      expect(await screen.findByText("Alex made a link to reset your sign-in.")).toBeTruthy();
      // And looks again between two pages of the same kind.
      resetBy = "Sam";
      fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
      await screen.findByText("Sam made a link to reset your sign-in.");
      resetBy = "Robin";
      fireEvent.click(sidebar().getByRole("link", { name: /Everyday Checking/ }));
      await screen.findByText("Robin made a link to reset your sign-in.");
    } finally {
      resetBy = undefined;
    }
  });

  it("opens on Today with what needs review", async () => {
    await open();
    expect(screen.getByText("2 transactions")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Bank connections" })).toBeTruthy();
    expect(sidebar().getByRole("link", { name: "Today" }).getAttribute("aria-current")).toBe("page");
    expect(sidebar().getByText("Everyday Checking")).toBeTruthy();
    // Tracking-only accounts start folded away under their group.
    expect(sidebar().queryByText("Retirement Fund")).toBeNull();
    fireEvent.click(sidebar().getByRole("button", { name: /Investments/ }));
    expect(sidebar().getByText("Retirement Fund")).toBeTruthy();
  });

  it("shows what needs covering and what is left to spend on Today, and opens Cover on Budget", async () => {
    await open();
    const card = within(await screen.findByRole("group", { name: "Available to spend" }));
    expect(card.getByText("Groceries")).toBeTruthy();
    expect(card.getAllByText("−$10.00")).toHaveLength(2);
    expect(screen.getByText("⚠ Groceries −$10.00")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "OK, Groceries" }));
    await waitFor(() => expect(budgetSaved.at(-1)?.seen.food).toBeTruthy());
    expect(screen.queryByRole("button", { name: "OK, Groceries" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cover Groceries" }));
    expect(await screen.findByRole("button", { name: "Cover" })).toBeTruthy();
    await waitFor(() => expect(location.pathname + location.search).toBe("/budget"));
  });

  it("says an envelope is ahead of usual on Today, in the budget list and, with the amounts, in its details", async () => {
    shownBudget = { ...budget, negative: [], wentOver: [], lines: [{ ...envelope, available: 1000, onDebt: 0, debtCards: [], ahead: { heading: 7600, against: 6500, goal: false } }] };
    await open();
    expect(within(await screen.findByRole("group", { name: "Available to spend" })).getByText("Ahead of usual")).toBeTruthy();
    fireEvent.click(sidebar().getByRole("link", { name: "Budget" }));
    fireEvent.click(await screen.findByRole("button", { name: "Groceries" }));
    expect(await screen.findByText("Heading for $76.00, usually $65.00")).toBeTruthy();
    expect(screen.getByText("Ahead of usual")).toBeTruthy();
  });

  it("asks no notice again on Today when the answered ones can't be loaded", async () => {
    settingsFail = true;
    await open();
    await screen.findByRole("group", { name: "Available to spend" });
    expect(screen.getByText("⚠ Groceries −$10.00")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "OK, Groceries" })).toBeNull();
  });

  it("says when the budget can't be loaded on Today, and tries again", async () => {
    budgetFails = true;
    await open();
    expect(await screen.findByText(/Couldn't load the budget/)).toBeTruthy();
    budgetFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("group", { name: "Available to spend" })).toBeTruthy();
  });

  it("reads an OK pressed on Today when Budget opens before it has saved", async () => {
    let finish = () => {};
    heldSave = new Promise<void>((done) => (finish = done));
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "OK, Groceries" }));
    fireEvent.click(sidebar().getByRole("link", { name: "Budget" }));
    const reads = () => asked.filter((u) => u === "/api/budget/settings").length;
    const before = reads();
    await act(async () => finish());
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await screen.findByRole("button", { name: "Budget settings" });
    expect(screen.queryByRole("button", { name: "OK, Groceries" })).toBeNull();
  });

  it("leaves the budget off Today while nobody budgets", async () => {
    shownBudget = { ...budget, budgeting: false };
    await open();
    await screen.findByRole("group", { name: /^In and out, / });
    expect(screen.queryByRole("group", { name: "Available to spend" })).toBeNull();
    expect(screen.queryByText("⚠ Groceries −$10.00")).toBeNull();
  });

  it("opens Budget from the sidebar, with its amounts to type in", async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Budget" }));
    await waitFor(() => expect(screen.getByText("$123.45")).toBeTruthy());
    expect((screen.getByLabelText("Allocated to Groceries") as HTMLInputElement).value).toBe("50.00");
    expect(screen.getByRole("alert").textContent).toContain("Groceries");
    expect(screen.getByText("$25.00 debt")).toBeTruthy();
    expect(screen.getByText("$2.00 over, on Summit Card debt")).toBeTruthy();
    expect(screen.getByText("Groceries went $2.00 over, on Summit Card debt")).toBeTruthy();
    expect(screen.getByText("On the way to Summit Card $50.00")).toBeTruthy();
  });

  it("says how much waits for approval on Budget, and lists it from the budget's start", async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Budget" }));
    fireEvent.click(await screen.findByRole("button", { name: "2 not approved, $45" }));
    await screen.findByText("In this report");
    const list = new URL(asked.findLast((u) => u.startsWith("/api/transactions?"))!, "http://x").searchParams;
    expect(Object.fromEntries(list)).toMatchObject({ from: "2026-01-15", to: expect.any(String), counted: "unapproved" });
  });

  it("saves a typed allocation once, and nothing for an unchanged, unreadable or cancelled one", async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Budget" }));
    const field = (await screen.findByLabelText("Allocated to Groceries")) as HTMLInputElement;
    const leave = (value: string) => {
      field.focus();
      fireEvent.change(field, { target: { value } });
      act(() => field.blur());
    };
    leave("50");
    leave("lots");
    field.focus();
    fireEvent.change(field, { target: { value: "90" } });
    fireEvent.keyDown(field, { key: "Escape" });
    act(() => field.blur());
    expect(field.value).toBe("50.00");
    expect(commands).toEqual([]);
    field.focus();
    fireEvent.change(field, { target: { value: "75.50" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(commands).toEqual([{ type: "setAllocated", to: { categoryId: "food" }, windowFrom: expect.stringMatching(/^\d{4}-\d{2}-01$/), allocated: 7550, date: expect.any(String), lastMoveId: null }]));
  });

  const openBudget = async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Budget" }));
    await screen.findByLabelText("Allocated to Groceries");
  };

  it("covers a negative envelope from To distribute, with all that is missing filled in", async () => {
    await openBudget();
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Cover Groceries" }));
    expect((await screen.findByLabelText("Amount") as HTMLInputElement).value).toBe("10.00");
    fireEvent.click(screen.getByRole("button", { name: "Cover" }));
    await waitFor(() => expect(commands).toEqual([{ type: "moveMoney", from: null, to: { categoryId: "food" }, amount: 1000, date: expect.any(String), lastMoveId: null }]));
  });

  it("shows what went into and out of a card's envelope, and what was set aside while it is over", async () => {
    shownBudget = { ...budget, wentOver: [], negative: [], cards: [{ ...budget.cards[0]!, available: -700, setAside: 300 }] };
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Summit Card" }));
    expect(await screen.findByText("Noodle House, $30.20")).toBeTruthy();
    expect(screen.getByText("+$20.00")).toBeTruthy();
    expect(screen.getByText("To Store Card")).toBeTruthy();
    expect(screen.getByText("Set aside since")).toBeTruthy();
  });

  it("puts the total debt on the line many cards fold into", async () => {
    shownBudget = { ...budget, wentOver: [], negative: [], cards: ["a", "b", "c", "d", "e", "f"].map((n) => ({ ...budget.cards[0]!, accountId: n, name: `Card ${n}`, debt: 1000 })) };
    await openBudget();
    expect(screen.getByText("6 cards")).toBeTruthy();
    expect(screen.getByText("$60.00 debt")).toBeTruthy();
  });

  it("shows an envelope's details, and lists its transactions", async () => {
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Groceries" }));
    expect(await screen.findByText("Corner Market")).toBeTruthy();
    expect(screen.getByText("Usually $55.00 a month")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Transactions ›" }));
    await screen.findByText("In this report");
  });

  it("sets a goal from an envelope's details once it has an amount", async () => {
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Groceries" }));
    fireEvent.click(await screen.findByRole("button", { name: "Set a goal" }));
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Goal amount"), { target: { value: "60" } });
    fireEvent.change(screen.getByLabelText("How many"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("How often"), { target: { value: "week" } });
    fireEvent.click(screen.getByRole("switch", { name: "Fill automatically" }));
    expect(commands).toEqual([]);
    fireEvent.click(save);
    await waitFor(() => expect(commands).toEqual([{ type: "setGoal", categoryId: "food", goal: { kind: "every", amount: 6000, n: 2, unit: "week" }, auto: true, date: expect.any(String), version: 0 }]));
  });

  it("shows a goal by a date with what is saved, and switches its filling at once", async () => {
    const goal = { kind: "by_date" as const, amount: 150000, month: "2027-06-01", after: "again" as const };
    shownBudget = {
      ...budget, negative: [], wentOver: [],
      toDistribute: { ...budget.toDistribute, filled: { date: "2026-03-15", amount: 10000, count: 1, name: "Giving" } },
      lines: [{ ...envelope, available: 95000, onDebt: 0, debtCards: [], version: 3, goal: { goal, auto: false, each: 5000, per: "paycheck", next: null, short: 0, overdue: false } }],
    };
    await openBudget();
    expect(screen.getByText("$1,500.00 · by Jun 2027")).toBeTruthy();
    expect(screen.getByText("Giving got $100.00 automatically on 03/15/2026")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Groceries" }));
    expect(await screen.findByText("$950.00 of $1,500.00")).toBeTruthy();
    expect(screen.getByText("Each paycheck")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Fill automatically" }));
    await waitFor(() => expect(commands).toEqual([{ type: "setGoal", categoryId: "food", goal, auto: true, date: expect.any(String), version: 3 }]));
  });

  const withGoal = (month: string) => {
    const goal = { kind: "by_date" as const, amount: 150000, month, after: "hide" as const };
    shownBudget = { ...budget, negative: [], wentOver: [], lines: [{ ...envelope, available: 95000, onDebt: 0, debtCards: [], goal: { goal, auto: false, each: 0, per: "month", next: null, short: 0, overdue: month < "2026-01-01" } }] };
  };

  it("never leaves the filling switch changed with no way to save it", async () => {
    withGoal("2099-06-01");
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Groceries" }));
    const amount = await screen.findByLabelText("Goal amount");
    fireEvent.change(amount, { target: { value: "1600" } });
    fireEvent.click(screen.getByRole("switch", { name: "Fill automatically" }));
    fireEvent.change(amount, { target: { value: "1500.00" } });
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(commands).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("switch", { name: "Fill automatically" }).getAttribute("aria-checked")).toBe("false");
  });

  it("asks for a new month before an overdue goal is saved or filled", async () => {
    withGoal("2020-06-01");
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Groceries" }));
    expect((await screen.findByRole("switch", { name: "Fill automatically" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Goal amount"), { target: { value: "1600" } });
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove goal" }));
    await waitFor(() => expect(commands).toEqual([expect.objectContaining({ type: "setGoal", goal: null })]));
  });

  it("says which goals go before a group becomes one envelope again", async () => {
    const line = (patch: Partial<BudgetView["lines"][number]>) => ({ ...envelope, available: 100, onDebt: 0, debtCards: [], ...patch });
    const goal = { goal: { kind: "every" as const, amount: 1000, n: 1, unit: "month" as const }, auto: false, each: null, per: null, next: null, short: 0, overdue: false };
    shownBudget = { ...budget, negative: [], wentOver: [], lines: [line({ categoryId: "home", name: "Home", kind: "group" }), line({ depth: 2, goal })] };
    state = { ...state, categories: [{ ...state.categories[0]!, id: "home", name: "Home", parent_id: null, path: ["Home"] }, { ...state.categories[0]!, id: "food", name: "Groceries", parent_id: "home", path: ["Home", "Groceries"] }] };
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(await screen.findByRole("button", { name: "One envelope" }));
    expect(screen.getByText("This removes the goals on Groceries.")).toBeTruthy();
    expect(commands).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Remove them" }));
    await waitFor(() => expect(commands).toEqual([{ type: "setEnvelopeLevel", categoryId: "home", split: false, version: 0 }]));
  });

  it("keeps the period picked, and shows an earlier one without fields", async () => {
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: /Quarter/ }));
    await waitFor(() => expect(asked.findLast((u) => u.startsWith("/api/budget?"))).toMatch(/from=\d{4}-(01|04|07|10)-01/));
    fireEvent.click(screen.getByRole("button", { name: "Earlier" }));
    await waitFor(() => expect(screen.queryByLabelText("Allocated to Groceries")).toBeNull());
  });

  it("answers an overage on a card with OK, for good", async () => {
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "OK, Groceries" }));
    await waitFor(() => expect(screen.queryByText(/Groceries went/)).toBeNull());
    await waitFor(() => expect(budgetSaved.at(-1)?.seen).toEqual({ food: { month: "2026-03", cards: { visa: { "2026-03-10": 200 } } } }));
  });

  it("covers an overage on a card, and counts that as answered", async () => {
    shownBudget = { ...budget, negative: [], lines: [{ ...envelope, available: 0 }] };
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Cover Groceries" }));
    expect((await screen.findByLabelText("Amount") as HTMLInputElement).value).toBe("2.00");
    fireEvent.click(screen.getByRole("button", { name: "Cover" }));
    await waitFor(() => expect(commands).toEqual([{ type: "moveMoney", from: null, to: { accountId: "visa" }, amount: 200, date: expect.any(String), lastMoveId: null }]));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Cover Groceries" })).toBeNull());
    expect(budgetSaved.at(-1)?.seen).toEqual({ food: { month: "2026-03", cards: { visa: { "2026-03-10": 200 } } } });
  });

  it("fills the suggested amounts into the list, and saves them as one action when told", async () => {
    shownBudget = { ...budget, negative: [], wentOver: [], toDistribute: { ...budget.toDistribute, came: { date: "2026-03-13", payee: "Acme Works", amount: 10000, count: 1 } }, lines: [{ ...envelope, available: 1000, onDebt: 0, debtCards: [] }] };
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Distribute" }));
    const field = (await screen.findByDisplayValue("80.00")) as HTMLInputElement;
    expect(screen.getByText("due 01/02/2099", { exact: false })).toBeTruthy();
    expect(screen.getByText("Acme Works on 03/13/2026")).toBeTruthy();
    expect(screen.getByText("$23.45")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Distribute $30.00" }) as HTMLButtonElement).disabled).toBe(false);
    expect(commands).toEqual([]);
    field.focus();
    fireEvent.change(field, { target: { value: "90" } });
    act(() => field.blur());
    fireEvent.click(screen.getByRole("button", { name: "Distribute $40.00" }));
    await waitFor(() => expect(commands).toEqual([{ type: "distribute", amounts: [{ to: { categoryId: "food" }, amount: 4000 }], date: expect.any(String), lastMoveId: null }]));
    await screen.findByRole("button", { name: "Distribute" });
  });

  it("puts the list back on Clear, and saves nothing", async () => {
    shownBudget = { ...budget, negative: [], wentOver: [] };
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Distribute" }));
    const field = (await screen.findByDisplayValue("80.00")) as HTMLInputElement;
    // Distributing only adds: less than it has stays as it is.
    field.focus();
    fireEvent.change(field, { target: { value: "10" } });
    act(() => field.blur());
    expect((screen.getByLabelText("Allocated to Groceries") as HTMLInputElement).value).toBe("50.00");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect((screen.getByLabelText("Allocated to Groceries") as HTMLInputElement).value).toBe("50.00");
    expect(commands).toEqual([]);
  });

  it("drops an unsaved Distribute once money has moved, rather than giving it out twice", async () => {
    shownBudget = { ...budget, negative: [], wentOver: [], lines: [{ ...envelope, available: 1000, onDebt: 0, debtCards: [] }] };
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Distribute" }));
    await screen.findByDisplayValue("80.00");
    shownBudget = { ...shownBudget, lastMoveId: "someone-else" };
    fireEvent.click(screen.getByRole("button", { name: /Quarter/ }));
    await screen.findByText(/Money moved since/);
    expect(screen.queryByRole("button", { name: /Distribute \$/ })).toBeNull();
    expect(commands).toEqual([]);
  });

  const on = (accountId: string, ...days: [string, number][]) => ({ accountId, amount: days.reduce((n, [, a]) => n + a, 0), days: days.map(([date, amount]) => ({ date, amount })) });
  const over = (cards: ReturnType<typeof on>[]) => ({
    ...budget, negative: [], lines: [{ ...envelope, available: 0 }], wentOver: [{ ...budget.wentOver[0]!, amount: cards.reduce((n, c) => n + c.amount, 0), cards }],
    cards: [budget.cards[0]!, { ...budget.cards[0]!, accountId: "store", name: "Store Card" }],
  });

  it("asks only for what went over since the last cover", async () => {
    budgetSettings.settings.seen = { food: { month: "2026-03", cards: { visa: { "2026-03-10": 5200 } } } };
    shownBudget = over([on("visa", ["2026-03-10", 5200], ["2026-03-12", 1000])]);
    await openBudget();
    expect(screen.getByText("Groceries went $10.00 over, on Summit Card debt")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cover Groceries" }));
    expect((await screen.findByLabelText("Amount") as HTMLInputElement).value).toBe("10.00");
  });

  it("asks for a later overage after the one answered is gone", async () => {
    budgetSettings.settings.seen = { food: { month: "2026-03", cards: { visa: { "2026-03-10": 5000 } } } };
    shownBudget = over([on("visa", ["2026-03-12", 3000])]);
    await openBudget();
    expect(screen.getByText("Groceries went $30.00 over, on Summit Card debt")).toBeTruthy();
  });

  it("covers the oldest day first", async () => {
    shownBudget = over([on("visa", ["2026-03-10", 3000], ["2026-03-12", 2000])]);
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Cover Groceries" }));
    fireEvent.change(await screen.findByLabelText("Amount"), { target: { value: "40.00" } });
    fireEvent.click(screen.getByRole("button", { name: "Cover" }));
    await waitFor(() => expect(budgetSaved.at(-1)?.seen).toEqual({ food: { month: "2026-03", cards: { visa: { "2026-03-10": 3000, "2026-03-12": 1000 } } } }));
  });

  it("keeps asking about the other card after one is covered", async () => {
    shownBudget = over([on("visa", ["2026-03-10", 3000]), on("store", ["2026-03-10", 2000])]);
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Cover Groceries" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cover" }));
    await waitFor(() => expect(screen.getByText("Groceries went $20.00 over, on Store Card debt")).toBeTruthy());
    expect(budgetSaved.at(-1)?.seen).toEqual({ food: { month: "2026-03", cards: { visa: { "2026-03-10": 3000 } } } });
  });

  const above = () => {
    const line = (patch: Partial<BudgetView["lines"][number]>) => ({ ...envelope, onDebt: 0, debtCards: [], ...patch });
    shownBudget = {
      ...budget, negative: [], wentOver: [],
      lines: [
        line({ categoryId: "home", name: "Home", kind: "group", available: -4500 }),
        line({ categoryId: "home", name: "Home", other: true, depth: 2, inUse: false, available: -4500, aboveEnvelopes: ["a", "b"] }),
      ],
    };
    homeAbove = [
      { transactionId: "a", version: 2, date: "2026-03-09", account: "Everyday Checking", payee: "Handy Hardware", amount: -2700 },
      { transactionId: "b", version: 3, date: "2026-03-04", account: "Everyday Checking", payee: "Maple Goods", amount: -1800 },
    ];
  };
  const openAbove = async () => {
    above();
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Budget" }));
    await screen.findByRole("button", { name: "Home, other" });
    fireEvent.click(screen.getByRole("button", { name: "Home, other" }));
    await screen.findByText("Handy Hardware");
  };

  it("flags rows outside any envelope, on a closed group's line too", async () => {
    await openAbove();
    expect(screen.getByText("2 not in an envelope")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show what is under Home" }));
    expect(screen.queryByRole("button", { name: "Home, other" })).toBeNull();
    expect(screen.getByText("2 not in an envelope")).toBeTruthy();
  });

  it("allocates what the line is short by, whichever rows are checked", async () => {
    await openAbove();
    fireEvent.click(screen.getByRole("checkbox", { name: /Handy Hardware/ }));
    fireEvent.click(screen.getByRole("button", { name: "Allocate $45.00" }));
    await waitFor(() => expect(commands).toEqual([{ type: "moveMoney", from: null, to: { categoryId: "home" }, amount: 4500, date: expect.any(String), lastMoveId: null }]));
  });

  it("makes a category for the checked rows and allocates what they come to", async () => {
    await openAbove();
    fireEvent.click(screen.getByRole("checkbox", { name: /Maple Goods/ }));
    fireEvent.click(screen.getByRole("button", { name: "New category" }));
    expect((screen.getByLabelText("Allocate") as HTMLInputElement).value).toBe("27.00");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Repairs" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(commands).toEqual([{ type: "settleRows", fromCategoryId: "home", rows: [{ id: "a", version: 2 }], newCategory: { parentId: "home", name: "Repairs" }, amount: 2700, date: expect.any(String), lastMoveId: null }]),
    );
  });

  it("reassigns the checked rows", async () => {
    await openAbove();
    fireEvent.click(screen.getByRole("button", { name: "Reassign" }));
    const picker = screen.getByLabelText("Category") as HTMLSelectElement;
    const target = [...picker.options].find((o) => o.value && o.value !== "home")!.value;
    fireEvent.change(picker, { target: { value: target } });
    fireEvent.click(screen.getByRole("button", { name: "Reassign" }));
    await waitFor(() => expect(commands).toEqual([{ type: "settleRows", fromCategoryId: "home", rows: [{ id: "a", version: 2 }, { id: "b", version: 3 }], categoryId: target, date: expect.any(String), lastMoveId: null }]));
  });

  it("opens a group and its own line apart, and lists what is filed on a parent itself", async () => {
    const line = (patch: Partial<BudgetView["lines"][number]>) => ({ ...envelope, available: 100, onDebt: 0, debtCards: [], ...patch });
    shownBudget = {
      ...budget, negative: [], wentOver: [],
      lines: [
        line({ categoryId: "home", name: "Home", kind: "group" }),
        line({ categoryId: "home", name: "Home", other: true, depth: 2 }),
        line({ ownSpent: 1500 }),
        line({ categoryId: "out", name: "Snacks", kind: "part", depth: 2 }),
      ],
    };
    budgetSettings.settings.toggled = ["food"];
    await openBudget();
    expect(screen.getByRole("button", { name: "Groceries, other" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect((await screen.findByRole("complementary", { name: "Details" }).catch(() => screen.getByRole("dialog", { name: "Details" }))).textContent).not.toContain("Had on");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Home, other" }));
    expect((await screen.findByRole("complementary", { name: "Details" }).catch(() => screen.getByRole("dialog", { name: "Details" }))).textContent).toContain("Had on");
  });

  it("returns to not budgeting after Start and then Stop", async () => {
    shownBudget = { ...budget, budgeting: false, negative: [], wentOver: [] };
    // Each command moves the ledger on, so the screen asks again.
    onCommand = () => (state = { ...state, seq: state.seq + 1 });
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Budget" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start budgeting" }));
    await screen.findByLabelText("Allocated to Groceries");
    // The first amount makes it a budget; stopping ends it.
    shownBudget = { ...budget, negative: [], wentOver: [] };
    const field = screen.getByLabelText("Allocated to Groceries") as HTMLInputElement;
    field.focus();
    fireEvent.change(field, { target: { value: "60" } });
    act(() => field.blur());
    fireEvent.click(await screen.findByRole("button", { name: "Budget settings" }));
    shownBudget = { ...budget, budgeting: false, negative: [], wentOver: [] };
    fireEvent.click(screen.getByRole("button", { name: "Stop budgeting" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop budgeting" }));
    expect(await screen.findByRole("button", { name: "Start budgeting" })).toBeTruthy();
  });

  it("closes an open form on an earlier period, and covers from there with today's amount", async () => {
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Groceries" }));
    const panel = await screen.findByRole("complementary", { name: "Details" }).catch(() => screen.getByRole("dialog", { name: "Details" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Move money" }));
    expect(screen.getByLabelText("Amount")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Earlier" }));
    await waitFor(() => expect(screen.queryByLabelText("Amount")).toBeNull());
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Cover Groceries" }));
    expect((await screen.findByLabelText("Amount") as HTMLInputElement).value).toBe("10.00");
    expect(screen.getByRole("button", { name: "Later" })).toHaveProperty("disabled", true);
  });

  it("covers a card that is over, filled in with what it is over", async () => {
    shownBudget = { ...budget, wentOver: [], negative: [{ categoryId: null, accountId: "visa", name: "Summit Card", amount: 700 }], cards: [{ ...budget.cards[0]!, available: -700 }] };
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Cover Summit Card" }));
    expect((await screen.findByLabelText("Amount") as HTMLInputElement).value).toBe("7.00");
    fireEvent.click(screen.getByRole("button", { name: "Cover" }));
    await waitFor(() => expect(commands).toEqual([{ type: "moveMoney", from: null, to: { accountId: "visa" }, amount: 700, date: expect.any(String), lastMoveId: null }]));
  });

  it("moves money from the top, adds a category and stops budgeting", async () => {
    await openBudget();
    fireEvent.click(screen.getByRole("button", { name: "Move money" }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    await waitFor(() => expect(commands.at(-1)).toEqual({ type: "moveMoney", from: null, to: { categoryId: "food" }, amount: 1200, date: expect.any(String), lastMoveId: null }));
    fireEvent.click(await screen.findByRole("button", { name: "+ Add" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Pets" } });
    fireEvent.click(within(screen.getByRole("dialog", { name: "New category" })).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(commands.at(-1)).toEqual({ type: "createCategory", parentId: null, name: "Pets" }));
    fireEvent.click(screen.getByRole("button", { name: "Budget settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop budgeting" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop budgeting" }));
    await waitFor(() => expect(commands.at(-1)).toEqual({ type: "stopBudget" }));
  });

  it("takes no change while the amounts shown are still another period's", async () => {
    await openBudget();
    // The stub always answers with March, which is not the period asked for once an earlier one is picked.
    periodStuck = true;
    fireEvent.click(screen.getByRole("button", { name: "Earlier" }));
    await waitFor(() => expect(screen.queryByLabelText("Allocated to Groceries")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByLabelText("Allocated to Groceries")).toBeNull();
    expect(screen.queryByRole("button", { name: "Move money" })).toBeNull();
    expect(screen.queryByRole("button", { name: "+ Add" })).toBeNull();
  });

  it("lists what's new in investment accounts, and tags those rows in the account", async () => {
    news = [
      { accountId: "ira", name: "Retirement Fund", count: 3, kinds: [{ kind: "dividend", count: 2 }, { kind: "purchase", count: 1 }], moneyIn: 4210, transactionIds: ["t1"] },
    ];
    await open();
    expect(await screen.findByRole("heading", { name: "New in your investment accounts" })).toBeTruthy();
    expect(screen.getByText("2 dividends · 1 purchase")).toBeTruthy();
    expect(screen.getByText("+$42.10")).toBeTruthy();
    expect(screen.queryByText("New", { exact: true })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Retirement Fund/ }));
    expect(await screen.findByText("New", { exact: true })).toBeTruthy();
    expect(location.pathname).toContain("ira");
  });

  it("asks what's new when a tab that was hidden comes to the front", async () => {
    news = [{ accountId: "ira", name: "Retirement Fund", count: 1, kinds: null, moneyIn: 0, transactionIds: ["t1"] }];
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await open();
    expect(asked).not.toContain("/api/today/visit");
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    expect(await screen.findByRole("heading", { name: "New in your investment accounts" })).toBeTruthy();
  });

  it("shows an account's bank and last four under its name, and keeps the full name in Edit", async () => {
    const synced = "Everyday Checking ...1234 (Northwind Bank)";
    state = { ...full, accounts: [account("chk", synced, { institution: "Northwind Bank", last4: "1234" })] };
    await open();
    const row = sidebar().getByRole("link", { name: /Everyday Checking/ });
    expect(within(row).getByText("Everyday Checking")).toBeTruthy();
    expect(within(row).getByText("Northwind Bank")).toBeTruthy();
    expect(within(row).getByText("··1234")).toBeTruthy();
    fireEvent.click(sidebar().getByRole("button", { name: "Edit" }));
    expect((sidebar().getByRole("textbox", { name: "Account name" }) as HTMLInputElement).value).toBe(synced);
  });

  it("welcomes a new install with no accounts", async () => {
    state = { ...full, accounts: [], reviewCounts: {} };
    await open();
    expect(screen.getByRole("button", { name: "Connect a bank" })).toBeTruthy();
  });

  it("goes to Transactions from the sidebar and lists the rows", async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    expect(await screen.findByText("Corner Grocer")).toBeTruthy();
    expect(screen.getByText("Riverside Coffee")).toBeTruthy();
    expect(asked).toContainEqual(expect.stringMatching(/^\/api\/transactions\?.*show=review/));
  });

  it("says ≠ bank only when the totals differ, not for rows that aren't marked cleared", async () => {
    const off = (id: string, name: string, difference: number) => account(id, name, { bank_balance: 1, bank_check: { agrees: false, through: null, difference } });
    state = { ...full, accounts: [off("chk", "Everyday Checking", 1), off("sav", "Rainy Day", 0)] };
    await open();
    const row = (name: string) => sidebar().getByText(name).closest("a, button")!.textContent;
    expect(row("Everyday Checking")).toContain("≠ bank");
    expect(row("Rainy Day")).not.toContain("≠ bank");
    expect(screen.getByText(/^One account doesn't agree with the bank/)).toBeTruthy();
  });

  it("offers no Reconcile to someone who can only view", async () => {
    role = "view-only";
    state = { ...full, accounts: [account("chk", "Everyday Checking", { bank_balance: 1, bank_check: { agrees: false, through: null, difference: 1 } })] };
    await open();
    fireEvent.click(sidebar().getByText("Everyday Checking"));
    expect(await screen.findByText("Corner Grocer")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reconcile" })).toBeNull();
  });

  it("never shows another list's rows under an account's name while its own are on the way", async () => {
    const plain = globalThis.fetch;
    let answer = () => {};
    let fails = false;
    const held = new Promise<void>((done) => (answer = done));
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/transactions?") && url.includes("accountId=chk")) {
        await held;
        if (fails) return new Response(JSON.stringify({ error: "the server is busy" }), { status: 500 });
      }
      return plain(url, init);
    });
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: /^Transactions/ }));
    await screen.findByText("Corner Grocer");
    // A search carries over to the next account, with its "matching" and chip counts.
    fireEvent.change(screen.getByRole("textbox", { name: "Search transactions" }), { target: { value: "Corner" } });
    await waitFor(() => expect(screen.getByText(/matching/)).toBeTruthy());
    fails = true;
    fireEvent.click(sidebar().getByRole("link", { name: /Everyday Checking/ }));
    expect(screen.getByRole("heading", { level: 1, name: "Everyday Checking" })).toBeTruthy();
    expect(screen.queryByText("Corner Grocer")).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText(/matching/)).toBeNull();
    answer();
    await screen.findByText(/Couldn’t load these transactions/);
    fails = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Corner Grocer");
  });

  /** Holds every transactions request from now on; each is let go by hand, with the rows it should answer with. */
  const holdLists = () => {
    const plain = globalThis.fetch;
    const held: { url: string; answer: (...names: string[]) => void }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!url.startsWith("/api/transactions?")) return plain(url, init);
      const names = await new Promise<string[]>((answer) => held.push({ url, answer: (...n) => answer(n) }));
      const list = names.map((name, i) => tx(`held${i}-${name}`, name, -100));
      return new Response(JSON.stringify({ rows: list, total: list.length, approvable: 0, next: null, end: "e" }));
    });
    return held;
  };
  const toList = async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: /^Transactions/ }));
    await screen.findByText("Corner Grocer");
  };
  const again = () => act(async () => void window.dispatchEvent(new Event("gmoney:signed-in")));

  it("shows the answer for the list on screen though a newer one is on its way, and never an older one over a newer", async () => {
    await toList();
    const held = holdLists();
    fireEvent.click(sidebar().getByRole("link", { name: /Everyday Checking/ }));
    await waitFor(() => expect(held.length).toBe(1));
    await again();
    await again();
    await waitFor(() => expect(held.length).toBe(3));
    await act(async () => held[0].answer("First Answer"));
    await screen.findByText("First Answer");
    await act(async () => held[2].answer("Third Answer"));
    await screen.findByText("Third Answer");
    await act(async () => held[1].answer("Second Answer"));
    expect(screen.queryByText("Second Answer")).toBeNull();
    expect(screen.getByText("Third Answer")).toBeTruthy();
  });

  it("drops an answer for a list that was left, and shows no count while the next one loads", async () => {
    await toList();
    const held = holdLists();
    fireEvent.click(sidebar().getByRole("link", { name: /Everyday Checking/ }));
    await waitFor(() => expect(held.length).toBe(1));
    // No tab count from the list that was left.
    expect(screen.getByRole("tab", { name: /^To review/ }).textContent).toBe("To review");
    fireEvent.click(sidebar().getByRole("link", { name: /^Transactions/ }));
    await waitFor(() => expect(held.length).toBe(2));
    await act(async () => held[0].answer("Left Behind"));
    expect(screen.queryByText("Left Behind")).toBeNull();
    await act(async () => held[1].answer("Back Again"));
    await screen.findByText("Back Again");
  });

  it("marks a row at once when it is approved, and says so if the save fails", async () => {
    await toList();
    const plain = globalThis.fetch;
    let answer = () => {};
    let sent = 0;
    const held = new Promise<void>((done) => (answer = done));
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url !== "/api/commands") return plain(url, init);
      sent++;
      await held;
      return new Response(JSON.stringify({ error: "the server is busy" }), { status: 500 });
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve Corner Grocer" }));
    const busy = screen.getByRole("button", { name: "Saving Corner Grocer" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);
    await act(async () => answer());
    await screen.findByText("Couldn't approve Corner Grocer: the server is busy");
    expect(screen.getByRole("button", { name: "Approve Corner Grocer" })).toBeTruthy();
    expect(sent).toBe(1);
  });

  /** Approving Corner Grocer is saved, and the list no longer holds it. `broken` fails the refresh that follows. */
  const approves = (broken = false) => {
    const plain = globalThis.fetch;
    let saved = false;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/api/commands") {
        saved = true;
        return new Response(JSON.stringify({ seq: 2, actionId: "a", undoable: false, result: { ...BANK_ROWS[0], approved: true, version: 2 } }));
      }
      if (saved && broken && url === "/api/state") return new Response(JSON.stringify({ error: "the server is busy" }), { status: 500 });
      // Fetched by id, to keep it on screen: never answered here.
      if (saved && url.startsWith("/api/transactions?") && /[?&]id=/.test(url)) return new Promise<Response>(() => {});
      if (saved && url.startsWith("/api/transactions?")) return new Response(JSON.stringify({ rows: [BANK_ROWS[1]], total: 1, approvable: 1, next: null, end: "e" }));
      return plain(url, init);
    });
  };

  it("shows a saved approval as approved while its row, gone from To review, is still being fetched", async () => {
    await toList();
    approves();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Approve Corner Grocer" })));
    await screen.findByRole("button", { name: "Unapprove Corner Grocer" });
    expect(screen.queryByRole("button", { name: "Approve Corner Grocer" })).toBeNull();
  });

  it("doesn't call an approval failed when only the refresh after it did", async () => {
    await toList();
    approves(true);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Approve Corner Grocer" })));
    await screen.findByText("the server is busy");
    expect(screen.queryByText(/Couldn't approve/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve Corner Grocer" })).toBeNull();
  });

  it("opens an account's page from the sidebar", async () => {
    await open();
    fireEvent.click(sidebar().getByText("Everyday Checking"));
    expect(await screen.findByRole("heading", { name: "Everyday Checking" })).toBeTruthy();
    expect(await screen.findByText("Corner Grocer")).toBeTruthy();
    expect(asked).toContainEqual(expect.stringMatching(/^\/api\/transactions\?.*accountId=chk/));
  });

  const line = (id: string, amount: number, payee: string, description: string | null = null) => ({ id, version: 1, date: "2026-12-03", amount, payee, cleared: "cleared", description });
  const openReconcile = async (bank_check: { agrees: boolean; through: string | null; difference: number }, more: object) => {
    state = { ...full, accounts: [account("chk", "Everyday Checking", { bank_balance: 612000, bank_balance_date: "2026-12-04", bank_check })] };
    reconcile = { balance: 612000, balanceDate: "2026-12-04", total: 612000, check: bank_check, waiting: [], typed: [], days: [], lastAgreed: null, firstOff: null, causes: [], ...more };
    await open();
    fireEvent.click(sidebar().getByText("Everyday Checking"));
    fireEvent.click(await screen.findByRole("button", { name: "Reconcile" }));
    return within(await screen.findByRole("dialog", { name: "Reconcile Everyday Checking" }));
  };

  it("reconciles in one press when the account agrees with the bank", async () => {
    const panel = await openReconcile({ agrees: true, through: "2026-12-04", difference: 0 }, {});
    fireEvent.click(await panel.findByRole("button", { name: "Reconcile" }));
    await waitFor(() => expect(commands).toContainEqual({ type: "reconcile", accountId: "chk", throughDate: "2026-12-04", balance: 612000 }));
  });

  it("leaves no toast timer behind when the app goes away", async () => {
    const panel = await openReconcile({ agrees: true, through: "2026-12-04", difference: 0 }, {});
    const set = vi.spyOn(window, "setTimeout");
    const cleared = vi.spyOn(window, "clearTimeout");
    fireEvent.click(await panel.findByRole("button", { name: "Reconcile" }));
    const toast = () => set.mock.calls.findIndex((c) => c[1] === 4000 || c[1] === 8000);
    await waitFor(() => expect(toast()).toBeGreaterThanOrEqual(0));
    const timer = set.mock.results[toast()]!.value;
    cleanup();
    expect(cleared).toHaveBeenCalledWith(timer);
    set.mockRestore();
    cleared.mockRestore();
  });

  it("shows when an account went off and takes the bank's amount for a mistyped row", async () => {
    const causes = [{ kind: "typed", hand: line("h", -4530, "Fuel Stop"), bank: line("b", -5430, "Fuel Stop", "FUEL STOP 0042"), swapped: true, canMerge: true }];
    const panel = await openReconcile({ agrees: false, through: null, difference: 900 }, { total: 612900, lastAgreed: "2026-12-02", firstOff: "2026-12-03", causes });
    expect(await panel.findByRole("heading", { name: "Off by $9.00" })).toBeTruthy();
    expect(panel.getByText(/Matched the bank/)).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Use the bank's amount" }));
    await waitFor(() => expect(commands).toContainEqual({ type: "useBankAmount", handId: "h", handVersion: 1, bankId: "b", bankVersion: 1 }));
  });

  it("only compares a mistyped row that's part of the starting balance", async () => {
    const causes = [{ kind: "typed", hand: line("h", -4530, "Fuel Stop"), bank: line("b", -5430, "Fuel Stop", "FUEL STOP 0042"), swapped: true, canMerge: false }];
    const panel = await openReconcile({ agrees: false, through: null, difference: -4530 }, { causes });
    expect(await panel.findByText(/deleting it changes the total by \$45\.30/)).toBeTruthy();
    expect(panel.queryByRole("button", { name: "Use the bank's amount" })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Compare the two" }));
    expect(panel.getByText("From the bank: FUEL STOP 0042")).toBeTruthy();
    expect(panel.getByText("Typed by hand")).toBeTruthy();
  });

  it("puts a deleted row that explains the difference back", async () => {
    const causes = [{ kind: "removed", rows: [line("g", -1500, "Fuel Stop")], putBack: { id: "g", version: 3 } }];
    const panel = await openReconcile({ agrees: false, through: null, difference: -1500 }, { causes });
    fireEvent.click(await panel.findByRole("button", { name: "Put back" }));
    await waitFor(() => expect(commands).toContainEqual({ type: "restoreTransaction", id: "g", version: 3 }));
  });

  describe("with fixes an assistant suggested", () => {
    const tx = (id: string, payee: string, bank_description: string, amount: number) => ({ id, version: 1, account_id: "chk", date: "2026-12-02", amount, payee, bank_description });
    const fix = (id: string, more: object) => ({
      id, version: 2, kind: "duplicate", reason: "Two files overlap", origin: { kind: "token", name: "Desk assistant", model: null }, stale: null,
      remove: null, keep: null, row: null, removeOther: null, keepOther: null, brought: null, add: null, accountIds: ["chk"], ...more,
    });
    const all = [
      fix("f1", { remove: tx("a", "Water", "WATER WEB PMT", -6420), keep: tx("b", "Water", "City Water Utility", -6420), brought: { remove: [{ label: "spring.csv", at: "2026-12-01T10:00:00Z" }], keep: [] } }),
      fix("f2", { kind: "cleared", reason: "The bank counts it", row: tx("c", "Check 1042", "CHECK 1042", -100000) }),
      fix("f3", { kind: "add", reason: "Missing history", stale: "such a transaction is there now", add: { accountId: "chk", date: "2026-12-01", amount: -500, payee: "Adjustment", categoryId: null, categoryPath: null, memo: null } }),
    ];
    const off = { agrees: false, through: null, difference: -900 };
    const outcome = (ids: string | null) => ({
      fixes: all,
      accounts: [{ accountId: "chk", name: "Everyday Checking", now: { total: 1000, check: off }, after: ids === null ? { total: 100, check: { agrees: true, through: null, difference: 0 } } : { total: 500, check: { ...off, difference: -400 } } }],
    });
    const openFixes = async (more: object = {}) => {
      fixes = outcome;
      const state0 = { bank_balance: 612000, bank_balance_date: "2026-12-04", bank_check: off, fixes: 3 };
      state = { ...full, accounts: [account("chk", "Everyday Checking", state0)] };
      reconcile = { balance: 612000, balanceDate: "2026-12-04", total: 612900, check: off, waiting: [], typed: [], days: [], lastAgreed: null, firstOff: null, causes: [{ kind: "twice", rows: [line("a", -6420, "Water"), line("b", -6420, "Water")] }], ...more };
      await open();
      fireEvent.click(sidebar().getByText("Everyday Checking"));
      fireEvent.click(await screen.findByRole("button", { name: /^Reconcile/ }));
      const panel = within(await screen.findByRole("dialog", { name: "Reconcile Everyday Checking" }));
      await panel.findByRole("button", { name: "Apply 2 fixes" });
      return panel;
    };

    it("lists them by reason, all ticked but the one out of date, and applies with the totals it showed", async () => {
      const panel = await openFixes();
      expect(panel.getByRole("heading", { name: /Glen suggests 3 fixes/ })).toBeTruthy();
      expect(panel.getByText("WATER WEB PMT").parentElement!.title).toContain("spring.csv");
      expect(panel.getByText("Such a transaction is there now")).toBeTruthy();
      const boxes = panel.getAllByRole("checkbox") as HTMLInputElement[];
      expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([[true, false], [true, false], [false, true]]);
      // The cause about the two Water rows is the first fix already.
      expect(panel.queryByText("Here twice, and exactly the size of the difference.")).toBeNull();
      expect(panel.getByText("Agrees")).toBeTruthy();
      fireEvent.click(panel.getByRole("button", { name: "Apply 2 fixes" }));
      await waitFor(() => expect(commands).toContainEqual({ type: "applyFixes", fixes: [{ id: "f1", version: 2 }, { id: "f2", version: 2 }], expected: [{ accountId: "chk", total: 100 }] }));
    });

    it("asks again for the ticked ones when one is unticked, and dismisses only those", async () => {
      const panel = await openFixes();
      fireEvent.click(panel.getAllByRole("checkbox")[1]!);
      expect(await panel.findByText("Off by $4.00")).toBeTruthy();
      expect(asked).toContain("/api/accounts/chk/fixes?ids=f1,f3");
      await waitFor(() => expect((panel.getByRole("button", { name: "Apply 1 fix" }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(panel.getByRole("button", { name: "Dismiss" }));
      await waitFor(() => expect(commands).toContainEqual({ type: "dismissProposals", ids: ["f1"] }));
    });

    it("keeps both buttons off until the numbers for the ticks arrive, whatever order answers come in", async () => {
      const panel = await openFixes();
      const held: (() => void)[] = [];
      const real = fetch;
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        const res = await real(url, init);
        if (/fixes\?ids=f/.test(url)) await new Promise<void>((go) => held.push(go));
        return res;
      });
      const off = () => ["Apply", "Dismiss"].map((name) => (panel.getByRole("button", { name: new RegExp(`^${name}`) }) as HTMLButtonElement).disabled);
      fireEvent.click(panel.getAllByRole("checkbox")[1]!);
      expect(off()).toEqual([true, true]);
      await waitFor(() => expect(held).toHaveLength(1));
      fireEvent.click(panel.getAllByRole("checkbox")[1]!);
      // The second tick asks for all of them again; the first answer, late, is dropped.
      await waitFor(() => expect(off()).toEqual([false, false]));
      await act(async () => held[0]!());
      expect(panel.getByRole("button", { name: "Apply 2 fixes" })).toBeTruthy();
      expect(panel.getByText("Agrees")).toBeTruthy();
    });

    it("asks again with a fix suggested between the two requests, so the numbers count what is ticked", async () => {
      const panel = await openFixes();
      const late = fix("f4", { kind: "cleared", reason: "The bank counts it", row: tx("d", "Gym", "GYM", -4500) });
      fixes = (ids) => (!ids ? outcome(ids) : { ...outcome(ids), fixes: [...all, late] });
      fireEvent.click(panel.getAllByRole("checkbox")[1]!);
      expect(await panel.findByRole("button", { name: "Apply 2 fixes" })).toBeTruthy();
      await waitFor(() => expect((panel.getByRole("button", { name: "Apply 2 fixes" }) as HTMLButtonElement).disabled).toBe(false));
      expect(asked.filter((a) => a.includes("fixes?ids=")).at(-1)).toBe("/api/accounts/chk/fixes?ids=f1,f3,f4");
    });

    it("dismisses the out-of-date ones when nothing else is left to tick", async () => {
      const stale = { fixes: [{ ...all[2]!, id: "f3" }], accounts: outcome(null).accounts };
      fixes = () => stale;
      state = { ...full, accounts: [account("chk", "Everyday Checking", { bank_balance: 612000, bank_check: off, fixes: 1 })] };
      reconcile = { balance: 612000, balanceDate: null, total: 612900, check: off, waiting: [], typed: [], days: [], lastAgreed: null, firstOff: null, causes: [] };
      await open();
      fireEvent.click(sidebar().getByText("Everyday Checking"));
      fireEvent.click(await screen.findByRole("button", { name: /^Reconcile/ }));
      const panel = within(await screen.findByRole("dialog", { name: "Reconcile Everyday Checking" }));
      expect((await panel.findByRole("button", { name: "Apply 0 fixes" })).hasAttribute("disabled")).toBe(true);
      fireEvent.click(panel.getByRole("button", { name: "Dismiss" }));
      await waitFor(() => expect(commands).toContainEqual({ type: "dismissProposals", ids: ["f3"] }));
    });

    it("keeps a duplicate's kept row in Waiting for the bank", async () => {
      const uncleared = (id: string) => ({ ...line(id, -6420, `Row ${id}`), cleared: "uncleared" });
      const panel = await openFixes({ waiting: [uncleared("a"), uncleared("b"), uncleared("c")], causes: [] });
      expect(panel.getByText(/Row b/)).toBeTruthy();
      expect(panel.queryByText(/Row a|Row c/)).toBeNull();
    });

    it("shows someone who can only view the fixes, with nothing to press", async () => {
      role = "view-only";
      fixes = outcome;
      state = { ...full, accounts: [account("chk", "Everyday Checking", { bank_balance: 612000, bank_check: { agrees: true, through: "2026-12-04", difference: 0 }, fixes: 3 })] };
      reconcile = { balance: 612000, balanceDate: null, total: 612000, check: { agrees: true, through: "2026-12-04", difference: 0 }, waiting: [], typed: [], days: [], lastAgreed: null, firstOff: null, causes: [] };
      await open();
      fireEvent.click(sidebar().getByText("Everyday Checking"));
      fireEvent.click(await screen.findByRole("button", { name: /^Reconcile/ }));
      const panel = within(await screen.findByRole("dialog", { name: "Reconcile Everyday Checking" }));
      expect(await panel.findByRole("heading", { name: /Glen suggests 3 fixes/ })).toBeTruthy();
      expect(panel.queryByRole("checkbox")).toBeNull();
      expect(panel.queryByRole("button", { name: /^(Apply|Dismiss|Reconcile)/ })).toBeNull();
      expect(screen.queryByRole("button", { name: "Account details" })).toBeNull();
    });

    it("shows the count on the account's link and on Today, also for an account that agrees", async () => {
      fixes = outcome;
      state = { ...full, accounts: [account("chk", "Everyday Checking", { bank_balance: 1, bank_check: { agrees: true, through: null, difference: 0 }, fixes: 3 })] };
      await open();
      expect(await screen.findByText("3 fixes")).toBeTruthy();
      expect(screen.getByText("agrees")).toBeTruthy();
      fireEvent.click(sidebar().getByText("Everyday Checking"));
      expect((await screen.findByRole("button", { name: /^Reconcile/ })).textContent).toBe("Reconcile✦3");
    });
  });

  const openStatement = async (type: string, answer: object, onBudget = 1) => {
    state = { ...full, accounts: [account("chk", "Everyday Checking", { type, on_budget: onBudget })] };
    statement = { accountId: "chk", date: "2026-11-30", balance: 0, total: 0, difference: 0, notCounted: [], counted: [], toLock: 0, canReconcile: false, adjustment: null, startsOn: "2026-01-01", ...answer };
    await open();
    // Tracking-only groups start closed.
    if (!onBudget) fireEvent.click(await sidebar().findByText("Other"));
    fireEvent.click(await sidebar().findByText("Everyday Checking"));
    fireEvent.click(await screen.findByRole("button", { name: "Reconcile" }));
    return within(await screen.findByRole("dialog", { name: "Reconcile Everyday Checking" }));
  };
  const fill = (panel: ReturnType<typeof within>, field: string, value: string) => fireEvent.change(panel.getByLabelText(field, { selector: "input" }), { target: { value } });

  it("checks a statement on an account with no bank balance, typing a card's debt without a minus", async () => {
    const panel = await openStatement("credit", { status: "off", total: -124100, difference: 900 });
    fill(panel, "Statement date", "11/30/2026");
    fill(panel, "Amount owed", "1250.00");
    fireEvent.click(panel.getByRole("button", { name: "Check" }));
    expect(await panel.findByText("Off by $9.00.")).toBeTruthy();
    expect(panel.getByText("gmoney adds up to $1,241.00.")).toBeTruthy();
    expect(asked).toContain("/api/accounts/chk/statement-check?date=2026-11-30&balance=-125000");
    expect(asked.some((a) => a.startsWith("/api/accounts/chk/reconcile"))).toBe(false);
    // An old answer never sits beside new numbers.
    fill(panel, "Amount owed", "1241.00");
    expect(panel.queryByText(/Off by/)).toBeNull();
    expect(commands).toEqual([]);
  });

  const uncleared = { ...line("h1", -450, "Kiosk"), cleared: "uncleared", version: 3 };
  const check = (panel: ReturnType<typeof within>, balance = "1.00") => {
    fill(panel, "Statement date", "11/30/2026");
    fill(panel, "Ending balance", balance);
    fireEvent.click(panel.getByRole("button", { name: "Check" }));
  };

  it("reconciles the ticked rows of an account with no bank balance, asking again when one is unticked", async () => {
    const panel = await openStatement("savings", { balance: 100, status: "adds_up", counted: [uncleared], toLock: 14, canReconcile: true });
    check(panel);
    const lock = await panel.findByRole("button", { name: "Reconcile 14 transactions" });
    await waitFor(() => expect((lock as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(lock);
    await waitFor(() => expect(commands).toContainEqual({ type: "reconcileStatement", accountId: "chk", date: "2026-11-30", balance: 100, counted: [{ id: "h1", version: 3 }] }));
    fireEvent.click(panel.getByRole("checkbox", { name: /On the statement: Kiosk/ }));
    await waitFor(() => expect(asked).toContain("/api/accounts/chk/statement-check?date=2026-11-30&balance=100&notCounted=h1"));
    expect(asked.some((a) => a.startsWith("/api/accounts/chk/reconcile"))).toBe(false);
  });

  it("shows an adjustment's date and amount before adding it", async () => {
    const panel = await openStatement("savings", { balance: 100, status: "off", difference: -900, total: -800, adjustment: { date: "2026-11-30", amount: 900 } });
    check(panel);
    const offer = await panel.findByRole("button", { name: "Add an adjustment" });
    await waitFor(() => expect((offer as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(offer);
    expect(panel.getByText("Balance adjustment")).toBeTruthy();
    expect(panel.getByText("$9.00")).toBeTruthy();
    expect(panel.getByRole("button", { name: "Category" })).toBeTruthy();
    expect(commands).toEqual([]);
    fireEvent.click(panel.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(commands).toContainEqual({ type: "adjustToStatement", accountId: "chk", date: "2026-11-30", balance: 100, amount: 900, counted: [], categoryId: null }));
  });

  const offBy = { balance: 100, status: "off", difference: -900, total: -800, adjustment: { date: "2026-11-30", amount: 900 } };

  it("asks for no category on a tracking account's adjustment", async () => {
    const panel = await openStatement("other", offBy, 0);
    check(panel);
    const offer = await panel.findByRole("button", { name: "Add an adjustment" });
    await waitFor(() => expect((offer as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(offer);
    expect(panel.getByRole("button", { name: "Add" })).toBeTruthy();
    expect(panel.queryByRole("button", { name: "Category" })).toBeNull();
    expect(panel.queryByText("0")).toBeNull();
  });

  it("keeps Reconcile off until the answer to a tick arrives", async () => {
    const panel = await openStatement("savings", { balance: 100, status: "adds_up", counted: [uncleared], toLock: 14, canReconcile: true });
    check(panel);
    const lock = (await panel.findByRole("button", { name: "Reconcile 14 transactions" })) as HTMLButtonElement;
    await waitFor(() => expect(lock.disabled).toBe(false));
    let arrive = () => {};
    const held = new Promise<void>((r) => (arrive = r));
    const plain = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("statement-check") && (await held), plain(url, init)));
    fireEvent.click(panel.getByRole("checkbox", { name: /On the statement: Kiosk/ }));
    await waitFor(() => expect(lock.disabled).toBe(true));
    arrive();
    await waitFor(() => expect(lock.disabled).toBe(false));
  });

  it("asks again and closes the adjustment when it is refused", async () => {
    const panel = await openStatement("savings", offBy);
    check(panel);
    const offer = await panel.findByRole("button", { name: "Add an adjustment" });
    await waitFor(() => expect((offer as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(offer);
    fireEvent.click(panel.getByRole("button", { name: "Category" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Category" }), { target: { value: "Bank fees" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Category" }), { key: "Enter" });
    // The picker asks where it goes, and Enter takes the top level.
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Under" }), { key: "Enter" });
    expect(panel.getByRole("button", { name: "Category" }).textContent).toContain("Bank fees");
    const plain = globalThis.fetch;
    // The category is made; only the adjustment after it is refused.
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
      String(init?.body).includes("adjustToStatement") ? new Response(JSON.stringify({ code: "changed", error: "The transactions changed since you looked." }), { status: 400 }) : plain(url, init),
    );
    const times = () => asked.filter((a) => a.includes("statement-check")).length;
    const before = times();
    fireEvent.click(panel.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(times()).toBeGreaterThan(before));
    expect(panel.queryByRole("button", { name: "Add" })).toBeNull();
    const again = panel.getByRole("button", { name: "Add an adjustment" });
    await waitFor(() => expect((again as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(again);
    expect(panel.getByRole("button", { name: "Category" }).textContent).toBe("Uncategorized");
  });

  it("locks a past statement inside the panel of an account with a bank balance", async () => {
    statement = { accountId: "chk", date: "2026-11-30", balance: 100, status: "adds_up", total: 100, difference: 0, notCounted: [], counted: [uncleared], toLock: 3, canReconcile: true, adjustment: null, startsOn: "2026-01-01" };
    const panel = await openReconcile({ agrees: true, through: "2026-12-04", difference: 0 }, {});
    fireEvent.click(await panel.findByRole("button", { name: "Check a statement" }));
    check(panel);
    expect(await panel.findByText("Adds up through 11/30/2026.")).toBeTruthy();
    // Leaving the date box rewrites it, which isn't an edit.
    fireEvent.blur(panel.getByLabelText("Statement date", { selector: "input" }));
    expect(panel.getByText("Adds up through 11/30/2026.")).toBeTruthy();
    expect(panel.getByRole("checkbox", { name: /On the statement: Kiosk/ })).toBeTruthy();
    const lock = panel.getByRole("button", { name: "Reconcile 3 transactions" });
    await waitFor(() => expect((lock as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(lock);
    await waitFor(() => expect(commands).toContainEqual({ type: "reconcileStatement", accountId: "chk", date: "2026-11-30", balance: 100, counted: [{ id: "h1", version: 3 }] }));
  });

  it("says why a statement that adds up can't be locked while that would leave the account off", async () => {
    statement = { accountId: "chk", date: "2026-11-30", balance: 100, status: "adds_up", total: 100, difference: 0, notCounted: [], counted: [], toLock: 3, canReconcile: false, adjustment: null, startsOn: "2026-01-01" };
    const panel = await openReconcile({ agrees: false, through: null, difference: 900 }, {});
    fireEvent.click(await panel.findByRole("button", { name: "Check a statement" }));
    check(panel);
    expect(await panel.findByText("Locking this would leave the account off from the bank.")).toBeTruthy();
    expect(panel.queryByRole("button", { name: /^Reconcile \d/ })).toBeNull();
  });

  it("says why there is no adjustment while the bank's balance agrees", async () => {
    statement = { accountId: "chk", date: "2026-11-30", balance: 100, status: "off", total: -800, difference: -900, notCounted: [], counted: [], toLock: 0, canReconcile: false, adjustment: null, startsOn: "2026-01-01" };
    const panel = await openReconcile({ agrees: true, through: "2026-12-04", difference: 0 }, {});
    fireEvent.click(await panel.findByRole("button", { name: "Check a statement" }));
    check(panel);
    expect(await panel.findByText("The bank's balance agrees now, so an adjustment would put it off.")).toBeTruthy();
    expect(panel.queryByRole("button", { name: "Add an adjustment" })).toBeNull();
  });

  it.each([
    ["an investment", "investment", "owner"],
    ["someone who can only view", "checking", "view-only"],
  ])("offers neither check for %s", async (_what, type, as) => {
    role = as as typeof role;
    state = { ...full, accounts: [account("chk", "Everyday Checking", { type })] };
    await open();
    fireEvent.click(sidebar().getByText("Everyday Checking"));
    expect(await screen.findByText("Corner Grocer")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check a statement" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reconcile" })).toBeNull();
  });

  it("marks cleared the rows the bank's total already holds, as one action", async () => {
    const waiting = [{ ...line("h1", -450, "Kiosk"), cleared: "uncleared" }, { ...line("h2", -300, "Stand"), version: 4, cleared: "uncleared" }];
    const panel = await openReconcile({ agrees: false, through: null, difference: 0 }, { waiting });
    expect(await panel.findByRole("heading", { name: "Not marked cleared" })).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Mark cleared" }));
    await waitFor(() => expect(commands).toEqual([
      { type: "setCleared", id: "h1", version: 1, cleared: "cleared" },
      { type: "setCleared", id: "h2", version: 4, cleared: "cleared" },
    ]));
    expect(new Set(actions).size).toBe(1);
  });

  it("collapses the sidebar to a rail that still navigates", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeTruthy();
    fireEvent.click(sidebar().getByRole("link", { name: "Settings" }));
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
  });

  it("goes back to Today", async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Settings" }));
    await screen.findByRole("heading", { name: "Settings" });
    fireEvent.click(sidebar().getByRole("link", { name: "Today" }));
    expect(await screen.findByText("2 transactions")).toBeTruthy();
  });

  it.each([
    ["Banks and files", "Bank connections"],
    ["Categories", "Categories"],
    ["AI", "Models"],
    ["Sign-in and tokens", "Passkeys"],
    ["Households", "Home"],
    ["Troubleshooting", "Debug bundle"],
  ])("opens Settings → %s", async (tab, heading) => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Settings" }));
    const settings = within(document.querySelector("main")!);
    fireEvent.click(await settings.findByRole("link", { name: tab }));
    expect((await settings.findAllByRole("heading", { name: new RegExp(heading) })).length).toBeGreaterThan(0);
  });

  // Chrome 150 and later return a Promise from scrollIntoView. An effect that hands it back to React crashes the
  // screen when the row goes away.
  it("closes the add row in a browser whose scrolling returns a promise", async () => {
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = (() => Promise.resolve()) as typeof before;
    try {
      await open();
      fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
      await screen.findByText("Corner Grocer");
      fireEvent.click(screen.getByRole("button", { name: /Add transaction/ }));
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.getByText("Corner Grocer")).toBeTruthy();
    } finally {
      Element.prototype.scrollIntoView = before;
    }
  });

  it("completes a category with Tab so a subcategory can be typed after it", async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
    fireEvent.click(screen.getByRole("button", { name: /Add transaction/ }));
    fireEvent.click(screen.getByRole("button", { name: "Category" }));
    const box = screen.getByRole("textbox", { name: "Category" }) as HTMLInputElement;
    fireEvent.change(box, { target: { value: "gro" } });
    fireEvent.keyDown(box, { key: "Tab" });
    expect(box.value).toBe("Groceries › ");
    fireEvent.change(box, { target: { value: `${box.value}Produce` } });
    expect(screen.getByRole("option", { name: "+ New category “Produce” under Groceries" })).toBeTruthy();
    // Back on the completed path, Tab again picks it.
    fireEvent.change(box, { target: { value: "Groceries › " } });
    fireEvent.keyDown(box, { key: "Tab" });
    expect(screen.queryByRole("textbox", { name: "Category" })).toBeNull();
    expect(screen.getByRole("button", { name: "Category" }).textContent).toBe("Groceries");
  });

  it("starts a subcategory by touch, from the button on a category that can hold one", async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
    fireEvent.click(screen.getByRole("button", { name: /Add transaction/ }));
    fireEvent.click(screen.getByRole("button", { name: "Category" }));
    const box = screen.getByRole("textbox", { name: "Category" }) as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "New category inside Groceries" }));
    expect(box.value).toBe("Groceries › ");
    fireEvent.change(box, { target: { value: `${box.value}Produce` } });
    expect(screen.getByRole("option", { name: "+ New category “Produce” under Groceries" })).toBeTruthy();
  });

  it("downloads a debug bundle as soon as it is made", async () => {
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("link", { name: "Troubleshooting" }));
    fireEvent.click(screen.getByRole("button", { name: "Make a debug bundle" }));
    expect(await screen.findByRole("link", { name: "Download again" })).toBeTruthy();
    expect(clicked).toEqual(["bundle.db.gz"]);
  });

  it("clears and unclears from the Bank mark, and gives pending and reconciled rows no button", async () => {
    rows[0] = { ...rows[0], cleared: "cleared" };
    const [plain, other] = [rows[0], rows[1]];
    rows.push({ ...tx("t3", "Night Market", -900), pending: true, cleared: "uncleared" }, { ...tx("t4", "Old Books", -1200), cleared: "reconciled" });
    try {
      await open();
      fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
      await screen.findByText("Corner Grocer");
      const row = (name: string) => within(screen.getByText(name).closest("tr")!);
      expect(row("Night Market").queryByRole("button", { name: /mark (un)?cleared/ })).toBeNull();
      expect(row("Night Market").getByRole("img", { name: "Pending at the bank" }).textContent).toBe("P");
      expect(row("Old Books").queryByRole("button", { name: /mark (un)?cleared/ })).toBeNull();
      expect(row("Old Books").getByRole("img", { name: "Reconciled" })).toBeTruthy();
      fireEvent.click(row("Corner Grocer").getByRole("button", { name: "Cleared: click to mark uncleared" }));
      await vi.waitFor(() => expect(commands).toContainEqual({ type: "setCleared", id: "t1", version: 1, cleared: "uncleared" }));
    } finally {
      rows.splice(0, rows.length, plain, other);
    }
  });

  it("puts the completed category first, so the second Tab can't pick another with the same words", async () => {
    // "Groceries" contains every word of "Food" and comes first in the list.
    const groceries = { ...category("g", "Food groceries"), path: ["Food groceries"] };
    state = { ...full, categories: [groceries, category("f", "Food")] };
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
    fireEvent.click(screen.getByRole("button", { name: /Add transaction/ }));
    fireEvent.click(screen.getByRole("button", { name: "Category" }));
    const box = screen.getByRole("textbox", { name: "Category" }) as HTMLInputElement;
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Tab" });
    expect(box.value).toBe("Food › ");
    fireEvent.keyDown(box, { key: "Tab" });
    expect(screen.getByRole("button", { name: "Category" }).textContent).toBe("Food");
  });

  const docked = () => document.querySelector(".tx-body")!.classList.contains("with-panel");
  const details = () => screen.getAllByRole("button", { name: "Details" })[0]!;
  /** Docked, the table has no Details button to ask, so the panel itself says. */
  const detailsOpen = () => screen.queryByRole("complementary", { name: "Transaction details" }) !== null;
  const accountColumn = () => document.querySelector("th.acct-h") !== null;

  it("docks details beside the table, except while adding, when they float over a table that keeps its width", async () => {
    windowWidth(1440);
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
    expect(accountColumn()).toBe(true);
    fireEvent.click(details());
    expect([docked(), accountColumn()]).toEqual([true, false]);
    fireEvent.click(screen.getByRole("button", { name: /Add transaction/ }));
    expect([detailsOpen(), docked(), accountColumn()]).toEqual([false, false, true]);
    fireEvent.click(details());
    expect([detailsOpen(), docked(), accountColumn()]).toEqual([true, false, true]);
    // Back to adding: the panel gets out of the row's way.
    fireEvent.click(screen.getByRole("button", { name: /Add transaction/ }));
    expect(detailsOpen()).toBe(false);
    // Once the add row closes, details sit beside the table again.
    fireEvent.click(details());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect([detailsOpen(), docked()]).toEqual([true, true]);
  });

  it("floats details over the table where the window is too narrow to dock them", async () => {
    windowWidth(1300);
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
    fireEvent.click(details());
    expect([detailsOpen(), docked(), accountColumn()]).toEqual([true, false, true]);
  });

  it("adds in a form where the row has no room", async () => {
    windowWidth(1100);
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
    fireEvent.click(screen.getByRole("button", { name: /Add transaction/ }));
    expect(screen.getByRole("dialog", { name: "Add transaction" })).toBeTruthy();
    expect(document.querySelector("tr.add-row")).toBeNull();
  });
});

describe("on a phone", () => {
  const menu = () => within(screen.getByRole("dialog", { name: "Menu" }));
  const bar = () => within(document.querySelector<HTMLElement>(".phone-bar")!);
  const toTransactions = async () => {
    windowWidth(390);
    await open();
    fireEvent.click(bar().getByRole("button", { name: "Menu" }));
    fireEvent.click(menu().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
  };

  it("puts a file account's name over how far its files go, on Today", async () => {
    const files = [{ account_id: "a9", account_name: "Old Savings", synced: 0, last_import_at: "2026-03-01T00:00:00Z", last_through: "2026-02-27", download_url: null }];
    state = { ...full, fileAccounts: files as unknown as State["fileAccounts"] };
    windowWidth(390);
    await open();
    expect((await screen.findByText("File · through 02/27/2026")).parentElement!.firstChild!.textContent).toBe("Old Savings");
  });

  it("says tap, not keystroke, on Today", async () => {
    windowWidth(390);
    await open();
    expect(await screen.findByText(/most need one tap/)).toBeTruthy();
  });

  it("offers neither Undo nor Redo in the menu to someone who can only view", async () => {
    role = "view-only";
    windowWidth(390);
    await open();
    await screen.findByText("View only");
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    expect(menu().getByRole("button", { name: /Ask Glen/ })).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: /to (un|re)do|^(Undo|Redo)/ })).toEqual([]);
  });

  it("has a bar and a menu for the sidebar, which choosing a place closes", async () => {
    windowWidth(390);
    await open();
    expect(document.querySelector("aside.sidebar")).toBeNull();
    fireEvent.click(bar().getByRole("button", { name: "Menu" }));
    expect(menu().getByRole("button", { name: /Ask Glen/ })).toBeTruthy();
    // Undo is in the bar too, but Redo alone in the menu would read as a mistake.
    expect(menu().getByRole("button", { name: "Nothing to undo" })).toBeTruthy();
    expect(menu().getByRole("button", { name: "Nothing to redo" })).toBeTruthy();
    fireEvent.click(menu().getByRole("link", { name: "Settings" }));
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
    expect(bar().getByRole("heading", { name: "Settings" })).toBeTruthy();
  });

  it("doesn't bring the menu back after the window has been wider", async () => {
    const resize = windowWidth(390);
    await open();
    fireEvent.click(bar().getByRole("button", { name: "Menu" }));
    await resize(1200);
    await resize(800);
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
  });

  it("keeps the details open when Escape leaves a field in them", async () => {
    await toTransactions();
    fireEvent.click(screen.getByRole("button", { name: "Corner Grocer" }));
    const memo = within(screen.getByRole("dialog", { name: "Transaction details" })).getByRole("textbox", { name: "Memo" });
    // False when the key was used up, so the browser doesn't go on to close the dialog.
    expect(fireEvent.keyDown(memo, { key: "Escape" })).toBe(false);
  });

  it("uses Escape up in the payee box, the user menu and an account's name, so nothing closes behind them", async () => {
    windowWidth(390);
    render(
      <UserContext.Provider value={{ id: "u1", name: "Alex", serverOwner: true }}>
        <App />
      </UserContext.Provider>,
    );
    await screen.findByRole("heading", { name: "Keeping an eye on your money" });
    fireEvent.click(bar().getByRole("button", { name: "Menu" }));
    fireEvent.click(menu().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
    fireEvent.click(screen.getByRole("button", { name: "Corner Grocer" }));
    const details = within(screen.getByRole("dialog", { name: "Transaction details" }));
    fireEvent.click(details.getByRole("button", { name: "Corner Grocer" }));
    expect(fireEvent.keyDown(details.getByRole("combobox", { name: "Payee" }), { key: "Escape" })).toBe(false);
    fireEvent.click(details.getByRole("button", { name: "Back" }));

    fireEvent.click(bar().getByRole("button", { name: "Menu" }));
    fireEvent.click(menu().getByRole("button", { name: "Edit" }));
    expect(fireEvent.keyDown(menu().getAllByRole("textbox")[0], { key: "Escape" })).toBe(false);
    fireEvent.click(menu().getByRole("button", { name: /Alex/ }));
    expect(fireEvent.keyDown(menu().getByRole("menu"), { key: "Escape" })).toBe(false);
    expect(menu().queryByRole("menu")).toBeNull();
  });

  it("puts the toast inside the dialog that's open, where its button can be tapped", async () => {
    await toTransactions();
    fireEvent.click(screen.getByRole("button", { name: "Corner Grocer" }));
    const dialog = screen.getByRole("dialog", { name: "Transaction details" });
    await act(async () => void fireEvent.click(within(dialog).getByRole("button", { name: "Use the bank's description as payee" })));
    expect(document.querySelector(".toast")?.closest("dialog")).toBe(dialog);
  });

  it("lists the rows without a table or checkboxes, and approves all from a line of its own", async () => {
    await toTransactions();
    expect(document.querySelector("table")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Approve all 2" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve Corner Grocer" }));
    expect(commands).toEqual([{ type: "approve", id: "t1", version: 1 }]);
    expect(screen.queryByRole("dialog", { name: "Transaction details" })).toBeNull();
  });

  it("opens a row's details over the whole screen, and goes back", async () => {
    await toTransactions();
    fireEvent.click(screen.getByRole("button", { name: "Corner Grocer" }));
    const details = within(screen.getByRole("dialog", { name: "Transaction details" }));
    fireEvent.click(details.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("dialog", { name: "Transaction details" })).toBeNull();
  });

  it("has search, filter and Add in the bar", async () => {
    await toTransactions();
    fireEvent.click(bar().getByRole("button", { name: "Search" }));
    expect(document.activeElement).toBe(bar().getByRole("textbox", { name: "Search transactions" }));
    fireEvent.click(bar().getByRole("button", { name: "Close search" }));
    expect(bar().queryByRole("textbox")).toBeNull();
    fireEvent.click(bar().getByRole("button", { name: "Filter" }));
    const filters = within(screen.getByRole("dialog", { name: "Filter" }));
    fireEvent.click(filters.getByRole("button", { name: "Filter by amount" }));
    expect(filters.getByRole("dialog", { name: "Filter by amount" })).toBeTruthy();
    fireEvent.click(filters.getByRole("button", { name: "Close" }));
    fireEvent.click(bar().getByRole("button", { name: "Add transaction" }));
    expect(screen.getByRole("dialog", { name: "Add transaction" })).toBeTruthy();
  });

});


/** Back or Forward: the browser changes the address, then says so. */
const browserGoes = async (move: () => void) => {
  const before = location.pathname;
  await act(async () => {
    move();
    await vi.waitFor(() => expect(location.pathname).not.toBe(before));
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
};

describe("addresses", () => {
  const visit = (path: string) => {
    history.replaceState(null, "", path);
    return render(<App />);
  };
  const current = () => [...document.querySelectorAll('aside.sidebar [aria-current="page"]')].map((e) => e.textContent);

  it("gives each place an address and a title, and draws the sidebar's places as links", async () => {
    await open();
    expect(document.title).toBe("Today · gmoney");
    expect(sidebar().getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/settings");
    expect(sidebar().getByRole("link", { name: /Everyday Checking/ }).getAttribute("href")).toBe("/accounts/chk");
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    expect(location.pathname).toBe("/transactions");
    fireEvent.click(await screen.findByRole("tab", { name: /^All/ }));
    expect(location.pathname).toBe("/transactions/all");
    fireEvent.click(sidebar().getByRole("link", { name: /Everyday Checking/ }));
    expect(location.pathname).toBe("/accounts/chk");
    await vi.waitFor(() => expect(document.title).toBe("Everyday Checking · gmoney"));
  });

  it("opens the page a direct visit or a reload names", async () => {
    const first = visit("/accounts/chk/review");
    expect(await screen.findByRole("heading", { name: "Everyday Checking" })).toBeTruthy();
    expect(await screen.findByText("Corner Grocer")).toBeTruthy();
    expect(asked).toContainEqual(expect.stringMatching(/^\/api\/transactions\?(?=.*accountId=chk)(?=.*show=review)/));
    first.unmount();
    render(<App />); // the address is as the reload found it
    expect(await screen.findByRole("heading", { name: "Everyday Checking" })).toBeTruthy();
    expect(location.pathname).toBe("/accounts/chk/review");
  });

  it("describes an order import among the recent imports", async () => {
    batches = [{ id: "b1", source: "retail:amazon", started_at: "2026-03-02T10:00:00Z", undone: 0, summary: { orders: { added: 3, updated: 1, unchanged: 0, cancelled: 0 } } }];
    visit("/settings/banks");
    expect(await screen.findByText(/^Amazon orders · 4 orders/)).toBeTruthy();
  });

  it("opens a settings section by its address", async () => {
    visit("/settings/ai");
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "AI" }).getAttribute("aria-current")).toBe("page");
  });

  it("shows People to whoever runs the server, and sends anyone else to Settings", async () => {
    history.replaceState(null, "", "/settings/people");
    const as = (serverOwner: boolean) =>
      render(
        <UserContext.Provider value={{ id: "u1", name: "Sam", serverOwner }}>
          <App />
        </UserContext.Provider>,
      );
    const theirs = as(false);
    await screen.findByRole("heading", { name: "Settings" });
    await vi.waitFor(() => expect(location.pathname).toBe("/settings"));
    expect(screen.queryByRole("link", { name: "People" })).toBeNull();
    expect(asked).not.toContain("/api/auth/people");
    theirs.unmount();

    history.replaceState(null, "", "/settings/people");
    as(true);
    expect((await screen.findByRole("link", { name: "People" })).getAttribute("aria-current")).toBe("page");
    await vi.waitFor(() => expect(asked).toContain("/api/auth/people"));
    expect(location.pathname).toBe("/settings/people");
  });

  it("follows Back and Forward", async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("link", { name: "Categories" }));
    await browserGoes(() => history.back());
    expect(location.pathname).toBe("/settings");
    expect(screen.getByRole("heading", { name: "Bank connections" })).toBeTruthy();
    await browserGoes(() => history.back());
    expect(location.pathname).toBe("/");
    expect(screen.getByRole("heading", { name: "Keeping an eye on your money" })).toBeTruthy();
    await browserGoes(() => history.forward());
    expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
  });

  it.each([
    ["/nowhere", "/"],
    ["/settings/nothing", "/settings"],
    ["/transactions/nothing", "/transactions"],
    ["/accounts/gone", "/transactions/all"],
    ["/accounts/%E0%A4%A", "/"],
    ["/settings/ai/", "/settings/ai"],
  ])("corrects %s without adding a history entry", async (from, to) => {
    const push = vi.spyOn(history, "pushState");
    visit(from);
    await vi.waitFor(() => expect(location.pathname).toBe(to));
    await screen.findByRole("navigation", { name: "Main" });
    expect(push).not.toHaveBeenCalled();
  });

  it("keeps an invite code in the address when it corrects one, and out of the title", async () => {
    visit("/nowhere#join=AAAA-BBBB-CCCC-DDDD");
    await screen.findByRole("heading", { name: "Keeping an eye on your money" });
    expect(location.hash).toBe("#join=AAAA-BBBB-CCCC-DDDD");
    expect(document.title).toBe("Today · gmoney");
  });

  it("leaves a modified click to the browser", async () => {
    await open();
    const taken: boolean[] = [];
    // Runs after the app's handler: note whether it took the click, then stop the test's browser from following it.
    const browser = (e: Event) => (taken.push(e.defaultPrevented), e.preventDefault());
    document.addEventListener("click", browser);
    for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey"]) fireEvent.click(sidebar().getByRole("link", { name: "Settings" }), { [key]: true });
    document.removeEventListener("click", browser);
    expect(taken).toEqual([false, false, false, false]);
    expect(location.pathname).toBe("/");
    expect(current()).toEqual(["Today"]);
  });

  it("shows the asked-for page after signing in on it", async () => {
    let signedIn = false;
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const json = (body: unknown) => new Response(JSON.stringify(body));
      if (url === "/api/auth/status") return json({ claimed: true, httpAllowed: true, passkeysUsable: false, user: signedIn ? { id: "u1", name: "Sam" } : null });
      if (url === "/api/auth/password") return (signedIn = true), json({ ok: true });
      return real(url, init);
    });
    history.replaceState(null, "", "/settings/households");
    render(<Gate>{() => <App />}</Gate>);
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Sam" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct horse battery" } });
    expect(location.pathname).toBe("/settings/households");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Households" }).getAttribute("aria-current")).toBe("page");
  });

  it.each([
    ["the household picker", async () => fireEvent.change(await screen.findByRole("combobox", { name: "Household" }), { target: { value: "cabin" } })],
    ["Open in Settings", async () => fireEvent.click(await screen.findByRole("button", { name: "Open" }))],
    ["Sign out", async () => {
      fireEvent.click(document.querySelector<HTMLElement>(".user-menu button")!);
      fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    }],
  ])("starts over at Today after %s, keeping an invite code", async (_name, act_) => {
    const real = fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const household = (id: string, name: string) => ({ id, name, autoSync: true, createdAt: "2026-01-01T00:00:00Z" });
      if (url === "/api/households") return new Response(JSON.stringify({ current: "home", households: [household("home", "Home"), household("cabin", "Cabin")] }));
      if (url === "/api/households/switch" || url === "/api/auth/signout") return new Response("{}");
      return real(url, init);
    });
    const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
    history.replaceState(null, "", "/settings/households#join=AAAA");
    render(
      <UserContext.Provider value={{ id: "u1", name: "Sam" }}>
        <App />
      </UserContext.Provider>,
    );
    await screen.findByRole("heading", { name: "Settings" });
    await act_();
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    expect(location.pathname + location.hash).toBe("/#join=AAAA");
  });

  it("starts over on coming back to a window whose household another tab switched", async () => {
    let current = "home";
    const real = fetch;
    let read = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url !== "/api/households") return real(url, init);
      read++;
      return new Response(JSON.stringify({ current, households: [{ id: current, name: "Home", autoSync: true, createdAt: "2026-01-01T00:00:00Z" }] }));
    });
    const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
    await open();
    const comeBack = async () => {
      const before = read;
      await act(async () => void window.dispatchEvent(new Event("focus")));
      await vi.waitFor(() => expect(read).toBeGreaterThan(before));
    };
    await comeBack();
    expect(reload).not.toHaveBeenCalled();
    current = "cabin";
    await comeBack();
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it("drops the account filter on an account's page reached by Back", async () => {
    windowWidth(1440);
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: /Everyday Checking/ }));
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
    fireEvent.click(screen.getByRole("button", { name: "Filter by account" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Everyday Checking/ }));
    fireEvent.click(screen.getByRole("button", { name: /Apply/ }));
    const chips = () => screen.queryByRole("group", { name: "Filters in use" });
    await vi.waitFor(() => expect(chips()).toBeTruthy());
    await browserGoes(() => history.back());
    expect(location.pathname).toBe("/accounts/chk");
    await screen.findByRole("heading", { name: "Everyday Checking" });
    // An account's page never draws that chip, so look at the list that has the column.
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByRole("button", { name: "Filter by account" });
    expect(chips()).toBeNull();
  });

  it("reloads at Today after a crash, not on the page that crashed", () => {
    const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
    history.replaceState(null, "", "/settings/ai");
    const Boom = (): never => {
      throw new Error("boom");
    };
    render(
      <Crashed>
        <Boom />
      </Crashed>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalled();
    expect(location.pathname).toBe("/");
    complaints.length = 0; // React reports the crash this test caused
  });
});

describe("downloading a list", () => {
  it("asks for the CSV of the query the list shows", async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: /^Transactions/ }));
    await screen.findByText("Corner Grocer");
    const plain = globalThis.fetch;
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.startsWith("/api/export/") ? (asked.push(url), new Response("csv")) : plain(url, init)));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: "Download these transactions (CSV)" }));
    expect(asked).toEqual(["/api/export/csv?show=review"]);
  });

  it("has no download button on a phone", async () => {
    windowWidth(390);
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    fireEvent.click(sidebar().getByRole("link", { name: /^Transactions/ }));
    await screen.findByText("Corner Grocer");
    expect(screen.queryByRole("button", { name: "Download these transactions (CSV)" })).toBeNull();
  });
});

describe("store orders", () => {
  const part = (categoryId: string | null, categoryPath: string | null, amount: number, memo: string) => ({ categoryId, categoryPath, amount, memo });
  const suggested = () => {
    orderHistory = [];
    rows = [{ ...BANK_ROWS[0], category_id: null, category: null, category_source: null, store_order: { suggested: true, items: ["Dish soap", "Lamp"] } }, BANK_ROWS[1]];
    proposals = [{ id: "p1", version: 1, kind: "split", transactionId: "t1", categoryPath: null, parts: [part("food", "Groceries", -1000, "Dish soap"), part(null, null, -3512, "Lamp")], reason: null, payee: null, otherPayee: null, origin: { kind: "order", name: "Amazon", model: null }, stale: null }];
    order = { chargeId: "c1", version: 2, state: "suggested", orders: [{ id: "o1", orderRef: "112-1", url: "https://example.test/112-1", date: "2026-03-07", items: [{ name: "Dish soap", quantity: 1, amount: 900 }], otherCharges: [{ transactionId: "t9", date: "2026-03-10", amount: -1176, items: [{ name: "Phone stand", quantity: 2, amount: 1099 }] }] }] };
  };
  const list = async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
  };

  it("names the items on the row, puts the unfilled part first, and fills the split in before approving", async () => {
    suggested();
    await list();
    expect(await screen.findByText("Dish soap · Lamp")).toBeTruthy();
    expect(screen.getByText("Uncategorized · Groceries")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve Corner Grocer" }));
    expect(commands).toEqual([]);
    expect(await screen.findByRole("button", { name: "+ Add" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save split" }));
    await vi.waitFor(() => expect(commands).toHaveLength(1));
    expect(commands[0]).toMatchObject({ type: "split", id: "t1", splits: [{ categoryId: "food", amount: -1000, memo: "Dish soap" }, { categoryId: null, amount: -3512, memo: "Lamp" }] });
  });

  const item = (itemId: string, name: string, amount: number, categoryId: string | null) => ({ itemId, name, quantity: 1, amount, categoryId });
  const byItem = () => {
    suggested();
    order = { ...(order as object), byItem: [item("i1", "Dish soap", -3000, "food"), item("i2", "Lamp", -1012, null), item("i3", "Sponges", -500, "food")] };
  };

  it("files a suggested order item by item, with what has no category first", async () => {
    byItem();
    await list();
    fireEvent.click(await screen.findByRole("button", { name: "Approve Corner Grocer" }));
    const save = await screen.findByRole("button", { name: "Save split" });
    expect(screen.getAllByRole("button", { name: /^Category of/ }).map((b) => b.getAttribute("aria-label")!.split(":")[0])).toEqual(["Category of Lamp", "Category of Dish soap", "Category of Sponges"]);
    const totals = () => screen.getByRole("group", { name: "Totals" }).textContent;
    expect(totals()).toBe("Groceries $35.00Uncategorized $10.12");
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Category of Lamp: Uncategorized" }));
    // Following it would drop the unsaved split.
    expect(screen.queryByRole("button", { name: "Manage categories" })).toBeNull();
    fireEvent.mouseDown(await screen.findByRole("option", { name: "Groceries" }));
    expect(totals()).toBe("Groceries $45.12");
    fireEvent.click(save);
    await vi.waitFor(() => expect(commands).toHaveLength(1));
    expect(commands[0]).toMatchObject({ type: "splitByItem", id: "t1", chargeId: "c1", chargeVersion: 2, items: [{ itemId: "i2", categoryId: "food" }, { itemId: "i1", categoryId: "food" }, { itemId: "i3", categoryId: "food" }] });
  });

  it("can be split by amount instead", async () => {
    byItem();
    await list();
    fireEvent.click(await screen.findByRole("button", { name: "Approve Corner Grocer" }));
    fireEvent.click(await screen.findByRole("button", { name: "Split by amount" }));
    expect(screen.getByRole("button", { name: "+ Add" })).toBeTruthy();
  });

  it("heads a receipt by its date, with the first items and its tax", async () => {
    suggested();
    const items = ["Apples", "Bread", "Cheese", "Dates", "Eggs", "Flour", "Grapes"].map((name) => ({ name, quantity: 1, amount: 100 }));
    order = { chargeId: "c1", version: 1, state: "suggested", orders: [{ id: "o1", retailer: "costco", orderRef: "W0000", url: null, receipt: true, date: "2026-03-07", tax: 56, items, partial: false, otherCharges: [] }] };
    await list();
    fireEvent.click(screen.getAllByRole("button", { name: "Details" })[0]);
    const section = within(await screen.findByRole("region", { name: "Order" }));
    expect(section.getByRole("heading", { name: "Receipt 03/07/2026" })).toBeTruthy();
    expect(section.queryByText("W0000")).toBeNull();
    expect(section.getByText("$0.56")).toBeTruthy();
    expect(section.queryByText("Grapes")).toBeNull();
    fireEvent.click(section.getByRole("button", { name: "Show all 7" }));
    expect(section.getByText("Grapes")).toBeTruthy();
  });

  it("shows the order in the details, and takes it off", async () => {
    suggested();
    await list();
    fireEvent.click(screen.getAllByRole("button", { name: "Details" })[0]);
    const section = within(await screen.findByRole("region", { name: "Order" }));
    expect(section.getByRole("link", { name: "112-1" }).getAttribute("href")).toBe("https://example.test/112-1");
    expect(section.getByText("2 × Phone stand")).toBeTruthy();
    fireEvent.click(section.getByRole("button", { name: "Not this order" }));
    await vi.waitFor(() => expect(commands).toEqual([{ type: "dismissOrderMatch", chargeId: "c1", version: 2 }]));
  });

  it("offers no way to take an order off to someone who can only look", async () => {
    suggested();
    role = "view-only";
    await list();
    fireEvent.click(screen.getAllByRole("button", { name: "Details" })[0]);
    expect(await screen.findByRole("region", { name: "Order" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Not this order" })).toBeNull();
  });

  it("marks an order's single category with the box, and tells its history as the order's", async () => {
    suggested();
    rows = [{ ...rows[0], category_id: "food", category: "Groceries", category_source: "model" }, BANK_ROWS[1]];
    proposals = [{ ...(proposals[0] as object), kind: "category", parts: null, categoryPath: "Groceries" }];
    await list();
    expect(await screen.findByRole("img", { name: /From your order/ })).toBeTruthy();
    const origin = { name: "Amazon order" };
    orderHistory = [
      { seq: 1, by: "gmoney", via: null, at: "2026-03-09T12:00:00Z", who: null, kind: "order_matched", retailer: "amazon", orders: ["112-1"], receipts: [] },
      { seq: 2, by: "gmoney", via: null, at: "2026-03-09T12:00:01Z", who: null, kind: "proposed", proposal: "category", origin },
    ];
    fireEvent.click(screen.getAllByRole("button", { name: "Details" })[0]);
    expect(await screen.findByText("Matched to Amazon order 112-1")).toBeTruthy();
    expect(screen.getByText("Category from your Amazon order")).toBeTruthy();
  });

  it("lists a whole order once when which part paid for what isn't known", async () => {
    const items = [{ name: "Lamp", quantity: 1, amount: null }];
    order = { chargeId: "c1", version: 1, state: "suggested", orders: [{ id: "o1", orderRef: "112-1", url: "https://example.test/112-1", date: "2026-03-07", items, partial: true, otherCharges: [{ transactionId: "t9", date: "2026-03-10", amount: -1176, items }] }] };
    orderHistory = [];
    await list();
    fireEvent.click(screen.getAllByRole("button", { name: "Details" })[0]);
    const section = within(await screen.findByRole("region", { name: "Order" }));
    expect(section.getByText("Paid for some of these")).toBeTruthy();
    expect(section.getByText("−$11.76")).toBeTruthy();
    expect(section.getAllByText("Lamp")).toHaveLength(1);
  });

  it("leaves Glen's mark on Glen's guess when the order has no category to offer", async () => {
    suggested();
    rows = [{ ...rows[0], category_id: "food", category: "Groceries", category_source: "model" }, BANK_ROWS[1]];
    proposals = [];
    await list();
    expect(await screen.findByRole("img", { name: /Guessed by Glen/ })).toBeTruthy();
    expect(screen.queryByRole("img", { name: /From your order/ })).toBeNull();
  });

  const offered = () => {
    orderHistory = [];
    rows = [{ ...BANK_ROWS[0], approved: true, possible_order: true }, BANK_ROWS[1]];
    possibleOrder = { chargeId: "c7", version: 3, state: "candidate", orders: [{ id: "o1", orderRef: "112-1", url: "https://example.test/112-1", date: "2026-03-07", items: [{ name: "Dish soap", quantity: 1, amount: 900 }], partial: true, otherCharges: [] }] };
  };

  for (const width of [390, 1440]) {
    it(`marks a row an order may belong to at ${width}px, and attaches it from the details`, async () => {
      windowWidth(width);
      offered();
      await open();
      if (width === 390) fireEvent.click(screen.getByRole("button", { name: "Menu" }));
      fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
      fireEvent.click(await screen.findByRole("button", { name: "Order?" }));
      const box = within(await screen.findByRole("region", { name: "Possible order" }));
      expect(box.getByRole("heading", { name: "Possible order · 03/07/2026" })).toBeTruthy();
      expect(box.getByText("Paid for some of these")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Order" })).toBeNull();
      onCommand = () => {
        rows = [{ ...rows[0], possible_order: false, store_order: { suggested: false, items: ["Dish soap"] } }, BANK_ROWS[1]];
        order = { ...(possibleOrder as object), state: "accepted" };
        possibleOrder = null;
      };
      fireEvent.click(box.getByRole("button", { name: "Attach" }));
      expect(await screen.findByRole("region", { name: "Order" })).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Possible order" })).toBeNull();
      expect(commands).toEqual([{ type: "attachOrder", chargeId: "c7", version: 3 }]);
    });
  }

  it("tells an attached order in the history, and offers no answer to someone who can only look", async () => {
    offered();
    role = "view-only";
    orderHistory = [{ seq: 1, by: "you", via: null, at: "2026-03-09T12:00:00Z", who: null, kind: "order_accepted", retailer: "amazon", orders: ["112-9"], receipts: [], attached: true }];
    await list();
    fireEvent.click(await screen.findByRole("button", { name: "Order?" }));
    expect(await screen.findByRole("region", { name: "Possible order" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Attach" })).toBeNull();
    expect(screen.getByText("You attached order 112-9")).toBeTruthy();
  });

  it("previews order files, then imports them with a way back", async () => {
    await open();
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(picker, { target: { files: [new File(["x"], "orders.csv"), new File(["y"], "items.csv")] } });
    const dialog = within(await screen.findByRole("dialog", { name: "Import Amazon orders" }));
    expect(dialog.getByRole("button", { name: "Imported orders" })).toBeTruthy();
    expect(dialog.getByText("Lamp, Ruler and 1 more")).toBeTruthy();
    expect(asked.filter((u) => u.startsWith("/api/retail/import?")).map((u) => u.includes("add=up"))).toEqual([false, true]);
    fireEvent.click(dialog.getByRole("button", { name: "Import 3 orders" }));
    expect(await screen.findByText("Imported 3 orders · 1 charge to review")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await vi.waitFor(() => expect(asked).toContain("/api/batches/b9/undo"));
  });
});

describe("the list of imported orders", () => {
  const charge = (transactionId: string, date: string, amount: number) => ({ transactionId, date, amount, account: "Everyday Checking", accountLast4: null as string | null });
  const listing = (id: string, orderRef: string, name: string, total: number, charges: unknown[], status = charges.length ? "matched" : "open") => ({
    id, orderRef, url: `https://example.test/${orderRef}`, date: "2026-03-07", total, status, items: [{ name, quantity: 1, amount: total }], charges, closest: [] as unknown[],
  });
  const openOrders = async () => {
    listed = [
      listing("o1", "112-1", "Dish soap", 4512, [charge("t1", "2026-03-08", -3336), charge("t9", "2026-03-10", -1176)]),
      listing("o2", "112-2", "Board game", 3851, []),
      listing("o3", "112-3", "Night light", 1069, [], "cancelled"),
    ];
    history.replaceState(null, "", "/orders");
    render(<App />);
    await screen.findByText("Board game");
  };

  const closest = { chargeId: "c7", version: 3, transactionId: "t1", date: "2026-03-09", amount: -3851, approved: true, account: "Rewards Card", accountLast4: "1234" };
  const openClosest = async (extra: object = {}) => {
    listed = [{ ...listing("o2", "112-2", "Board game", 3851, []), closest: [closest], ...extra }];
    history.replaceState(null, "", "/orders");
    render(<App />);
    return within(await screen.findByRole("group", { name: "Closest match" }));
  };

  it("says which account paid, with its digits unless the name ends with them", async () => {
    windowWidth(1440);
    listed = [
      listing("o1", "112-1", "Dish soap", 4512, [
        { ...charge("t1", "2026-03-08", -3336), account: "Rewards Card", accountLast4: "1234" },
        { ...charge("t9", "2026-03-10", -1176), account: "Joint Checking ...5678", accountLast4: "5678" },
      ]),
    ];
    history.replaceState(null, "", "/orders");
    render(<App />);
    expect((await screen.findByTitle("Rewards Card")).textContent).toBe("Rewards Card••1234");
    expect(screen.getByTitle("Joint Checking ...5678").textContent).toBe("Joint Checking ...5678");
  });

  it("gives up the order number column before the items in a narrow compact list, keeping the link", async () => {
    const resize = windowWidth(1440);
    localStorage.setItem("gmoney.transactions.density", "compact");
    await openOrders();
    expect(screen.getByRole("button", { name: "Filter by order" })).toBeTruthy();
    await resize(1100);
    expect(screen.queryByRole("button", { name: "Filter by order" })).toBeNull();
    expect(screen.getByRole("link", { name: "Order 112-2" }).getAttribute("href")).toBe("https://example.test/112-2");
  });

  it("still says the number of an order with no page to link to in a narrow compact list", async () => {
    windowWidth(1100);
    localStorage.setItem("gmoney.transactions.density", "compact");
    listed = [{ ...listing("o2", "112-2", "Board game", 3851, []), url: null }];
    history.replaceState(null, "", "/orders");
    render(<App />);
    expect((await screen.findByText("Board game")).parentElement!.title).toBe("Order 112-2\nBoard game");
  });

  for (const width of [390, 1440]) {
    it(`offers the closest match at ${width}px, and attaches it or turns it down`, async () => {
      windowWidth(width);
      const box = await openClosest();
      expect(box.getByText("Closest match · already approved")).toBeTruthy();
      expect(box.getByText("••1234")).toBeTruthy();
      expect(screen.queryByText("No match", { selector: "span" })).toBeNull();
      // Still no match until it's attached.
      expect(width === 390 || screen.getByRole("tab", { name: "No match 1" })).toBeTruthy();
      const attach = box.getByRole("button", { name: "Attach" });
      fireEvent.click(attach);
      fireEvent.click(attach);
      await vi.waitFor(() => expect(commands).toEqual([{ type: "attachOrder", chargeId: "c7", version: 3 }]));
      expect(await screen.findByText("Order attached")).toBeTruthy();
      expect((box.getByRole("button", { name: "Not this one" }) as HTMLButtonElement).disabled).toBe(true);
    });
  }

  for (const width of [390, 1440]) {
    it(`opens an order at ${width}px, finds a transaction and attaches it`, async () => {
      windowWidth(width);
      listed = [listing("o2", "112-2", "Board game", 3851, [])];
      history.replaceState(null, "", "/orders");
      render(<App />);
      const plain = globalThis.fetch;
      const rows = [{ transactionId: "t5", version: 4, date: "2026-03-09", amount: -4000, payee: "Corner Shop", account: "Rewards Card", accountLast4: "1234" }];
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.startsWith("/api/retail/orders/o2/transactions") ? new Response(JSON.stringify(rows)) : plain(url, init)));
      fireEvent.click(await screen.findByRole("button", { name: "Board game" }));
      const panel = within(screen.getByRole(width === 390 ? "dialog" : "complementary", { name: "Order" }));
      expect(panel.getByText("Total")).toBeTruthy();
      fireEvent.click(panel.getByRole("button", { name: "Find transaction" }));
      // The difference is said before anything is attached.
      expect(await panel.findByText("$1.49 more than the order")).toBeTruthy();
      fireEvent.click(panel.getByRole("button", { name: "Back to order" }));
      expect(panel.getByText("Total")).toBeTruthy();
      fireEvent.click(panel.getByRole("button", { name: "Find transaction" }));
      await panel.findByText("$1.49 more than the order");
      fireEvent.click(panel.getByRole("button", { name: "Attach" }));
      await vi.waitFor(() => expect(commands).toEqual([{ type: "matchOrder", orderId: "o2", transactionId: "t5", version: 4 }]));
      expect(await screen.findByText("Order attached")).toBeTruthy();
    });
  }

  it("says what a gift card paid, offering the whole total", async () => {
    windowWidth(1440);
    listed = [{ ...listing("o1", "112-1", "Dish soap", 4512, []), version: 3, giftCard: null, giftCardByUser: null, cardPart: null, paidByGiftCard: false, canSayGiftCard: true } as never];
    history.replaceState(null, "", "/orders");
    render(<App />);
    fireEvent.click(await screen.findByText("$45.12"));
    const panel = within(screen.getByRole("complementary", { name: "Order" }));
    fireEvent.click(panel.getByRole("button", { name: "Paid with gift card" }));
    expect((panel.getByLabelText("Gift card paid") as HTMLInputElement).value).toBe("45.12");
    fireEvent.click(panel.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(commands).toEqual([{ type: "setOrderGiftCard", orderId: "o1", amount: 4512, version: 3 }]));
  });

  it("lays the details over the list where a wide window leaves the screen little room", async () => {
    windowWidth(1280);
    // What the sidebar leaves of it.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(960);
    listed = [listing("o1", "112-1", "Dish soap", 4512, [])];
    history.replaceState(null, "", "/orders");
    render(<App />);
    fireEvent.click(await screen.findByText("$45.12"));
    expect(screen.getByRole("dialog", { name: "Order" })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "Order" })).toBeNull();
  });

  it("takes a charge off from the order, and offers no second one while it has its own", async () => {
    windowWidth(1440);
    listed = [listing("o1", "112-1", "Dish soap", 4512, [{ ...charge("t1", "2026-03-08", -3336), chargeId: "c1", version: 2, state: "accepted" }])];
    history.replaceState(null, "", "/orders");
    render(<App />);
    fireEvent.click(await screen.findByText("$45.12"));
    const panel = within(screen.getByRole("complementary", { name: "Order" }));
    expect(panel.queryByRole("button", { name: "Find transaction" })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Not this order" }));
    await vi.waitFor(() => expect(commands).toEqual([{ type: "dismissOrderMatch", chargeId: "c1", version: 2 }]));
  });

  it("turns a closest match down, and asks again when that's refused", async () => {
    windowWidth(1440);
    const box = await openClosest();
    const plain = globalThis.fetch;
    let asks = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/api/retail/orders") asks++;
      if (!url.startsWith("/api/commands")) return plain(url, init);
      commands.push(JSON.parse(String(init!.body)));
      return new Response(JSON.stringify({ error: "That order is no longer offered for this transaction" }), { status: 404 });
    });
    fireEvent.click(box.getByRole("button", { name: "Not this one" }));
    await vi.waitFor(() => expect(asks).toBe(1));
    expect(commands).toEqual([{ type: "dismissOrderMatch", chargeId: "c7", version: 3 }]);
    expect((box.getByRole("button", { name: "Attach" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows the closest match below an order's charges, with no buttons for someone who can only look", async () => {
    windowWidth(1440);
    role = "view-only";
    const box = await openClosest({ charges: [charge("t9", "2026-03-10", -1176)] });
    await vi.waitFor(() => expect(box.queryByRole("button", { name: "Attach" })).toBeNull());
    expect(box.queryByRole("button", { name: "Not this one" })).toBeNull();
    expect(screen.getByRole("button", { name: /03\/10\/2026/ })).toBeTruthy();
    expect(box.getByRole("button", { name: /03\/09\/2026/ })).toBeTruthy();
  });

  it("lists orders with their charges, narrows to the unmatched, and searches by order number", async () => {
    windowWidth(1440);
    await openOrders();
    expect(screen.queryByText("Night light")).toBeNull();
    expect(screen.getByRole("link", { name: "112-1" }).getAttribute("href")).toBe("https://example.test/112-1");
    fireEvent.click(screen.getByRole("tab", { name: "No match 1" }));
    expect(screen.queryByText("Dish soap")).toBeNull();
    expect(location.pathname).toBe("/orders/unmatched");
    fireEvent.click(screen.getByRole("tab", { name: "All" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search orders" }), { target: { value: "112-2" } });
    expect(screen.queryByText("Dish soap")).toBeNull();
    expect(screen.getByText("Board game")).toBeTruthy();
  });

  it("gives an order's item names two lines on a phone", async () => {
    windowWidth(390);
    await openOrders();
    const names = screen.getByText("Board game");
    expect(names.className).toContain("tw:line-clamp-2");
    expect(names.className).not.toContain("tw:truncate");
  });

  it("says how many more items an order has, and lists them on a phone", async () => {
    windowWidth(390);
    await openOrders();
    expect(screen.queryByRole("button", { name: /more item/ })).toBeNull();
    cleanup();
    listed = [{ ...listing("o4", "112-4", "Lamp", 5000, []), items: ["Lamp", "Bulb", "Shade"].map((name) => ({ name, quantity: 1, amount: 100 })) }];
    render(<App />);
    const more = await screen.findByRole("button", { name: "+2 more items" });
    expect(screen.queryByText("Bulb")).toBeNull();
    fireEvent.click(more);
    expect(screen.getByText("Bulb")).toBeTruthy();
    expect(screen.getByText("Shade")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.queryByText("Bulb")).toBeNull();
    cleanup();
    windowWidth(1440);
    render(<App />);
    expect(await screen.findByText("+2 more items")).toBeTruthy();
    expect(screen.queryByText("Bulb")).toBeNull();
  });

  it("filters by column, and opens a charge's transaction", async () => {
    windowWidth(1440);
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Filter by card charge" }));
    fireEvent.click(screen.getByRole("button", { name: "Matched" }));
    fireEvent.click(screen.getByRole("button", { name: /Apply/ }));
    expect(screen.queryByText("Board game")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove the card charge filter" }));
    expect(screen.getByText("Board game")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /03\/08\/2026/ }));
    await vi.waitFor(() => expect(location.pathname).toBe("/accounts/chk"));
  });

  it("keeps the older charge behind +1 in compact rows, and filters by item and date", async () => {
    windowWidth(1440);
    await openOrders();
    expect(screen.getByRole("heading", { name: "Store orders" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Compact" }));
    expect(screen.getByRole("columnheader", { name: /^Order/ })).toBeTruthy();
    expect(screen.getByText("+1").getAttribute("title")).toBe("03/08/2026 −$33.36");
    fireEvent.click(screen.getByRole("button", { name: "Filter by items" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Board game/ }));
    fireEvent.click(screen.getByRole("button", { name: /Apply/ }));
    expect(screen.queryByText("Dish soap")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Filter by date" }));
    fireEvent.change(screen.getByRole("textbox", { name: "From" }), { target: { value: "03/01/2026" } });
    fireEvent.click(screen.getByRole("button", { name: /Apply/ }));
    expect(screen.getByText("Date: Since 03/01/2026")).toBeTruthy();
    const pickDates = (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: /^Filter by date/ }));
      fireEvent.click(screen.getByRole("button", { name }));
      fireEvent.click(screen.getByRole("button", { name: /Apply/ }));
    };
    pickDates("Year to date");
    expect(screen.getByText(/^Date: 01\/01\/\d{4} – /)).toBeTruthy();
    pickDates("All");
    expect(screen.queryByText(/^Date:/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Compact" }));
    localStorage.clear();
  });

  it("filters totals to an exact amount", async () => {
    windowWidth(1440);
    await openOrders();
    fireEvent.click(screen.getByRole("button", { name: "Filter by total" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Exactly" }), { target: { value: "38.51" } });
    fireEvent.click(screen.getByRole("button", { name: /Apply/ }));
    expect(screen.getByText("Board game")).toBeTruthy();
    expect(screen.queryByText("Dish soap")).toBeNull();
    expect(screen.getByText("Total: $38.51")).toBeTruthy();
  });

  it("finds an amount as the register does", async () => {
    windowWidth(1440);
    await openOrders();
    const box = screen.getByRole("textbox", { name: "Search orders" });
    fireEvent.change(box, { target: { value: "-11.76" } });
    expect(screen.getByText("Dish soap")).toBeTruthy();
    expect(screen.queryByText("Board game")).toBeNull();
    fireEvent.change(box, { target: { value: "$38" } });
    expect(screen.getByText("Board game")).toBeTruthy();
    expect(screen.queryByText("Dish soap")).toBeNull();
  });

  it("on a phone has the menu, search, filter and import, and the order number in each row", async () => {
    windowWidth(390);
    await openOrders();
    for (const name of ["Menu", "Search", "Filter", "Import"]) expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(screen.getByRole("link", { name: "112-2" })).toBeTruthy();
    const charges = screen.getAllByRole("button", { name: /03\/(08|10)\/2026/ }).map((b) => b.textContent);
    expect(charges[0]).toContain("03/10/2026");
  });

  it("is in the sidebar, and in the phone's menu", async () => {
    listed = [];
    windowWidth(390);
    await open();
    fireEvent.click(within(document.querySelector<HTMLElement>(".phone-bar")!).getByRole("button", { name: "Menu" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Menu" })).getByRole("link", { name: "Store orders" }));
    expect(await screen.findByText("No orders yet")).toBeTruthy();
    expect(location.pathname).toBe("/orders");
  });

  it("is reached from a transaction's order", async () => {
    order = { chargeId: "c1", version: 1, state: "suggested", orders: [{ id: "o1", orderRef: "112-1", url: "https://example.test/112-1", date: "2026-03-07", items: [], otherCharges: [] }] };
    orderHistory = [];
    listed = [];
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Transactions, 2 to review" }));
    await screen.findByText("Corner Grocer");
    fireEvent.click(screen.getAllByRole("button", { name: "Details" })[0]);
    fireEvent.click(await screen.findByRole("link", { name: "All orders" }));
    expect(await screen.findByText("No orders yet")).toBeTruthy();
    expect(location.pathname).toBe("/orders");
  });
});

describe("the way from the import preview to the orders", () => {
  it("leaves the upload and opens the list", async () => {
    listed = [];
    await open();
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(picker, { target: { files: [new File(["x"], "orders.csv")] } });
    fireEvent.click(await screen.findByRole("button", { name: "Imported orders" }));
    expect(await screen.findByText("No orders yet")).toBeTruthy();
    expect(location.pathname).toBe("/orders");
  });
});

describe("the Needs prices tab", () => {
  const row = (id: string, orderRef: string, extra: object) => ({
    id, orderRef, url: `https://www.amazon.com/gp/css/summary/print.html?orderID=${orderRef}`, date: "2026-03-07", total: 3000, status: "matched",
    items: [{ name: orderRef, quantity: 1, amount: null }], charges: [{ transactionId: "t1", date: "2026-03-08", amount: -3000, account: "Everyday Checking", accountLast4: null }], closest: [], needsPrices: false, hasEntries: false, ...extra,
  });

  it("is offered only while an order needs prices, and lists just those", async () => {
    windowWidth(1440);
    listed = [row("o1", "112-1", { needsPrices: true }), row("o2", "112-2", {})];
    history.replaceState(null, "", "/orders");
    render(<App />);
    fireEvent.click(await screen.findByRole("tab", { name: "Needs prices 1" }));
    expect(location.pathname).toBe("/orders/prices");
    expect(screen.getByText("Open an order, copy its page and paste it here.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "112-1" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "112-2" })).toBeNull();
  });
});

describe("a pasted Amazon page", () => {
  const link = (href: string, text: string) => `<a href="https://www.amazon.com${href}">${text}</a>`;
  const ordersPage = (order: string) =>
    `<div><span>Order placed</span><span>March 9, 2026</span></div><div><span>Total</span><span>$30.00</span></div><div><span>Order # ${order}</span>${link(`/gp/css/summary/print.html?orderID=${order}`, "View invoice")}</div><div><h4>Delivered March 11</h4>${link("/dp/B000000001", "Cat litter")}</div>`;
  const invoicePage = `<h1>Order Summary</h1><div>Order placed March 9, 2026</div><div>Order #111-0000001-0000001</div><div>${link("/dp/B000000001", "Cat litter")}<div>$30.00</div></div><table><tr><td>Item(s) Subtotal:</td><td>$30.00</td></tr><tr><td>Grand Total:</td><td>$30.00</td></tr></table>`;
  const paste = (html: string, text = "page") => fireEvent.paste(document.body, { clipboardData: { getData: (type: string) => (type === "text/html" ? html : text) } });
  const uploads = () => asked.filter((u) => u.startsWith("/api/retail/import?"));
  const preview = () => screen.findByRole("dialog", { name: "Import Amazon orders" });

  it("opens the order preview, and takes more pages while it is open", async () => {
    await open();
    paste(ordersPage("111-0000001-0000001"));
    await preview();
    expect(uploads().map((u) => u.includes("add=up"))).toEqual([false]);
    paste(ordersPage("111-0000002-0000002"));
    await vi.waitFor(() => expect(uploads().map((u) => u.includes("add=up"))).toEqual([false, true]));
  });

  it("keeps a preview of dropped files when a page can't be added to it", async () => {
    upload = { ...UPLOAD, fileNames: ["orders.csv"] };
    await open();
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [new File(["x"], "orders.csv")] } });
    await preview();
    const fetched = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      url.startsWith("/api/retail/import?") ? (asked.push(url), Promise.resolve(new Response(JSON.stringify({ error: "That upload has expired. Drop the files in again.", code: "not_found" }), { status: 404 }))) : fetched(url, init));
    paste(ordersPage("111-0000001-0000001"));
    expect(await screen.findByText("That upload has expired. Drop the files in again.")).toBeTruthy();
    expect(uploads()).toHaveLength(2);
    await preview();
  });

  it("makes a preview of pasted pages again when its upload has expired", async () => {
    upload = { ...UPLOAD, fileNames: ["Pasted from Amazon.csv"] };
    await open();
    paste(ordersPage("111-0000001-0000001"));
    await preview();
    const fetched = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      url.includes("add=up") ? (asked.push(url), Promise.resolve(new Response(JSON.stringify({ error: "expired", code: "not_found" }), { status: 404 }))) : fetched(url, init));
    paste(ordersPage("111-0000002-0000002"));
    await vi.waitFor(() => expect(uploads().map((u) => u.includes("add=up"))).toEqual([false, true, false]));
  });

  it("applies one order's prices at once, with a way back", async () => {
    upload = { ...UPLOAD, added: 0, updated: 1, priced: 2 };
    await open();
    paste(invoicePage);
    expect(await screen.findByText("Added prices to 2 items")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Import Amazon orders" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await vi.waitFor(() => expect(asked).toContain("/api/batches/b9/undo"));
  });

  it("asks for the page itself when only its text was copied", async () => {
    await open();
    paste("", "Order placed\nMarch 9, 2026\nOrder # 111-0000001-0000001");
    expect(await screen.findByText("Copy the page itself, not just its text, and paste it again.")).toBeTruthy();
    expect(uploads()).toEqual([]);
  });

  it("is pasted into the dialog of pages to copy, too", async () => {
    windowWidth(1440);
    listed = [];
    history.replaceState(null, "", "/orders");
    render(<App />);
    await screen.findByText("No orders yet");
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await screen.findByRole("link", { name: "Open Orders" });
    paste(ordersPage("111-0000001-0000001"));
    expect(await screen.findByRole("button", { name: "Import 3 orders" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open Orders" })).toBeNull();
  });
});

describe("a picture", () => {
  const picture = () => new File(["x"], "receipt.png", { type: "image/png" });
  const paste = (text: string) => fireEvent.paste(document.body, { clipboardData: { files: [picture()], getData: (type: string) => (type === "text/plain" ? text : "") } });
  const said = () => screen.findByText(/gmoney can't read pictures/);
  const uploads = () => asked.filter((u) => /\/api\/(retail\/)?import\b/.test(u) && !/profiles|categories|reminders/.test(u));

  it("says what to copy instead when pasted", async () => {
    await open();
    paste("");
    expect(await said()).toBeTruthy();
    expect(uploads()).toEqual([]);
  });

  it("says the same when chosen, and uploads nothing", async () => {
    await open();
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [picture()] } });
    expect(await said()).toBeTruthy();
    expect(uploads()).toEqual([]);
  });

  it("says the same when dropped, and uploads nothing", async () => {
    await open();
    fireEvent.drop(window, { dataTransfer: { types: ["Files"], files: [picture()] } });
    expect(await said()).toBeTruthy();
    expect(uploads()).toEqual([]);
  });

  it("doesn't stop a paste that has text beside it", async () => {
    await open();
    const fetched = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      url.startsWith("/api/import?") ? (asked.push(url), Promise.resolve(new Response(JSON.stringify({ error: "Not this one." }), { status: 400 }))) : fetched(url, init));
    paste("Date\tAmount\n12/01/2026\t$4.00\n12/02/2026\t$5.00");
    await waitFor(() => expect(uploads().length).toBeGreaterThan(0));
    expect(screen.queryByText(/gmoney can't read pictures/)).toBeNull();
  });
});

describe("a pasted Costco receipt", () => {
  const receipt = (total = "10.00") => `E 1000001 OLIVE OIL 10.00 N\nSUBTOTAL 10.00\nTAX 0.00\n**** Total ${total}\nCobrand VISA 10.00\nChange 0.00\n12/20/2026 13:05\nWhse:1 Trm:2 Trn:3`;
  const paste = (text: string) => fireEvent.paste(document.body, { clipboardData: { getData: (type: string) => (type === "text/plain" ? text : "") } });

  it("is imported at once, with a way back", async () => {
    upload = { ...UPLOAD, added: 1, updated: 0 };
    await open();
    paste(receipt());
    expect(await screen.findByText(/^Added Costco receipt · 8 items/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await vi.waitFor(() => expect(asked).toContain("/api/batches/b9/undo"));
  });

  it("says why one that doesn't add up was left out, and sends nothing", async () => {
    await open();
    paste(receipt("11.00"));
    expect(await screen.findByText("This receipt doesn't add up, so nothing was added")).toBeTruthy();
    expect(asked.filter((u) => u.startsWith("/api/retail/import"))).toEqual([]);
  });
});

describe("a Costco receipt PDF", () => {
  const RECEIPT = "E 1000001 OLIVE OIL 10.00 N\nSUBTOTAL 10.00\nTAX 0.00\n**** TOTAL 10.00\nVISA 10.00\nCHANGE 0\n12/20/202613:05\nWhse: 1 Trm: 2 Trn: 3";
  const file = (name = "receipt.pdf", type = "application/pdf") => new File(["%PDF-1.4 member 999999999999"], name, { type });
  const drop = (f: File) => fireEvent.drop(window, { dataTransfer: { types: ["Files"], files: [f] } });
  const choose = (f: File) => fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [f] } });
  const uploads = () => asked.filter((u) => /\/api\/(retail\/)?import(\?|$)/.test(u));

  beforeEach(() => {
    upload = { ...UPLOAD, added: 1, updated: 0 };
    vi.mocked(pdfText).mockReset().mockResolvedValue(RECEIPT);
  });

  it.each([["dropped", drop, file()], ["chosen", choose, file()], ["without its ending or type", drop, file("receipt", "")]])("is imported when %s, and never uploaded", async (_how, give, f) => {
    await open();
    give(f);
    expect(await screen.findByText(/^Added Costco receipt/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(uploads()).toEqual([expect.stringContaining("/api/retail/import?name=Pasted+from+Costco.csv")]);
  });

  it.each([
    ["isn't a receipt", () => vi.mocked(pdfText).mockResolvedValue("A bank statement"), /The only PDF gmoney reads is a Costco warehouse receipt/],
    ["doesn't add up", () => vi.mocked(pdfText).mockResolvedValue(RECEIPT.replace("TOTAL 10.00", "TOTAL 11.00")), /This receipt doesn't add up/],
    ["can't be read", () => vi.mocked(pdfText).mockRejectedValue(new Error("Couldn't read this PDF.")), /Couldn't read this PDF/],
  ])("says why one that %s was left out, and uploads nothing", async (_what, arrange, said) => {
    arrange();
    await open();
    drop(file());
    expect(await screen.findByText(said)).toBeTruthy();
    expect(uploads()).toEqual([]);
  });
});

it("offers the simulated day only where the address asks for testing", async () => {
  state = { ...full, sources: [{ id: "s1", kind: "simplefin", name: "SimpleFIN Bridge", last_sync_at: null, last_error: null, account_count: 1 }] as State["sources"] };
  history.replaceState(null, "", "/settings");
  const view = render(<App />);
  await screen.findByRole("button", { name: "Sync now" });
  expect(screen.queryByPlaceholderText("Simulated day (testing)")).toBeNull();
  view.unmount();
  history.replaceState(null, "", "/settings?testing");
  render(<App />);
  expect(await screen.findByPlaceholderText("Simulated day (testing)")).toBeTruthy();
});

it.each([
  [() => Response.json({ errors: ["Sign in again at Northwind Bank"], summary: null }), /^Needs attention\. SimpleFIN Bridge: Sign in again/],
  [() => Response.json({ error: "Couldn't reach SimpleFIN" }, { status: 500 }), /^Didn't sync\. SimpleFIN Bridge: Couldn't reach/],
])("says whether a sync from the top bar brought nothing or only met trouble at a bank", async (reply, said) => {
  state = { ...full, sources: [{ id: "s1", kind: "simplefin", name: "SimpleFIN Bridge", last_sync_at: null, last_error: null, account_count: 1 }] as State["sources"] };
  const plain = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url === "/api/sources/s1/sync" ? reply() : plain(url, init)));
  await open();
  fireEvent.click(screen.getByRole("button", { name: /Sync now$/ }));
  expect(await screen.findByText(said)).toBeTruthy();
});

it("says a sync from Settings, Bank connections met trouble at a bank", async () => {
  state = { ...full, sources: [{ id: "s1", kind: "simplefin", name: "SimpleFIN Bridge", last_sync_at: null, last_error: null, account_count: 1 }] as State["sources"] };
  const plain = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url === "/api/sources/s1/sync" ? Response.json({ errors: ["Sign in again at Northwind Bank"], summary: null }) : plain(url, init)));
  history.replaceState(null, "", "/settings");
  render(<App />);
  // The row's own button, not the top bar's.
  const block = (await screen.findByRole("heading", { name: "Bank connections" })).closest("section")!;
  fireEvent.click(await within(block).findByRole("button", { name: "Sync now" }));
  expect(await screen.findByText(/^Needs attention\. Sign in again/)).toBeTruthy();
});

it("writes a whole long account name on its page on a phone, where the bar cuts it off", async () => {
  windowWidth(390);
  const name = "Riverbend Community Credit Union Joint Household Checking";
  state = { ...full, accounts: [{ ...full.accounts[0]!, name }] };
  history.replaceState(null, "", "/accounts/chk");
  render(<App />);
  expect(await screen.findByText(name, { selector: "header p" })).toBeTruthy();
});

describe("report tiles on Today", () => {
  /** What was last saved, from the newest `PUT` of the report settings. */
  let puts: { last?: unknown; tiles?: { id: string; report: string; visual: string; width: string; settings: Record<string, unknown> }[] }[];
  /** What to do with the next loads of the saved settings, in order. */
  let loads: ((answer: () => Promise<Response>) => Promise<Response>)[] | null;
  /** A save doesn't answer until this does. */
  let holdPut: Promise<void> | undefined;
  beforeEach(() => {
    holdPut = undefined;
    puts = [];
    loads = null;
    const plain = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/api/reports/settings" && init?.method === "PUT") {
        const { for: whose, ...patch } = JSON.parse(String(init.body));
        expect(whose).toBe("home/u1");
        puts.push(patch);
        await holdPut;
        return new Response(JSON.stringify({ ok: true }));
      }
      if (url === "/api/reports/settings" && loads) return loads.shift()!(() => plain(url, init));
      return plain(url, init);
    });
  });
  const tile = () => screen.findByRole("group", { name: /^In and out, / });
  const BUDGET = { id: "budget", report: "budget", settings: {}, visual: "available", width: "half" };
  // Apart from the header's own request, for the years there are to tell.
  const reportAsked = () => asked.filter((u) => u.startsWith("/api/reports/in-and-out?") && !u.includes("dates=all-time&by=month"));

  it("shows this month in full width to start with, and a click opens the report", async () => {
    await open();
    const card = within(await tile());
    await card.findByTitle("$1,000.00");
    expect(card.getByTitle("$51.62")).toBeTruthy();
    expect(card.getByText("This month · On budget")).toBeTruthy();
    expect(reportAsked()[0]).toMatch(/\?today=\d{4}-\d{2}-\d{2}$/);
    fireEvent.click(card.getByRole("link", { name: "In and out" }));
    expect(location.pathname).toBe("/reports/in-and-out");
    expect(puts).toEqual([]);
  });

  it("changes a tile's dates and width, and saves only the tiles", async () => {
    await open();
    fireEvent.click(within(await tile()).getByRole("button", { name: "Tile settings" }));
    const panel = within(screen.getByRole("dialog", { name: "Tile settings" }));
    fireEvent.click(panel.getByRole("button", { name: /^This month/ }));
    const dates = within(screen.getByRole("dialog", { name: "Dates" }));
    fireEvent.click(dates.getByRole("button", { name: "Last month" }));
    fireEvent.click(dates.getByRole("button", { name: "Apply" }));
    fireEvent.click(panel.getByRole("button", { name: "Quarter" }));
    fireEvent.click(panel.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(puts).toEqual([{ tiles: [BUDGET, { id: "in-and-out", report: "in-and-out", settings: { dates: "last-month" }, visual: "bars", width: "quarter" }] }]));
    await waitFor(() => expect(reportAsked().at(-1)).toContain("dates=last-month"));
  });

  it("removes a tile, with Undo, and keeps none once removed", async () => {
    await open();
    fireEvent.click(within(await tile()).getByRole("button", { name: "Tile settings" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Tile settings" })).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(puts.at(-1)).toEqual({ tiles: [BUDGET] }));
    expect(screen.queryByRole("group", { name: /^In and out, / })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(puts.at(-1)!.tiles).toHaveLength(2));
    await tile();
  });

  it("removes the budget card from Today, and pins it back from Budget", async () => {
    await open();
    await tile();
    const card = within(await screen.findByRole("group", { name: "Available to spend" }));
    fireEvent.click(card.getByRole("button", { name: "Tile settings" }));
    const panel = within(screen.getByRole("dialog", { name: "Tile settings" }));
    expect(panel.queryByRole("button", { name: "Quarter" })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(puts.at(-1)!.tiles!.map((t) => t.report)).toEqual(["in-and-out"]));
    fireEvent.click(sidebar().getByRole("link", { name: "Budget" }));
    fireEvent.click(await screen.findByRole("button", { name: "Pin to Today" }));
    await waitFor(() => expect(puts.at(-1)!.tiles!.map((t) => t.report)).toEqual(["budget", "in-and-out"]));
    expect(screen.queryByRole("button", { name: "Pin to Today" })).toBeNull();
  });

  it("pins what the report shows at half width, and Undo takes it off", async () => {
    savedReports = { for: "home/u1", last: null, tiles: [] };
    history.replaceState(null, "", "/reports/in-and-out?dates=last-month");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Pin to Today" }));
    // The report remembering what was last looked at is a save of its own, which can land after the pin's.
    const tiles = () => puts.filter((p) => p.tiles).at(-1);
    await waitFor(() => expect(tiles()?.tiles).toEqual([{ id: expect.any(String), report: "in-and-out", settings: { dates: "last-month" }, visual: "bars", width: "half" }]));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(tiles()).toEqual({ tiles: [] }));
  });

  it("lists only the chosen category's rows behind each number inside it, and goes back out", async () => {
    state = { ...full, categories: [category("food", "Food"), { ...category("milk", "Milk"), parent_id: "food" }] };
    const green = { ...line("p1", "Green Valley", 5162), periods: [5162] };
    report = { ...REPORT, categoryId: "milk", out: { ...side(5162, [line("food", "Food", 5162), { ...line("milk", "Milk", 5162), parentId: "food" }]), payees: [green] } };
    history.replaceState(null, "", "/reports/in-and-out?category=milk");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Green Valley: $51.62" }));
    await waitFor(() => expect(asked.filter((u) => u.startsWith("/api/transactions?")).at(-1)).toContain("category=milk&"));
    expect(asked.filter((u) => u.startsWith("/api/transactions?")).at(-1)).toContain("payee=p1");
    history.replaceState(null, "", "/reports/in-and-out?category=milk");
    fireEvent.popState(window);
    fireEvent.click((await screen.findAllByRole("button", { name: "Food" }))[0]!);
    await waitFor(() => expect(location.search).toBe("?category=food"));
  });

  it("goes inside a category from the ring and steps back out by the button, Escape and Back", async () => {
    state = { ...full, categories: [category("food", "Food"), { ...category("milk", "Milk"), parent_id: "food" }] };
    report = { ...REPORT, out: side(5162, [line("food", "Food", 5162), { ...line("milk", "Milk", 5162), parentId: "food" }]) };
    history.replaceState(null, "", "/reports/in-and-out");
    render(<App />);
    const food = await screen.findByRole("button", { name: "Food, $51.62, 100%" });
    report = { ...report, categoryId: "food" };
    fireEvent.click(food);
    expect(location.search).toBe("?category=food");
    fireEvent.click(await screen.findByRole("button", { name: "Milk, $51.62, 100%" }));
    expect(location.search).toBe("?category=milk");
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(location.search).toBe("?category=food"));
    fireEvent.click((await screen.findAllByRole("button", { name: "All categories" }))[0]!);
    await waitFor(() => expect(location.search).toBe(""));
  });

  it("steps out of a category opened from a link, and drops one that was deleted", async () => {
    state = { ...full, categories: [category("food", "Food")] };
    history.replaceState(null, "", "/reports/in-and-out?category=food");
    render(<App />);
    fireEvent.click((await screen.findAllByRole("button", { name: "All categories" }))[0]!);
    await waitFor(() => expect(location.search).toBe(""));
    history.replaceState(null, "", "/reports/in-and-out?category=gone");
    fireEvent.popState(window);
    await waitFor(() => expect(location.search).toBe(""));
  });

  /** Food with Milk under it, and a report that is of whichever category was asked for. */
  const insideFood = (more: Partial<MoneyReport> = {}) => {
    state = { ...full, categories: [category("food", "Food"), { ...category("milk", "Milk"), parent_id: "food" }] };
    const payees = [{ ...line("p1", "Green Valley", 5162), periods: [5162] }];
    report = { ...REPORT, out: { ...side(5162, [{ ...line("food", "Food", 5162), periods: [5162], payees }]), payees }, ...more };
  };
  const at = async (query: string) => {
    history.replaceState(null, "", `/reports/in-and-out${query}`);
    render(<App />);
    await screen.findByRole("group", { name: "Money out by category" });
  };

  it("shows a category's month and share of money out, and no share where the whole isn't above zero", async () => {
    insideFood({ categoryId: "food", from: "2026-01-01", to: "2026-02-28", whole: { in: 0, out: 10324 } });
    await at("?category=food");
    expect(screen.getByText("A month").nextElementSibling!.textContent).toBe("$26");
    expect(screen.getByText("Of money out").nextElementSibling!.textContent).toBe("50%");
    cleanup();
    insideFood({ categoryId: "food", whole: { in: 0, out: -100 } });
    await at("?category=food");
    expect(screen.queryByText("Of money out")).toBeNull();
  });

  it("shows nothing under a category's name that isn't the category's", async () => {
    insideFood();
    await at("");
    const plain = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("category=food") && url.includes("/reports/in-and-out") ? new Response(JSON.stringify({ error: "No luck" }), { status: 500 }) : plain(url, init)));
    fireEvent.click(screen.getByRole("button", { name: "Food, $51.62, 100%" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No luck");
    expect(screen.queryByRole("button", { name: /^Food: / })).toBeNull();
    expect(screen.queryByRole("group", { name: "Money out by category" })).toBeNull();
  });

  it("leaves a category by the ring's middle, and by the browser's Back", async () => {
    insideFood();
    await at("");
    const enter = async () => {
      const slice = await screen.findByRole("button", { name: "Food, $51.62, 100%" });
      report = { ...report, categoryId: "food" };
      fireEvent.click(slice);
      await waitFor(() => expect(screen.getAllByRole("button", { name: "All categories" })).toHaveLength(2));
      report = { ...report, categoryId: null };
    };
    await enter();
    // The button above the report and the ring's middle have the same name; the middle is the circle.
    fireEvent.click(screen.getAllByRole("button", { name: "All categories" }).find((x) => x.tagName === "circle")!);
    await waitFor(() => expect(location.search).toBe(""));
    await enter();
    history.back();
    await waitFor(() => expect(location.search).toBe(""));
  });

  it("lights a slice's share in the bars and its row in the table", async () => {
    insideFood();
    await at("");
    expect(document.querySelector("[data-share]")).toBeNull();
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Food, $51.62, 100%" }));
    expect((document.querySelector("[data-share]") as HTMLElement).style.height).toBe("100%");
    expect(screen.getByRole("rowheader", { name: "Food" }).closest("tr")!.className).toContain("tw:bg-accent");
  });

  it("glides what the page draws, from nothing when it opens", async () => {
    insideFood();
    // No frame is run, so what is new stays where it starts.
    vi.stubGlobal("requestAnimationFrame", () => 1);
    await at("");
    await waitFor(() => expect(document.querySelector<HTMLElement>('[data-glide="out:0"]')?.style.height).toBe("0%"));
  });

  /** Every request for Food's own report fails from here on. */
  const failFood = () => {
    const plain = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.includes("category=food") && url.includes("/reports/in-and-out") ? new Response(JSON.stringify({ error: "No luck" }), { status: 500 }) : plain(url, init)));
  };

  it("keeps a tapped interval's amounts and shares to itself on a phone", async () => {
    windowWidth(390);
    insideFood();
    report = { ...report, periods: [{ from: "2026-03-01", to: "2026-03-31", in: 100000, out: 5162, running: 5162 }] };
    await at("");
    fireEvent.click(screen.getByRole("button", { name: /^03\/01\/2026/ }));
    const slice = await screen.findByRole("button", { name: "Food, $51.62, 100%" });
    // The bars are the range's intervals, so no share of one interval's report goes into them.
    fireEvent.pointerEnter(slice);
    expect(document.querySelector("[data-share]")).toBeNull();
    failFood();
    fireEvent.click(slice);
    await screen.findAllByRole("alert");
    expect(screen.queryByRole("button", { name: /^Food: / })).toBeNull();
    expect(screen.queryByRole("heading", { name: "03/01/2026 – 03/31/2026" })).toBeNull();
  });

  it("doesn't call a category's large ring empty when its report didn't arrive", async () => {
    insideFood();
    await at("?view=ring");
    failFood();
    fireEvent.click(screen.getByRole("button", { name: "Food, $51.62, 100%" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No luck");
    expect(screen.queryByText("Nothing in these dates")).toBeNull();
  });

  it("opens the ring large, with a Payees switch that adds the outer ring", async () => {
    insideFood();
    await at("");
    fireEvent.click(screen.getByRole("link", { name: "Open large" }));
    expect(location.search).toBe("?view=ring");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Green Valley, / })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Payees" }));
    expect(location.search).toBe("?payees=1&view=ring");
    fireEvent.click(await screen.findByRole("button", { name: "Payees in Food" }));
    screen.getByRole("button", { name: /^Green Valley, / });
  });

  it("switches to stacked spending bars, keeps it in the address, and pins that drawing", async () => {
    insideFood();
    await at("");
    fireEvent.click(screen.getByRole("button", { name: "Spending" }));
    expect(location.search).toBe("?chart=spending");
    await screen.findByRole("group", { name: "Spending over time" });
    await waitFor(() => expect(puts.filter((p) => p.last).at(-1)?.last).toEqual({ chart: "spending" }));
    fireEvent.click(screen.getByRole("button", { name: "Pin to Today" }));
    await waitFor(() => expect(puts.filter((p) => p.tiles).at(-1)?.tiles?.at(-1)).toMatchObject({ visual: "stacked", width: "half", settings: {} }));
    cleanup();
    await at("?chart=spending");
    screen.getByRole("group", { name: "Spending over time" });
  });

  it("draws a Spending tile, a quarter as a half, which opens the report with that drawing", async () => {
    insideFood();
    savedReports = pinned("stacked", "quarter");
    await open();
    const card = within(await screen.findByRole("group", { name: /^Spending, / }));
    expect(await card.findByRole("img", { name: /: out \$51.62/ })).toBeTruthy();
    card.getByText("Food");
    card.getByText("2 not approved, $45");
    // A quarter is drawn as a half.
    expect(screen.getByRole("group", { name: /^Spending, / }).className).toContain("tw:@min-[640px]:col-span-2");
    // The bars are a picture: a click on one goes to the link that covers the tile.
    expect(card.getByRole("img", { name: /: out \$51.62/ }).className).toContain("tw:pointer-events-none");
    expect(card.getByRole("link", { name: "Spending" }).getAttribute("href")).toBe("/reports/in-and-out?chart=spending");
    expect(reportAsked()[0]).toContain("detail=1");
  });

  it("leaves the line about approval off a tile that shows no categories", async () => {
    savedReports = pinned("bars", "half");
    await open();
    const card = within(await screen.findByRole("group", { name: /^In and out, / }));
    await card.findAllByTitle("$51.62");
    expect(card.queryByText(/not approved/)).toBeNull();
  });

  it("opens the drawing a tile shows after its visual was changed, both ways", async () => {
    insideFood();
    savedReports = pinned("bars", "half");
    await open();
    const href = () => within(screen.getByRole("group", { name: /^(Spending|In and out), / })).getAllByRole("link")[0]!.getAttribute("href");
    const choose = async (visual: string) => {
      fireEvent.click(await screen.findByRole("button", { name: "Tile settings" }));
      const panel = within(screen.getByRole("dialog", { name: "Tile settings" }));
      fireEvent.click(panel.getByRole("button", { name: visual }));
      fireEvent.click(panel.getByRole("button", { name: "Apply" }));
    };
    await tile();
    expect(href()).toBe("/reports/in-and-out");
    await choose("Spending");
    await waitFor(() => expect(href()).toBe("/reports/in-and-out?chart=spending"));
    await choose("Bars");
    await waitFor(() => expect(href()).toBe("/reports/in-and-out"));
  });

  it("draws a longer interval in a Spending tile too narrow for the chosen one", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(30);
    insideFood();
    savedReports = pinned("stacked", "half", { by: "week" });
    const periods = ["01", "08", "15", "22"].map((d) => ({ from: `2026-03-${d}`, to: `2026-03-${d}`, in: 0, out: 100, running: 100 }));
    report = { ...report, intervals: [{ id: "week", allowed: true }, { id: "month", allowed: true }], periods };
    await open();
    await waitFor(() => expect(reportAsked().some((u) => u.includes("by=month"))).toBe(true));
    expect(puts).toEqual([]);
  });

  it("says why an interval has too many bars for the stacked drawing", async () => {
    insideFood({ intervals: [{ id: "day", allowed: false, reason: "More than 62 bars" }, { id: "week", allowed: true }] });
    await at("?chart=spending");
    fireEvent.click(screen.getByRole("button", { name: /^By / }));
    const by = within(screen.getByRole("dialog", { name: "By" }));
    expect((by.getByRole("button", { name: /^Day/ }) as HTMLButtonElement).disabled).toBe(true);
    by.getByTitle("More than 62 bars");
  });

  it("picks an interval by tapping a stacked bar on a phone, with the names inside listed under the bars", async () => {
    windowWidth(390);
    const names = ["Food", "Rent", "Fuel", "Gifts", "Fun", "Pets", "Small", "Tiny"];
    const lines = names.map((n, i) => ({ ...line(n.toLowerCase(), n, i < 6 ? 1000 : 10), periods: [i < 6 ? 1000 : 10] }));
    state = { ...full, categories: names.map((n) => category(n.toLowerCase(), n)) };
    report = { ...REPORT, out: side(6020, lines), periods: [{ from: "2026-03-01", to: "2026-03-31", in: 0, out: 6020, running: 6020 }] };
    await at("?chart=spending");
    const bar = screen.getByRole("button", { name: /^03\/01\/2026.*: out / });
    fireEvent.click(bar);
    expect(bar.getAttribute("aria-pressed")).toBe("true");
    screen.getByRole("heading", { name: "03/01/2026 – 03/31/2026" });
    // The name under the bars, which is a button with the amount.
    const other = (await screen.findAllByRole("button", { name: /^Other \(2\)/ })).find((x) => x.tagName === "BUTTON" && x.hasAttribute("aria-expanded"))!;
    const inside = within(other.closest("li")!);
    expect(inside.queryByRole("button", { name: /^Tiny/ })).toBeNull();
    fireEvent.click(other);
    inside.getByRole("button", { name: /^Tiny/ });
  });

  it("shows money in on a Spending tile of Ready to Assign", async () => {
    state = { ...full, categories: [{ ...category("rta", "Ready to Assign"), role: "ready_to_assign", income: true }] };
    const paid = { ...line("rta", "Ready to Assign", 250000), periods: [250000] };
    report = { ...REPORT, categoryId: "rta", totals: { in: 250000, out: 0, net: 250000 }, in: side(250000, [paid]), out: side(0, []), periods: [{ from: "2026-03-01", to: "2026-03-31", in: 250000, out: 0, running: 0 }] };
    savedReports = pinned("stacked", "half", { categoryId: "rta" });
    await open();
    const card = within(await screen.findByRole("group", { name: /^Ready to Assign, / }));
    expect(await card.findByRole("img", { name: /: in \$2,500.00$/ })).toBeTruthy();
    expect(card.getAllByTitle("$2,500.00").length).toBeGreaterThan(0);
  });

  it.each(["bars", "over-time", "running-total"])("shows what came in on an income category's %s tile", async (visual) => {
    state = {
      ...full,
      categories: [
        { ...category("rta", "Ready to Assign"), role: "ready_to_assign", income: true },
        { ...category("salary", "Salary"), parent_id: "rta", income: true },
      ],
    };
    const paid = { ...line("salary", "Salary", 250000), periods: [250000] };
    report = { ...REPORT, categoryId: "salary", totals: { in: 250000, out: 0, net: 250000 }, in: side(250000, [paid]), out: side(0, []), periods: [{ from: "2026-03-01", to: "2026-03-31", in: 250000, out: 0, running: 0 }] };
    savedReports = pinned(visual, "half", { categoryId: "salary" });
    await open();
    const card = within(await screen.findByRole("group", { name: /^Salary, / }));
    await waitFor(() => expect(card.getAllByTitle("$2,500.00").length).toBeGreaterThan(0));
    if (visual !== "bars") expect(await card.findByRole("img", { name: /: in \$2,500.00/ })).toBeTruthy();
    else expect(card.getByText("In")).toBeTruthy();
  });

  it.each(["over-time", "running-total"])("lets a click on the %s chart through to the tile's link", async (visual) => {
    savedReports = pinned(visual, "half");
    await open();
    const chart = await within(await tile()).findByRole("img");
    expect(chart.closest(".tw\\:pointer-events-none")).toBeTruthy();
  });

  /** Money flow's page over Food, with Milk under it. */
  const flowAt = async (query = "") => {
    history.replaceState(null, "", `/reports/money-flow${query}`);
    render(<App />);
    await screen.findByRole("group", { name: "Where the money came from and went" });
  };

  it("goes inside a category on Money flow, two levels down and back out, and keeps it for In and out", async () => {
    insideFood({ out: side(5162, [line("food", "Food", 5162), { ...line("milk", "Milk", 5162), parentId: "food" }]) });
    await flowAt("?dates=last-month");
    expect(screen.getByRole("heading", { level: 1, name: "Reports" })).toBeTruthy();
    expect(reportAsked()[0]).toContain("detail=1");
    report = { ...report, categoryId: "food" };
    fireEvent.click(screen.getByRole("button", { name: "Food, $51.62" }));
    expect(location.pathname + location.search).toBe("/reports/money-flow?dates=last-month&category=food");
    report = { ...report, categoryId: "milk" };
    fireEvent.click(await screen.findByRole("button", { name: "Milk, $51.62" }));
    expect(location.search).toBe("?dates=last-month&category=milk");
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(location.search).toBe("?dates=last-month&category=food"));
    report = { ...report, categoryId: null };
    fireEvent.click((await screen.findAllByRole("button", { name: "All categories" }))[0]!);
    await waitFor(() => expect(location.search).toBe("?dates=last-month"));
    report = { ...report, categoryId: "food" };
    fireEvent.click(await screen.findByRole("button", { name: "Food, $51.62" }));
    fireEvent.click(within(screen.getByRole("navigation", { name: "Report" })).getByRole("link", { name: "In and out" }));
    expect(location.pathname + location.search).toBe("/reports/in-and-out?dates=last-month&category=food");
  });

  it("lists a category's lines when one of them is below zero", async () => {
    state = { ...full, categories: [category("food", "Food"), { ...category("milk", "Milk"), parent_id: "food" }, { ...category("eggs", "Eggs"), parent_id: "food" }] };
    report = { ...REPORT, categoryId: "food", out: side(4000, [line("food", "Food", 4000), { ...line("milk", "Milk", 5000), parentId: "food" }, { ...line("eggs", "Eggs", -1000), parentId: "food" }]) };
    history.replaceState(null, "", "/reports/money-flow?category=food");
    render(<App />);
    const lines = within(await screen.findByRole("list", { name: "Inside Food" }));
    expect(lines.getByRole("button", { name: /^Eggs/ })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Where the money came from and went" })).toBeNull();
  });

  it("draws Uncategorized in its own color on Money flow", async () => {
    insideFood();
    report = { ...report, out: { ...side(5262, [line("food", "Food", 5162)]), uncategorized: line(null, "Uncategorized", 100) } };
    await flowAt();
    const stream = screen.getByRole("button", { name: "Uncategorized, $1.00" });
    expect(stream.querySelector("path")!.getAttribute("fill")).toBe("var(--slice-uncategorized)");
  });

  it("offers Money flow's Payees switch from 600px, off to begin with", async () => {
    const wide = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(599);
    insideFood();
    await flowAt();
    expect(screen.queryByRole("switch", { name: "Payees" })).toBeNull();
    cleanup();
    wide.mockReturnValue(600);
    await flowAt();
    expect(screen.queryByRole("button", { name: "Green Valley, $51.62" })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Payees" }));
    expect(location.search).toBe("?payees=1");
    expect(await screen.findByRole("button", { name: "Green Valley, $51.62" })).toBeTruthy();
  });

  /** Food with Milk under it, each bought at Green Valley. */
  const nested = () => {
    insideFood();
    const payees = [line("p1", "Green Valley", 5162)];
    report = { ...report, out: { ...side(5162, [{ ...line("food", "Food", 5162), payees: [] }, { ...line("milk", "Milk", 5162), parentId: "food", payees }]), payees } };
  };
  const milk = () => screen.queryByRole("button", { name: "Milk, $51.62" });

  it("draws every level on Money flow once All levels is on, with payees off the branch ends", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(900);
    nested();
    await flowAt();
    expect(screen.getByRole("switch", { name: "All levels" }).getAttribute("aria-checked")).toBe("false");
    expect(milk()).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "All levels" }));
    expect(location.search).toBe("?levels=1");
    await waitFor(() => expect(milk()).toBeTruthy());
    fireEvent.click(screen.getByRole("switch", { name: "Payees" }));
    expect(await screen.findByRole("button", { name: "Green Valley, $51.62" })).toBeTruthy();
    // Pinned, the tile has neither.
    fireEvent.click(screen.getByRole("button", { name: "Pin to Today" }));
    const tiles = () => puts.filter((x) => x.tiles).at(-1)?.tiles;
    await waitFor(() => expect(tiles()?.at(-1)?.report).toBe("money-flow"));
    const pinned = tiles()!.at(-1)!;
    expect(pinned).toMatchObject({ report: "money-flow", settings: {} });
    expect(pinned.settings).not.toHaveProperty("levels");
    report = { ...report, categoryId: "milk" };
    fireEvent.click(milk()!);
    expect(location.search).toContain("category=milk");
    expect(location.search).toContain("levels=1");
    // At the deepest level the streams are payees already.
    expect(await screen.findByRole("button", { name: "Green Valley, $51.62" })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "All levels" })).toBeNull();
  });

  it("offers All levels on a phone, where Payees isn't", async () => {
    windowWidth(390);
    nested();
    await flowAt("?levels=1");
    expect(screen.getByRole("switch", { name: "All levels" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("switch", { name: "Payees" })).toBeNull();
    expect(milk()).toBeTruthy();
  });

  it("says in words on a phone what only the left side would show", async () => {
    windowWidth(390);
    insideFood();
    report = { ...report, totals: { in: 1000, out: 5162, net: -4162 }, in: side(1000, [line("rta", "Ready to Assign", 1000)]) };
    report.in.payees = [line("acme", "Acme Corp", 1000)];
    await flowAt();
    expect(within(screen.getByRole("list", { name: "Also" })).getByText("More out than in")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Acme Corp/ })).toBeNull();
  });

  it("lists on a phone a refund that is inside the left side's Other", async () => {
    windowWidth(390);
    insideFood();
    const refunds = [{ ...line("trip", "Travel", -10) }, { ...line("shop", "Shopping", -20) }];
    report = { ...report, totals: { in: 100000, out: 5132, net: 94868 }, in: side(100000, [line("rta", "Ready to Assign", 100000)]), out: side(5132, [line("food", "Food", 5162), ...refunds]) };
    report.in.payees = [line("acme", "Acme Corp", 100000)];
    await flowAt();
    const list = within(screen.getByRole("list", { name: "Also" }));
    expect(list.getByRole("button", { name: /^Travel, refunded/ })).toBeTruthy();
    expect(list.getByRole("button", { name: /^Shopping, refunded/ })).toBeTruthy();
  });

  /** A Money flow tile over income from Acme Corp and five categories, one of them with four inside. */
  const flowTile = async (width: "half" | "full", settings: object = {}) => {
    state = { ...full, categories: [category("food", "Food")] };
    const kids = ["Milk", "Eggs", "Bread", "Jam", "Tea"].map((n, i) => ({ ...line(n.toLowerCase(), n, 4000 - i * 500), parentId: "food" }));
    const tops = ["Rent", "Fuel", "Fun", "Pets"].map((n, i) => line(n.toLowerCase(), n, 9000 - i * 500));
    report = {
      ...REPORT,
      categoryId: (settings as { categoryId?: string }).categoryId ?? null,
      totals: { in: 100000, out: 43000, net: 57000 },
      in: side(100000, [line("rta", "Ready to Assign", 100000)]),
      out: side(43000, [line("food", "Food", 13000), ...tops, ...kids]),
    };
    report.in.payees = [line("acme", "Acme Corp", 100000)];
    savedReports = { for: "home/u1", last: null, tiles: [{ id: "f", report: "money-flow", visual: "flow", width, settings }] };
    await open();
  };

  it("draws who paid in a full Money flow tile only", async () => {
    await flowTile("full");
    expect(await screen.findByRole("img", { name: /Acme Corp \$1,000.00/ })).toBeTruthy();
    cleanup();
    await flowTile("half");
    expect((await screen.findByRole("img", { name: /Not spent/ })).getAttribute("aria-label")).not.toContain("Acme Corp");
    cleanup();
    windowWidth(390);
    await flowTile("full");
    expect((await screen.findByRole("img", { name: /Not spent/ })).getAttribute("aria-label")).not.toContain("Acme Corp");
  });

  it("says what waits for approval on a tile that shows categories, and nothing at zero", async () => {
    await flowTile("half", { categoryId: "food" });
    expect(await screen.findByText("2 not approved, $45")).toBeTruthy();
    cleanup();
    await flowTile("half");
    expect(await screen.findByText("2 not approved, $45")).toBeTruthy();
    cleanup();
    await flowTile("half");
    report.unapproved = { count: 0, amount: 0 };
    cleanup();
    render(<App />);
    await screen.findByRole("img", { name: /Not spent/ });
    expect(screen.queryByText(/not approved/)).toBeNull();
  });

  it("names a tile pinned inside a category for it, with the three largest inside and Other", async () => {
    await flowTile("half", { categoryId: "food" });
    const card = within(await screen.findByRole("group", { name: /^Food, / }));
    const drawn = (await card.findByRole("img", { name: /Milk/ })).getAttribute("aria-label")!;
    expect(drawn).toBe("Milk $40.00; Eggs $35.00; Bread $30.00; Other (2) $45.00");
    card.getAllByTitle("$430.00");
  });

  it("pins Money flow, draws its tile, and opens the report from it", async () => {
    insideFood();
    await flowAt("?dates=last-month");
    fireEvent.click(screen.getByRole("button", { name: "Pin to Today" }));
    await waitFor(() => expect(puts.filter((p) => p.tiles).at(-1)?.tiles?.at(-1)).toMatchObject({ report: "money-flow", visual: "flow", width: "half", settings: { dates: "last-month" } }));
    cleanup();
    savedReports = { for: "home/u1", last: null, tiles: [{ id: "f", report: "money-flow", visual: "flow", width: "half", settings: {} }] };
    history.replaceState(null, "", "/");
    await open();
    const card = within(await screen.findByRole("group", { name: /^Money flow, / }));
    expect(await card.findByRole("img", { name: /Food \$51.62/ })).toBeTruthy();
    expect(card.getByRole("link", { name: "Money flow" }).getAttribute("href")).toBe("/reports/money-flow");
    fireEvent.click(card.getByRole("button", { name: "Tile settings" }));
    const panel = within(screen.getByRole("dialog", { name: "Tile settings" }));
    expect(panel.queryByRole("group", { name: "Show" })).toBeNull();
    expect(panel.queryByRole("button", { name: "Quarter" })).toBeNull();
    expect(panel.getByRole("button", { name: "Full" })).toBeTruthy();
  });

  it("refuses a thirteenth tile", async () => {
    savedReports = { for: "home/u1", last: null, tiles: Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, report: "in-and-out", settings: {}, visual: "bars", width: "half" })) };
    history.replaceState(null, "", "/reports/in-and-out");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Pin to Today" }));
    await screen.findByText("Today holds 12 tiles. Remove one first.");
    expect(puts.filter((p) => p.tiles)).toEqual([]);
  });

  const pinned = (visual: string, width: string, settings: object = {}) => ({ for: "home/u1", last: null, tiles: [{ id: "t", report: "in-and-out" as const, visual: visual as "bars", width: width as "half", settings }] });

  it("draws bars over time, naming the interval, without asking for the period before", async () => {
    savedReports = pinned("over-time", "half");
    await open();
    const card = within(await tile());
    expect(await card.findByRole("img", { name: /: in \$1,000.00, out \$51.62/ })).toBeTruthy();
    expect(card.getByText(/· by week$/)).toBeTruthy();
    expect(reportAsked().some((u) => u.includes("before=1"))).toBe(false);
  });

  it("draws the running total against the period before", async () => {
    savedReports = pinned("running-total", "half");
    report = { ...REPORT, before: { from: "2026-02-01", to: "2026-02-28", periods: [{ from: "2026-02-01", to: "2026-02-28", in: 0, out: 4000, running: 4000 }] } };
    await open();
    const card = within(await tile());
    expect(await card.findByRole("img", { name: "Money out so far $51.62, against $40.00 through the same week of the period before" })).toBeTruthy();
    expect(reportAsked()[0]).toContain("before=1");
  });

  it("draws a longer interval in a tile too narrow for the chosen one, and keeps the choice", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(30);
    savedReports = pinned("over-time", "half", { by: "week" });
    const periods = ["01", "08", "15", "22"].map((d) => ({ from: `2026-03-${d}`, to: `2026-03-${d}`, in: 100, out: 100, running: 100 }));
    report = { ...REPORT, intervals: [{ id: "week", allowed: true }, { id: "month", allowed: true }], periods };
    await open();
    await tile();
    await waitFor(() => expect(reportAsked().some((u) => u.includes("by=month"))).toBe(true));
    expect(puts).toEqual([]);
  });

  it("says so where a chart has nothing to show", async () => {
    savedReports = pinned("over-time", "full");
    report = { ...REPORT, counted: 0 };
    await open();
    expect(await within(await tile()).findByText("Nothing in these dates")).toBeTruthy();
  });

  it("makes a quarter a half for anything but bars, and takes the interval from By", async () => {
    savedReports = pinned("bars", "quarter");
    await open();
    fireEvent.click(within(await tile()).getByRole("button", { name: "Tile settings" }));
    const panel = within(screen.getByRole("dialog", { name: "Tile settings" }));
    expect(panel.queryByRole("button", { name: /^By / })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Running total" }));
    expect((panel.getByRole("button", { name: "Quarter" }) as HTMLButtonElement).disabled).toBe(true);
    expect(panel.getByRole("button", { name: "Half" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(await panel.findByRole("button", { name: /^By week/ }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "By" })).getByRole("button", { name: "Day" }));
    fireEvent.click(panel.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(puts.at(-1)!.tiles![0]).toMatchObject({ visual: "running-total", width: "half", settings: { by: "day" } }));
  });

  it("writes nothing over tiles it couldn't load, and offers to try again", async () => {
    loads = [async () => new Response(JSON.stringify({ error: "Busy" }), { status: 500 })];
    await open();
    await screen.findByText(/Couldn't load your report tiles/);
    fireEvent.click(sidebar().getByRole("link", { name: "Reports" }));
    await screen.findByRole("table", { name: "By category" });
    expect(screen.queryByRole("button", { name: "Pin to Today" })).toBeNull();
    expect(puts).toEqual([]);
    fireEvent.click(sidebar().getByRole("link", { name: "Today" }));
    await screen.findByText(/Couldn't load your report tiles/);
    loads = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await tile();
  });

  it("sends one save at a time, and asks again only after them", async () => {
    savedReports = { for: "home/u1", last: null, tiles: [] };
    let release!: () => void;
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Reports" }));
    const pin = await screen.findByRole("button", { name: "Pin to Today" });
    holdPut = new Promise((resolve) => (release = resolve));
    fireEvent.click(pin);
    fireEvent.click(pin);
    const loaded = () => asked.filter((u) => u === "/api/reports/settings").length;
    const before = loaded();
    fireEvent.click(sidebar().getByRole("link", { name: "Today" }));
    await new Promise((r) => setTimeout(r));
    expect(puts).toHaveLength(1);
    expect(loaded()).toBe(before);
    release();
    await waitFor(() => expect(puts).toHaveLength(2));
    await waitFor(() => expect(loaded()).toBe(before + 1));
  });

  it("keeps a pin made while an older answer was still on its way", async () => {
    savedReports = { for: "home/u1", last: null, tiles: [] };
    let release!: () => void;
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Reports" }));
    await screen.findByRole("button", { name: "Pin to Today" });
    // Coming back to Today asks again; the answer is held back while the person pins another.
    loads = [(answer) => new Promise((resolve) => (release = () => void answer().then(resolve)))];
    fireEvent.click(sidebar().getByRole("link", { name: "Today" }));
    fireEvent.click(sidebar().getByRole("link", { name: "Reports" }));
    fireEvent.click(await screen.findByRole("button", { name: "Pin to Today" }));
    loads = null;
    release();
    await new Promise((r) => setTimeout(r));
    fireEvent.click(screen.getByRole("button", { name: "Pin to Today" }));
    await waitFor(() => expect(puts.filter((p) => p.tiles).at(-1)!.tiles).toHaveLength(2));
  });

  it("remembers the report's last settings, which Reports in the sidebar opens", async () => {
    savedReports = { for: "home/u1", last: { dates: "last-year" }, tiles: [] };
    await open();
    await waitFor(() => expect(sidebar().getByRole("link", { name: "Reports" }).getAttribute("href")).toBe("/reports/in-and-out?dates=last-year"));
    fireEvent.click(sidebar().getByRole("link", { name: "Reports" }));
    await screen.findByRole("heading", { name: "Reports" });
    expect(puts).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /^Last year/ }));
    const dates = within(screen.getByRole("dialog", { name: "Dates" }));
    fireEvent.click(dates.getByRole("button", { name: "All" }));
    fireEvent.click(dates.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(puts).toEqual([{ last: { dates: "all-time" } }]));
  });
});

describe("the In and out report", () => {
  it("is reached from the sidebar, and a number opens the rows behind it", async () => {
    await open();
    fireEvent.click(sidebar().getByRole("link", { name: "Reports" }));
    expect(location.pathname).toBe("/reports/in-and-out");
    const table = within(await screen.findByRole("table", { name: "By category" }));
    expect(table.getByRole("rowheader", { name: "Groceries" })).toBeTruthy();
    screen.getByRole("button", { name: "2 not approved, $45" });
    fireEvent.click(table.getByRole("button", { name: "Groceries: $51.62" }));
    await screen.findByText("In this report");
    expect(location.pathname).toBe("/transactions/all");
    const list = new URL(asked.findLast((u) => u.startsWith("/api/transactions?"))!, "http://x").searchParams;
    expect(Object.fromEntries(list)).toMatchObject({ from: "2026-03-01", to: "2026-03-31", account: "chk", category: "food", counted: "out" });
    fireEvent.click(screen.getByRole("button", { name: "Remove the report filter" }));
    await waitFor(() => expect(screen.queryByText("In this report")).toBeNull());
  });

  it("keeps its settings in the address, so it reloads as it was", async () => {
    history.replaceState(null, "", "/reports/in-and-out?dates=last-month&by=day");
    render(<App />);
    await screen.findByRole("table", { name: "By category" });
    expect(asked.find((u) => u.startsWith("/api/reports/in-and-out") && !u.includes("dates=all-time"))).toMatch(/dates=last-month&by=day&today=\d{4}-\d{2}-\d{2}&detail=1$/);
    fireEvent.click(screen.getByRole("button", { name: /^Last month/ }));
    const dates = within(screen.getByRole("dialog", { name: "Dates" }));
    fireEvent.click(dates.getByRole("button", { name: "All" }));
    fireEvent.click(dates.getByRole("button", { name: "Apply" }));
    expect(location.search).toBe("?dates=all-time&by=day");
  });

  const listQuery = () => new URL(asked.findLast((u) => u.startsWith("/api/transactions?"))!, "http://x").searchParams;
  const openReport = async (query = "") => {
    history.replaceState(null, "", `/reports/in-and-out${query}`);
    render(<App />);
    await screen.findByRole("heading", { name: /^(In and out|Reports)$/ });
  };

  it.each<[string, Record<string, string>]>([
    ["In: $1,000.00", { counted: "in" }],
    ["Out: $51.62", { counted: "out" }],
    ["Difference: $948.38", { counted: "all" }],
    ["2 not approved, $45", { counted: "unapproved" }],
    ["1 possible transfer left out, $5", { counted: "leftOut" }],
    ["Food, other: $11.00", { counted: "out", category: "food", exact: "1" }],
    ["Retirement Fund: $7.00", { counted: "out", account: "ira" }],
  ])("opens the list behind %s", async (name, query) => {
    const food = { ...line("food", "Food", 5162), own: { amounts: [1100], total: 1100 } };
    report = { ...REPORT, leftOut: { count: 1, amount: 500 }, out: { ...side(5162, [food]), tracking: [line("ira", "Retirement Fund", 700)] } };
    await openReport();
    const table = within(await screen.findByRole("table", { name: "By category" }));
    fireEvent.click(table.getByRole("button", { name: "Food" }));
    // Difference is also a row of the table: the figure comes first.
    fireEvent.click(screen.getAllByRole("button", { name })[0]!);
    await screen.findByText("In this report");
    expect(Object.fromEntries(listQuery())).toMatchObject(query);
  });

  it("lists what waits for a category from inside it, and says nothing at zero", async () => {
    state = { ...full, categories: [category("food", "Food")] };
    report = { ...REPORT, categoryId: "food", out: side(5162, [line("food", "Food", 5162)]) };
    await openReport("?category=food");
    fireEvent.click(await screen.findByRole("button", { name: "2 not approved, $45" }));
    await screen.findByText("In this report");
    expect(Object.fromEntries(listQuery())).toMatchObject({ counted: "unapproved", category: "food" });
    cleanup();
    report = { ...REPORT, unapproved: { count: 0, amount: 0 } };
    await openReport();
    await screen.findByRole("table", { name: "By category" });
    expect(screen.queryByRole("button", { name: /not approved/ })).toBeNull();
  });

  it("says what waits on Money flow too", async () => {
    history.replaceState(null, "", "/reports/money-flow");
    render(<App />);
    expect(await screen.findByRole("button", { name: "2 not approved, $45" })).toBeTruthy();
  });

  it.each<[string, string[], string[], string, Record<string, string>]>([
    ["week", ["2025-12-25", "2026-01-01"], ["2025-12-31", "2026-01-07"], "Dec 25 2025|Jan 1 2026", { from: "2025-12-25", to: "2025-12-31" }],
    ["quarter", ["2026-01-01", "2026-04-01"], ["2026-03-31", "2026-06-30"], "Q1|Q2", { from: "2026-01-01", to: "2026-03-31" }],
  ])("heads the table's columns by %s, and opens a column's own dates", async (interval, from, to, heads, query) => {
    const columns = from.map((f, i) => ({ from: f, to: to[i]! }));
    const food = { ...line("food", "Food", 300), amounts: [100, 200] };
    report = { ...REPORT, interval: interval as MoneyReport["interval"], from: from[0]!, to: to[1]!, columns, out: { ...side(300, [food]), amounts: [100, 200], uncategorized: { ...line(null, "Uncategorized", 100), amounts: [100, 0] } } };
    await openReport();
    const table = within(await screen.findByRole("table", { name: "By category" }));
    expect(table.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Category", ...heads.split("|"), "Total"]);
    expect(table.getByText("Uncategorized").className).toContain("--slice-uncategorized");
    fireEvent.click(table.getByRole("button", { name: `Food, ${heads.split("|")[0]}: $1.00` }));
    await screen.findByText("In this report");
    expect(Object.fromEntries(listQuery())).toMatchObject(query);
  });

  it("has By beside the dates and accounts, and not on the large ring", async () => {
    await openReport();
    const by = await screen.findByRole("button", { name: /^By week/ });
    const row = screen.getByRole("button", { name: /^This month/ }).parentElement!.parentElement!;
    expect(row.contains(by)).toBe(true);
    cleanup();
    await openReport("?view=ring");
    await screen.findByRole("group", { name: "Money out by category" });
    expect(screen.queryByRole("button", { name: /^By / })).toBeNull();
  });

  it("takes accounts and the interval from their pickers, one open at a time", async () => {
    report = { ...REPORT, intervals: [{ id: "day", allowed: false, reason: "More than 62 pairs of bars" }, { id: "week", allowed: true }] };
    await openReport();
    await screen.findByRole("table", { name: "By category" });
    fireEvent.click(screen.getByRole("button", { name: /^This month/ }));
    const onBudget = screen.getByRole("button", { name: "On budget" });
    fireEvent.mouseDown(onBudget);
    fireEvent.click(onBudget);
    expect(screen.queryByRole("dialog", { name: "Dates" })).toBeNull();
    const accounts = within(screen.getByRole("dialog", { name: "Accounts" }));
    fireEvent.click(accounts.getByRole("checkbox", { name: "Cash" }));
    fireEvent.click(accounts.getByRole("button", { name: "Apply" }));
    // Nothing ticked means on budget, which the address leaves out.
    expect(location.search).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "On budget" }));
    const again = within(screen.getByRole("dialog", { name: "Accounts" }));
    fireEvent.click(again.getByRole("checkbox", { name: "Retirement Fund" }));
    fireEvent.click(again.getByRole("button", { name: "Apply" }));
    expect(location.search).toBe("?accounts=chk,ira");
    fireEvent.click(screen.getByRole("button", { name: /^By week/ }));
    const by = within(screen.getByRole("dialog", { name: "By" }));
    expect((by.getByRole("button", { name: "Day" }) as HTMLButtonElement).disabled).toBe(true);
    expect(by.queryByRole("button", { name: "Apply" })).toBeNull();
    fireEvent.click(by.getByRole("button", { name: "Week" }));
    expect(location.search).toBe("?accounts=chk,ira&by=week");
    // Every change is saved, one after the other: the load and three saves.
    await waitFor(() => expect(asked.filter((u) => u === "/api/reports/settings")).toHaveLength(4));
  });

  it("tells an interval's dates and amounts on keyboard focus", async () => {
    await openReport();
    fireEvent.focus(await screen.findByRole("button", { name: /: in \$1,000.00, out \$51.62$/ }));
    expect(screen.getByRole("tooltip").textContent).toBe("03/01/2026 – 03/31/2026In $1,000.00Out $51.62");
  });

  it("draws a longer interval where the chart is too narrow", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(84);
    const day = { from: "2026-03-01", to: "2026-03-01", in: 0, out: 0, running: 0 };
    report = { ...REPORT, interval: "day", periods: [day, { ...day, from: "2026-03-02" }, { ...day, from: "2026-03-03" }] };
    await openReport("?by=day");
    await waitFor(() => expect(asked.some((u) => u.startsWith("/api/reports/in-and-out?by=week"))).toBe(true));
    expect(location.search).toBe("?by=day");
  });

  it("shows a tapped interval on a phone, and keeps one's error from the next", async () => {
    windowWidth(390);
    const week = (from: string, to: string, out: number) => ({ from, to, in: 0, out, running: 0 });
    report = { ...REPORT, periods: [week("2026-03-01", "2026-03-07", 100), week("2026-03-08", "2026-03-14", 200)] };
    await openReport();
    const first = await screen.findByRole("button", { name: /^03\/01\/2026/ });
    const second = screen.getByRole("button", { name: /^03\/08\/2026/ });
    const plain = globalThis.fetch;
    let answerSecond = () => {};
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.includes("dates=2026-03-01")) return new Response(JSON.stringify({ error: "No luck" }), { status: 500 });
      if (url.includes("dates=2026-03-08")) await new Promise<void>((done) => (answerSecond = done));
      return plain(url, init);
    });
    fireEvent.click(first);
    expect((await screen.findByRole("alert")).textContent).toBe("No luck");
    expect(screen.queryByRole("table", { name: "By category" })).toBeNull();

    fireEvent.click(second);
    screen.getByRole("heading", { name: "03/08/2026 – 03/14/2026" });
    screen.getByText("Loading…");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("table", { name: "By category" })).toBeNull();
    report = { ...REPORT, from: "2026-03-08", to: "2026-03-14" };
    await act(async () => answerSecond());
    await screen.findByRole("table", { name: "By category" });
    fireEvent.click(screen.getByRole("button", { name: "Out: $2.00" }));
    await screen.findByText("In this report");
    expect(Object.fromEntries(listQuery())).toMatchObject({ from: "2026-03-08", to: "2026-03-14", counted: "out" });
  });

  it("closes a picker that the focus leaves", async () => {
    await openReport();
    await screen.findByRole("table", { name: "By category" });
    fireEvent.click(screen.getByRole("button", { name: /^This month/ }));
    screen.getByRole("dialog", { name: "Dates" });
    act(() => screen.getByRole("button", { name: "On budget" }).focus());
    expect(screen.queryByRole("dialog", { name: "Dates" })).toBeNull();
  });

  it("says when there is nothing, or no report", async () => {
    report = { ...REPORT, counted: 0 };
    await openReport();
    await screen.findByText("Nothing in these dates");
    cleanup();
    const plain = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (url.startsWith("/api/reports/") ? new Response(JSON.stringify({ error: "No report" }), { status: 500 }) : plain(url, init)));
    await openReport();
    expect((await screen.findByRole("alert")).textContent).toBe("No report");
  });
});
