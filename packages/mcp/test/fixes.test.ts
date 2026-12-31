import { describe, expect, it } from "vitest";
import { Ledger, openDb, proposer, type Command } from "@gmoney/core";
import { callTool, SUGGEST_TOOLS, toolSpecs, type ToolContext } from "../src/index.ts";

const setup = () => {
  const L = new Ledger(openDb(":memory:"));
  const acct = (L.execute({ type: "createAccount", name: "Checking 123456789", startingBalance: 0, startingDate: "2026-01-01" } as Command).result as { id: string }).id;
  const add = (date: string, payee: string) => (L.execute({ type: "addTransaction", accountId: acct, date, amount: -1000, payee, cleared: "cleared" } as Command).result as { id: string }).id;
  const [a, b] = [add("2026-03-01", "Cafe"), add("2026-03-02", "Cafe again")];
  const ctx = (scope: ToolContext["scope"]): ToolContext => ({ ledger: L, scope, propose: proposer(L), actor: "user:u1/token:t1", caller: { kind: "mcp", client: "Test" }, households: { list: () => [], current: () => "home" } });
  const call = (name: string, args: Record<string, unknown>, scope: ToolContext["scope"] = "suggest") => callTool(name, args, ctx(scope)) as { ok: boolean; value: any };
  return { L, acct, a, b, call };
};

describe("suggest_fixes, Ask Glen's own", () => {
  const ask = (L: Ledger): ToolContext => ({ ledger: L, propose: proposer(L), caller: { kind: "feature", feature: "ask" }, households: { list: () => [], current: () => "home" }, feature: { model: "m9" } });

  it("suggests from what find_duplicates shows, and gives the account now and with the fix", () => {
    const { L, acct, call } = setup();
    const [first, second] = call("find_duplicates", { accountId: acct }).value.pairs[0].rows.map((s: any) => s.transaction.id);
    const fix = (items: object[]) => (callTool("suggest_fixes", { items }, ask(L)) as any).value;
    const r = fix([{ kind: "duplicate", keepId: first, removeId: second, reason: "Two copies" }]);
    expect(r.results).toEqual([{ status: "created", id: expect.any(String) }]);
    expect(r.accounts).toEqual([expect.objectContaining({ accountId: acct, name: "Checking ••••", now: expect.objectContaining({ total: -2000, agrees: null }), withOpenFixes: expect.objectContaining({ total: -1000 }) })]);
    expect(L.listTransactions({ accountId: acct })).toHaveLength(2);
    expect(call("list_suggestions", {}).value[0]).toMatchObject({ kind: "duplicate", transactionId: second, keepTransactionId: first, parts: null, reason: "Two copies" });
    expect(fix([{ kind: "cleared", transactionId: first, reason: "x" }]).results[0]).toMatchObject({ status: "skipped", code: "already_cleared" });
  });

  const add = (accountId: string) => ({ items: [{ kind: "add", accountId, date: "2026-05-01", amount: -1, payee: "x", reason: "x" }] });
  const suggestNames = (feature: string) => toolSpecs({ kind: "feature", feature }, "write").map((t) => t.name).filter((n) => SUGGEST_TOOLS.some((t) => t.name === n));

  it("isn't there for an outside client, whatever its token", () => {
    const { acct, call } = setup();
    for (const scope of ["read", "suggest", "write"] as const) expect(call("suggest_fixes", add(acct), scope)).toMatchObject({ ok: false });
    expect(toolSpecs({ kind: "mcp" }, "write").map((t) => t.name)).not.toContain("suggest_fixes");
    expect(toolSpecs(undefined, "write").map((t) => t.name)).not.toContain("suggest_fixes");
  });

  it("lets Ask Glen use this suggest tool and no other, and no other feature use any", () => {
    const { L, acct, b } = setup();
    expect(suggestNames("ask")).toEqual(["suggest_fixes"]);
    expect(suggestNames("categorize")).toEqual([]);
    const ctx = (feature: string): ToolContext => ({ ledger: L, propose: proposer(L), caller: { kind: "feature", feature }, households: { list: () => [], current: () => "home" }, feature: { model: "m9" } });
    expect(callTool("suggest_fixes", add(acct), ctx("categorize"))).toMatchObject({ ok: false });
    expect(callTool("suggest_changes", { items: [{ transactionId: b, categoryId: "c", reason: "x" }] }, ctx("ask"))).toMatchObject({ ok: false });
    const r = callTool("suggest_fixes", add(acct), ctx("ask"));
    expect(r).toMatchObject({ ok: true, value: { forUser: { fixes: [{ accountId: acct, count: 1 }] } } });
    expect(L.fixesFor(null).fixes[0]!.origin).toEqual({ kind: "feature", name: "ask", model: "m9" });
  });
});
