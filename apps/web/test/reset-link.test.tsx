// @vitest-environment happy-dom
/** Resetting someone's sign-in: making the link, being told about it, and using it (board People.dc.html). */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Gate } from "../src/Gate.tsx";
import { NeedsHousehold } from "../src/NoHousehold.tsx";
import { PeopleSettings } from "../src/PeopleSettings.tsx";
import { ResetBanner } from "../src/ResetBanner.tsx";
import { SignInSettings } from "../src/SignInSettings.tsx";
import { alsoReset } from "../src/SignIn.tsx";
import { SIGNED_IN_EVENT } from "../src/auth.ts";

const CODE = "ABCDE-12345-ABCDE-12345";
type Call = { url: string; body: any };

function server(answers: Record<string, [number, unknown]>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url: `${method} ${url}`, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const [status, body] = answers[`${method} ${url}`] ?? [404, { error: "No answer for " + url }];
    return new Response(JSON.stringify(body), { status });
  });
  return calls;
}
const at = (url: string) => (window as unknown as { happyDOM: { setURL: (u: string) => void } }).happyDOM.setURL(url);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const signedOut = { claimed: true, user: null, httpAllowed: false };
const signedIn = { claimed: true, user: { id: "d", name: "Dana" }, httpAllowed: false };
const app = () => render(<Gate>{(u) => <p>The app, {u.name}</p>}</Gate>);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  at("http://localhost/");
});

describe("making a link", () => {
  it("asks first, then hands it over", async () => {
    at("http://gmoney.lan/settings/people");
    const calls = server({
      "GET /api/auth/people": [200, { people: [{ id: "d", name: "Dana", createdAt: "2026-12-21T00:00:00Z", lastSignIn: null, households: 1, you: false }], invites: [] }],
      "GET /api/households": [200, { current: "home", households: [] }],
      "POST /api/auth/people/d/reset": [200, { code: CODE, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }],
    });
    render(<PeopleSettings notify={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Reset sign-in" }));
    expect(screen.getByText(/Using it replaces their password/)).toBeTruthy();
    expect(calls.some((c) => c.url.startsWith("POST"))).toBe(false);
    click("Make the link");
    await screen.findByRole("dialog", { name: "Dana's reset link is ready" });
    expect((screen.getByLabelText("Or send the link") as HTMLInputElement).value).toBe(`http://gmoney.lan/#reset=${CODE}`);
    expect(screen.getByText("Anyone with this can sign in as Dana. Give it only to Dana.")).toBeTruthy();
  });
});

describe("being told", () => {
  it("shows a banner while a link is waiting", async () => {
    server({ "GET /api/auth/status": [200, { ...signedIn, user: { ...signedIn.user, resetLink: { by: "Alex", expiresAt: "" } } }] });
    render(<ResetBanner page="today" />);
    expect((await screen.findByRole("alert")).textContent).toBe("Alex made a link to reset your sign-in. If you didn't ask for it, talk to Alex.");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("looks again on another page, on coming back to the window, and after signing in again", async () => {
    let waiting = false;
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ...signedIn, user: { ...signedIn.user, ...(waiting ? { resetLink: { by: "Alex", expiresAt: "" } } : {}) } })));
    const view = render(<ResetBanner page="/transactions" />);
    for (const again of [() => view.rerender(<ResetBanner page="/accounts/a" />), () => window.dispatchEvent(new Event("focus")), () => window.dispatchEvent(new Event(SIGNED_IN_EVENT))]) {
      waiting = false;
      window.dispatchEvent(new Event("focus"));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      waiting = true;
      again();
      await screen.findByRole("alert");
    }
  });

  it("says it to someone in no household too", async () => {
    server({
      "GET /api/households": [200, { current: null, households: [] }],
      "GET /api/auth/status": [200, { ...signedIn, user: { ...signedIn.user, resetLink: { by: "Alex", expiresAt: "" } } }],
    });
    render(
      <NeedsHousehold>
        <p />
      </NeedsHousehold>,
    );
    expect(await screen.findByText("Alex made a link to reset your sign-in.")).toBeTruthy();
  });

  it("keeps a line in Settings for every link used", async () => {
    server({ "GET /api/auth/methods": [200, { passkeys: [], hasPassword: true, recoveryCodes: { left: 1, total: 1, createdAt: null }, resets: [{ by: "Alex", at: "2026-12-21T21:25:00" }, { by: "Alex", at: "2026-11-01T09:00:00" }] }] });
    render(<SignInSettings notify={() => {}} />);
    await screen.findByText("Alex reset your sign-in on 12/21/2026 9:25 PM.");
    expect(screen.getByText("Alex reset your sign-in on 11/01/2026 9:00 AM.")).toBeTruthy();
  });

  it("names the other uses of the last 30 days, not the one just made or older ones", () => {
    const now = new Date("2026-12-21T20:00:00");
    const resets = ["2026-12-21T19:59:00", "2026-12-21T18:02:00", "2026-10-01T10:00:00"].map((t) => ({ at: t }));
    expect(alsoReset(resets, now)).toBe("Your sign-in was also reset today at 6:02 PM.");
    expect(alsoReset(resets.slice(0, 1), now)).toBeUndefined();
  });
});

