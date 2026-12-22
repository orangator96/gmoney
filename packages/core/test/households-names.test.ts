import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { openHouseholdsFromEnv } from "../src/config.ts";
import { Households } from "../src/index.ts";

const saved = { household: process.env.GMONEY_HOUSEHOLD, data: process.env.GMONEY_DATA };
const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
afterEach(() => {
  restore("GMONEY_HOUSEHOLD", saved.household);
  restore("GMONEY_DATA", saved.data);
});

describe("household names", () => {
  it("two people can each have a Home, and a name that means two is never picked", () => {
    const h = new Households(mkdtempSync(join(tmpdir(), "gmoney-names-")));
    process.env.GMONEY_HOUSEHOLD = "Home"; // the name: "home" would be the first one's id
    expect(h.defaultId()).toBe("home");
    const claimed: string[] = [];
    const second = h.create("Home", { among: [], claim: (id) => claimed.push(id) });
    expect(claimed).toEqual([second.id]);
    expect(() => h.defaultId()).toThrow(second.id);
    process.env.GMONEY_HOUSEHOLD = second.id;
    expect(h.defaultId()).toBe(second.id);
    expect(() => h.create("Home", { among: [second.id] })).toThrow("already a household");
    expect(() => h.create("Home")).toThrow("already a household");
  });

  it("leaves other people's households out of the default, and takes a claim back when making one fails", () => {
    const h = new Households(mkdtempSync(join(tmpdir(), "gmoney-names-")));
    const cabin = h.create("Cabin");
    process.env.GMONEY_HOUSEHOLD = "Cabin";
    h.create("Cabin", { among: [] });
    expect(h.defaultId(["home", cabin.id])).toBe(cabin.id);
    const held = new Set<string>();
    const opts = { among: [], claim: (id: string) => held.add(id), release: (id: string) => held.delete(id) };
    expect(() => h.openBundle(gzipSync(Buffer.from("SQLite format 3\u0000 but not one")), "Broken", opts)).toThrow();
    expect(held.size).toBe(0);
    expect(h.list().map((x) => x.name)).not.toContain("Broken");
  });

  it("never stops the server from starting when the configured name has come to mean two", () => {
    const dir = mkdtempSync(join(tmpdir(), "gmoney-names-"));
    const first = new Households(dir);
    const cabins = [first.create("Cabin").id, first.create("Cabin", { among: [] }).id];
    process.env.GMONEY_DATA = dir;
    process.env.GMONEY_HOUSEHOLD = "Cabin";
    const opened = openHouseholdsFromEnv(); // what the server calls, and it reads no default
    expect(opened.households.list()).toHaveLength(3);
    // The CLI reads it, and stops with both ids.
    expect(() => opened.householdId).toThrow(cabins[0]);
    expect(() => opened.householdId).toThrow(cabins[1]);
  });
});
