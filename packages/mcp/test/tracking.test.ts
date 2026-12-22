import { describe, expect, it } from "vitest";
import { Ledger, TRACKING_NO_CATEGORY, openDb, type Command } from "@gmoney/core";
import { callTool, type ToolContext } from "../src/index.ts";

describe("tracking-only accounts", () => {
  it("show no category, aren't to review, and take no category in a preview", () => {
    const L = new Ledger(openDb(":memory:"));
    const run = (cmd: Command) => L.execute(cmd).result as any;
    const id = run({ type: "createAccount", name: "Brokerage", accountType: "investment", onBudget: true }).id;
    L.importBatch({ source: "test:bank", accounts: [{ accountId: id, transactions: [{ externalId: "a", date: "2026-10-28", amount: -100, description: "FUND FEE", pending: false }] }] });
    const groceries = run({ type: "createCategory", parentId: null, name: "Food" }).id;
    const t = L.listTransactions({})[0]!;
    run({ type: "categorize", id: t.id, version: t.version, categoryId: groceries });
    run({ type: "updateAccount", id, version: L.getAccount(id)!.version, onBudget: false });
    const ctx: ToolContext = { ledger: L, caller: { kind: "feature", feature: "ask" }, households: { list: () => [], current: () => "h" } };
    const call = (name: string, args: Record<string, unknown>) => (callTool(name, args, ctx) as any).value;

    expect(call("list_transactions", {}).rows[0]).toMatchObject({ category: null, tracking: true, toReview: false });
    expect(call("spending_summary", { dateFrom: "2026-10-01", dateTo: "2026-10-31" }).totals).toMatchObject({ transactions: 0 });
    const preview = call("propose_changes", { summary: "x", changes: [{ transactionId: t.id, categoryId: groceries }] });
    expect(preview.skipped).toEqual([{ transactionId: t.id, reason: TRACKING_NO_CATEGORY }]);
  });
});
