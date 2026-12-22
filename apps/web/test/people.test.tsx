// @vitest-environment happy-dom
/** Settings → People and handing over an invite (board People.dc.html). */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeopleSettings } from "../src/PeopleSettings.tsx";
import { InviteReady } from "../src/InviteDialog.tsx";
import { expiryText } from "../src/dates.ts";

const person = (id: string, name: string, extra = {}) => ({ id, name, createdAt: "2026-12-11T12:00:00.000Z", lastSignIn: null, households: 2, you: false, ...extra });
type Call = { method: string; url: string; body: any };

function server(over: Record<string, [number, unknown]> = {}) {
  const calls: Call[] = [];
  const answers: Record<string, [number, unknown]> = {
    "GET /api/auth/people": [200, { people: [person("a", "Alex", { you: true }), person("d", "Dana")], invites: [{ id: "i1", householdId: "home", role: "view-only", createdAt: "", expiresAt: new Date(Date.now() + 86_400_000).toISOString() }] }],
    "GET /api/households": [200, { current: "home", households: [{ id: "home", name: "Home", role: "owner" }, { id: "club", name: "Club", role: "member" }] }],
    "GET /api/auth/people/d/removal": [200, { privateHouseholds: 1, shared: [{ id: "h2", members: [{ userId: "r", name: "Robin" }, { userId: "s", name: "Sam" }] }], aiModels: 1 }],
    "DELETE /api/auth/people/d": [200, { ok: true, householdsRemoved: 0, householdsKept: 1 }],
    "DELETE /api/auth/invites/i1": [200, { ok: true }],
    "POST /api/auth/invites": [200, { id: "i2", code: "7K2M-9QXR-4TBN-W8HD", expiresAt: new Date(Date.now() + 86_400_000).toISOString() }],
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
const open = async (notify = vi.fn()) => {
  render(<PeopleSettings notify={notify} />);
  await screen.findByText("Dana");
  return notify;
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const at = (url: string) => (window as unknown as { happyDOM: { setURL: (u: string) => void } }).happyDOM.setURL(url);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Settings → People", () => {
  it("lists who can sign in and what's pending, and cancels an invite", async () => {
    const calls = server();
    await open();
    expect(screen.getByText("Runs this server")).toBeTruthy();
    expect(screen.getByText(/signed in now · 2 households/)).toBeTruthy();
    expect(screen.getByText("New person, joining Home")).toBeTruthy();
    expect(screen.getByText(/Expires tomorrow at/)).toBeTruthy();
    click("Cancel invite");
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/auth/invites/i1")).toBe(true));
  });

  it("makes an invite that starts on a household of their own, offering only the ones you own", async () => {
    const calls = server();
    await open();
    click("Invite someone");
    expect((screen.getByRole("radio", { name: /their own household/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "They share one of yours" }));
    expect([...(screen.getByLabelText("Household") as HTMLSelectElement).options].map((o) => o.text)).toEqual(["Home"]);
    fireEvent.click(screen.getByRole("radio", { name: /^Member/ }));
    click("Make the invite");
    await screen.findByRole("dialog", { name: "Your gmoney invite is ready" });
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ householdId: "home", role: "member" });
  });

  it("removes someone only after every choice and their name, and says what was left", async () => {
    const calls = server();
    const notify = await open();
    click("Remove");
    const remove = () => screen.getByRole("button", { name: "Remove Dana" }) as HTMLButtonElement;
    await screen.findByText(/Their AI models are removed too/);
    fireEvent.change(screen.getByLabelText("Type Dana to confirm"), { target: { value: "dana" } });
    expect(remove().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(remove().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/shares with Robin and Sam/), { target: { value: "s" } });
    fireEvent.click(remove());
    await waitFor(() => expect(notify).toHaveBeenCalledWith("Dana was removed. 1 household of theirs couldn't be removed and was left on the server.", "trouble"));
    expect(calls.find((c) => c.method === "DELETE")!.body).toEqual({ confirm: "dana", removeHouseholds: true, newOwners: { h2: "s" } });
  });

  it("says when it is only you", async () => {
    server({ "GET /api/auth/people": [200, { people: [person("a", "Alex", { you: true })], invites: [] }] });
    render(<PeopleSettings notify={() => {}} />);
    await screen.findByText(/It's just you here/);
    expect(screen.queryByText("Pending invites")).toBeNull();
  });
});

describe("when an invite expires", () => {
  const now = new Date(2026, 11, 22, 9, 0);
  it.each([
    [new Date(2026, 11, 22, 16, 10), "today at 4:10 PM"],
    [new Date(2026, 11, 22, 22, 10), "tonight at 10:10 PM"],
    [new Date(2026, 11, 23, 8, 2), "tomorrow at 8:02 AM"],
  ])("is said as %s", (when, text) => {
    expect(expiryText(when.toISOString(), now).replace(/\u202f/g, " ")).toBe(text);
  });
});

describe("handing over an invite", () => {
  const invite = { code: "7K2M-9QXR-4TBN-W8HD", expiresAt: new Date(Date.now() + 86_400_000).toISOString() };

  it("shows a QR code, the link and the code", () => {
    at("https://money.example.com/");
    render(<InviteReady invite={invite} onClose={() => {}} />);
    expect(screen.getByRole("img", { name: /QR code/ })).toBeTruthy();
    expect((screen.getByLabelText("Or send the link") as HTMLInputElement).value).toBe("https://money.example.com/#join=7K2M-9QXR-4TBN-W8HD");
    expect(screen.getByText(/under "I have an invite code"/).textContent).toContain("money.example.com");
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  });

  it("offers Share where the browser has it", () => {
    at("https://money.example.com/");
    const share = vi.fn(async () => {});
    vi.stubGlobal("navigator", { platform: "iPhone", share });
    render(<InviteReady invite={invite} onClose={() => {}} />);
    click("Share");
    expect(share).toHaveBeenCalledWith({ url: "https://money.example.com/#join=7K2M-9QXR-4TBN-W8HD" });
  });

  it("gives no link from an address only this computer can open", () => {
    at("http://localhost:3000/");
    render(<InviteReady invite={invite} onClose={() => {}} />);
    expect(screen.getByText(/only works on this computer/)).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText("7K2M-9QXR", { exact: false })).toBeNull();
  });
});
