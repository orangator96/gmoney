import { beforeEach, describe, expect, it } from "vitest";
import { bankBalances, Ledger, openDb, q, type Command } from "../src/index.ts";

let L: Ledger;
let id: string;
const run = (cmd: Command) => L.execute(cmd);
const report = (balance: number, balanceDate: string | undefined, source = "simplefin:x") =>
  L.importBatch({ source, accounts: [{ accountId: id, transactions: [], balance, balanceDate }] });
const kept = () => bankBalances(L.db, id).map((b) => [b.date, b.balance]);
const count = () => q.get(L.db, "SELECT COUNT(*) AS n FROM bank_balances")!.n;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  id = (run({ type: "createAccount", name: "Everyday Checking" }).result as { id: string }).id;
});

describe("the bank's balances", () => {
  it("keeps one per day, and a repeat adds nothing", () => {
    report(1000, "2026-12-01");
    report(1000, "2026-12-01");
    report(2500, "2026-12-02");
    expect(kept()).toEqual([["2026-12-01", 1000], ["2026-12-02", 2500]]);
    expect(count()).toBe(2);
  });

  it("takes the one reported last for a day, even when it was also the first", () => {
    report(1000, "2026-12-01");
    report(1200, "2026-12-01");
    expect(kept()).toEqual([["2026-12-01", 1200]]);
    L.db.prepare("UPDATE bank_balances SET seen_at = '2000-01-01T00:00:00.000Z'").run();
    report(1000, "2026-12-01");
    expect(kept()).toEqual([["2026-12-01", 1000]]);
  });

  it("records nothing for a balance with no date", () => {
    report(1000, undefined);
    expect(count()).toBe(0);
  });

  it("ignores a balance from an undone import until it is reported again", () => {
    const { batchId } = report(1000, "2026-12-01", "file:ofx");
    run({ type: "undoBatch", batchId });
    expect(kept()).toEqual([]);
    report(1000, "2026-12-01", "file:ofx");
    expect(kept()).toEqual([["2026-12-01", 1000]]);
  });

  it("goes with a deleted account and comes back with undo", () => {
    report(1000, "2026-12-01");
    const a = L.getAccount(id)!;
    const { actionId } = run({ type: "deleteAccount", id, version: a.version as number, confirm: a.name as string });
    expect(count()).toBe(0);
    run({ type: "undoAction", actionId: actionId! });
    expect(kept()).toEqual([["2026-12-01", 1000]]);
  });
});
