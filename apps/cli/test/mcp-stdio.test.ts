import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("gmoney mcp over stdio", () => {
  it("answers initialize and tools/list with nothing but JSON-RPC on stdout", async () => {
    const root = resolve(import.meta.dirname, "../../..");
    const data = mkdtempSync(join(tmpdir(), "gmoney-mcp-"));
    const child = spawn(join(root, "node_modules/.bin/tsx"), ["apps/cli/src/index.ts", "mcp"], { cwd: root, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", GMONEY_DATA: data }, stdio: ["pipe", "pipe", "pipe"] });
    try {
      const lines: string[] = [];
      let buf = "";
      const seen = new Promise<void>((done, fail) => {
        const timer = setTimeout(() => fail(new Error("no answer from gmoney mcp")), 30_000);
        child.stdout.on("data", (d) => {
          buf += d.toString();
          const parts = buf.split("\n");
          buf = parts.pop() ?? "";
          for (const l of parts) if (l.trim()) lines.push(l);
          if (lines.some((l) => JSON.parse(l).id === 2)) (clearTimeout(timer), done());
        });
        child.on("error", fail);
      });
      const send = (m: object) => child.stdin.write(JSON.stringify(m) + "\n");
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      await seen;
      const messages = lines.map((l) => JSON.parse(l));
      expect(messages.every((m) => m.jsonrpc === "2.0")).toBe(true);
      expect(messages.find((m) => m.id === 2).result.tools).toHaveLength(12);
    } finally {
      child.kill();
      rmSync(data, { recursive: true, force: true });
    }
  }, 60_000);
});
