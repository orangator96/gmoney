import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { callTool, toolsFor, type ToolContext } from "./tools.ts";

const READ = { readOnlyHint: true, idempotentHint: true, openWorldHint: false } as const;
const CHANGES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
// Suggest tools leave proposals for the user to review; they never change the user's own data, and repeating one is a no-op.
const SUGGEST = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

/**
 * One MCP server over one household's ledger: the tools the context's access level allows (read, or read and
 * suggest). A thin wrapper over the tool list.
 */
export function createMcpServer(ctx: ToolContext) {
  const server = new McpServer({ name: "gmoney", version: "0.1.0" });
  // Only the tools the context's access level allows are listed; callTool refuses the rest too.
  for (const t of toolsFor({ kind: "mcp" }, ctx.scope ?? "read")) {
    server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: t.needs === "suggest" ? SUGGEST : t.needs && t.needs !== "read" ? CHANGES : READ }, (args: unknown) => {
      // The name the client gave when it connected, else the one the host got another way (the x-gmoney-client header).
      const client = server.server.getClientVersion()?.name ?? (ctx.caller?.kind === "mcp" ? ctx.caller.client : undefined);
      const r = callTool(t.name, args, { ...ctx, caller: { kind: "mcp", client } });
      return r.ok
        ? { content: [{ type: "text" as const, text: JSON.stringify(r.value) }] }
        : { isError: true as const, content: [{ type: "text" as const, text: r.error }] };
    });
  }
  return server;
}
