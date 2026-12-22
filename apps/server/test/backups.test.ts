import { describe, expect, it } from "vitest";
import { addMember } from "./helpers/members.ts";
import { signedInApp } from "./helpers/auth.ts";

const json = async (r: Response | Promise<Response>) => (await r).json() as Promise<any>;
const post = (body: unknown = {}) => ({ method: "POST", body: JSON.stringify(body) });

/** The owner runs the server and owns Home. Sam owns a household of their own, and is a member of Home. */
async function setup() {
  const h = signedInApp();
  const private_ = h.households.create("Sam's secret place");
  const sam = addMember(h, "Sam", [private_.id], "owner");
  h.users.addMembership(sam.id, "home", "member");
  h.households.ledger("home").execute({ type: "createAccount", name: "Before", accountType: "checking" } as any, "user");
  const made = await json(h.req("/backups", post()));
  return { h, sam, private: private_.id, id: made.id as string };
}

describe("backup routes", () => {
  it("lets only whoever runs the server make, set, download and delete backups", async () => {
    const { h, sam, private: theirs, id } = await setup();
    for (const [path, init] of [["/backups", post()], ["/backups/settings", { method: "PATCH", body: "{}" }], [`/backups/${id}/download`, {}], [`/backups/${id}`, { method: "DELETE" }]] as const) {
      const res = await sam.as(path, { ...init, household: theirs });
      expect([path, res.status]).toEqual([path, 403]);
    }
    expect((await json(h.req("/backups/settings", { method: "PATCH", body: JSON.stringify({ every: "week", keep: 14 }) })))).toEqual({ every: "week", keep: 14 });
    expect((await h.req("/backups/settings", { method: "PATCH", body: JSON.stringify({ keep: 9 }) })).status).toBe(400);
    for (const bad of ["..%2Fusers", "nothing"]) expect((await h.req(`/backups/${bad}/download`)).status).toBe(404);
  });

  it("refuses tokens everywhere", async () => {
    const { h, id } = await setup();
    const { token } = h.users.createToken(h.owner.id, { name: "t", scope: "write", householdId: null, expiresInDays: null });
    const auth = { headers: { authorization: `Bearer ${token}` } };
    for (const [path, method] of [["/backups", "GET"], ["/backups", "POST"], [`/backups/${id}/download`, "GET"], [`/backups/${id}/restore`, "POST"]] as const) {
      const res = await h.app.request(path, { method, ...auth });
      expect([path, method, res.status]).toEqual([path, method, 403]);
    }
  });

  it("shows a household owner only their household's backups, with no sizes and no other household", async () => {
    const { h, sam, private: theirs, id } = await setup();
    const mine = await json(sam.as("/backups", { household: theirs }));
    expect(mine.server).toBeUndefined();
    expect(mine.backups).toEqual([{ id, at: expect.any(String), kind: "manual", canRestore: true, downloadedAt: null, deleted: false }]);
    expect(JSON.stringify(mine)).not.toContain(theirs);
    // A member of Home isn't an owner of it.
    expect((await sam.as("/backups", { household: "home" })).status).toBe(403);
    const all = await json(h.req("/backups"));
    expect(all.server).toMatchObject({ every: "day", keep: 7, running: false, lastError: null });
    expect(all.backups[0].bytes).toBeGreaterThan(0);
    expect(JSON.stringify(all)).not.toContain(theirs);
  });

  it("logs a download before sending it, and every household owner sees it, also after the backup is deleted", async () => {
    const { h, sam, private: theirs, id } = await setup();
    const res = await h.req(`/backups/${id}/download`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="gmoney-backup-${id}.tar.gz"`);
    expect((await res.arrayBuffer()).byteLength).toBe(Number(res.headers.get("content-length")));
    expect(h.users.authLog(5).some((e: any) => e.kind === "backup_downloaded")).toBe(true);
    expect((await json(sam.as("/backups", { household: theirs }))).backups[0].downloadedAt).toEqual(expect.any(String));
    expect((await h.req(`/backups/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await json(sam.as("/backups", { household: theirs }))).backups).toEqual([expect.objectContaining({ id, deleted: true, canRestore: false, downloadedAt: expect.any(String) })]);
  });

  it("refuses a download over plain HTTP at a public address", async () => {
    const { h, id } = await setup();
    const res = await h.req(`http://money.example.com/backups/${id}/download`, { headers: { origin: "http://money.example.com", host: "money.example.com" } });
    expect(res.status).toBe(403);
    expect((await json(res.clone())).code).toBe("insecure");
    expect(h.users.backupDownloads().size).toBe(0);
  });

  it("restores only for an owner of the open household, and tells its open tabs", async () => {
    const { h, sam, private: theirs, id } = await setup();
    // The server owner isn't a member of Sam's household, and a cookie naming it is ignored.
    const other = await h.req(`/backups/${id}/restore`, { ...post({ household: theirs }), household: theirs });
    expect(other.status).toBe(409);
    expect((await sam.as(`/backups/${id}/restore`, { ...post({ household: "home" }), household: "home" })).status).toBe(403);

    h.households.ledger("home").execute({ type: "createAccount", name: "After", accountType: "checking" } as any, "user");
    const stream = await h.req("/stream");
    const reader = stream.body!.getReader();
    await reader.read(); // the sequence number it starts with
    expect((await h.req(`/backups/${id}/restore`, post({ household: "home" }))).status).toBe(200);
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain("event: restored");
    const state = await json(h.req("/state"));
    expect(state.accounts.map((a: any) => a.name)).toEqual(["Before"]);
  });

  it("answers 503 for a household while it is being restored, and leaves the others alone", async () => {
    const { h, sam, private: theirs } = await setup();
    const release = h.households.hold("home");
    const res = await h.req("/state");
    expect(res.status).toBe(503);
    expect((await json(res.clone())).code).toBe("restoring");
    expect((await sam.as("/state", { household: theirs })).status).toBe(200);
    release();
    expect((await h.req("/state")).status).toBe(200);
  });
});
