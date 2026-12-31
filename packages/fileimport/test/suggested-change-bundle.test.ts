import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { Ledger, openDb, proposer, q, type Command } from "@gmoney/core";
import { makeDebugBundle } from "../src/index.ts";

describe("a suggested memo and split in a debug bundle", () => {
  it("keeps none of the memo or split text, before and after applying and undo", () => {
    const L = new Ledger(openDb(":memory:"));
    const run = (cmd: Command) => L.execute(cmd);
    const made = (name: string) => (run({ type: "createCategory", parentId: null, name } as Command).result as { id: string }).id;
    const [a, b] = [made("Zebrawood Supplies"), made("Quillfeather Club")];
    const account = (run({ type: "createAccount", name: "Checking" } as Command).result as { id: string }).id;
    const id = (run({ type: "addTransaction", accountId: account, date: "2026-03-01", amount: -3000, payee: "Shop", memo: "Zanzibar trip" } as Command).result as { id: string }).id;
    const [made1] = proposer(L)({ kind: "mcp", name: "Test" }, [
      { kind: "change", transactionId: id, memo: "Marzipan order", split: [{ categoryId: a, amount: -1000, memo: "Gooseberry half" }, { categoryId: b, amount: -2000 }] },
    ]);
    expect(made1).toMatchObject({ status: "created" });
    const bundle = () => {
      const path = join(mkdtempSync(join(tmpdir(), "bundle-test-")), "b.db");
      writeFileSync(path, gunzipSync(makeDebugBundle(L).bytes));
      const B = new Ledger(openDb(path));
      const text = ["proposals", "events", "transactions", "splits"].flatMap((t) => q.all(B.db, `SELECT * FROM ${t}`).map((r) => Object.values(r).join(" "))).join("\n");
      for (const word of ["Zanzibar", "Marzipan", "Gooseberry"]) expect(text).not.toContain(word);
    };
    bundle();
    const p = L.listProposals({})[0]!;
    const done = run({ type: "acceptProposal", id: p.id, version: p.version });
    bundle();
    run({ type: "undoAction", actionId: done.actionId } as Command);
    bundle();
  });
});
