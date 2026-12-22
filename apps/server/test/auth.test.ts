import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../src/auth/passwords.ts";
import { Claim } from "../src/auth/claim.ts";
import { SESSION_COOKIE } from "../src/auth/session.ts";
import { freshApp, signedInApp, ORIGIN } from "./helpers/auth.ts";

vi.mock("@simplewebauthn/server", async (orig) => ({
  ...(await orig<typeof import("@simplewebauthn/server")>()),
  verifyRegistrationResponse: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));
import { verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";

const ENV_KEYS = ["GMONEY_TRUST_PROXY", "GMONEY_ALLOW_HTTP", "GMONEY_ORIGINS"];
const saved: Record<string, string | undefined> = {};
beforeEach(() => ENV_KEYS.forEach((k) => ((saved[k] = process.env[k]), delete process.env[k])));
afterEach(() => {
  vi.useRealTimers();
  ENV_KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])));
});

const PW = "three plain river stones";
const codeFrom = (lines: string[]) => lines.join("\n").match(/([0-9A-Z]{4}-){3}[0-9A-Z]{4}/)![0];
const cookies = (res: Response) => res.headers.getSetCookie();
const sessionCookie = (res: Response) => cookies(res).find((c) => c.startsWith(`${SESSION_COOKIE}=`));

async function claimed(env: Record<string, string | undefined> = {}) {
  const h = freshApp({ env });
  const lines: string[] = [];
  h.claim.announce((l) => lines.push(l));
  const code = env.GMONEY_CLAIM_CODE ?? codeFrom(lines);
  const check = await (await h.post("/auth/setup/check", { code })).json();
  const res = await h.post("/auth/setup/password", { ticket: check.ticket, name: "Alex", password: PW, remember: true });
  return { h, code, lines, res };
}

