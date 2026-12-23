import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { addMember } from "./helpers/members.ts";
import { signedInApp } from "./helpers/auth.ts";

/** The owner owns Home; Vera may only look at it, and owns a household of their own. */
function setup() {
  const h = signedInApp();
  const theirs = h.households.create("Vera's place");
  const vera = addMember(h, "Vera", [theirs.id], "owner");
  h.users.addMembership(vera.id, "home", "view-only");
  h.households.update("home", { name: "Café Home!" });
  const run = (cmd: any) => h.households.ledger("home").execute(cmd, "user").result as any;
  const checking = run({ type: "createAccount", name: "Every Day", accountType: "checking", startingBalance: 1000, startingDate: "2026-01-01" }).id as string;
  run({ type: "addTransaction", accountId: checking, date: "2026-03-05", amount: -250, payee: "Corner Shop" });
  const elsewhere = h.households.ledger(theirs.id).execute({ type: "createAccount", name: "Theirs", accountType: "checking" } as any, "user").result as any;
  const token = (scope: "read" | "write") => ({ authorization: `Bearer ${h.users.createToken(h.owner.id, { name: `${scope} ${Math.random()}`, scope, householdId: null, expiresInDays: null }).token}` });
  return { h, vera, theirs: theirs.id, checking, elsewhere: elsewhere.id as string, token };
}
const TODAY = /\d{4}-\d{2}-\d{2}/.source;
const leftovers = (dir: string) => [dir, join(dir, "households")].flatMap((d) => readdirSync(d)).filter((f) => f.startsWith("."));

describe("download routes", () => {
  it("names each file after the household, and the account when there's one", async () => {
    const { h, checking } = setup();
    for (const [path, name] of [
      ["/export/csv", `gmoney-Cafe-Home-${TODAY}.csv`],
      [`/export/csv?account=${checking}`, `gmoney-Cafe-Home-Every-Day-${TODAY}.csv`],
      [`/export/csv?show=all&accountId=${checking}`, `gmoney-Cafe-Home-Every-Day-${TODAY}.csv`],
      ["/export/json", `gmoney-Cafe-Home-${TODAY}.json`],
      ["/export/file", `gmoney-Cafe-Home-${TODAY}.gmoney`],
    ]) {
      const res = await h.req(path!, { household: "home" });
      expect([path, res.status]).toEqual([path, 200]);
      expect(res.headers.get("content-disposition")).toMatch(new RegExp(`filename="${name}"`));
      expect((await res.arrayBuffer()).byteLength).toBe(Number(res.headers.get("content-length")));
    }
    expect(leftovers(h.dir)).toEqual([]);
  });

  it("filters the CSV as the list does, and refuses an account of another household", async () => {
    const { h, elsewhere } = setup();
    const text = await (await h.req("/export/csv?q=corner", { household: "home" })).text();
    expect(text.trim().split("\r\n").length).toBe(2);
    expect((await h.req(`/export/csv?account=${elsewhere}`, { household: "home" })).status).toBe(404);
    expect((await h.req("/export/csv?from=nonsense", { household: "home" })).status).toBe(400);
  });

  it("gives any role CSV and JSON, and the gmoney file only to an owner", async () => {
    const { vera, theirs } = setup();
    expect((await vera.as("/export/csv", { household: "home" })).status).toBe(200);
    expect((await vera.as("/export/json", { household: "home" })).status).toBe(200);
    expect((await vera.as("/export/file", { household: "home" })).status).toBe(403);
    expect((await vera.as("/export/file", { household: theirs })).status).toBe(200);
  });

  it("lets a read token fetch CSV and JSON, and no token the gmoney file", async () => {
    const { h, token } = setup();
    const read = token("read");
    const write = token("write");
    for (const [path, status] of [["/export/csv", 200], ["/export/json", 200], ["/export/file", 403]] as const) {
      for (const headers of [read, write]) expect([path, (await h.app.request(path, { headers })).status]).toEqual([path, status]);
    }
    expect((await h.app.request("/export/csv")).status).toBe(401);
  });

  it("opens a downloaded gmoney file or a debug bundle as a new household, and refuses anything else", async () => {
    const { h } = setup();
    const file = new Uint8Array(await (await h.req("/export/file", { household: "home" })).arrayBuffer());
    const open = (body: Uint8Array, name: string) => h.req(`/households/bundle?name=${name}`, { method: "POST", body: body as any, headers: { "content-type": "application/octet-stream" } });
    const res = await open(file, "Copy");
    expect(res.status).toBe(200);
    const made = (await res.json()) as any;
    expect(made).toMatchObject({ name: "Copy", origin: "file", autoSync: true });
    expect(h.users.roleIn(h.owner.id, made.id)).toBe("owner");
    expect(h.households.ledger(made.id).listAccounts()[0]!.balance).toBe(750);
    for (const junk of [new TextEncoder().encode("junk"), gzipSync("junk"), new Uint8Array(0)]) expect((await open(junk, "Junk")).status).toBe(400);
    expect(h.households.list().length).toBe(3);
    expect(leftovers(h.dir)).toEqual([]);
  });

  it("refuses a file over the limit without reading it all", async () => {
    const { h } = setup();
    const res = await h.req("/households/bundle?name=Big", { method: "POST", body: "x", headers: { "content-length": String(600 * 1024 * 1024) } });
    expect(res.status).toBe(413);
  });
});
