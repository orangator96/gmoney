// A reset link removes every way in. Nothing that was still being checked when it was used may give one back.
import { argon2Sync, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import { hashPassword } from "../src/auth/passwords.ts";
import { SESSION_COOKIE } from "../src/auth/session.ts";
import { ORIGIN, signedInApp } from "./helpers/auth.ts";

vi.mock("@simplewebauthn/server", async (orig) => ({
  ...(await orig<typeof import("@simplewebauthn/server")>()),
  verifyRegistrationResponse: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));
vi.mock("../src/auth/passwords.ts", async (orig) => {
  const real = await orig<typeof import("../src/auth/passwords.ts")>();
  return { ...real, hashPassword: vi.fn(real.hashPassword) };
});
afterEach(() => vi.restoreAllMocks());

const PASSWORD = "three plain river stones";
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64").replace(/=+$/, "");
/** A stored hash with weaker parameters than today's, so signing in with it rehashes. */
function weakHash(password: string) {
  const salt = randomBytes(16);
  const tag = argon2Sync("argon2id", { message: Buffer.from(password), nonce: salt, parallelism: 1, tagLength: 32, memory: 4096, passes: 1 });
  return `$argon2id$v=19$m=4096,t=1,p=1$${b64(salt)}$${b64(tag)}`;
}

function setup() {
  const h = signedInApp();
  const robin = "robin-id";
  const { code } = h.users.createInvite(h.owner.id, {});
  h.users.useInvite(code, "Robin", { passwordHash: weakHash(PASSWORD) }, new Date(), robin);
  h.users.createSession("robin-session", robin, { remember: true, cookieSecure: false });
  const cookie = `${SESSION_COOKIE}=robin-session`;
  const send = (path: string, body: unknown) =>
    h.app.request(path, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", cookie }, body: JSON.stringify(body) });
  /** The server owner makes a link and it is used, all at once. */
  const reset = () => void h.users.useResetCode(h.users.createResetLink(h.owner.id, robin).code);
  const passkey = { id: "key-1", publicKey: new Uint8Array([1]), counter: 0, rpId: "localhost", label: "Laptop" };
  return { ...h, ownerCookie: h.cookie(), robin, cookie, send, reset, passkey };
}

describe("a reset used while something else is being checked", () => {
  it("is not undone by the rehash of an old password", async () => {
    const t = setup();
    const chosen = weakHash("the one they just chose");
    const real = vi.mocked(hashPassword).getMockImplementation()!;
    vi.mocked(hashPassword).mockImplementationOnce(async (pw) => {
      t.reset();
      t.users.setPassword(t.robin, chosen);
      return real(pw);
    });
    expect((await t.send("/auth/password", { name: "Robin", password: PASSWORD })).status).toBe(401);
    expect(t.users.passwordHash(t.robin)).toBe(chosen);
  });

  it("opens no session for a passkey it removed", async () => {
    const t = setup();
    t.users.addPasskey(t.robin, t.passkey);
    const { challengeId } = (await (await t.send("/auth/passkey/options", {})).json()) as any;
    vi.mocked(verifyAuthenticationResponse).mockImplementationOnce(async () => {
      t.reset();
      return { verified: true, authenticationInfo: { newCounter: 1 } } as any;
    });
    expect((await t.send("/auth/passkey/verify", { challengeId, response: { id: "key-1" } })).status).toBe(401);
  });

  it("adds no passkey for the session it ended", async () => {
    const t = setup();
    const { challengeId } = (await (await t.send("/auth/passkeys/options", {})).json()) as any;
    vi.mocked(verifyRegistrationResponse).mockImplementationOnce(async () => {
      t.reset();
      return { verified: true, registrationInfo: { credential: { id: "new-key", publicKey: new Uint8Array([1]), counter: 0 }, credentialDeviceType: "multiDevice", credentialBackedUp: true } } as any;
    });
    expect((await t.send("/auth/passkeys", { challengeId, response: { id: "new-key" } })).status).toBe(401);
    expect(t.users.passkeys(t.robin)).toEqual([]);
  });

  it("makes no token for the session it ended", async () => {
    const t = setup();
    const text = new TextEncoder().encode(JSON.stringify({ name: "Script", scope: "read", householdId: null }));
    // The body arrives after the session was checked.
    const body = new ReadableStream({ pull: (c) => (t.reset(), c.enqueue(text), c.close()) }, { highWaterMark: 0 });
    const res = await t.app.request("/auth/tokens", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", "content-length": String(text.length), cookie: t.cookie }, body, duplex: "half" } as RequestInit);
    expect(res.status).toBe(401);
    expect(t.users.tokens(t.robin)).toEqual([]);
  });
});

describe("a reset link", () => {
  it("isn't made over plain HTTP to a public address", async () => {
    const t = setup();
    const res = await t.app.request(`http://money.example.com/auth/people/${t.robin}/reset`, { method: "POST", headers: { origin: "http://money.example.com", cookie: t.ownerCookie } });
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).code).toBe("insecure");
  });

  it("stops being announced when it expires", () => {
    const t = setup();
    t.users.createResetLink(t.owner.id, t.robin, new Date(Date.now() - 2 * 3_600_000));
    expect(t.users.pendingResetLink(t.robin)).toBeUndefined();
  });
});
