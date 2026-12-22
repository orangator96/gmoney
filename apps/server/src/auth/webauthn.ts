import { randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { PasskeyInput } from "@gmoney/core";

// WebAuthn glue. The RP ID is the hostname of the page's origin (the CSRF rule has already checked it), so a passkey
// made on localhost doesn't work on the Tailscale name. Challenges live in memory for 5 minutes.

const CHALLENGE_MS = 5 * 60_000;
export type ChallengeData = {
  challenge: string;
  rpId: string;
  origin: string;
  purpose: "register" | "authenticate";
  userId?: string;
  name?: string;
  ticket?: string;
};

export class Challenges {
  private map = new Map<string, ChallengeData & { expires: number }>();
  issue(d: ChallengeData): string {
    const now = Date.now();
    for (const [k, v] of this.map) if (v.expires <= now) this.map.delete(k);
    const id = randomBytes(18).toString("base64url");
    this.map.set(id, { ...d, expires: now + CHALLENGE_MS });
    return id;
  }
  /** One use: taking a challenge removes it. */
  take(id: unknown): ChallengeData | undefined {
    if (typeof id !== "string") return undefined;
    const c = this.map.get(id);
    this.map.delete(id);
    return c && c.expires > Date.now() ? c : undefined;
  }
}

export const rpIdOf = (origin: string) => new URL(origin).hostname.replace(/^\[|\]$/g, "");

export async function registrationOptions(o: { origin: string; userId: string; userName: string; existing: { id: string }[] }) {
  const rpID = rpIdOf(o.origin);
  const options = await generateRegistrationOptions({
    rpName: "gmoney",
    rpID,
    userName: o.userName,
    userID: new TextEncoder().encode(o.userId),
    attestationType: "none",
    excludeCredentials: o.existing.map((p) => ({ id: p.id })),
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
  });
  return { options, challenge: options.challenge, rpId: rpID };
}

export async function verifyRegistration(d: ChallengeData, response: any, label: string): Promise<PasskeyInput> {
  const v = await verifyRegistrationResponse({ response, expectedChallenge: d.challenge, expectedOrigin: d.origin, expectedRPID: d.rpId, requireUserVerification: false });
  if (!v.verified || !v.registrationInfo) throw new Error("not verified");
  const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
  return { id: credential.id, publicKey: credential.publicKey, counter: credential.counter, transports: credential.transports as string[] | undefined, rpId: d.rpId, deviceType: credentialDeviceType, backedUp: credentialBackedUp, label };
}

export async function authenticationOptions(origin: string) {
  const rpID = rpIdOf(origin);
  const options = await generateAuthenticationOptions({ rpID, userVerification: "preferred" });
  return { options, challenge: options.challenge, rpId: rpID };
}

export async function verifyAuthentication(d: ChallengeData, response: any, stored: { id: string; publicKey: Uint8Array; counter: number; transports?: string[] }): Promise<number> {
  const v = await verifyAuthenticationResponse({
    response,
    expectedChallenge: d.challenge,
    expectedOrigin: d.origin,
    expectedRPID: d.rpId,
    credential: { id: stored.id, publicKey: stored.publicKey as Uint8Array<ArrayBuffer>, counter: stored.counter, transports: stored.transports as any },
    requireUserVerification: false,
  });
  if (!v.verified) throw new Error("not verified");
  return v.authenticationInfo.newCounter;
}