describe("claim", () => {
  it("logs a generated code, claiming signs the owner in, and a second claim is 409", async () => {
    const { h, code, res } = await claimed();
    expect(res.status).toBe(200);
    expect(sessionCookie(res)).toBeTruthy();
    expect(h.users.hasOwner()).toBe(true);
    expect(await (await h.call("/auth/status")).json()).toMatchObject({ claimed: true, user: null });
    // Same code again (even lowercased, without dashes): refused
    const again = await h.post("/auth/setup/check", { code: code.toLowerCase().replace(/-/g, "") });
    expect(again.status).toBe(409);
    // Someone who got a ticket before the claim also loses
    expect((await h.post("/auth/setup/password", { ticket: "gone", name: "Sam", password: PW })).status).toBe(400);
  });

  it("two tickets at once: the second claim gets 409 already_claimed", async () => {
    const h = freshApp();
    const lines: string[] = [];
    h.claim.announce((l) => lines.push(l));
    const code = codeFrom(lines);
    const t1 = (await (await h.post("/auth/setup/check", { code })).json()).ticket;
    const t2 = (await (await h.post("/auth/setup/check", { code })).json()).ticket;
    expect((await h.post("/auth/setup/password", { ticket: t1, name: "Alex", password: PW })).status).toBe(200);
    const second = await h.post("/auth/setup/password", { ticket: t2, name: "Sam", password: PW });
    expect(second.status).toBe(409);
    expect((await second.json()).code).toBe("already_claimed");
  });

  it("uses GMONEY_CLAIM_CODE when it is long enough, and says it can go once there is an owner", async () => {
    const env = { GMONEY_CLAIM_CODE: "a chosen claim code" };
    const { h, lines } = await claimed(env);
    expect(lines.join("\n")).not.toContain(env.GMONEY_CLAIM_CODE);
    const after: string[] = [];
    new Claim(h.users, env).announce((l) => after.push(l));
    expect(after.join("\n")).toMatch(/still set but this server already has an owner/);
    expect(after.join("\n")).not.toContain(env.GMONEY_CLAIM_CODE);
    expect((await h.post("/auth/setup/check", { code: env.GMONEY_CLAIM_CODE })).status).toBe(409);
  });

  it("ignores a short GMONEY_CLAIM_CODE, never logs it, and generates one", async () => {
    const h = freshApp({ env: { GMONEY_CLAIM_CODE: "short" } });
    const lines: string[] = [];
    h.claim.announce((l) => lines.push(l));
    const log = vi.spyOn(console, "log");
    expect(lines.join("\n")).toMatch(/shorter than 12/);
    expect(lines.join("\n")).not.toMatch(/short(?!er)/);
    expect((await h.post("/auth/setup/check", { code: "short" })).status).toBe(400);
    expect((await h.post("/auth/setup/check", { code: codeFrom(lines) })).status).toBe(200);
    log.mockRestore();
  });

  it("takes a short password (no strength rule), refuses an empty one, and bad names", async () => {
    const h = freshApp();
    const lines: string[] = [];
    h.claim.announce((l) => lines.push(l));
    const { ticket } = await (await h.post("/auth/setup/check", { code: codeFrom(lines) })).json();
    const empty = await h.post("/auth/setup/password", { ticket, name: "Alex", password: "" });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toMatchObject({ code: "weak_password" });
    expect((await (await h.post("/auth/setup/password", { ticket, name: "", password: PW })).json()).code).toBe("bad_name");
    expect(h.users.hasOwner()).toBe(false);
    const numeric = await h.post("/auth/setup/password", { ticket, name: "Alex", password: 1234 });
    expect(numeric.status).toBe(200); // a number is read as text, never a 500
    expect((await h.post("/auth/password", { name: "Alex", password: "1234" })).status).toBe(200);
  });

  it("the password that was checked is the one hashed, even when the body sends an array", async () => {
    const h = freshApp();
    const lines: string[] = [];
    h.claim.announce((l) => lines.push(l));
    const { ticket } = await (await h.post("/auth/setup/check", { code: codeFrom(lines) })).json();
    expect((await h.post("/auth/setup/password", { ticket, name: "Alex", password: [PW] })).status).toBe(200);
    expect((await h.post("/auth/password", { name: "Alex", password: PW })).status).toBe(200);
  });

  it("the session cookie is Secure only over HTTPS, not on http://localhost", async () => {
    const { res } = await claimed();
    expect(sessionCookie(res)).not.toMatch(/;\s*Secure/i);
    const h = freshApp();
    const lines: string[] = [];
    h.claim.announce((l) => lines.push(l));
    const https = { origin: "https://localhost" };
    const { ticket } = await (await h.call("http://localhost/auth/setup/check", { method: "POST", body: JSON.stringify({ code: codeFrom(lines) }), headers: https })).json();
    const r = await h.call("http://localhost/auth/setup/password", { method: "POST", body: JSON.stringify({ ticket, name: "Alex", password: PW }), headers: https });
    expect(r.status).toBe(200);
    expect(sessionCookie(r)).toMatch(/;\s*Secure/i);
  });

  it("sign-in never hashes a password over the longest allowed, and huge bodies are 413", async () => {
    const { h } = await claimed();
    expect((await h.post("/auth/password", { name: "Alex", password: "x".repeat(300) })).status).toBe(401);
    expect((await h.post("/auth/password", { name: "Alex", password: "x".repeat(70 * 1024) })).status).toBe(413);
  });
});

