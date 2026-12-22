import { EventEmitter } from "node:events";
import { Users, hashPassword, verifyPassword } from "@gmoney/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetOwner, type Input, type Output } from "../src/reset-owner.ts";

let users: Users;
beforeEach(() => {
  users = Users.memory();
});
afterEach(() => {
  users.db.close();
});

async function claim() {
  const id = users.createOwner("Alex", ["home"], { passwordHash: await hashPassword("old password") }).id;
  users.createRecoveryCodes(id);
  users.createSession("a-session", id, { remember: true, cookieSecure: false });
  users.createToken(id, { name: "script", scope: "read", householdId: null, expiresInDays: null });
  return id;
}

/** A terminal that types the next of `lines` each time a prompt is written. */
function terminal(lines: string[], tty = true) {
  const raw: boolean[] = [];
  let shown = "";
  const input: Input = Object.assign(new EventEmitter(), { isTTY: tty, setRawMode: (on: boolean) => raw.push(on), resume: () => {}, pause: () => {} });
  const output: Output = {
    isTTY: tty,
    write: (s: string) => {
      shown += s;
      if (s.endsWith(": ") && lines.length) queueMicrotask(() => input.emit("data", Buffer.from(lines.shift()!)));
    },
  };
  return { input, output, raw, shown: () => shown };
}
const passwordIs = (id: string, password: string) => verifyPassword(password, users.passwordHash(id)!);

describe("gmoney users reset-owner", () => {
  it("sets the typed password without showing it, and ends sessions and unused codes", async () => {
    const id = await claim();
    const code = users.createResetCode(id);
    const t = terminal(["a new passwordx\x7f\x1b[D\r", "a new password\r"]);
    expect(await resetOwner(users, { codeOnly: false, ...t })).toBe(0);
    expect(await passwordIs(id, "a new password")).toBe(true);
    expect(t.shown()).not.toContain("a new password");
    expect(t.raw).toEqual([true, false]);
    expect(users.lookupSession("a-session")).toBeUndefined();
    expect(users.checkResetCode(code)).toBeUndefined();
    expect(users.tokens(id).filter((x) => !x.revokedAt)).toHaveLength(1);
    expect(users.list()[0]!.recoveryCodesLeft).toBeGreaterThan(0);
  });

  it("asks again after an empty password or two that differ", async () => {
    const id = await claim();
    const t = terminal(["\r", "one\r", "two\r", "three\r", "three\r"]);
    expect(await resetOwner(users, { codeOnly: false, ...t })).toBe(0);
    expect(t.shown()).toContain("Enter a password.");
    expect(t.shown()).toContain("don't match");
    expect(await passwordIs(id, "three")).toBe(true);
  });

  it("changes nothing on Ctrl-C, and restores the terminal", async () => {
    const id = await claim();
    const t = terminal(["half typed\r", "half\x03"]);
    expect(await resetOwner(users, { codeOnly: false, ...t })).toBe(1);
    expect(t.shown()).toContain("Nothing changed.");
    expect(t.raw).toEqual([true, false]);
    expect(await passwordIs(id, "old password")).toBe(true);
    expect(users.lookupSession("a-session")).toBeDefined();
  });

  it("prints a one-time code with --code or without a terminal, and changes nothing else", async () => {
    const id = await claim();
    for (const [codeOnly, tty] of [[true, true], [false, false]] as const) {
      const t = terminal([], tty);
      expect(await resetOwner(users, { codeOnly, ...t })).toBe(0);
      const code = /^ {2}(\S+)$/m.exec(t.shown())![1]!;
      expect(users.checkResetCode(code)?.id).toBe(id);
      expect(t.shown().includes("exec -it")).toBe(!codeOnly);
      expect(t.raw).toEqual([]);
    }
    expect(users.lookupSession("a-session")).toBeDefined();
  });

  it("says so when there is no owner", async () => {
    const t = terminal([]);
    expect(await resetOwner(users, { codeOnly: false, ...t })).toBe(1);
    expect(t.shown()).toContain("no owner yet");
  });
});
