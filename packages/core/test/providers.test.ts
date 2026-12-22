import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, Households, ProviderStore, Secrets, Users, listAiFeatures, q } from "../src/index.ts";

let users: Users;
let store: ProviderStore;
const addUser = (id: string, households: string[]) => {
  users.db.prepare("INSERT INTO users (id, name, created_at, updated_at) VALUES (?, ?, 't', 't')").run(id, id);
  for (const h of households) users.addMembership(id, h, "member");
};
const input = (over: object = {}) => ({ name: "Ollama", adapter: "openai", baseUrl: "http://ollama:11434/v1/", location: "network" as const, key: { enc: "SEALED" }, models: ["m"], ...over });

beforeEach(() => {
  users = Users.memory();
  store = new ProviderStore(users.db);
  addUser("ann", ["home", "work"]);
  addUser("bo", ["home"]);
  addUser("cy", ["other"]);
});

describe("providers", () => {
  it("never lists the key, and only the owner can change or share a provider", () => {
    const p = store.create("ann", input());
    expect(store.get(p.id)!.api_key_enc).toBe("SEALED");
    for (const row of store.listFor("ann", "home")) expect(JSON.stringify(row)).not.toContain("SEALED");
    expect(store.listFor("ann", "home")[0]).toMatchObject({ name: "Ollama", base_url: "http://ollama:11434/v1", has_key: true, mine: true });
    expect(() => store.update("bo", p.id, input())).toThrowError(expect.objectContaining({ code: "not_found" }));
    expect(() => store.setShared("bo", p.id, true)).toThrowError(expect.objectContaining({ code: "not_found" }));
    expect(() => store.delete("bo", p.id)).toThrowError(expect.objectContaining({ code: "not_found" }));
  });

  it("keeps or clears the key on update", () => {
    const p = store.create("ann", input());
    store.update("ann", p.id, input({ key: "keep", name: "Renamed" }));
    expect(store.get(p.id)).toMatchObject({ name: "Renamed", api_key_enc: "SEALED" });
    store.update("ann", p.id, input({ key: "clear" }));
    expect(store.get(p.id)!.api_key_enc).toBeNull();
    expect(() => store.update("ann", p.id, input({ name: " " }))).toThrow();
    expect(() => store.update("ann", p.id, input({ baseUrl: "ftp://x" }))).toThrow();
  });

  it("refuses a stale update with a ConflictError carrying the current view, without the key", () => {
    const p = store.create("ann", input());
    store.update("ann", p.id, input({ key: "keep" }), 1);
    try {
      store.update("ann", p.id, input(), 1);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as ConflictError).current).toMatchObject({ id: p.id, version: 2, has_key: true });
      expect(JSON.stringify((e as ConflictError).current)).not.toContain("SEALED");
    }
  });

  it("is usable where it is shared, or where its owner is a member", () => {
    const p = store.create("ann", input());
    expect(store.usableIn(store.get(p.id)!, "home")).toBe(true);
    expect(store.usableIn(store.get(p.id)!, "work")).toBe(true);
    expect(store.usableIn(store.get(p.id)!, "other")).toBe(false);
    // Private: others on the server don't even see it listed.
    expect(store.listFor("bo", "home")).toEqual([]);
    expect(store.listFor("cy", "other")).toEqual([]);
    store.setShared("ann", p.id, true);
    expect(store.usableIn(store.get(p.id)!, "other")).toBe(true);
    expect(store.listFor("cy", "other")[0]).toMatchObject({ name: "Ollama", mine: false, shared_by: "ann", usable: true, has_key: true });
    expect(JSON.stringify(store.listFor("cy", "other"))).not.toContain("SEALED");
    // Stops being shared: no longer usable in a household its owner isn't in.
    store.setShared("ann", p.id, false);
    expect(store.usableIn(store.get(p.id)!, "other")).toBe(false);
    expect(store.label(p.id, "other")).toMatchObject({ usable: false });
  });

  it("a deleted owner leaves a provider usable only when shared; the server's owner removes only shared ones", () => {
    const priv = store.create("bo", input({ name: "Private" }));
    const shared = store.create("bo", input({ name: "Shared" }));
    store.setShared("bo", shared.id, true);
    expect(() => store.delete("ann", priv.id, "ann")).toThrowError(expect.objectContaining({ code: "not_found" }));
    users.db.prepare("DELETE FROM users WHERE id = 'bo'").run();
    expect(store.usableIn(store.get(priv.id)!, "home")).toBe(false);
    expect(store.usableIn(store.get(shared.id)!, "home")).toBe(true);
    store.delete("ann", shared.id, "ann");
    expect(store.get(shared.id)).toBeUndefined();
  });

  it("bumps the consent epoch when the address or location changes, not for a rename", () => {
    const p = store.create("ann", input());
    expect(p.consent_epoch).toBe(1);
    expect(store.update("ann", p.id, input({ name: "New name" })).consent_epoch).toBe(1);
    expect(store.update("ann", p.id, input({ baseUrl: "http://elsewhere/v1" })).consent_epoch).toBe(2);
    expect(store.update("ann", p.id, input({ baseUrl: "http://elsewhere/v1", location: "cloud" })).consent_epoch).toBe(3);
    store.refreshLocation(p.id, "cloud");
    expect(store.get(p.id)!.consent_epoch).toBe(3);
    store.refreshLocation(p.id, "network");
    expect(store.get(p.id)!.consent_epoch).toBe(4);
  });

  it("counts limits across every household", () => {
    const p = store.create("ann", input());
    const t = new Date("2026-12-17T12:00:00Z");
    store.recordUsage(p.id, "home", t, 1, 100, 20);
    store.recordUsage(p.id, "work", t, 2, 50, 10);
    store.recordUsage(p.id, "home", new Date("2026-12-02T01:00:00Z"), 1, 5, 5);
    store.recordUsage(p.id, "home", new Date("2026-11-30T01:00:00Z"), 9, 999, 999);
    expect(store.usage(p.id, t)).toEqual({ callsToday: 3, tokensMonth: 190 });
    expect(store.usageByHousehold(p.id, 30, t).filter((r) => r.day === "2026-12-17").map((r) => [r.householdId, r.calls])).toEqual([["home", 1], ["work", 2]]);
  });
});

