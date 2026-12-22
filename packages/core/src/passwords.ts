import * as nodeCrypto from "node:crypto";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

// Argon2id through Node's built-in crypto.argon2 (Node 24.7+; the project runs on 26). Always the async form:
// the sync one would block the server for the length of a hash.

export const ARGON = { m: 19456, t: 2, p: 1, saltBytes: 16, tagBytes: 32 };
export const MAX_LENGTH = 256;

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64").replace(/=+$/, "");

async function derive(password: string, salt: Buffer, m: number, t: number, p: number, tagLength: number) {
  // Looked up here: a named import of argon2 would stop an older Node from loading core at all.
  return promisify(nodeCrypto.argon2)("argon2id", { message: Buffer.from(password, "utf8"), nonce: salt, parallelism: p, tagLength, memory: m, passes: t });
}

/** A PHC string: $argon2id$v=19$m=…,t=…,p=…$salt$hash, so stronger parameters can come later with a rehash at sign-in. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(ARGON.saltBytes);
  const tag = await derive(password, salt, ARGON.m, ARGON.t, ARGON.p, ARGON.tagBytes);
  return `$argon2id$v=19$m=${ARGON.m},t=${ARGON.t},p=${ARGON.p}$${b64(salt)}$${b64(tag)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

export async function verifyPassword(password: string, phc: string): Promise<boolean> {
  const m = PHC.exec(phc);
  if (!m) return false;
  const [mem, t, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const want = Buffer.from(m[5]!, "base64");
  const got = await derive(password, Buffer.from(m[4]!, "base64"), mem, t, p, want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** True when the stored hash uses weaker parameters than today's, so a sign-in should rehash it. */
export function needsRehash(phc: string): boolean {
  const m = PHC.exec(phc);
  return !m || Number(m[1]) < ARGON.m || Number(m[2]) < ARGON.t;
}

let dummy: Promise<string> | undefined;
/** For a name that doesn't exist: still runs one hash, so timing doesn't say which names exist. Always false. */
export async function verifyAgainstDummy(password: string): Promise<false> {
  dummy ??= hashPassword("gmoney-dummy-password");
  await verifyPassword(password, await dummy);
  return false;
}

/**
 * Why a password can't be used, in a sentence the screen can show, or null when it can. There is no strength rule (the
 * owner, Dec 2026: it's the user's own data, so the app advises and never refuses): only empty and over MAX_LENGTH, which
 * would make every sign-in hash a huge input. The web app shows the advice (`passwordAdvice` in apps/web/src/auth.ts).
 */
export function checkPassword(password: string): string | null {
  if (typeof password !== "string" || password.length === 0) return "Enter a password.";
  if (password.length > MAX_LENGTH) return `Use at most ${MAX_LENGTH} characters.`;
  return null;
}