describe("claiming without a code", () => {
  // Tests have no socket, so the connection comes from X-Forwarded-For with GMONEY_TRUST_PROXY=1.
  const from = (ip: string, origin = "http://homeserver:3000", extra: Record<string, string> = {}) => ({ "x-forwarded-for": ip, origin, host: new URL(origin).host, ...extra });
  const open = (h: ReturnType<typeof freshApp>, headers: Record<string, string>) => h.call(`${headers.origin}/auth/setup/open`, { method: "POST", body: "{}", headers });
  const status = async (h: ReturnType<typeof freshApp>, headers: Record<string, string>) => (await (await h.call(`${headers.origin}/auth/status`, { headers })).json()).claimOpen;

  it("no GMONEY_CLAIM_CODE: the first visit from the home network or a tailnet creates the owner with no code", async () => {
    process.env.GMONEY_TRUST_PROXY = "1";
    const h = freshApp();
    for (const [ip, origin] of [["192.168.1.10", "http://homeserver:3000"], ["100.101.1.2", "http://nas.tail1234.ts.net:3000"], ["127.0.0.1", "http://localhost:3000"]] as const)
      expect(await status(h, from(ip, origin)), ip).toBe(true);
    const hd = from("100.101.1.2", "http://nas.tail1234.ts.net:3000");
    const r = await open(h, hd);
    expect(r.status).toBe(200);
    const { ticket } = await r.json();
    const made = await h.call(`${hd.origin}/auth/setup/password`, { method: "POST", body: JSON.stringify({ ticket, name: "Alex", password: PW }), headers: hd });
    expect(made.status).toBe(200);
    expect(h.users.hasOwner()).toBe(true);
    expect((await open(h, hd)).status).toBe(409);
    expect(await status(h, hd)).toBe(false);
  });

  it("still needs the code from a public connection, a public address, Tailscale Funnel, or an unknown connection", async () => {
    const h = freshApp();
    expect((await open(h, from("192.168.1.10"))).status).toBe(403); // proxy headers not trusted: the connection is unknown
    process.env.GMONEY_TRUST_PROXY = "1";
    const forgedOrigin = { ...from("192.168.1.10", "http://homeserver"), host: "money.example.com", "sec-fetch-site": "same-origin" };
    const forgedFwdHost = { ...from("192.168.1.10", "http://homeserver"), "x-forwarded-host": "money.example.com" };
    for (const hd of [from("8.8.8.8"), from("192.168.1.10", "http://money.example.com"), forgedOrigin, forgedFwdHost, from("127.0.0.1", "http://nas.tail1234.ts.net", { "tailscale-funnel-request": "?1" })]) {
      expect(await status(h, hd)).toBe(false);
      const r = await open(h, hd);
      expect(r.status).toBe(403);
      expect(["code_required", "bad_origin"]).toContain((await r.json()).code);
    }
    expect(h.users.hasOwner()).toBe(false);
  });

  it("GMONEY_CLAIM_CODE set, even a short one: the code is always required", async () => {
    process.env.GMONEY_TRUST_PROXY = "1";
    for (const code of ["a-long-claim-code-1234", "short"]) {
      const h = freshApp({ env: { GMONEY_CLAIM_CODE: code } });
      expect(await status(h, from("192.168.1.10"))).toBe(false);
      expect((await open(h, from("192.168.1.10"))).status).toBe(403);
    }
  });
});

