// @vitest-environment happy-dom
/** Joining by invite (board Join.dc.html) and the screen for someone who has no household yet. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Gate } from "../src/Gate.tsx";
import { NeedsHousehold } from "../src/NoHousehold.tsx";
import { api, seenHousehold } from "../src/api.ts";
import { UserContext, notifySignedOut } from "../src/auth.ts";

type Answer = [status: number, body: unknown];
/** A server that answers by path; `signedIn` flips when an account is made or someone signs out. */
function server(over: Record<string, Answer> = {}, signedIn: { name: string } | null = null) {
  let user = signedIn && { id: "u1", ...signedIn };
  const calls: string[] = [];
  const answers: Record<string, Answer> = {
    "/api/auth/setup/check": [200, { ticket: "t", purpose: "invite", invitedBy: "Alex", household: { name: "Home", role: "member" } }],
    "/api/auth/setup/password": [200, { ok: true, recoveryCodes: ["AAAAA-BBBBB"] }],
    "/api/auth/signout": [200, { ok: true }],
    ...over,
  };
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    if (url === "/api/auth/status") return new Response(JSON.stringify({ claimed: true, user, httpAllowed: false }));
    const [status, body] = answers[url] ?? [404, { error: "No answer for " + url }];
    if (status === 200 && url === "/api/auth/setup/password") user = { id: "u2", name: "Dana" };
    if (url === "/api/auth/signout") user = null;
    return new Response(JSON.stringify(body), { status });
  });
  return calls;
}
const open = (hash: string) => {
  history.replaceState(null, "", "/" + hash);
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PublicKeyCredential", undefined);
  render(<Gate>{(user, joined) => <p>app for {user.name}, joined {joined}</p>}</Gate>);
};
const fill = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const create = async () => {
  await screen.findByRole("heading", { name: "You're invited" });
  fill(/Your name/, "Dana");
  fill(/Password/, "four plain river stones");
  click("Create with a password");
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, "", "/");
});

describe("an invite link", () => {
  it("names who invited you to what, then saves recovery codes and opens the app", async () => {
    server();
    open("#join=7K2M-9QXR-4TBN-W8HD");
    await screen.findByText("Home");
    expect(screen.getByText(/Alex invited you to share the household/)).toBeTruthy();
    await create();
    await screen.findByText("AAAAA-BBBBB");
    // The invite is spent: a reload over the codes must not offer it again.
    expect(location.hash).toBe("");
    fireEvent.click(screen.getByLabelText(/saved/i));
    click("Continue");
    expect(await screen.findByText("app for Dana, joined Home")).toBeTruthy();
  });

  it("says when the name is taken and keeps the invite", async () => {
    server({ "/api/auth/setup/password": [409, { code: "name_taken", error: "Someone here already has that name." }] });
    open("#join=abc");
    await create();
    expect(await screen.findByText("Someone here already uses that name. Pick another.")).toBeTruthy();
    expect(location.hash).toBe("#join=abc");
  });

  it("that no longer works has its own screen, with a way to sign in or type another", async () => {
    server({ "/api/auth/setup/check": [400, { code: "bad_code", error: "That invite doesn't work any more. Ask for a new one." }] });
    open("#join=old");
    await screen.findByRole("heading", { name: "That invite doesn't work any more" });
    click("Enter a different code");
    expect((screen.getByLabelText(/Invite code/) as HTMLInputElement).value).toBe("");
    click("Back to sign in");
    await screen.findByRole("heading", { name: "Welcome back" });
    expect(location.hash).toBe("");
  });

  it("asks someone who is signed in to choose, without spending it", async () => {
    const calls = server({}, { name: "Alex" });
    open("#join=abc");
    await screen.findByRole("heading", { name: "This invite is for someone new" });
    expect(calls).not.toContain("/api/auth/setup/check");
    click("Sign out and use it");
    await screen.findByRole("heading", { name: "You're invited" });
  });

  it("forgets the household of the account it signs out of", async () => {
    server({ "/api/households": [200, { current: "home", households: [] }] }, { name: "Alex" });
    const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
    await api.households();
    open("#join=abc");
    fireEvent.click(await screen.findByRole("button", { name: "Sign out and use it" }));
    await create();
    // The new person's page takes their own household, with no refusal or extra reload.
    seenHousehold("cabin");
    expect(reload).not.toHaveBeenCalled();
  });

  it("opened over a session that had ended leaves no sign-in screen over the new account", async () => {
    server({ "/api/auth/signout": [401, { code: "signed_out", error: "You're signed out." }] }, { name: "Alex" });
    open("");
    await screen.findByText(/app for Alex/);
    act(() => notifySignedOut());
    // A locked dialog, so it's over any other that was open.
    expect((await screen.findByRole("heading", { name: "You were signed out" })).closest("dialog")?.open).toBe(true);
    history.replaceState(null, "", "/#join=abc");
    act(() => void window.dispatchEvent(new HashChangeEvent("hashchange")));
    fireEvent.click(await screen.findByRole("button", { name: "Sign out and use it" }));
    await create();
    fireEvent.click(await screen.findByLabelText(/saved these codes/));
    click("Continue");
    await screen.findByText(/app for Dana/);
    expect(screen.queryByRole("heading", { name: "You were signed out" })).toBeNull();
  });

  it("can be turned down by someone who is signed in", async () => {
    server({}, { name: "Alex" });
    open("#join=abc");
    await screen.findByRole("heading", { name: "This invite is for someone new" });
    click("Go back to gmoney");
    expect(await screen.findByText(/app for Alex/)).toBeTruthy();
    expect(location.hash).toBe("");
  });
});

describe("a typed code", () => {
  it("is reached from the sign-in page, and a wrong one stays to be fixed", async () => {
    server({ "/api/auth/setup/check": [400, { code: "bad_code", error: "That invite doesn't work any more. Ask for a new one." }] });
    open("");
    fireEvent.click(await screen.findByRole("button", { name: "I have an invite code" }));
    fill(/Invite code/, "nope");
    click("Continue");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((screen.getByLabelText(/Invite code/) as HTMLInputElement).value).toBe("nope");
  });
});

describe("someone in no household", () => {
  const start = (households: unknown[]) => {
    const calls = server({ "/api/households": [200, { current: null, households }] });
    render(
      <UserContext.Provider value={{ id: "u2", name: "Sam" }}>
        <NeedsHousehold>
          <p>the app</p>
        </NeedsHousehold>
      </UserContext.Provider>,
    );
    return calls;
  };

  it("starts one, with a name filled in", async () => {
    start([]);
    await screen.findByRole("heading", { name: "Start your own household" });
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Sam's money");
    expect(screen.queryByText("the app")).toBeNull();
  });

  it("creates it and loads the app again", async () => {
    const reload = vi.fn();
    const calls = start([]);
    vi.spyOn(window.location, "reload").mockImplementation(reload);
    fireEvent.click(await screen.findByRole("button", { name: "Create household" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(calls.filter((c) => c === "/api/households")).toHaveLength(2);
  });

  it("says why a name is refused", async () => {
    start([]);
    await screen.findByRole("heading", { name: "Start your own household" });
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ code: "name_taken", error: "You already have a household with that name." }), { status: 409 }));
    click("Create household");
    expect((await screen.findByRole("alert")).textContent).toBe("You already have a household with that name.");
  });

  it("is not shown to someone who has one", async () => {
    start([{ id: "home" }]);
    await waitFor(() => expect(screen.getByText("the app")).toBeTruthy());
  });
});