describe("opening the link", () => {
  it("fills the code in, and once used drops it and says what else happened", async () => {
    at(`http://localhost/#reset=${CODE}`);
    const calls = server({
      "GET /api/auth/status": [200, signedOut],
      "POST /api/auth/setup/check": [200, { ticket: "t", purpose: "reset", via: "reset", name: "Dana" }],
      "POST /api/auth/setup/password": [200, { ok: true, recoveryCodes: ["AAAAA-BBBBB"] }],
      "GET /api/auth/methods": [200, { resets: [{ by: "Alex", at: new Date().toISOString() }, { by: "Alex", at: new Date(Date.now() - 60_000).toISOString() }] }],
    });
    app();
    expect(((await screen.findByLabelText("Recovery or reset code")) as HTMLInputElement).value).toBe(CODE);
    click("Continue");
    await screen.findByRole("heading", { name: "Welcome back, Dana" });
    expect(screen.getByText(/Afterwards, remove any passkey you don't trust in Settings/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: "a long enough one" } });
    click("Create with a password");
    await screen.findByText(/Your sign-in was also reset/);
    expect(window.location.hash).toBe("");
    expect(calls.find((c) => c.url === "POST /api/auth/setup/check")!.body).toEqual({ code: CODE });
  });

  const arrive = (hash: string) => {
    at(`http://localhost/${hash}`);
    window.dispatchEvent(new Event("hashchange"));
  };
  const invited = [200, { ticket: "t", purpose: "invite", invitedBy: "Alex" }] as [number, unknown];

  it("replaces an invite screen already open", async () => {
    at("http://localhost/#join=ABCD");
    server({ "GET /api/auth/status": [200, signedOut], "POST /api/auth/setup/check": invited });
    app();
    await screen.findByRole("heading", { name: "You're invited" });
    arrive(`#reset=${CODE}`);
    await screen.findByLabelText("Recovery or reset code");
  });

  it("forgets a reset link that an invite replaced, so it doesn't come back after joining", async () => {
    at(`http://localhost/#reset=${CODE}`);
    let status: unknown = signedOut;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/api/auth/status") return new Response(JSON.stringify(status));
      if (url === "/api/auth/setup/check") return new Response(JSON.stringify(invited[1]));
      status = signedIn;
      return new Response(JSON.stringify({ ok: true }));
    });
    app();
    await screen.findByLabelText("Recovery or reset code");
    arrive("#join=ABCD");
    fireEvent.change(await screen.findByLabelText(/Your name/), { target: { value: "Dana" } });
    fireEvent.change(screen.getByLabelText(/Password/), { target: { value: "a long enough one" } });
    click("Create with a password");
    await screen.findByText("The app, Dana");
  });

  it("asks someone signed in to sign out first, without using it", async () => {
    at(`http://localhost/#reset=${CODE}`);
    const calls = server({ "GET /api/auth/status": [200, signedIn] });
    app();
    await screen.findByRole("heading", { name: "This link resets a sign-in" });
    click("Go back to gmoney");
    await screen.findByText("The app, Dana");
    expect(window.location.hash).toBe("");
    await waitFor(() => expect(calls.every((c) => c.url === "GET /api/auth/status")).toBe(true));
  });
});
