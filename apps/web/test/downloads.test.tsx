// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DownloadsSettings } from "../src/Downloads.tsx";
import { RoleContext } from "../src/access.ts";

let urls: string[];
let saved: string[];
const notify = vi.fn();

beforeEach(() => {
  urls = [];
  saved = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    if (url === "/api/households") return new Response(JSON.stringify({ current: "home", households: [{ id: "home", name: "Home" }] }));
    return new Response("data", { headers: { "content-disposition": 'attachment; filename="gmoney-Home-2026-03-10.csv"' } });
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ACCOUNTS = [
  { id: "a1", name: "Checking", type: "checking", on_budget: 1, closed: 0 },
  { id: "a2", name: "Savings", type: "savings", on_budget: 1, closed: 0 },
  { id: "a3", name: "Brokerage", type: "investment", on_budget: 0, closed: 0 },
];

const open = async (role: "owner" | "view-only") => {
  render(
    <RoleContext.Provider value={role}>
      <DownloadsSettings notify={notify} accounts={ACCOUNTS as any} closedAccounts={[]} />
    </RoleContext.Provider>,
  );
  await screen.findByRole("heading", { name: "Download Home" });
};

describe("the Download settings", () => {
  const download = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
    await waitFor(() => expect(saved).toEqual(["gmoney-Home-2026-03-10.csv"]));
    return urls.find((u) => u.startsWith("/api/export/csv"));
  };

  it("downloads every account unless some are picked", async () => {
    await open("owner");
    expect(screen.getByRole("button", { name: "Download gmoney file" })).toBeTruthy();
    expect(await download()).toBe("/api/export/csv");
  });

  it("downloads the CSV of the accounts picked, more than one at once", async () => {
    await open("owner");
    fireEvent.click(screen.getByRole("button", { name: "All accounts" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Brokerage" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("button", { name: "2 accounts" })).toBeTruthy();
    expect(await download()).toBe("/api/export/csv?account=a1&account=a2");
  });

  it("offers no gmoney file to someone who isn't an owner", async () => {
    await open("view-only");
    expect(screen.queryByRole("button", { name: "Download gmoney file" })).toBeNull();
    expect(screen.getByRole("button", { name: "Download JSON" })).toBeTruthy();
  });
});
