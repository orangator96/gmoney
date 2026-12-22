// @vitest-environment happy-dom
/** Who shares a household (board Households.dc.html). */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HouseholdMembers, PRIVACY_LINE } from "../src/HouseholdMembers.tsx";
import { HouseholdsCard } from "../src/Households.tsx";
import type { MemberRole } from "../src/api.ts";

const member = (userId: string, name: string, role: MemberRole, you = false) => ({ userId, name, role, version: 3, you });
type Call = { method: string; url: string; body: any };

function server(members: unknown[], over: Record<string, [number, unknown]> = {}) {
  const calls: Call[] = [];
  const answers: Record<string, [number, unknown]> = {
    "GET /api/households/home/members": [200, members],
    "POST /api/households/home/members": [200, {}],
    "PATCH /api/households/home/members/d": [200, {}],
    "PATCH /api/households/home/members/a": [200, {}],
    "DELETE /api/households/home/members/d": [200, { ok: true }],
    "GET /api/auth/people": [200, { people: [{ id: "a", name: "Alex" }, { id: "d", name: "Dana" }, { id: "s", name: "Sam" }], invites: [] }],
    "POST /api/auth/invites": [200, { id: "i", code: "7K2M-9QXR-4TBN-W8HD", expiresAt: new Date(Date.now() + 86_400_000).toISOString() }],
    ...over,
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const [status, body] = answers[`${method} ${url}`] ?? [404, { error: "No answer for " + url }];
    return new Response(JSON.stringify(body), { status });
  });
  return calls;
}
const notify = vi.fn();
const open = async (role: MemberRole, serverOwner = false) => {
  render(<HouseholdMembers household={{ id: "home", name: "Home", role, autoSync: true, createdAt: "" }} serverOwner={serverOwner} invites={[]} onChanged={() => {}} notify={notify} />);
  await screen.findByText("Alex");
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const sent = (calls: Call[], method: string) => calls.find((c) => c.method === method);
const both = [member("a", "Alex", "owner", true), member("d", "Dana", "member")];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  notify.mockClear();
  vi.restoreAllMocks();
});

