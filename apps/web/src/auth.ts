// Sign-in calls (/api/auth/*) and WebAuthn through @simplewebauthn/browser. Kept apart from api.ts so a 401 from
// anywhere can tell the Gate (below) without a circular import.
import { createContext } from "react";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { addressKind } from "./network.ts";

export interface AuthStatus {
  claimed: boolean;
  /** Not claimed yet, no claim code was set, and this visit is from the home network or tailnet: no code needed. */
  claimOpen?: boolean;
  user: { id: string; name: string; /** Runs this server: sees who signs in, and invites. */ serverOwner?: boolean; /** A link to reset this sign-in is waiting: who made it. */ resetLink?: { by: string; expiresAt: string } } | null;
  /** The server was started with GMONEY_ALLOW_HTTP=1. */
  httpAllowed: boolean;
}
export interface Methods {
  passkeys: { id: string; label: string; rpId: string; createdAt: string; lastUsedAt: string | null }[];
  hasPassword: boolean;
  /** Unused codes left of the current set (total is 0 when there is no set). */
  recoveryCodes: { left: number; total: number; createdAt: string | null };
  /** Every time a link from whoever runs the server was used on this sign-in, newest first. */
  resets: { by: string; at: string }[];
}
/** What the code screen learns: a claim, a reset code, a recovery code (with how many will be left), or an invite. */
export type SetupTicket = {
  ticket: string;
  purpose: "claim" | "reset" | "invite";
  name?: string;
  via?: "reset" | "recovery";
  recoveryLeft?: number;
  /** For an invite: who made it, and the household it shares, if any. */
  invitedBy?: string;
  household?: { name: string; role: string };
};
/** Finishing setup: a claim also returns the new owner's recovery codes, shown once. */
export type SetupDone = { ok: true; recoveryCodes?: string[] };

export type Role = "owner" | "member" | "view-only";
export interface Person {
  id: string;
  name: string;
  createdAt: string;
  lastSignIn: string | null;
  /** How many households they're in. No names: this is for whoever runs the server, who may not be in them. */
  households: number;
  you: boolean;
}
export interface PendingInvite {
  id: string;
  householdId: string | null;
  role: Role | null;
  createdAt: string;
  expiresAt: string;
}
/** What the Remove dialog asks: `shared` is each household they alone own, with no name, and who could take it over. */
export interface Removal {
  privateHouseholds: number;
  shared: { id: string; members: { userId: string; name: string }[] }[];
  aiModels: number;
}

export type TokenScope = "read" | "suggest" | "write";
export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  scope: TokenScope;
  householdId: string | null;
  household: { id: string; name: string } | null;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  state: "active" | "expired" | "revoked";
}
export interface NewToken {
  name: string;
  scope: TokenScope;
  householdId: string | null;
  expiresInDays: 30 | 90 | 365 | null;
}

/** Whether outside assistants may connect over `/mcp`, and what one can read. */
export interface Assistants {
  on: boolean;
  /** GMONEY_MCP=0 on the server: off, and the switch can't change it. */
  locked: boolean;
  shares: { id: string; label: string; example: string }[];
}

export class AuthError extends Error {
  constructor(message: string, public status: number, public code: string, public retryAfter?: number) {
    super(message);
  }
}

const ALLOW_KEY = "gmoney_continue_without_https";
const safeStorage = () => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};
/** The user clicked "Continue without HTTPS" on this browser. */
export const continuedWithoutHttps = () => safeStorage()?.getItem(ALLOW_KEY) === "1";
export const continueWithoutHttps = () => safeStorage()?.setItem(ALLOW_KEY, "1");
/** Plain HTTP on the user's own network (a LAN or a tailnet): fine for a password, only passkeys need HTTPS. */
export const plainHttpAtHome = () => !window.isSecureContext && addressKind(location.hostname) !== "public";
/**
 * Advice under a new password, never a rule (Dec 2026: it's the user's own data). The server takes any
 * password from 1 to 256 characters (`checkPassword` in packages/core/src/passwords.ts).
 */
export const passwordAdvice = (password: string) =>
  password && password.length < 12
    ? "Any length works. A short one is easier to guess, so go longer if gmoney can be reached from outside your home."
    : "Any length works. A few random words is long and easy to remember.";
/** HTTPS or localhost: the browser's own answer. */
export const isSecurePage = () => window.isSecureContext;
/** Passkeys need a secure page and a browser that has them. */
export const passkeysAvailable = () => window.isSecureContext && typeof window.PublicKeyCredential !== "undefined";
/** Why passkeys aren't offered here, in a sentence; null when they are. */
export const noPasskeysReason = () =>
  passkeysAvailable() ? null : window.isSecureContext ? "This browser doesn't support passkeys." : "Passkeys need HTTPS.";