describe("rate limits", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));

  it("wrong setup codes: 5 per IP per 15 minutes, 429 with Retry-After, and 20 in total", async () => {
    process.env.GMONEY_TRUST_PROXY = "1";
    const h = freshApp();
    h.claim.announce(() => {});
    const bad = (ip: string) => h.post("/auth/setup/check", { code: "nope" }, { "x-forwarded-for": ip });
    for (let i = 0; i < 5; i++) expect((await bad("1.1.1.1")).status).toBe(400);
    const limited = await bad("1.1.1.1");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await bad("2.2.2.2")).status).toBe(400);
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1000);
    expect((await bad("1.1.1.1")).status).toBe(400);
    // 20 in total within the hour closes setup for everyone
    for (const ip of ["3.3.3.3", "4.4.4.4", "5.5.5.5", "6.6.6.6"]) for (let i = 0; i < 4; i++) await bad(ip);
    expect((await bad("7.7.7.7")).status).toBe(429);
  });

  it("password sign-in: 10 per name, 20 per IP; a success clears them", async () => {
    process.env.GMONEY_TRUST_PROXY = "1";
    const h = signedInApp();
    h.users.setPassword(h.owner.id, await hashPassword(PW));
    const attempt = (name: string, password: string, ip = "9.9.9.9") => h.req("/auth/password", { method: "POST", body: JSON.stringify({ name, password }), headers: { "x-forwarded-for": ip, cookie: "" } });
    for (let i = 0; i < 9; i++) expect((await attempt("Alex", "wrong wrong wrong")).status).toBe(401);
    expect((await attempt("alex", PW)).status).toBe(200); // success clears the name's failures
    for (let i = 0; i < 10; i++) expect((await attempt("Alex", "wrong wrong wrong")).status).toBe(401);
    const limited = await attempt("Alex", PW);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    // 20 failures per IP across names
    for (let i = 0; i < 20; i++) await attempt(`nobody${i}`, "wrong wrong wrong", "8.8.8.8");
    expect((await attempt("nobody-new", "x", "8.8.8.8")).status).toBe(429);
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect((await attempt("Alex", PW)).status).toBe(200);
  });

  it("passkey verify: 20 failures per IP", async () => {
    const h = signedInApp();
    const opts = async () => (await (await h.req("/auth/passkey/options", { method: "POST", body: "{}", headers: { cookie: "" } })).json()).challengeId;
    for (let i = 0; i < 20; i++) {
      const r = await h.req("/auth/passkey/verify", { method: "POST", body: JSON.stringify({ challengeId: await opts(), response: { id: "unknown" } }), headers: { cookie: "" } });
      expect(r.status).toBe(401);
    }
    const r = await h.req("/auth/passkey/verify", { method: "POST", body: JSON.stringify({ challengeId: await opts(), response: { id: "unknown" } }), headers: { cookie: "" } });
    expect(r.status).toBe(429);
  });

  it("passkey options: 30 per minute per IP", async () => {
    const h = freshApp();
    for (let i = 0; i < 30; i++) expect((await h.post("/auth/passkey/options", {})).status).toBe(200);
    expect((await h.post("/auth/passkey/options", {})).status).toBe(429);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await h.post("/auth/passkey/options", {})).status).toBe(200);
  });
});

describe("sessions", () => {
  const signIn = (h: ReturnType<typeof signedInApp>, remember: boolean) =>
    h.req("/auth/password", { method: "POST", body: JSON.stringify({ name: "Alex", password: PW, remember }), headers: { cookie: "" } });
  const cookieOf = (res: Response) => sessionCookie(res)!.split(";")[0]!;

  it("remembered: Max-Age 90 days, renewed after a day; plain: no Max-Age, refused 12 hours after last use", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = signedInApp();
    h.users.setPassword(h.owner.id, await hashPassword(PW));
    const a = await signIn(h, true);
    expect(sessionCookie(a)).toContain("Max-Age=7776000");
    expect(sessionCookie(a)).toContain("HttpOnly");
    expect(sessionCookie(a)).toContain("SameSite=Lax");
    const b = await signIn(h, false);
    expect(sessionCookie(b)).not.toContain("Max-Age");
    const call = (c: string, path = "/state") => h.req(path, { headers: { cookie: c } });

    // Only the token's hash is stored
    const rows = h.users.db.prepare("SELECT token_hash FROM sessions").all() as { token_hash: string }[];
    expect(rows.some((r) => cookieOf(a).includes(r.token_hash))).toBe(false);

    const t0 = Date.now();
    vi.setSystemTime(t0 + 3_600_000);
    const soon = await call(cookieOf(a), "/auth/status");
    expect(sessionCookie(soon)).toBeUndefined(); // not yet a day
    vi.setSystemTime(t0 + 25 * 3_600_000);
    const later = await call(cookieOf(a), "/auth/status");
    expect(sessionCookie(later)).toContain("Max-Age=7776000");

    // plain: used at +10h, still fine at +21h (12h after last use), refused at +34h
    vi.setSystemTime(t0 + 10 * 3_600_000);
    expect((await call(cookieOf(b))).status).toBe(200);
    vi.setSystemTime(t0 + 21 * 3_600_000);
    expect((await call(cookieOf(b))).status).toBe(200);
    vi.setSystemTime(t0 + 34 * 3_600_000);
    const gone = await call(cookieOf(b));
    expect(gone.status).toBe(401);
    expect((await gone.json()).code).toBe("signed_out");
  });

  it("sign out ends the session; a password change ends the other sessions but not this one", async () => {
    const h = signedInApp();
    h.users.setPassword(h.owner.id, await hashPassword(PW));
    const a = cookieOf(await signIn(h, true));
    const b = cookieOf(await signIn(h, true));
    const put = await h.req("/auth/password", { method: "PUT", body: JSON.stringify({ current: PW, password: "another plain river stone" }), headers: { cookie: a } });
    expect(put.status).toBe(200);
    expect((await h.req("/state", { headers: { cookie: a } })).status).toBe(200);
    expect((await h.req("/state", { headers: { cookie: b } })).status).toBe(401);
    expect((await h.req("/auth/password", { method: "PUT", body: JSON.stringify({ current: "wrong wrong wrong", password: "yet another river" }), headers: { cookie: a } })).status).toBe(401);
    expect((await h.req("/auth/signout", { method: "POST", headers: { cookie: a } })).status).toBe(200);
    expect((await h.req("/state", { headers: { cookie: a } })).status).toBe(401);
  });

  it("every sign-in makes a new token", async () => {
    const h = signedInApp();
    h.users.setPassword(h.owner.id, await hashPassword(PW));
    expect(cookieOf(await signIn(h, true))).not.toBe(cookieOf(await signIn(h, true)));
  });
});

