import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, activityKind, investmentActivity, openDb, type ImportTx } from "../src/index.ts";

let L: Ledger;
const account = (name: string, accountType: string) => (L.execute({ type: "createAccount", name, accountType }, "user").result as { id: string }).id;
const tx = (externalId: string, amount: number, description: string): ImportTx => ({ externalId, date: "2026-11-05", amount, description, pending: false });
const load = (accountId: string, source: string, ...rows: ImportTx[]) => L.importBatch({ source, accounts: [{ accountId, transactions: rows }] });
const BEFORE = "2000-01-01T00:00:00.000Z";

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
});

describe("what's new in investment accounts", () => {
  it("counts kinds and money in for rows a connection brought, whatever the bank's date", () => {
    const broker = account("Northwind Brokerage", "investment");
    load(broker, "simplefin:a", tx("1", 1840, "DIVIDEND EXAMPLE INDEX FUND"), tx("2", 2370, "Dividend Example Bond Fund"), tx("3", -4210, "REINVEST DIVIDEND EXAMPLE FUND"));
    expect(investmentActivity(L.db, BEFORE)).toEqual([
      { accountId: broker, name: "Northwind Brokerage", count: 3, kinds: [{ kind: "dividend", count: 2 }, { kind: "purchase", count: 1 }], moneyIn: 4210, transactionIds: expect.any(Array) },
    ]);
  });

  it("gives no kinds when any row's isn't clear", () => {
    const ira = account("Riverbend IRA", "investment");
    load(ira, "simplefin:a", tx("1", 100, "Dividend"), tx("2", 200, "ADJUSTMENT"));
    expect(investmentActivity(L.db, BEFORE)[0]).toMatchObject({ count: 2, kinds: null, moneyIn: 300 });
  });

  it("leaves out file imports, hand entry, rows from before, and accounts that aren't tracking investments", () => {
    const broker = account("Brokerage", "investment");
    const checking = account("Checking", "checking");
    const loan = account("Loan", "loan");
    load(broker, "file:ofx", tx("f", 500, "Dividend"));
    load(checking, "simplefin:a", tx("c", 500, "Dividend"));
    load(loan, "simplefin:a", tx("l", 500, "Interest"));
    L.execute({ type: "addTransaction", accountId: broker, date: "2026-11-05", amount: 700, payee: "Hand entry" }, "user");
    expect(investmentActivity(L.db, BEFORE)).toEqual([]);
    load(broker, "simplefin:a", tx("s", 900, "Contribution"));
    expect(investmentActivity(L.db, BEFORE)).toHaveLength(1);
    expect(investmentActivity(L.db, new Date(Date.now() + 1000).toISOString())).toEqual([]);
  });

  it("reads a kind from the description", () => {
    expect(activityKind("Purchase of Example Dividend Fund")).toBeNull();
    expect(activityKind("Dividend reinvestment")).toBe("purchase");
    expect(activityKind("SOLD 2 SHARES")).toBe("sale");
    expect(activityKind("Advisory fee")).toBe("fee");
    expect(activityKind(null)).toBeNull();
  });
});