async function call<T = any>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (continuedWithoutHttps()) headers["x-gmoney-allow-http"] = "1";
  const res = await fetch(`/api/auth${path}`, { method, headers, credentials: "same-origin", body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new AuthError(data.error ?? `HTTP ${res.status}`, res.status, data.code ?? "error", data.retryAfter);
  return data as T;
}

/** "Open", "cancelled" and "no passkey here" from the browser's own prompt, in a sentence. */
const passkeyTrouble = (e: unknown): never => {
  if (e instanceof AuthError) throw e;
  const name = (e as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "AbortError") throw new AuthError("The passkey prompt was closed. Try again when you're ready.", 0, "cancelled");
  if (name === "InvalidStateError") throw new AuthError("This device already has a passkey for gmoney here.", 0, "exists");
  throw new AuthError((e as Error)?.message || "The passkey didn't work.", 0, "passkey");
};

export const auth = {
  status: () => call<AuthStatus>("/status"),
  openClaim: () => call<{ ticket: string; purpose: "claim" }>("/setup/open", {}),
  check: (code: string) => call<SetupTicket>("/setup/check", { code }),
  setupPassword: (b: { ticket: string; name?: string; password: string; remember: boolean }) => call<SetupDone>("/setup/password", b),
  async setupPasskey(b: { ticket: string; name?: string; remember: boolean; label: string }) {
    const { options, challengeId } = await call("/setup/passkey/options", { ticket: b.ticket, name: b.name });
    let response;
    try {
      response = await startRegistration({ optionsJSON: options });
    } catch (e) {
      passkeyTrouble(e);
    }
    return call<SetupDone>("/setup/passkey/verify", { ticket: b.ticket, challengeId, response, remember: b.remember, label: b.label });
  },
  async signInPasskey(remember: boolean) {
    const { options, challengeId } = await call("/passkey/options", {});
    let response;
    try {
      response = await startAuthentication({ optionsJSON: options });
    } catch (e) {
      passkeyTrouble(e);
    }
    return call("/passkey/verify", { challengeId, response, remember });
  },
  signInPassword: (b: { name: string; password: string; remember: boolean }) => call("/password", b),
  signOut: () => call("/signout", {}),
  methods: () => call<Methods>("/methods"),
  makeRecoveryCodes: () => call<{ codes: string[] }>("/recovery-codes", {}),
  async addPasskey(label: string) {
    const { options, challengeId } = await call("/passkeys/options", {});
    let response;
    try {
      response = await startRegistration({ optionsJSON: options });
    } catch (e) {
      passkeyTrouble(e);
    }
    return call("/passkeys", { challengeId, response, label });
  },
  removePasskey: (id: string) => call(`/passkeys/${encodeURIComponent(id)}`, undefined, "DELETE"),
  setPassword: (password: string, current?: string) => call("/password", { password, current }, "PUT"),
  removePassword: () => call("/password", undefined, "DELETE"),
  createResetLink: (id: string) => call<{ code: string; expiresAt: string }>(`/people/${encodeURIComponent(id)}/reset`, {}),
  people: () => call<{ people: Person[]; invites: PendingInvite[] }>("/people"),
  createInvite: (b: { householdId?: string; role?: Role }) => call<{ id: string; code: string; expiresAt: string }>("/invites", b),
  cancelInvite: (id: string) => call(`/invites/${encodeURIComponent(id)}`, undefined, "DELETE"),
  removal: (id: string) => call<Removal>(`/people/${encodeURIComponent(id)}/removal`),
  removePerson: (id: string, b: { confirm: string; removeHouseholds: boolean; newOwners: Record<string, string> }) =>
    call<{ ok: true; householdsRemoved: number; householdsKept: number }>(`/people/${encodeURIComponent(id)}`, b, "DELETE"),
  assistants: () => call<Assistants>("/assistants"),
  setAssistants: (on: boolean) => call<Assistants>("/assistants", { on }, "PUT"),
  tokens: () => call<{ tokens: ApiToken[] }>("/tokens").then((r) => r.tokens),
  createToken: (b: NewToken) => call<{ token: string; info: ApiToken }>("/tokens", b),
  revokeToken: (id: string) => call(`/tokens/${encodeURIComponent(id)}`, undefined, "DELETE"),
};

// A 401 from any API call means the session ended while the app was open.
const listeners = new Set<() => void>();
export const onSignedOut = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
export const notifySignedOut = () => listeners.forEach((fn) => fn());
/** After a sign-in that happened over the open app: the app refreshes what it shows. */
export const SIGNED_IN_EVENT = "gmoney:signed-in";

export const UserContext = createContext<AuthStatus["user"]>(null);

/** A name for a new passkey: what this device calls itself. */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows PC" : /Linux/.test(ua) ? "Linux" : "This device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return browser ? `${os} · ${browser}` : os;
}
