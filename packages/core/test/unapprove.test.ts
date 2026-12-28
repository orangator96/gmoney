import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, ConflictError, Ledger, openDb } from "../src/index.ts";

let L: Ledger;
let acct: string;
const run = (c: Parameters<Ledger["execute"]>[0]) => L.execute(c, "user").result as any;
const row = (id: string) => L.getTransaction(id)!;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = run({ type: "createAccount", name: "Checking" }).id;
});

const added = (accountId = acct) => run({ type: "addTransaction", accountId, date: "2026-11-05", amount: -500, payee: "Kiosk" }).id as string;

describe("taking an approval back", () => {
  it("puts the row back in To review, keeps what the user chose, and says so in its history", () => {
    const food = run({ type: "createCategory", parentId: null, name: "Snacks" }).id;
    const id = added();
    run({ type: "categorize", id, version: row(id).version, categoryId: food });
    run({ type: "unapprove", id, version: row(id).version });
    expect(row(id)).toMatchObject({ approved: false, category_id: food, category_source: "user" });
    expect(L.pageTransactions({ show: "review" }).rows.map((t) => t.id)).toContain(id);
    expect(L.transactionDetail(id)!.history.map((h) => h.kind)).toContain("unapproved");
  });

  it("changes nothing for a row already waiting", () => {
    const id = added();
    run({ type: "unapprove", id, version: row(id).version });
    const version = row(id).version;
    run({ type: "unapprove", id, version });
    expect(row(id).version).toBe(version);
  });

  it("refuses a stale version, a starting balance and a tracking account", () => {
    const id = added();
    expect(() => run({ type: "unapprove", id, version: row(id).version - 1 })).toThrow(ConflictError);
    const card = run({ type: "createAccount", name: "Card", accountType: "credit", startingBalance: -100, startingDate: "2026-11-01" }).id;
    const start = L.listTransactions({ accountId: card })[0]!;
    expect(() => run({ type: "unapprove", id: start.id, version: start.version })).toThrow(CommandError);
    const fund = run({ type: "createAccount", name: "Fund", accountType: "investment" }).id;
    const t = added(fund);
    expect(() => run({ type: "unapprove", id: t, version: row(t).version })).toThrow(/Tracking/);
  });
});
