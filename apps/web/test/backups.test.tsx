// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackupsSettings } from "../src/Backups.tsx";
import { subscribe, type Backups, type State } from "../src/api.ts";
import { UserContext } from "../src/auth.ts";
import { Today } from "../src/Today.tsx";

const row = (id: string, extra: Partial<Backups["backups"][number]> = {}) => ({ id, at: "2026-03-10T06:00:00", kind: "daily" as const, canRestore: true, downloadedAt: null, deleted: false, ...extra });
const server = { every: "day" as const, keep: 7, sameDisk: false, keyFile: true, running: false, lastError: null };

let data: Backups;
let calls: { method: string; url: string; body?: unknown }[];
const notify = vi.fn();

beforeEach(() => {
  calls = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const body = url === "/api/backups" && method === "GET" ? data : url === "/api/households" ? { current: "home", households: [{ id: "home", name: "Home", role: "owner" }] } : { ok: true };
    return new Response(JSON.stringify(body), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = async () => {
  render(<BackupsSettings notify={notify} />);
  await screen.findByRole("heading", { name: "Backups" });
};

describe("the Backups settings", () => {
  it("gives whoever runs the server the schedule, sizes, downloading and deleting", async () => {
    data = { backups: [row("a", { bytes: 8_400_000, downloadedAt: "2026-03-11T10:00:00" })], server: { ...server, sameDisk: true } };
    await open();
    expect(screen.getByText("Daily · downloaded 03/11/2026")).toBeTruthy();
    expect(screen.getByText("8.4 MB")).toBeTruthy();
    expect(screen.getByText(/same disk as your data/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("How often"), { target: { value: "week" } });
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ every: "week" }));
    for (const name of ["Restore", "Download", "Delete"]) expect(screen.getByRole("button", { name })).toBeTruthy();
  });

  it("stays quiet for someone who may not see them", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "Only an owner of this household can do that." }), { status: 403 }));
    notify.mockClear();
    render(<BackupsSettings notify={notify} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(notify).not.toHaveBeenCalled();
  });

  it("says why the last one failed, and that there are none", async () => {
    data = { backups: [], server: { ...server, lastError: { at: "2026-03-10T06:00:00", message: "the disk is full" } } };
    await open();
    expect(screen.getByText(/failed: the disk is full\./)).toBeTruthy();
    expect(screen.getByText("No backups yet")).toBeTruthy();
  });

  it("shows which household a backup left out", async () => {
    data = { backups: [row("a", { missing: { names: ["Cabin"], others: 1 } })], server: { ...server, incomplete: { at: "2026-03-10T06:00:00", names: ["Cabin"], others: 1 } } };
    await open();
    expect(screen.getByText("Daily · without Cabin, 1 other household")).toBeTruthy();
    expect(screen.getByText(/left out Cabin, 1 other household: the data is damaged or missing/)).toBeTruthy();
  });

  it("shows a household's owner only when they were made, with Restore, and none for a deleted one", async () => {
    data = { backups: [row("a"), row("b", { deleted: true, canRestore: false, downloadedAt: "2026-03-11T10:00:00" })] };
    await open();
    expect(screen.getByText("Deleted · downloaded 03/11/2026")).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Restore"]);
    expect(screen.queryByLabelText("How often")).toBeNull();
  });

  it("asks before restoring, then forgets undo and reloads", async () => {
    data = { backups: [row("a")] };
    sessionStorage.setItem("gmoney.undo", JSON.stringify({ household: "home", undo: [{ actionId: "x", label: "y" }], redo: [] }));
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    const dialog = screen.getByRole("dialog", { name: "Restore Home?" });
    expect(within(dialog).getByText(/changes since then are lost/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "POST")).toMatchObject({ url: "/api/backups/a/restore", body: { household: "home" } });
    expect(JSON.parse(sessionStorage.getItem("gmoney.undo")!).undo).toEqual([]);
  });

  it("warns that a whole backup holds everything before downloading it", async () => {
    data = { backups: [row("a", { bytes: 1000 })], server: { ...server, keyFile: false } };
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(screen.getByText(/everyone's sign-in and the bank links.*GMONEY_SECRET_KEY/)).toBeTruthy();
  });
});

describe("Today", () => {
  const state: State = { seq: 1, accounts: [], closedAccounts: [], categories: [], sources: [], fileAccounts: [], reviewCounts: {} };
  const today = (serverOwner: boolean) =>
    render(
      <UserContext.Provider value={{ id: "u", name: "Alex", serverOwner } as any}>
        <Today state={state} news={[]} review={() => {}} openAccount={() => {}} settings={() => {}} pickFile={() => {}} openBackups={() => {}} seq={1} navigate={() => {}} />
      </UserContext.Provider>,
    );

  it("tells whoever runs the server that the last backup failed", async () => {
    data = { backups: [], server: { ...server, lastError: { at: "2026-03-10T06:00:00", message: "the disk is full" } } };
    today(true);
    expect(await screen.findByRole("button", { name: "The last backup failed." })).toBeTruthy();
    cleanup();
    calls = [];
    today(false);
    expect(screen.queryByText("The last backup failed.")).toBeNull();
    // Today asks for the budget whoever is looking.
    expect(calls.filter((c) => !c.url.startsWith("/api/budget"))).toEqual([]);
  });

  it("tells whoever runs the server that the last backup left a household out", async () => {
    data = { backups: [], server: { ...server, incomplete: { at: "2026-03-10T06:00:00", names: ["Cabin"], others: 0 } } };
    today(true);
    expect(await screen.findByRole("button", { name: "The last backup left a household out." })).toBeTruthy();
  });
});

describe("noticing a restore", () => {
  let listeners: Record<string, (e: unknown) => void>;
  beforeEach(() => {
    vi.stubGlobal("EventSource", class {
      constructor() { listeners = {}; }
      addEventListener(name: string, f: (e: unknown) => void) { listeners[name] = f; }
      close() {}
    });
  });
  const watch = (seen: number) => {
    const onSeq = vi.fn();
    const then = vi.fn();
    subscribe(onSeq, { seen: () => seen, then });
    return { onSeq, then };
  };

  it("on the server's word", () => {
    const w = watch(5);
    listeners.restored!({});
    expect(w.then).toHaveBeenCalled();
  });

  it("when a new connection starts below what the tab has drawn, but not on an older number later on", () => {
    const low = watch(5);
    listeners.seq!({ data: "3" });
    expect(low.then).toHaveBeenCalled();
    expect(low.onSeq).not.toHaveBeenCalled();
    const fine = watch(5);
    listeners.seq!({ data: "5" });
    listeners.seq!({ data: "4" });
    expect(fine.then).not.toHaveBeenCalled();
    expect(fine.onSeq).toHaveBeenCalledTimes(2);
  });
});
