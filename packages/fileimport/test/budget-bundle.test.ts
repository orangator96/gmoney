import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { Ledger, openDb, q, type Command } from "@gmoney/core";
import { makeDebugBundle } from "../src/index.ts";

it("scrubs the budget: names and amounts gone, what it holds still linked", () => {
  const L = new Ledger(openDb(":memory:"));
  const run = (cmd: Command) => L.execute(cmd).result as any;
  const day = new Date().toISOString().slice(0, 10);
  const chk = run({ type: "createAccount", name: "Margaret's Checking", accountType: "checking", startingBalance: 5_000_000, startingDate: day });
  const food = run({ type: "createCategory", parentId: null, name: "Margaret's Treats" });
  run({ type: "startBudget", date: day });
  run({ type: "moveMoney", from: null, to: { categoryId: food.id }, amount: 1_234_567, date: day, lastMoveId: null });
  expect(chk.id).toBeTruthy();

  const dir = mkdtempSync(join(tmpdir(), "gmoney-budget-bundle-"));
  try {
    const path = join(dir, "bundle.db");
    writeFileSync(path, gunzipSync(makeDebugBundle(L, { seed: "budget" }).bytes));
    const db = new DatabaseSync(path, { readOnly: true });
    const moves = q.all(db, "SELECT * FROM envelope_moves");
    expect(moves).toHaveLength(1);
    expect(moves[0]!.to_category_id).toBe(food.id);
    expect(moves[0]!.amount).not.toBe(1_234_567);
    expect(q.all(db, "SELECT used_from FROM category_budgets")).toHaveLength(1);
    const everything = ["budget", "category_budgets", "envelope_moves", "categories", "events"].map((t) => JSON.stringify(q.all(db, `SELECT * FROM ${t}`))).join();
    expect(everything).not.toContain("Margaret");
    expect(everything).not.toContain("1234567");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
