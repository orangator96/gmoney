import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Households } from "@gmoney/core";
import { addMember } from "./helpers/members.ts";
import { freshApp, signedInApp } from "./helpers/auth.ts";

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("household membership", () => {
  it("a member of only A can't list, switch to or reach B; what they create is theirs", async () => {
    const h = signedInApp();
    const a = "home";
    const b = h.households.create("B");
    h.users.addMembership(h.owner.id, b.id, "owner");
    const sam = addMember(h, "Sam", [a], "owner");

    expect((await (await sam.as("/households")).json()).households.map((x: any) => x.id)).toEqual([a]);
    expect((await sam.as("/households/switch", { method: "POST", body: JSON.stringify({ id: b.id }) })).status).toBe(404);
    // The cookie of a household you're not in is ignored: you get your own.
    expect((await (await sam.as("/households", { household: b.id })).json()).current).toBe(a);
    expect((await sam.as("/state", { household: a })).status).toBe(200);
    expect((await sam.as(`/households/${b.id}/clone`, { method: "POST", body: JSON.stringify({ name: "Peek" }) })).status).toBe(404);
    expect((await sam.as(`/households/${b.id}`, { method: "PATCH", body: JSON.stringify({ name: "Mine" }) })).status).toBe(404);
    expect((await sam.as(`/households/${b.id}`, { method: "DELETE" })).status).toBe(404);
    // one that doesn't exist at all is ignored the same way
    expect((await sam.as("/state", { household: "no-such" })).status).toBe(200);

    // Created and cloned households belong to the creator, not to the owner
    const made = await (await sam.as("/households", { method: "POST", body: JSON.stringify({ name: "Sam's" }) })).json();
    expect(h.users.roleIn(sam.id, made.id)).toBe("owner");
    const cloned = await (await sam.as(`/households/${a}/clone`, { method: "POST", body: JSON.stringify({ name: "Copy" }) })).json();
    expect(h.users.roleIn(sam.id, cloned.id)).toBe("owner");
    expect(h.users.roleIn(h.owner.id, made.id)).toBeUndefined();
    expect((await sam.as("/households")).status).toBe(200);
    expect((await (await h.req("/households")).json()).households.map((x: any) => x.id)).toEqual([a, b.id]);

    // Remove forgets the memberships
    expect((await sam.as(`/households/${made.id}`, { method: "DELETE" })).status).toBe(200);
    expect(h.users.roleIn(sam.id, made.id)).toBeUndefined();
  });

  it("the claim gives the owner every household and touches no household file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gmoney-upgrade-"));
    const first = new Households(dir);
    const ids = ["home", first.create("Cabin").id, first.create("Rental").id];
    for (const [i, id] of ids.entries()) {
      const l = first.ledger(id);
      l.execute({ type: "createAccount", name: `Checking ${i}` });
      l.db.close();
    }
    const files = () => [...readdirSync(dir, { recursive: true, encoding: "utf8" })].filter((f) => f.endsWith(".db")).filter((f) => f !== "users.db").sort();
    const before = Object.fromEntries(files().map((f) => [f, sha(join(dir, f))]));
    expect(Object.keys(before)).toHaveLength(3);

    const h = freshApp({ dir });
    const lines: string[] = [];
    h.claim.announce((l) => lines.push(l));
    const code = lines.join("").match(/([0-9A-Z]{4}-){3}[0-9A-Z]{4}/)![0];
    const { ticket } = await (await h.post("/auth/setup/check", { code })).json();
    const res = await h.post("/auth/setup/password", { ticket, name: "Alex", password: "three plain river stones" });
    expect(res.status).toBe(200);
    const owner = h.users.owner()!;
    expect(h.users.memberships(owner.id).map((m) => m.householdId).sort()).toEqual([...ids].sort());
    expect(h.users.memberships(owner.id).every((m) => m.role === "owner")).toBe(true);
    expect(Object.fromEntries(files().map((f) => [f, sha(join(dir, f))]))).toEqual(before);

    // A household added by hand afterwards goes to the owner at the next start (index.ts runs this)
    const second = new Households(dir);
    const late = second.create("Late");
    expect(h.users.assignOrphans(second.list().map((x) => x.id))).toEqual([late.id]);
    expect(h.users.roleIn(owner.id, late.id)).toBe("owner");
    expect(h.users.assignOrphans(second.list().map((x) => x.id))).toEqual([]);
  });

  it("a debug bundle opened as a household is the opener's", async () => {
    const h = signedInApp();
    const bundle = await (await h.req("/debug-bundle", { method: "POST" })).json();
    expect(bundle.id).toBeTruthy();
    const gz = new Uint8Array(await (await h.req(`/debug-bundle/${bundle.id}`)).arrayBuffer());
    const opened = await h.req("/households/bundle?name=Bundle", { method: "POST", body: gz, headers: { "content-type": "application/gzip" } });
    expect(opened.status).toBe(200);
    const { id } = await opened.json();
    expect(h.users.roleIn(h.owner.id, id)).toBe("owner");
  });
});

describe("a tab left open on another household", () => {
  const setup = async () => {
    const h = signedInApp();
    const copy = await (await h.req("/households/home/clone", { method: "POST", body: JSON.stringify({ name: "Copy" }) })).json();
    const names = async (id: string) => (await (await h.req("/state", { household: id })).json()).accounts.map((a: any) => a.name);
    // The browser has switched to the copy; `shown` is what the tab sending this still draws.
    const from = (shown: string | undefined, path: string, init: RequestInit = {}) =>
      h.req(path, { ...init, household: copy.id, headers: shown ? { "x-gmoney-household": shown, ...(init.headers as Record<string, string>) } : init.headers });
    const add = (name: string) => ({ method: "POST", body: JSON.stringify({ type: "createAccount", name }) });
    return { h, copy, names, from, add };
  };

  it("refuses its reads, commands, uploads and migration decision, and writes nothing to either household", async () => {
    const { h, copy, names, from, add } = await setup();
    const events = (id: string) => (h.households.ledger(id).db.prepare("SELECT count(*) AS n FROM events").get() as { n: number }).n;
    const before = [events("home"), events(copy.id)];
    const csv = "Date,Description,Amount\n01/14/2026,Corner Cafe,-5.50\n";
    const tries: [string, RequestInit][] = [
      ["/state", {}],
      ["/commands", add("Stale")],
      ["/import?name=a.csv", { method: "POST", body: csv, headers: { "content-type": "application/octet-stream" } }],
      ["/migration", {}],
      ["/migration", { method: "POST", body: JSON.stringify({ accept: ["newer"] }) }],
    ];
    for (const [path, init] of tries) {
      const res = await from("home", path, init);
      expect([path, res.status, (await res.json()).code]).toEqual([path, 409, "household_switched"]);
    }
    expect([events("home"), events(copy.id)]).toEqual(before);
    expect(await names("home")).toEqual([]);
    expect(await names(copy.id)).toEqual([]);
  });

  it("lets through the household it names, or no name at all, and still lists households", async () => {
    const { copy, names, from, add } = await setup();
    expect((await from(copy.id, "/commands", add("Named"))).status).toBe(200);
    expect((await from(undefined, "/commands", add("Unnamed"))).status).toBe(200);
    expect(await names(copy.id)).toEqual(["Named", "Unnamed"]);
    expect((await from("home", "/households")).status).toBe(200);
    expect((await from("home", "/health")).status).toBe(200);
    expect((await from("home", "/households/switch", { method: "POST", body: JSON.stringify({ id: "home" }) })).status).toBe(200);
  });
});
