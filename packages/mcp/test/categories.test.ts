import { describe, expect, it } from "vitest";
import { Ledger, openDb, proposer, type Command } from "@gmoney/core";
import { callTool, toolSpecs, type ToolContext } from "../src/index.ts";

const setup = () => {
  const L = new Ledger(openDb(":memory:"));
  const acct = (L.execute({ type: "createAccount", name: "Cash", startingBalance: 0, startingDate: "2026-01-01" } as Command).result as { id: string }).id;
  const category = (name: string) => (L.execute({ type: "createCategory", name, parentId: null } as Command).result as { id: string }).id;
  const coffee = category("Coffee shops");
  const dining = category("Dining out");
  L.execute({ type: "addTransaction", accountId: acct, date: "2026-03-01", amount: -500, payee: "Beans", categoryId: coffee } as Command);
  const ctx = (scope: ToolContext["scope"], kind: "mcp" | "feature" = "mcp"): ToolContext => ({ ledger: L, scope, propose: proposer(L), actor: "user:u1/token:t1", caller: kind === "mcp" ? { kind, client: "Test" } : { kind, feature: "ask" }, households: { list: () => [], current: () => "home" } });
  const call = (name: string, args: Record<string, unknown>, scope: ToolContext["scope"] = "suggest") => callTool(name, args, ctx(scope)) as { ok: boolean; value: any };
  return { L, coffee, dining, call, ctx };
};

describe("suggest_category_changes", () => {
  it("suggests a set and says what each change touches, changing no category", () => {
    const { L, coffee, dining, call } = setup();
    const before = JSON.stringify(L.listCategories());
    const changes = [
      { action: "create", ref: "new:food", name: "Food 123456789", parent: null },
      { action: "move", category: dining, parent: "new:food" },
      { action: "merge", category: coffee, into: dining },
    ];
    const r = call("suggest_category_changes", { changes, summary: "Tidy" });
    expect(r.value).toMatchObject({ status: "created", toDistribute: null });
    expect(r.value.changes).toEqual([
      { change: 1, action: "create", from: null, to: "Food ••••", transactions: 0, rules: 0, warnings: [] },
      { change: 2, action: "move", from: "Dining out", to: "Food •••• > Dining out", transactions: 0, rules: 0, warnings: [] },
      { change: 3, action: "merge", from: "Coffee shops", to: "Food •••• > Dining out", transactions: 1, rules: 0, warnings: [] },
    ]);
    expect(JSON.stringify(L.listCategories())).toBe(before);
    expect(call("list_suggestions", {}).value[0]).toMatchObject({ kind: "categories", reason: "Tidy", parts: null, changes: [{ change: "Create Food •••• under the top level", leftOut: false }, {}, {}] });
  });

  it("lists every change that can't be made", () => {
    const { coffee, call } = setup();
    const r = call("suggest_category_changes", { changes: [{ action: "delete", category: coffee }, { action: "rename", category: "nope", name: "x" }] });
    expect(r.value).toMatchObject({ status: "skipped", problems: [{ change: 2 }] });
  });

  it("isn't there for a read token or gmoney's own features", () => {
    const { coffee, call, ctx } = setup();
    const args = { changes: [{ action: "hide", category: coffee }] };
    expect(call("suggest_category_changes", args, "read")).toMatchObject({ ok: false });
    expect(callTool("suggest_category_changes", args, ctx("write", "feature"))).toMatchObject({ ok: false });
    expect(toolSpecs({ kind: "feature", feature: "ask" }, "write").map((t) => t.name)).not.toContain("suggest_category_changes");
  });

  it("gives gmoney's own features no usage", () => {
    const { ctx } = setup();
    const r = callTool("list_categories", { usage: true }, ctx("read", "feature")) as any;
    expect(r.value.length).toBeGreaterThan(0);
    expect(r.value[0]).not.toHaveProperty("transactions");
  });

  it("adds what uses each category only when asked", () => {
    const { coffee, call } = setup();
    expect(call("list_categories", {}).value.find((c: any) => c.id === coffee)).not.toHaveProperty("transactions");
    expect(call("list_categories", { usage: true }).value.find((c: any) => c.id === coffee)).toMatchObject({ transactions: 1, rules: 0, lastUsed: "2026-03-01", inBudget: false, hasGoal: false, hiddenItself: false });
  });
});
