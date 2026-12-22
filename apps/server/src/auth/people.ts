import { Hono, type Context } from "hono";
import type { Role, Users } from "@gmoney/core";
import { insecureRefused } from "./origin.ts";
import { sessionOf } from "./session.ts";

/**
 * People and invites, under /auth, so only a signed-in browser reaches them. Who may do what is checked in `Users`;
 * its errors become responses in the household app.
 */
export function createPeopleRoutes({ users, householdIds, removeHousehold }: { users: Users; householdIds: () => string[]; removeHousehold?: (id: string) => void }) {
  const people = new Hono();
  const me = (c: Context) => sessionOf(c).userId;
  const body = async (c: Context) => ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, any>;

  people.get("/people", (c) => {
    const invites = users.invites(me(c)); // refuses anyone but the server owner, before the list is read
    return c.json({
      people: users.list().map((u) => ({ id: u.id, name: u.name, createdAt: u.createdAt, lastSignIn: u.lastSignIn, households: u.memberships.length, you: u.id === me(c) })),
      invites,
    });
  });
  people.post("/invites", async (c) => {
    // The code would travel in the clear.
    if (insecureRefused(c)) return c.json({ error: "This is plain HTTP to a public address, so gmoney won't hand out an invite over it. Use HTTPS (see how to secure it), or continue without HTTPS on purpose.", code: "insecure" }, 403);
    const b = await body(c);
    return c.json(users.createInvite(me(c), { householdId: b.householdId as string | undefined, role: b.role as Role | undefined }));
  });
  people.delete("/invites/:id", (c) => {
    users.revokeInvite(me(c), c.req.param("id"));
    return c.json({ ok: true });
  });
  people.get("/people/:id/removal", (c) => c.json(users.removalPreview(me(c), c.req.param("id"))));
  people.post("/people/:id/reset", (c) => {
    // The code would travel in the clear.
    if (insecureRefused(c)) return c.json({ error: "This is plain HTTP to a public address, so gmoney won't hand out a reset link over it. Use HTTPS (see how to secure it), or continue without HTTPS on purpose.", code: "insecure" }, 403);
    return c.json(users.createResetLink(me(c), c.req.param("id")));
  });
  people.delete("/people/:id", async (c) => {
    const b = await body(c);
    const newOwners = b.newOwners && typeof b.newOwners === "object" ? (b.newOwners as Record<string, string>) : undefined;
    const { removeHouseholds } = users.removeUser(me(c), c.req.param("id"), { confirm: String(b.confirm ?? ""), removeHouseholds: b.removeHouseholds === true, newOwners, onServer: householdIds() });
    let kept = 0;
    for (const id of removeHouseholds) {
      try {
        removeHousehold?.(id);
      } catch (e) {
        // The person is gone either way. What stays has no member, so nobody is handed it and it no longer syncs.
        kept++;
        console.error(`Couldn't remove a household of a removed person (${id}):`, e);
      }
    }
    return c.json({ ok: true, householdsRemoved: removeHouseholds.length - kept, householdsKept: kept });
  });
  return people;
}
