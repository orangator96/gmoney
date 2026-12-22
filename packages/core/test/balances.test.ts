import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, Ledger, openDb, q, type Command } from "../src/index.ts";

let L: Ledger;
let acct: string;
const run = (cmd: Command) => L.execute(cmd).result as any;
const add = (date: string, amount: number, extra: Record<string, unknown> = {}) => run({ type: "addTransaction", accountId: acct, date, amount, payee: "Corner Cafe", ...extra } as Command);
const listed = () => (L.listAccounts() as any[]).find((a) => a.id === acct);

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = run({ type: "createAccount", name: "Hand Account", startingBalance: 100000, startingDate: "2026-11-01" } as Command).id;
});

describe("balanceSeries", () => {
  it("ends on the three balances listAccounts reports", () => {
    add("2026-12-02", -1250);
    const c = add("2026-12-03", -500, { cleared: "cleared" });
    const p = add("2026-12-04", -700);
    q.run(L.db, "UPDATE transactions SET pending = 1 WHERE id = ?", p.id);
    add("2026-12-30", 300);
    const s = L.balanceSeries(acct, { from: "2026-12-01", to: "2026-12-31" });
    const last = s.points[s.points.length - 1];
    expect(last.date).toBe("2026-12-31");
    expect(last.balance).toBe(listed().balance);
    expect(last.cleared).toBe(listed().cleared_balance);
    expect(last.posted).toBe(listed().posted_balance);
    expect(c.id).toBeTruthy();
  });

  it("moves only the lines a row should", () => {
    add("2026-12-02", -1000); // uncleared, posted
    add("2026-12-03", -200, { cleared: "cleared" });
    const p = add("2026-12-04", -50);
    q.run(L.db, "UPDATE transactions SET pending = 1 WHERE id = ?", p.id);
    const s = L.balanceSeries(acct, { from: "2026-12-02", to: "2026-12-04" });
    expect(s.opening).toEqual({ date: "2026-12-01", balance: 100000, cleared: 100000, posted: 100000 });
    const [d2, d3, d4] = s.points;
    expect(d2).toMatchObject({ balance: 99000, cleared: 100000, posted: 99000, outflow: 1000, inflow: 0 });
    expect(d3).toMatchObject({ balance: 98800, cleared: 99800, posted: 98800 });
    expect(d4).toMatchObject({ balance: 98750, cleared: 99800, posted: 98800 });
  });

  it("counts the starting balance on its date and skips deleted rows", () => {
    const t = add("2026-12-02", -1000);
    run({ type: "deleteManualTransaction", id: t.id, version: L.getTransaction(t.id)!.version } as Command);
    const s = L.balanceSeries(acct, { from: "2026-11-01", to: "2026-11-02" });
    expect(s.opening.balance).toBe(0);
    expect(s.points[0].balance).toBe(100000);
    expect(L.balanceSeries(acct, { from: "2026-12-02", to: "2026-12-02" }).points[0].balance).toBe(100000);
  });

  it("groups by month, cutting the last period at the end date", () => {
    add("2026-11-15", -300);
    add("2026-12-05", 700);
    const s = L.balanceSeries(acct, { from: "2026-11-01", to: "2026-12-10", granularity: "month" });
    expect(s.points.map((p) => [p.date, p.balance])).toEqual([
      ["2026-11-30", 99700],
      ["2026-12-10", 100400],
    ]);
    expect(s.points[1]).toMatchObject({ inflow: 700, outflow: 0 });
  });

  it("refuses spans over the limit, bad dates and unknown accounts", () => {
    expect(() => L.balanceSeries(acct, { from: "2025-12-01", to: "2026-12-31" })).toThrow(/366/);
    expect(L.balanceSeries(acct, { from: "2026-01-01", to: "2026-12-31" }).points).toHaveLength(365);
    expect(() => L.balanceSeries(acct, { from: "2010-01-01", to: "2026-12-31", granularity: "month" })).toThrow(/120/);
    expect(() => L.balanceSeries(acct, { from: "2026-12-05", to: "2026-12-01" })).toThrow(/after/);
    expect(() => L.balanceSeries(acct, { from: "2026-02-30", to: "2026-03-01" })).toThrow(CommandError);
    expect(() => L.balanceSeries("nope", { from: "2026-12-01", to: "2026-12-02" })).toThrow(/no account/);
  });
});