describe("origin and secure connections", () => {
  const LAN = "http://192.168.1.5:3000";
  const post = (h: ReturnType<typeof freshApp>, url: string, headers: Record<string, string>, body: unknown = {}) =>
    h.app.request(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });
  const setup = () => freshApp();

  it("cross-site, mismatched and missing origin information are 403 bad_origin", async () => {
    const h = setup();
    const url = `${LAN}/auth/setup/check`;
    const hdr = { host: "192.168.1.5:3000" };
    process.env.GMONEY_ALLOW_HTTP = "1";
    expect((await post(h, url, { ...hdr, "sec-fetch-site": "cross-site", origin: LAN })).status).toBe(403);
    expect((await post(h, url, { ...hdr, "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await post(h, url, { ...hdr, origin: "http://evil.example" })).status).toBe(403);
    const none = await post(h, url, hdr);
    expect(none.status).toBe(403);
    expect((await none.json()).error).toMatch(/GMONEY_ORIGINS/);
    // same-origin passes (the wrong code is a 400, not a 403)
    expect((await post(h, url, { ...hdr, "sec-fetch-site": "same-origin" })).status).toBe(400);
    expect((await post(h, url, { ...hdr, origin: LAN })).status).toBe(400);
    // GET never needs it
    expect((await h.app.request(`${LAN}/auth/status`)).status).toBe(200);
  });

  it("GMONEY_ORIGINS and loopback-to-loopback pass", async () => {
    const h = setup();
    process.env.GMONEY_ALLOW_HTTP = "1";
    const url = "http://gmoney-internal:3000/auth/setup/check";
    expect((await post(h, url, { origin: "https://money.example.ts.net" })).status).toBe(403);
    process.env.GMONEY_ORIGINS = "https://money.example.ts.net, https://other.example";
    expect((await post(h, url, { origin: "https://money.example.ts.net" })).status).toBe(400);
    delete process.env.GMONEY_ORIGINS;
    expect((await post(h, "http://127.0.0.1:3000/auth/setup/check", { origin: "http://localhost:5173" })).status).toBe(400);
  });

  it("X-Forwarded-* is honored only with GMONEY_TRUST_PROXY=1", async () => {
    const h = setup();
    const url = "http://gmoney:3000/auth/setup/check";
    const proxied = { host: "gmoney:3000", origin: "https://money.example.ts.net", "x-forwarded-host": "money.example.ts.net", "x-forwarded-proto": "https" };
    expect((await post(h, url, proxied)).status).toBe(403);
    process.env.GMONEY_TRUST_PROXY = "1";
    expect((await post(h, url, proxied)).status).toBe(400);
  });

  it("password sign-in over plain HTTP to a public address is 403 insecure unless allowed", async () => {
    const h = signedInApp();
    h.users.setPassword(h.owner.id, await hashPassword(PW));
    const PUB = "http://money.example.com";
    const tryIt = (headers: Record<string, string> = {}) =>
      h.app.request(`${PUB}/auth/password`, { method: "POST", body: JSON.stringify({ name: "Alex", password: PW }), headers: { "content-type": "application/json", origin: PUB, host: "money.example.com", ...headers } });
    const refused = await tryIt();
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("insecure");
    expect((await tryIt({ "x-gmoney-allow-http": "1" })).status).toBe(200);
    process.env.GMONEY_ALLOW_HTTP = "1";
    expect((await tryIt()).status).toBe(200);
    delete process.env.GMONEY_ALLOW_HTTP;
    // X-Forwarded-Proto counts only when the proxy is trusted
    expect((await tryIt({ "x-forwarded-proto": "https" })).status).toBe(403);
    process.env.GMONEY_TRUST_PROXY = "1";
    expect((await tryIt({ "x-forwarded-proto": "https" })).status).toBe(200);
  });

  it("plain HTTP on a home network or a tailnet takes a password", async () => {
    const h = signedInApp();
    h.users.setPassword(h.owner.id, await hashPassword(PW));
    for (const host of ["192.168.1.5:3000", "100.101.102.103:3000", "homeserver:3000", "homeserver.tail1234.ts.net:3000", "nas.local:3000"]) {
      const origin = `http://${host}`;
      const headers = { "content-type": "application/json", origin, host };
      const r = await h.app.request(`${origin}/auth/password`, { method: "POST", body: JSON.stringify({ name: "Alex", password: PW }), headers });
      expect(r.status, host).toBe(200);
    }
  });
});

describe("passkeys", () => {
  const regInfo = (id: string) => ({
    verified: true,
    registrationInfo: { credential: { id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ["internal"] }, credentialDeviceType: "multiDevice", credentialBackedUp: true },
  });

  it("stores the origin's hostname as rp_id, updates the counter on sign-in, and keeps the last method", async () => {
    const h = freshApp();
    const lines: string[] = [];
    h.claim.announce((l) => lines.push(l));
    const { ticket } = await (await h.post("/auth/setup/check", { code: codeFrom(lines) })).json();
    const opts = await (await h.post("/auth/setup/passkey/options", { ticket, name: "Alex" })).json();
    expect(opts.options.authenticatorSelection).toMatchObject({ residentKey: "required" });
    expect(opts.options.rp.id).toBe("localhost");
    (verifyRegistrationResponse as any).mockResolvedValue(regInfo("cred-1"));
    const done = await h.post("/auth/setup/passkey/verify", { ticket, challengeId: opts.challengeId, response: { id: "cred-1" }, remember: false, label: "Laptop" });
    expect(done.status).toBe(200);
    const owner = h.users.owner()!;
    expect(h.users.passkey("cred-1")).toMatchObject({ rpId: "localhost", userId: owner.id, label: "Laptop", counter: 0 });
    // a challenge is good once
    expect((await h.post("/auth/setup/passkey/verify", { ticket, challengeId: opts.challengeId, response: { id: "cred-1" } })).status).toBe(400);
    const cookie = sessionCookie(done)!.split(";")[0]!;
    const signed = (path: string, init: RequestInit = {}) => h.call(path, { ...init, headers: { cookie, ...(init.headers as any) } });

    // the last method can't go
    const last = await signed("/auth/passkeys/cred-1", { method: "DELETE" });
    expect(last.status).toBe(409);
    expect((await last.json()).code).toBe("last_method");

    // sign in with it
    await signed("/auth/signout", { method: "POST" });
    const o2 = await (await h.post("/auth/passkey/options", {})).json();
    (verifyAuthenticationResponse as any).mockResolvedValue({ verified: true, authenticationInfo: { newCounter: 5 } });
    const si = await h.post("/auth/passkey/verify", { challengeId: o2.challengeId, response: { id: "cred-1" }, remember: true });
    expect(si.status).toBe(200);
    expect(sessionCookie(si)).toBeTruthy();
    expect(h.users.passkey("cred-1")!.counter).toBe(5);

    // not verified, or an unknown credential, is refused
    const o3 = await (await h.post("/auth/passkey/options", {})).json();
    (verifyAuthenticationResponse as any).mockRejectedValue(new Error("bad"));
    expect((await h.post("/auth/passkey/verify", { challengeId: o3.challengeId, response: { id: "cred-1" } })).status).toBe(401);

    // Methods list shows its address; with a password too, the passkey can go
    const cookie2 = sessionCookie(si)!.split(";")[0]!;
    const methods = await (await h.call("/auth/methods", { headers: { cookie: cookie2 } })).json();
    expect(methods).toMatchObject({ hasPassword: false, passkeys: [{ id: "cred-1", rpId: "localhost", label: "Laptop" }] });
    const put = await h.call("/auth/password", { method: "PUT", body: JSON.stringify({ password: PW }), headers: { cookie: cookie2 } });
    expect(put.status).toBe(200);
    expect((await h.call("/auth/passkeys/cred-1", { method: "DELETE", headers: { cookie: cookie2 } })).status).toBe(200);
    const nopw = await h.call("/auth/password", { method: "DELETE", headers: { cookie: cookie2 } });
    expect(nopw.status).toBe(409);
  });

  it("a passkey made at another address is refused", async () => {
    const h = signedInApp();
    h.users.addPasskey(h.owner.id, { id: "elsewhere", publicKey: new Uint8Array([1]), counter: 0, rpId: "money.example.ts.net", label: "Phone" });
    const o = await (await h.req("/auth/passkey/options", { method: "POST", body: "{}", headers: { cookie: "" } })).json();
    (verifyAuthenticationResponse as any).mockResolvedValue({ verified: true, authenticationInfo: { newCounter: 1 } });
    const r = await h.req("/auth/passkey/verify", { method: "POST", body: JSON.stringify({ challengeId: o.challengeId, response: { id: "elsewhere" } }), headers: { cookie: "" } });
    expect(r.status).toBe(401);
  });
});

describe("reset code", () => {
  it("lets the owner back in with a new password and ends their sessions", async () => {
    const h = signedInApp();
    const code = h.users.createResetCode(h.owner.id);
    const check = await (await h.req("/auth/setup/check", { method: "POST", body: JSON.stringify({ code }), headers: { cookie: "" } })).json();
    expect(check).toMatchObject({ purpose: "reset", name: "Alex" });
    const done = await h.req("/auth/setup/password", { method: "POST", body: JSON.stringify({ ticket: check.ticket, password: PW }), headers: { cookie: "" } });
    expect(done.status).toBe(200);
    expect((await h.req("/state")).status).toBe(401); // the old session ended
    const second = await h.req("/auth/setup/check", { method: "POST", body: JSON.stringify({ code }), headers: { cookie: "" } });
    expect(second.status).toBe(400);
    expect(ORIGIN).toBeTruthy();
  });

  it("gives households nobody owns to the owner after a reset", async () => {
    const h = signedInApp();
    const orphan = h.households.create("Copied in");
    expect(h.users.list()[0]!.memberships.some((m) => m.householdId === orphan.id)).toBe(false);
    const code = h.users.createResetCode(h.owner.id);
    const check = await (await h.req("/auth/setup/check", { method: "POST", body: JSON.stringify({ code }), headers: { cookie: "" } })).json();
    await h.req("/auth/setup/password", { method: "POST", body: JSON.stringify({ ticket: check.ticket, password: PW }), headers: { cookie: "" } });
    expect(h.users.list()[0]!.memberships.some((m) => m.householdId === orphan.id && m.role === "owner")).toBe(true);
  });
});

describe("recovery codes", () => {
  const noSession = { cookie: "" };
  const post = (h: ReturnType<typeof signedInApp>, path: string, body: unknown, headers: Record<string, string> = noSession) => h.req(path, { method: "POST", body: JSON.stringify(body), headers });

  it("a new owner gets a set of codes with the claim, and one of them gets back in later", async () => {
    const { h, res } = await claimed();
    const { recoveryCodes } = await res.json();
    expect(recoveryCodes).toHaveLength(10);
    const check = await (await h.post("/auth/setup/check", { code: recoveryCodes[3] })).json();
    expect(check).toMatchObject({ purpose: "reset", name: "Alex", via: "recovery", recoveryLeft: 9 });
    const done = await h.post("/auth/setup/password", { ticket: check.ticket, password: "a brand new password" });
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ ok: true }); // a reset hands out no new codes
    expect(sessionCookie(done)).toBeTruthy();
    expect((await h.post("/auth/password", { name: "Alex", password: "a brand new password" })).status).toBe(200);
    // spent
    expect((await h.post("/auth/setup/check", { code: recoveryCodes[3] })).status).toBe(400);
    const owner = h.users.owner()!;
    expect(h.users.recoveryCodes(owner.id).left).toBe(9);
  });

  it("ends the owner's other sessions and logs the sign-in as a recovery code", async () => {
    const h = signedInApp();
    const [code] = h.users.createRecoveryCodes(h.owner.id);
    const check = await (await post(h, "/auth/setup/check", { code })).json();
    expect((await post(h, "/auth/setup/password", { ticket: check.ticket, password: PW })).status).toBe(200);
    expect((await h.req("/state")).status).toBe(401);
    expect(h.users.authLog().some((r) => r.kind === "signed_in" && String(r.data).includes("recovery_code"))).toBe(true);
  });

  it("two tickets for the same code: only the first finishes", async () => {
    const h = signedInApp();
    const [code] = h.users.createRecoveryCodes(h.owner.id);
    const t1 = (await (await post(h, "/auth/setup/check", { code })).json()).ticket;
    const t2 = (await (await post(h, "/auth/setup/check", { code })).json()).ticket;
    expect((await post(h, "/auth/setup/password", { ticket: t1, password: PW })).status).toBe(200);
    const second = await post(h, "/auth/setup/password", { ticket: t2, password: "someone else's" });
    expect(second.status).toBe(400);
    expect((await second.json()).code).toBe("bad_ticket");
  });

  it("Settings: shows how many are left and makes a new set that replaces the old", async () => {
    const h = signedInApp();
    expect((await (await h.req("/auth/methods")).json()).recoveryCodes).toEqual({ left: 0, total: 0, createdAt: null });
    const old = h.users.createRecoveryCodes(h.owner.id);
    const made = await h.req("/auth/recovery-codes", { method: "POST", body: "{}" });
    expect(made.status).toBe(200);
    const { codes } = await made.json();
    expect(codes).toHaveLength(10);
    expect(h.users.checkRecoveryCode(old[0]!)).toBeUndefined();
    expect(h.users.checkRecoveryCode(codes[0])?.id).toBe(h.owner.id);
    expect((await (await h.req("/auth/methods")).json()).recoveryCodes).toMatchObject({ left: 10, total: 10 });
    // needs a session, and an API token never reaches /auth
    expect((await post(h, "/auth/recovery-codes", {})).status).toBe(401);
    const t = h.users.createToken(h.owner.id, { name: "t", scope: "write", householdId: null, expiresInDays: null }).token;
    const viaToken = await h.req("/auth/recovery-codes", { method: "POST", body: "{}", headers: { authorization: `Bearer ${t}` } });
    expect(viaToken.status).toBe(403);
    expect((await viaToken.json()).code).toBe("session_required");
  });

  it("wrong codes count against the setup rate limit", async () => {
    const h = signedInApp();
    h.users.createRecoveryCodes(h.owner.id);
    let last = 0;
    for (let i = 0; i < 30 && last !== 429; i++) last = (await post(h, "/auth/setup/check", { code: "AAAAA-AAAAA" })).status;
    expect(last).toBe(429);
  });
});
