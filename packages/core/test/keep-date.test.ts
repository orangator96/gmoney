import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, Ledger, openDb, type ImportTx } from "../src/index.ts";

let L: Ledger;
let acct: string;
const run = (c: Parameters<Ledger["execute"]>[0]) => L.execute(c, "user").result as any;
const rows = () => L.listTransactions({ accountId: acct });
const row = () => {
  expect(rows()).toHaveLength(1);
  return rows()[0]!;
};

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = run({ type: "createAccount", name: "Checking" }).id;
});

const charge = (date: string, extra: Partial<ImportTx> = {}): ImportTx => ({ externalId: null, amount: -20000, description: "NORTHWIND BANK ATM", date, pending: false, ...extra });
const send = (source: string, date: string, extra: Partial<ImportTx> = {}) => L.importBatch({ source, accounts: [{ accountId: acct, transactions: [charge(date, extra)] }] });
const feed = (date: string, extra: Partial<ImportTx> = {}) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [charge(date, { externalId: "b1", ...extra })], window: { start: "2026-03-01", end: "2026-03-31" } }] });
const file = (date: string) => send(`file:csv:x`, date);
const approve = () => run({ type: "approve", id: row().id, version: row().version });
const keep = () => run({ type: "keepDate", id: row().id, version: row().version });

describe("another source's date", () => {
  it("leaves an approved row's date alone, asking nothing", () => {
    feed("2026-03-10");
    approve();
    file("2026-03-09");
    expect(row()).toMatchObject({ date: "2026-03-10", approved: true, changed_by_bank: false, date_before_bank: null });
    file("2026-03-09");
    feed("2026-03-10");
    expect(row()).toMatchObject({ date: "2026-03-10", changed_by_bank: false });
  });

  it("takes a connected bank's date over a file's", () => {
    file("2026-03-09");
    feed("2026-03-10");
    expect(row().date).toBe("2026-03-10");
  });

  it("still dates a row typed by hand", () => {
    run({ type: "addTransaction", accountId: acct, date: "2026-03-10", amount: -20000, payee: "Northwind Bank" });
    file("2026-03-09");
    expect(row().date).toBe("2026-03-09");
  });

  it("still posts a pending row", () => {
    feed("2026-03-08", { pending: true });
    file("2026-03-09");
    expect(row()).toMatchObject({ date: "2026-03-09", pending: false });
  });
});

describe("keeping the old date", () => {
  beforeEach(() => {
    feed("2026-03-10");
    approve();
    feed("2026-03-09");
  });

  it("puts it back, can be undone, and is not asked again for the same date", () => {
    expect(row()).toMatchObject({ date: "2026-03-09", changed_by_bank: true, date_before_bank: "2026-03-10" });
    const { actionId } = L.execute({ type: "keepDate", id: row().id, version: row().version }, "user");
    expect(row()).toMatchObject({ date: "2026-03-10", approved: true, changed_by_bank: false });
    expect(L.transactionDetail(row().id)!.history.map((h) => h.kind)).toContain("date_kept");
    feed("2026-03-09");
    feed("2026-03-09", { description: "NORTHWIND BANK ATM 0042 RIVERTON" });
    expect(row()).toMatchObject({ date: "2026-03-10", changed_by_bank: false });
    run({ type: "undoAction", actionId });
    expect(row()).toMatchObject({ date: "2026-03-09", changed_by_bank: true, date_before_bank: "2026-03-10" });
  });

  it("asks again for a different date", () => {
    keep();
    feed("2026-03-08");
    expect(row()).toMatchObject({ date: "2026-03-08", changed_by_bank: true, date_before_bank: "2026-03-10" });
  });

  it("goes back past two changes to the date that was approved", () => {
    feed("2026-03-08");
    expect(row().date_before_bank).toBe("2026-03-10");
  });

  it("keeps waiting for a changed amount", () => {
    feed("2026-03-09", { amount: -21000 });
    keep();
    expect(row()).toMatchObject({ date: "2026-03-10", amount: -21000, changed_by_bank: true, date_before_bank: null });
    expect(() => keep()).toThrow(CommandError);
  });

  it("refuses a reconciled row", () => {
    run({ type: "reconcile", accountId: acct, throughDate: "2026-03-31", balance: -20000 });
    expect(() => keep()).toThrow(/reconciled/);
  });

  it("offers it on a whole selection", () => {
    expect(L.resolveSelection({ accountId: acct })[0]).toMatchObject({ date_before_bank: "2026-03-10" });
  });
});

describe("a file whose date was declined", () => {
  it("is recognized when read again, making no second row", () => {
    file("2026-03-10");
    approve();
    file("2026-03-09");
    const n = rows().length;
    file("2026-03-09");
    expect(rows()).toHaveLength(n);
  });
});
