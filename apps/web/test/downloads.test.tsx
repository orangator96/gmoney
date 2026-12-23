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

const open = async (role: "owner" | "view-only") => {
  render(
    <RoleContext.Provider value={role}>
      <DownloadsSettings notify={notify} accounts={[{ id: "a1", name: "Checking" }]} />
    </RoleContext.Provider>,
  );
  await screen.findByRole("heading", { name: "Download Home" });
};

describe("the Download settings", () => {
  it("downloads the picked account's CSV under the server's name", async () => {
    await open("owner");
    expect(screen.getByRole("button", { name: "Download gmoney file" })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Accounts in the CSV" }), { target: { value: "a1" } });
    fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
    await waitFor(() => expect(saved).toEqual(["gmoney-Home-2026-03-10.csv"]));
    expect(urls).toContain("/api/export/csv?account=a1");
  });

  it("offers no gmoney file to someone who isn't an owner", async () => {
    await open("view-only");
    expect(screen.queryByRole("button", { name: "Download gmoney file" })).toBeNull();
    expect(screen.getByRole("button", { name: "Download JSON" })).toBeTruthy();
  });
});
