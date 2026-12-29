import { describe, expect, it } from "vitest";
import { Ledger, openDb, proposer, type Command } from "@gmoney/core";
import { callTool, toolSpecs, type ToolContext } from "../src/index.ts";

const setup = () => {
  const L = new Ledger(openDb(":memory:"));
  const acct = (L.execute({ type: "createAccount", name: "Checking 123456789", startingBalance: 0, startingDate: "2026-01-01" } as Command).result as { id: string }).id;
  const add = (date: string, payee: string) => (L.execute({ type: "addTransaction", accountId: acct, date, amount: -1000, payee, cleared: "cleared" } as Command).result as { id: string }).id;
  const [a, b] = [add("2026-03-01", "Cafe"), add("2026-03-02", "Cafe again")];
  const ctx = (scope: ToolContext["scope"]): ToolContext => ({ ledger: L, scope, propose: proposer(L), actor: "user:u1/token:t1", caller: { kind: "mcp", client: "Test" }, households: { list: () => [], current: () => "home" } });
  const call = (name: string, args: Record<string, unknown>, scope: ToolContext["scope"] = "suggest") => callTool(name, args, ctx(scope)) as { ok: boolean; value: any };
  return { L, acct, a, b, call };
};

describe("suggest_fixes", () => {
  it("suggests from what find_duplicates shows, and gives the account now and with the fix", () => {
    const { L, acct, call } = setup();
    const [first, second] = call("find_duplicates", { accountId: acct }).value.pairs[0].rows.map((s: any) => s.transaction.id);
    const r = call("suggest_fixes", { items: [{ kind: "duplicate", keepId: first, removeId: second, reason: "Two copies" }], model: "m1" });
    expect(r.value.results).toEqual([{ status: "created", id: expect.any(String) }]);
    expect(r.value.accounts).toEqual([expect.objectContaining({ accountId: acct, name: "Checking ••••", now: expect.objectContaining({ total: -2000, agrees: null }), withOpenFixes: expect.objectContaining({ total: -1000 }) })]);
    expect(L.listTransactions({ accountId: acct })).toHaveLength(2);
    expect(call("list_suggestions", {}).value[0]).toMatchObject({ kind: "duplicate", transactionId: second, keepTransactionId: first, parts: null, reason: "Two copies" });
    expect(call("suggest_fixes", { items: [{ kind: "cleared", transactionId: first, reason: "x" }] }).value.results[0]).toMatchObject({ status: "skipped", code: "already_cleared" });
  });

  it("isn't there for a read token or for gmoney's own features", () => {
    const { acct, call } = setup();
    expect(call("suggest_fixes", { items: [{ kind: "add", accountId: acct, date: "2026-05-01", amount: -1, payee: "x", reason: "x" }] }, "read")).toMatchObject({ ok: false });
    expect(toolSpecs({ kind: "feature", feature: "ask" }).map((t) => t.name)).not.toContain("suggest_fixes");
  });
});
