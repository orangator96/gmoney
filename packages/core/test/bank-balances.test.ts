import { beforeEach, describe, expect, it } from "vitest";
import { bankBalances, Ledger, openDb, q, type Command } from "../src/index.ts";
import { openDbRaw } from "../src/db.ts";
import { migrate } from "../src/migrate.ts";
import { MIGRATIONS } from "../src/migrations.ts";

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
  const bank = () => [L.getAccount(id)!.bank_balance, L.getAccount(id)!.bank_balance_date];
  const undo = (batchId: string) => run({ type: "undoBatch", batchId });

  it("shows one per day, and keeps every report", () => {
    report(1000, "2026-12-01");
    report(1000, "2026-12-01");
    report(2500, "2026-12-02");
    expect(kept()).toEqual([["2026-12-01", 1000], ["2026-12-02", 2500]]);
    expect(count()).toBe(3);
  });

  it("takes the one reported last for a day, even when it was also the first", () => {
    report(1000, "2026-12-01");
    report(1200, "2026-12-01");
    expect(kept()).toEqual([["2026-12-01", 1200]]);
    report(1000, "2026-12-01");
    expect(kept()).toEqual([["2026-12-01", 1000]]);
  });

  it("records nothing for a balance with no date", () => {
    report(1000, undefined);
    expect(count()).toBe(0);
  });

  for (const [name, order] of [["first then second", [0, 1]], ["second then first", [1, 0]]] as const) {
    it(`keeps a balance two sources reported until both are undone, ${name}`, () => {
      const ids = [report(1000, "2026-12-01", "file:ofx").batchId, report(1000, "2026-12-01").batchId];
      undo(ids[order[0]]!);
      expect(kept()).toEqual([["2026-12-01", 1000]]);
      expect(bank()).toEqual([1000, "2026-12-01"]);
      undo(ids[order[1]]!);
      expect(kept()).toEqual([]);
      expect(bank()).toEqual([null, null]);
    });

    it(`goes back to what still stands, ${name}`, () => {
      report(500, "2026-11-30");
      const ids = [report(1200, "2026-12-01").batchId, report(1000, "2026-12-01", "file:ofx").batchId];
      undo(ids[order[0]]!);
      const left = order[0] === 0 ? 1000 : 1200;
      expect(kept()).toEqual([["2026-11-30", 500], ["2026-12-01", left]]);
      expect(bank()).toEqual([left, "2026-12-01"]);
      undo(ids[order[1]]!);
      expect(kept()).toEqual([["2026-11-30", 500]]);
      expect(bank()).toEqual([500, "2026-11-30"]);
    });
  }

  it("doesn't let an undone report win", () => {
    report(1000, "2026-12-01");
    report(1200, "2026-12-01");
    const { batchId } = report(1000, "2026-12-01", "file:ofx");
    undo(batchId);
    expect(kept()).toEqual([["2026-12-01", 1200]]);
    expect(bank()).toEqual([1200, "2026-12-01"]);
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

describe("migration 25", () => {
  it("starts the history from each account's latest dated balance", () => {
    const db = openDbRaw(":memory:");
    migrate(db, MIGRATIONS.filter((m) => m.version <= 24), { env: {}, channel: "release" });
    const now = "2026-12-01T00:00:00.000Z";
    db.exec(`INSERT INTO accounts (id, name, bank_balance, bank_balance_date, created_at, updated_at) VALUES
      ('a1', 'Checking', 1000, '2026-11-30', '${now}', '${now}'),
      ('a2', 'Savings', 2000, NULL, '${now}', '${now}'),
      ('a3', 'Cash', NULL, NULL, '${now}', '${now}')`);
    migrate(db, MIGRATIONS, { env: {}, channel: "release" });
    expect(db.prepare("SELECT account_id, date, balance, batch_id FROM bank_balances").all()).toEqual([{ account_id: "a1", date: "2026-11-30", balance: 1000, batch_id: null }]);
  });
});