describe("moving providers from household databases", () => {
  it("collapses identical ones, repoints features, is idempotent, and leaves the households' tables empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "gmoney-move-"));
    const hh = new Households(dir);
    const secrets = Secrets.ephemeral();
    const other = hh.create("Other");
    const seed = (id: string, pid: string, name: string, url: string, key: string | null) => {
      const L = hh.ledger(id).db;
      q.run(L, "INSERT INTO ai_providers (id, name, adapter, base_url, api_key_enc, location, created_at, updated_at) VALUES (?, ?, 'openai', ?, ?, 'cloud', 't', 't')", pid, name, url, key && secrets.encrypt(key));
    };
    seed("home", "h-1", "Cloud", "https://api.example.com/v1", "sk-same");
    seed(other.id, "o-1", "Cloud again", "https://api.example.com/v1", "sk-same");
    seed(other.id, "o-2", "Different key", "https://api.example.com/v1", "sk-other");
    for (const [id, pid] of [["home", "h-1"], [other.id, "o-1"]] as const) {
      q.run(hh.ledger(id).db, "INSERT INTO ai_features (feature, enabled, provider_id, model, consent_provider_id, consent_manifest_version, consent_provider_epoch, created_at, updated_at) VALUES ('ask', 0, ?, 'm', ?, 1, 1, 't', 't')", pid, pid);
    }
    expect(store.moveFromHouseholds(hh, secrets, "ann")).toBe(2);
    const all = store.all();
    expect(all.map((p) => [p.id, p.owner_user_id, p.shared])).toEqual([["h-1", "ann", false], ["o-2", "ann", false]]);
    expect(listAiFeatures(hh.ledger(other.id))[0]).toMatchObject({ provider_id: "h-1", consent_provider_id: "h-1" });
    expect(listAiFeatures(hh.ledger("home"))[0]).toMatchObject({ provider_id: "h-1" });
    expect(q.all(hh.ledger(other.id).db, "SELECT * FROM ai_providers")).toHaveLength(0);
    expect(secrets.decrypt(store.get("h-1")!.api_key_enc)).toBe("sk-same");
    // Again: nothing to do. Without an owner: nothing moves.
    expect(store.moveFromHouseholds(hh, secrets, "ann")).toBe(0);
    seed("home", "h-9", "Late", "http://x/v1", null);
    expect(store.moveFromHouseholds(hh, secrets, undefined)).toBe(0);
    expect(q.all(hh.ledger("home").db, "SELECT * FROM ai_providers")).toHaveLength(1);
  });

  it("repoints features from the complete old-to-new map, never chaining", () => {
    const hh = new Households(mkdtempSync(join(tmpdir(), "gmoney-move-")));
    const secrets = Secrets.ephemeral();
    store.create("ann", input({ adapter: "openai", baseUrl: "https://a.example/v1", location: "cloud", key: { enc: secrets.encrypt("k") } }), "x");
    const L = hh.ledger("home").db;
    const prov = (id: string, url: string) =>
      q.run(L, "INSERT INTO ai_providers (id, name, adapter, base_url, api_key_enc, location, created_at, updated_at) VALUES (?, ?, 'openai', ?, ?, 'cloud', 't', 't')", id, id, url, secrets.encrypt("k"));
    prov("a", "https://a.example/v1"); // same as the existing "x": collapses into it
    prov("x", "https://b.example/v1"); // different, but its id is taken: gets a fresh id
    for (const [f, pid] of [["ask", "a"], ["other", "x"]]) {
      q.run(L, "INSERT INTO ai_features (feature, enabled, provider_id, model, consent_provider_id, consent_manifest_version, consent_provider_epoch, created_at, updated_at) VALUES (?, 0, ?, 'm', ?, 1, 1, 't', 't')", f, pid, pid);
    }
    store.moveFromHouseholds(hh, secrets, "ann");
    const rows = Object.fromEntries(listAiFeatures(hh.ledger("home")).map((r) => [r.feature, r]));
    const fresh = store.all().find((p) => p.base_url === "https://b.example/v1")!.id;
    expect(fresh).not.toBe("x");
    expect(rows.ask).toMatchObject({ provider_id: "x", consent_provider_id: "x" });
    expect(rows.other).toMatchObject({ provider_id: fresh, consent_provider_id: fresh });
  });
});
