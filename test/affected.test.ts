import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { plan, type Module } from "../scripts/affected.ts";

const module = (dir: string, ...uses: string[]): Module => ({ dir, name: dir.split("/")[1], uses });
const modules = [
  module("packages/core"),
  module("packages/mcp", "core"),
  module("packages/ai", "core", "mcp"),
  module("apps/server", "core", "ai", "web"),
  module("apps/web"),
];

describe("which tests a change calls for", () => {
  it("runs a changed module and whatever uses it, directly or not", () => {
    expect(plan(["packages/mcp/src/tools.ts"], modules)).toEqual({ kind: "some", folders: ["test/boundaries", "packages/mcp/test/", "packages/ai/test/", "apps/server/test/"] });
  });

  it("includes a module whose tests read the changed one's files", () => {
    expect(plan(["apps/web/src/App.tsx"], modules)).toEqual({ kind: "some", folders: ["test/boundaries", "apps/server/test/", "apps/web/test/"] });
  });

  it("runs everything for core or a file outside every module", () => {
    for (const file of ["packages/core/src/ledger.ts", "pnpm-lock.yaml", "scripts/bundle.mjs", "test/boundaries.test.ts"]) {
      expect(plan(["apps/web/src/App.tsx", file], modules).kind).toBe("all");
    }
  });

  it("no test reaches another module by a path the planner can't see", () => {
    const root = join(import.meta.dirname, "..");
    const found = ["packages", "apps"].flatMap((group) =>
      readdirSync(join(root, group)).flatMap((name) => {
        const dir = join(root, group, name, "test");
        if (!existsSync(dir)) return [];
        return readdirSync(dir, { recursive: true, encoding: "utf8" })
          .filter((f) => /\.tsx?$/.test(f))
          .filter((f) => /["'`](?:apps|packages)\/[a-z-]+\//.test(readFileSync(join(dir, f), "utf8")))
          .map((f) => `${group}/${name}/test/${f}`);
      }),
    );
    // cli's own test starts the cli; a path to another module in a string is a link test:affected would miss.
    expect(found).toEqual(["apps/cli/test/mcp-stdio.test.ts"]);
  });

  it("runs nothing for documentation", () => {
    expect(plan(["README.md", "docs/DESIGN.md", "apps/web/CLAUDE.md"], modules)).toEqual({ kind: "none" });
  });
});