describe("an owner", () => {
  it("can't stop being the only owner, and sees why", async () => {
    server(both);
    await open("owner");
    expect((screen.getByLabelText("Role for Alex") as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getByText(/The only owner, so this can't change/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
  });

  it("changes a role with the version it saw, and says when someone else got there first", async () => {
    const calls = server(both, { "PATCH /api/households/home/members/d": [409, { code: "stale", error: "The list of members changed. Look again." }] });
    await open("owner");
    fireEvent.change(screen.getByLabelText("Role for Dana"), { target: { value: "view-only" } });
    await waitFor(() => expect(notify).toHaveBeenCalledWith("Someone else changed this list. Here's how it looks now.", "trouble"));
    expect(sent(calls, "PATCH")!.body).toEqual({ role: "view-only", version: 3 });
  });

  it("is asked before giving up being an owner", async () => {
    const calls = server([member("a", "Alex", "owner", true), member("d", "Dana", "owner")]);
    await open("owner");
    fireEvent.change(screen.getByLabelText("Role for Alex"), { target: { value: "member" } });
    expect(sent(calls, "PATCH")).toBeUndefined();
    click("Stop being an owner");
    await waitFor(() => expect(sent(calls, "PATCH")!.body).toEqual({ role: "member", version: 3 }));
  });

  it("removes a member after asking", async () => {
    const calls = server(both);
    await open("owner");
    click("Remove");
    click("Remove Dana");
    await waitFor(() => expect(sent(calls, "DELETE")!.url).toBe("/api/households/home/members/d"));
  });

  it("adds someone by their name", async () => {
    const calls = server(both, { "POST /api/households/home/members": [404, { code: "no_such_person", error: "No one here has that name. Whoever runs this server can invite them." }] });
    await open("owner");
    click("Add someone");
    fireEvent.change(screen.getByLabelText("Their name in gmoney"), { target: { value: "Sam" } });
    click("Add");
    expect(await screen.findByText(/No one here has that name/)).toBeTruthy();
    expect(sent(calls, "POST")!.body).toEqual({ name: "Sam", role: "member" });
    expect(calls.some((c) => c.url === "/api/auth/people")).toBe(false);
  });

  it("alone in it, is told who can see it", async () => {
    server([member("a", "Alex", "owner", true)]);
    await open("owner");
    expect(screen.getByText(PRIVACY_LINE)).toBeTruthy();
  });
});

describe("whoever runs the server", () => {
  const who = async () => {
    click("Add someone");
    const dialog = screen.getByRole("dialog");
    await within(dialog).findByRole("option", { name: "Sam" });
    return within(dialog).getByLabelText("Who") as HTMLSelectElement;
  };

  it("picks from the people not in it", async () => {
    const calls = server(both);
    await open("owner", true);
    expect([...(await who()).options].map((o) => o.text)).toEqual(["Sam", "New person"]);
    click("Add Sam");
    await waitFor(() => expect(sent(calls, "POST")!.body).toEqual({ userId: "s", role: "member" }));
  });

  it("makes an invite for a new person", async () => {
    const calls = server(both);
    await open("owner", true);
    fireEvent.change(await who(), { target: { value: "" } });
    click("Make the invite");
    await screen.findByRole("dialog", { name: "Your gmoney invite is ready" });
    expect(sent(calls, "POST")!.body).toEqual({ householdId: "home", role: "member" });
  });
});

describe("leaving", () => {
  it("sends your own id and starts the app again, with no error", async () => {
    const calls = server([member("a", "Alex", "owner"), member("d", "Dana", "member", true)]);
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    await open("member");
    click("Leave");
    click("Leave Home");
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(sent(calls, "DELETE")!.url).toBe("/api/households/home/members/d");
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("pending invites", () => {
  it("are listed with their role and can be cancelled", async () => {
    const calls = server(both, { "DELETE /api/auth/invites/i9": [200, { ok: true }] });
    const invite = { id: "i9", householdId: "home", role: "view-only" as const, createdAt: "", expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
    render(<HouseholdMembers household={{ id: "home", name: "Home", role: "owner", autoSync: true, createdAt: "" }} serverOwner invites={[invite]} onChanged={() => {}} notify={notify} />);
    await screen.findByText("Pending invite");
    expect(screen.getByText(/Expires tomorrow at/)).toBeTruthy();
    click("Cancel invite");
    await waitFor(() => expect(sent(calls, "DELETE")!.url).toBe("/api/auth/invites/i9"));
  });
});

describe("the Households page", () => {
  const card = async (role: MemberRole) => {
    server([member("a", "Alex", "owner"), member("d", "Dana", role, true)], {
      "GET /api/households": [200, { current: "home", households: ["home", "club"].map((id) => ({ id, name: id === "home" ? "Home" : "Club", role, autoSync: true, createdAt: "" })) }],
      "GET /api/households/club/members": [200, []],
    });
    render(<HouseholdsCard notify={notify} />);
    await screen.findByRole("button", { name: "Start a new household" });
  };
  const ownersOnly = [() => screen.queryAllByRole("button", { name: "Rename" }), () => screen.queryAllByRole("button", { name: "Remove" }), () => screen.queryAllByRole("checkbox", { name: "Sync banks daily" }), () => screen.queryAllByRole("button", { name: /^Clone/ }), () => screen.queryAllByRole("button", { name: "Open a debug bundle" })];

  it.each(["member", "view-only"] as const)("shows a %s none of the owner's actions", async (role) => {
    await card(role);
    expect(ownersOnly.map((q) => q().length)).toEqual([0, 0, 0, 0, 0]);
    expect(screen.getByRole("button", { name: "Open" })).toBeTruthy();
    expect(screen.queryAllByText("You can view this household")).toHaveLength(role === "view-only" ? 2 : 0);
  });

  it("shows an owner all of them", async () => {
    await card("owner");
    for (const q of ownersOnly) expect(q().length).toBeGreaterThan(0);
  });

  it("starts the app again for someone who turns out to be in no household", async () => {
    server([], { "GET /api/households": [200, { current: null, households: [] }] });
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    render(<HouseholdsCard notify={notify} />);
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });
});

describe("someone who isn't an owner", () => {
  it("sees the list, and can only leave", async () => {
    server([member("a", "Alex", "owner"), member("d", "Dana", "view-only", true)]);
    await open("view-only");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add someone" })).toBeNull();
    expect(screen.getByText(/Only an owner can add people/)).toBeTruthy();
    click("Leave");
    expect(screen.getByRole("dialog", { name: "Leave Home?" })).toBeTruthy();
  });
});
