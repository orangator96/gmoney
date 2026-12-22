import { describe, expect, it } from "vitest";
import { checkPassword, hashPassword, needsRehash, verifyAgainstDummy, verifyPassword } from "../src/passwords.ts";
import { Users } from "../src/users.ts";

describe("passwords", () => {
  it("hashes to a PHC argon2id string and verifies", async () => {
    const h = await hashPassword("correct horse battery");
    expect(h).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("correct horse batterz", h)).toBe(false);
    expect(await verifyPassword("anything", "not a hash")).toBe(false);
    expect(await hashPassword("correct horse battery")).not.toBe(h); // fresh salt
    expect(needsRehash(h)).toBe(false);
    expect(needsRehash(h.replace("m=19456", "m=4096"))).toBe(true);
    expect(await verifyAgainstDummy("x")).toBe(false);
  });

  it("takes any password from 1 to 256 characters: no strength rule, only advice in the app", () => {
    expect(checkPassword("")).toMatch(/Enter a password/);
    expect(checkPassword("a".repeat(257))).toMatch(/at most 256/);
    for (const pw of ["a", "short", "password", "123qweasdzxc", "Alex", "x".repeat(256)]) expect(checkPassword(pw), pw).toBeNull();
  });
});

describe("stored hashes", () => {
  it("still verify: this one was made before hashing moved into core", async () => {
    expect(await verifyPassword("made-up password", "$argon2id$v=19$m=19456,t=2,p=1$lYZV4feslunfmvAKyQDxhQ$YfXUXPhi2eRnlpZuLn/owCPNj/SNlD2aw9cVkBs2h+Q")).toBe(true);
  });
});

describe("the owner's password set from the shell", () => {
  it("keeps passkeys, and fails clearly with no owner", async () => {
    const users = Users.memory();
    const hash = await hashPassword("made-up password");
    expect(() => users.resetOwnerPassword(hash)).toThrow(expect.objectContaining({ code: "not_found" }));
    const passkey = { id: "cred1", publicKey: new Uint8Array([1]), counter: 0, rpId: "localhost", label: "Laptop" };
    const owner = users.createOwner("Alex", [], { passkey });
    expect(users.resetOwnerPassword(hash).id).toBe(owner.id);
    expect(users.passkeys(owner.id)).toHaveLength(1);
    expect(users.passwordHash(owner.id)).toBe(hash);
  });
});
