// @vitest-environment happy-dom
/** Passkeys are offered only where they can work, and the sign-in screens say why when they aren't. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Setup, SignIn } from "../src/SignIn.tsx";
import { SignInSettings } from "../src/SignInSettings.tsx";
import type { Methods } from "../src/auth.ts";

const browser = (secure: boolean, webauthn = true) => {
  vi.stubGlobal("isSecureContext", secure);
  vi.stubGlobal("PublicKeyCredential", webauthn ? class {} : undefined);
};
const signIn = () => render(<SignIn onDone={() => {}} onReset={() => {}} />);
const settings = async () => {
  const methods: Methods = { passkeys: [], hasPassword: true, recoveryCodes: { left: 0, total: 0, createdAt: null }, resets: [] };
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(methods)));
  render(<SignInSettings notify={() => {}} />);
  await screen.findByRole("heading", { name: "Passkeys" });
};
const owner = async () => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ticket: "t", purpose: "claim" })));
  render(<Setup mode="claim" open onDone={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Get started" }));
  await screen.findByRole("heading", { name: "Who's the owner?" });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Before the app, plain HTTP goes unmentioned (Settings says it); a browser that lacks passkeys is still said. */
const expectNote = (why: string, secure: boolean) => expect(screen.queryByText(why) !== null).toBe(secure);

describe.each([
  ["plain HTTP", false, true, "Passkeys need HTTPS."],
  ["a browser without passkeys", true, false, "This browser doesn't support passkeys."],
])("on %s", (_, secure, webauthn, why) => {
  it("sign-in offers only a password", () => {
    browser(secure, webauthn);
    signIn();
    expect(screen.queryByRole("button", { name: /passkey/i })).toBeNull();
    expectNote(why, secure);
    expect(screen.getByLabelText("Password")).toBeTruthy();
  });

  it("creating the owner offers only a password", async () => {
    browser(secure, webauthn);
    await owner();
    expect(screen.queryByRole("button", { name: /passkey/i })).toBeNull();
    expectNote(why, secure);
  });

  it("Settings offers no passkey to add and says why", async () => {
    browser(secure, webauthn);
    await settings();
    expect(screen.queryByRole("button", { name: "Add a passkey" })).toBeNull();
    expect(screen.getByText(why, { exact: false })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /passkey/i })).toBeNull();
    // Only an insecure page is fixed by opening gmoney another way.
    expect(screen.queryByText(/Open gmoney over HTTPS/) === null).toBe(secure);
  });
});

describe("over HTTPS or at localhost", () => {
  it("sign-in and owner setup offer a passkey, with no note", async () => {
    browser(true);
    signIn();
    expect(screen.getByRole("button", { name: "Sign in with a passkey" })).toBeTruthy();
    expect(screen.queryByText(/Passkeys need HTTPS/)).toBeNull();
    cleanup();
    await owner();
    expect(screen.getByRole("button", { name: /Use a passkey/ })).toBeTruthy();
  });

  it("Settings offers to add one", async () => {
    browser(true);
    await settings();
    expect(screen.getByRole("button", { name: "Add a passkey" })).toBeTruthy();
    expect(screen.getByText("Your only way to sign in")).toBeTruthy();
  });
});
