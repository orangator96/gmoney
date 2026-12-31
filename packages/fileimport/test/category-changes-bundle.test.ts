import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { Ledger, openDb, proposer, q, type Command } from "@gmoney/core";
import { makeDebugBundle } from "../src/index.ts";

describe("category changes in a debug bundle", () => {
  it("keeps the steps and none of the words an assistant wrote, before and after undo", () => {
    const L = new Ledger(openDb(":memory:"));
    const made = (name: string) => (L.execute({ type: "createCategory", parentId: null, name } as Command).result as { id: string }).id;
    const a = made("Zebrawood Supplies");
    const b = made("Quillfeather Club");
    proposer(L)({ kind: "mcp", name: "Test" }, [
      {
        kind: "categories",
        summary: "Tidy the Zanzibar things",
        changes: [
          { action: "create", ref: "new:x", name: "Marzipan Corner", parent: null },
          { action: "move", category: a, parent: "new:x", reason: "Because of Marzipan" },
          { action: "rename", category: a, name: "Gooseberry Fund" },
          { action: "merge", category: b, into: a },
        ],
      },
    ]);
    const v = L.categoryChanges()!;
    const done = L.execute({ type: "applyCategoryChanges", id: v.id, version: v.version, basis: v.basis, leaveOut: [] });
    L.execute({ type: "undoAction", actionId: done.actionId } as Command);
    const path = join(mkdtempSync(join(tmpdir(), "bundle-test-")), "b.db");
    writeFileSync(path, gunzipSync(makeDebugBundle(L).bytes));
    const B = new Ledger(openDb(path));
    const text = ["proposals", "events", "categories"].flatMap((t) => q.all(B.db, `SELECT * FROM ${t}`).map((r) => Object.values(r).join(" "))).join("\n");
    for (const word of ["Zebrawood", "Quillfeather", "Zanzibar", "Marzipan", "Gooseberry"]) expect(text).not.toContain(word);
    expect(B.categoryChanges()!.steps.map((s) => [s.action, s.problem])).toEqual([["create", null], ["move", null], ["rename", null], ["merge", null]]);
  });
});
