// Whether outside assistants may connect over `/mcp`, and the two routes behind the switch in Settings
// (docs/specs/2026-12-23-connect-assistant). Mounted on the signed-in /auth routes, so an API token never reaches them.
import { Hono } from "hono";
import { dataClassLabels, DATA_CLASS_IDS, type DataClassId } from "@gmoney/ai";
import type { Users } from "@gmoney/core";
import { toolSpecs } from "@gmoney/mcp";
import { sessionOf, stillSignedIn } from "./session.ts";

/** GMONEY_MCP=0: whoever runs the server keeps it off, whatever the switch says. */
export const mcpLocked = () => process.env.GMONEY_MCP === "0";

/**
 * The one place that decides whether `/mcp` is on. GMONEY_MCP=0 wins; then the switch, once someone has used it; until
 * then GMONEY_MCP=1. Without a users database (blocked) the switch can't be read, so only the variable counts.
 */
export const mcpEnabled = (users: Users | undefined) => !mcpLocked() && (users?.assistantsChoice() ?? process.env.GMONEY_MCP === "1");

/** Household names and ids reach an assistant but never gmoney's own features, so they aren't in DATA_CLASSES. */
const HOUSEHOLDS = { id: "households", label: "Household names", example: "Home" };

/** What an assistant with "Read and suggest" can read, worked out from its tools so a new one can't be left out. */
function shares() {
  const ids = new Set(toolSpecs({ kind: "mcp" }, "suggest").flatMap((t) => t.dataClasses));
  const known = [...ids].filter((id): id is DataClassId => (DATA_CLASS_IDS as string[]).includes(id));
  return [...dataClassLabels(known), HOUSEHOLDS];
}

export function createAssistantRoutes(users: Users) {
  const app = new Hono();
  const state = () => ({ on: mcpEnabled(users), locked: mcpLocked(), shares: shares() });

  app.get("/assistants", (c) => c.json(state()));

  app.put("/assistants", async (c) => {
    const { userId, token } = sessionOf(c);
    const b = ((await c.req.json().catch(() => ({}))) ?? {}) as { on?: unknown };
    // Signed out while the body arrived (a reset): switching on would let tokens in.
    if (!stillSignedIn(users, token)) return c.json({ error: "You're signed out. Sign in again.", code: "signed_out" }, 401);
    if (!users.isServerOwner(userId)) return c.json({ error: "Only whoever runs this server can do that.", code: "forbidden" }, 403);
    if (mcpLocked()) return c.json({ error: "Kept off by GMONEY_MCP=0 on the server.", code: "locked" }, 409);
    if (typeof b.on !== "boolean") return c.json({ error: "Say whether it should be on or off.", code: "bad_request" }, 400);
    users.setAssistants(userId, b.on, mcpEnabled(users));
    return c.json(state());
  });

  return app;
}
