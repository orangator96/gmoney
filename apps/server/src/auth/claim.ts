import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Users } from "@gmoney/core";

// Claiming a new server. With GMONEY_CLAIM_CODE set, the code is always required. Without it, the first visit from the
// user's own network or tailnet creates the owner straight away (see claimOpen in routes.ts), and a code generated at each
// start (held only in memory, printed in the log) is required only from a public address. A user-chosen code is never
// logged, not even when it's ignored for being short.

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TICKET_MS = 15 * 60_000;

const digest = (s: string) => createHash("sha256").update(s).digest();
const sameString = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));
const crockford = (s: string) => s.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");

export function generateClaimCode(): string {
  const bytes = randomBytes(16);
  let raw = "";
  for (const b of bytes) raw += CROCKFORD[b % 32];
  return raw.replace(/(.{4})(?=.)/g, "$1-");
}

/** A reset ticket carries the code it was made from: a server reset code, or (via "recovery") one of the user's recovery codes. */
/** An invite ticket carries the invite code; the invite is spent only when the account is made. */
export type Ticket = { purpose: "claim" | "reset" | "invite"; userId?: string; code?: string; via?: "reset" | "recovery"; expires: number };

export class Claim {
  private code: string;
  private chosen: boolean;
  private tooShort: boolean;
  private tickets = new Map<string, Ticket>();

  constructor(private users: Users, env: Record<string, string | undefined> = process.env) {
    const set = (env.GMONEY_CLAIM_CODE ?? "").trim();
    this.tooShort = set.length > 0 && set.length < 12;
    this.chosen = set.length >= 12;
    this.code = this.chosen ? set : generateClaimCode();
    this.envSet = set.length > 0;
  }
  private envSet: boolean;

  /** A code was set at deploy time (even one too short to use): claiming always needs a code then. */
  get required(): boolean {
    return this.envSet;
  }

  /** What start-up says. Never prints a user-chosen code. */
  announce(log: (line: string) => void = console.log) {
    if (this.users.hasOwner()) {
      if (this.envSet) log("GMONEY_CLAIM_CODE is still set but this server already has an owner; it does nothing now, so you can remove it.");
      return;
    }
    if (this.tooShort) log("GMONEY_CLAIM_CODE is set but shorter than 12 characters, so it was ignored. A generated claim code is used instead.");
    if (this.chosen) log("This server has no owner yet. Open it in a browser and enter the claim code you set in GMONEY_CLAIM_CODE.");
    else if (this.tooShort) log(`This server has no owner yet. Open it in a browser and enter this claim code: ${this.code}`);
    else
      log(
        `This server has no owner yet. The first person to open it from your home network or tailnet creates the owner account. From a public address, enter this claim code: ${this.code} (set GMONEY_CLAIM_CODE to always require a code).`,
      );
  }

  /** Does the text match the claim code? Constant time. Says nothing about whether claiming is still allowed. */
  matches(input: string): boolean {
    const given = String(input ?? "");
    return this.chosen ? sameString(given.trim(), this.code) : sameString(crockford(given), crockford(this.code));
  }

  issue(ticket: Omit<Ticket, "expires">, now = Date.now()): string {
    for (const [k, v] of this.tickets) if (v.expires <= now) this.tickets.delete(k);
    const id = randomBytes(24).toString("base64url");
    this.tickets.set(id, { ...ticket, expires: now + TICKET_MS });
    return id;
  }
  peek(id: unknown, now = Date.now()): Ticket | undefined {
    const t = typeof id === "string" ? this.tickets.get(id) : undefined;
    if (!t || t.expires <= now) return undefined;
    return t;
  }
  consume(id: string) {
    this.tickets.delete(id);
  }
}

export const newUserId = () => randomUUID();
