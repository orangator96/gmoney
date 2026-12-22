import { describe, expect, it } from "vitest";
import { Ledger, openDb, q, type Command } from "@gmoney/core";
import { callTool, toolSpecs, toolsFor, type ToolContext } from "../src/index.ts";

const setup = () => {
  const L = new Ledger(openDb(":memory:"));
  const acct = (L.execute({ type: "createAccount", name: "Checking" } as Command).result as any).id;
  L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [
    { externalId: "c1", date: "2026-10-28", amount: -10000, description: "Check # 23997", pending: false },
    { externalId: "c2", date: "2026-10-29", amount: -2500, description: "Check # 23998", pending: false },
  ] }] });
  const rows = L.listTransactions({ accountId: acct });
  const groceries = (L.execute({ type: "createCategory", parentId: null, name: "Groceries" } as Command).result as any).id;
  const ctx: ToolContext = { ledger: L, caller: { kind: "feature", feature: "ask" }, households: { list: () => [], current: () => "h" } };
  return { L, rows, groceries, ctx };
};

describe("propose_changes", () => {
  it("is only for gmoney's own features, never an outside MCP client", () => {
    expect(toolsFor({ kind: "mcp" }, "write").map((t) => t.name)).not.toContain("propose_changes");
    expect(toolSpecs({ kind: "feature", feature: "ask" }).map((t) => t.name)).toContain("propose_changes");
    const { ctx } = setup();
    expect(callTool("propose_changes", { summary: "x", changes: [{ transactionId: "a", approve: true }] }, { ...ctx, caller: { kind: "mcp" } })).toMatchObject({ ok: false });
  });

  it("builds a before-and-after preview, skips what can't or needn't change, and writes nothing", () => {
    const { L, rows, groceries, ctx } = setup();
    const [a, b] = rows.sort((x, y) => x.date.localeCompare(y.date));
    const seq = L.latestSeq();
    const r = callTool(
      "propose_changes",
      {
        summary: "Add check numbers",
        changes: [
          { transactionId: a.id, payee: "Check #23997", categoryId: groceries },
          { transactionId: b.id, payee: b.payee },
          { transactionId: "nope", approve: true },
          { transactionId: a.id, memo: "again" },
        ],
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    const v = (r as any).value;
    expect(v.inPreview).toBe(1);
    expect(v.skipped.map((s: any) => s.reason)).toEqual(["It's already that way.", "There's no transaction with that id.", "Listed twice; the first one is kept."]);
    expect(v.forUser.summary).toBe("Add check numbers");
    expect(v.forUser.rows).toEqual([
      { id: a.id, date: "2026-10-28", amount: -10000, account: "Checking", description: "Check # 23997", currentPayee: a.payee, payee: { from: a.payee, to: "Check #23997" }, category: { from: a.category_id ?? null, to: groceries, fromName: null, toName: "Groceries" } },
    ]);
    expect(L.latestSeq()).toBe(seq);
    expect(q.get(L.db, "SELECT payee_id FROM transactions WHERE id = ?", a.id)?.payee_id).toBe(a.payee_id);
  });
});
