// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps a label and its value on one line, although forms elsewhere stack their fields", () => {
  const style = document.createElement("style");
  // Only the rules that style a "field": the whole sheet holds things this DOM can't parse.
  style.textContent = readFileSync(`${import.meta.dirname}/../src/styles.css`, "utf8")
    .split("\n")
    .filter((line) => /^[^{@]*\.field\b[^{]*\{.*\}$/.test(line))
    .join("\n");
  document.head.appendChild(style);
  document.body.innerHTML = '<aside class="tx-detail"><div class="field"></div></aside>';
  expect(getComputedStyle(document.querySelector(".field")!).flexDirection).toBe("row");
  style.remove();
  document.body.innerHTML = "";
});

it("says who did each thing: You, or their name", async () => {
  const { sentence } = await import("../src/transactions/index.ts");
  const entry = { seq: 1, at: "2026-03-09T12:00:00Z", by: "you", via: null, who: "Dana" };
  const said = (e: object) => {
    const view = render(<p>{sentence({ ...entry, ...e } as never)}</p>);
    const text = view.container.textContent;
    view.unmount();
    return text;
  };
  expect(said({ kind: "approved" })).toBe("Approved by Dana");
  expect(said({ kind: "approved", who: null })).toBe("Approved by you");
  expect(said({ kind: "undone", items: [{ kind: "conflict_resolved", tookBank: false }] })).toBe("Dana undid: kept the version here");
  expect(said({ kind: "downloaded", by: "gmoney", sourceLabel: "OFX file x.ofx", imported: true })).toBe("Imported from OFX file x.ofx by Dana");
  expect(said({ kind: "downloaded", by: "gmoney", sourceLabel: "OFX file x.ofx", imported: true, who: null })).toBe("Imported from OFX file x.ofx by you");
  expect(said({ kind: "downloaded", by: "gmoney", sourceLabel: "SimpleFIN", who: null })).toBe("Downloaded from SimpleFIN");
});

const cited = {
  id: "t1", account_id: "chk", account: "Everyday Checking", date: "2026-03-09", amount: -4512, version: 1, payee: "Corner Grocer",
  category_id: null, category: null, memo: null, bank_description: "CORNER GROCER", pending: false, approved: true,
  changed_by_bank: false, needs_review: null, bank_conflict: null, transfer_state: "none", transfer_peer_id: null,
  transfer_account: null, is_starting_balance: 0, cleared: "cleared", manual: false, hand_entered: false, splits: [],
};
const account = { id: "chk", name: "Everyday Checking", type: "checking", version: 1, sort_order: null, on_budget: 1, balance: 0, posted_balance: 0, bank_balance: null, bank_balance_date: null, unapproved: 0, synced: 0, has_files: 0 };

it.each([
  ["from another screen", false],
  ["with an account filter left on All accounts", true],
])("opens a cited transaction's details on the first click %s", async (_, filtered) => {
  sessionStorage.setItem("gmoney.ask", JSON.stringify({
    household: "home",
    turns: [
      { role: "user", content: "Where did I shop?" },
      { role: "glen", content: "At the grocer.", cited: [cited], answer: { text: "At the grocer.", citations: ["t1"], figures: [], unbacked: [], tools: [], preview: null } },
    ],
  }));
  vi.stubGlobal("fetch", async (url: string) => {
    const path = url.replace(/^\/api/, "").split("?")[0];
    const answers: Record<string, unknown> = {
      "/state": { seq: 1, accounts: [account], closedAccounts: [], categories: [], sources: [], fileAccounts: [], reviewCounts: {} },
      "/transactions": { rows: [cited], total: 1, approvable: 0, next: null },
      "/transactions/t1/detail": { transaction: cited, mergedInto: null, records: [], history: [] },
      "/transactions/counts": { review: 0, uncategorized: 1 },
      "/review": { suggestions: [], unapproved: 0, proposals: [] },
      "/households": { current: "home", households: [{ id: "home", name: "Home", autoSync: true, createdAt: "2026-01-01T00:00:00Z" }] },
      "/ai": { providers: [], features: [], neverSent: [], settings: {}, serverOwner: true },
    };
    return new Response(JSON.stringify(answers[path] ?? []));
  });
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  // The Account column, and its filter, need a wide window.
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({ matches: media.startsWith("(min-width"), media, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
  history.replaceState(null, "", filtered ? "/transactions" : "/");
  // The conversation is read when its module loads, so the app is loaded after it is in place.
  const { App } = await import("../src/App.tsx");
  render(<App />);
  if (filtered) {
    fireEvent.click(await screen.findByRole("button", { name: /filter.*account|account.*filter/i }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Everyday Checking/ }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  }
  fireEvent.click(await screen.findByRole("button", { name: /Ask Glen/ }));
  fireEvent.click(await screen.findByTitle("Open its details"));
  expect(await screen.findByRole("complementary", { name: "Transaction details" })).toBeTruthy();
});
