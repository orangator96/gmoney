import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, Ledger, openDb, type ImportTx } from "../src/index.ts";
import { recomputeStartingBalance } from "../src/starting-balance.ts";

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
    run({ type: "addTransaction", accountId: acct, date: "2026-03-10", amount: -20000, payee: "Northwind Bank" });
    file("2026-03-09");
    expect(row()).toMatchObject({ date: "2026-03-09", changed_by_bank: true });
    keep();
    file("2026-03-09");
    expect(row()).toMatchObject({ date: "2026-03-10", changed_by_bank: false });
  });
});

it("doesn't let a file move a date the person kept", () => {
  feed("2026-03-15");
  approve();
  feed("2026-03-14");
  keep();
  file("2026-03-14");
  expect(row()).toMatchObject({ date: "2026-03-15", changed_by_bank: false });
});

describe("account totals", () => {
  const total = () => rows().reduce((n, t) => n + t.amount, 0);
  const recomputed = () => {
    L.transaction(() => recomputeStartingBalance(L, acct));
    return total();
  };
  /** A feed whose coverage starts on 03-11, with a bank balance of 1000.00. */
  const open = (source: string, rowsSent: ImportTx[]) =>
    L.importBatch({ source, accounts: [{ accountId: acct, transactions: rowsSent, balance: 100_000, balanceDate: "2026-03-11", window: { start: "2026-03-11", end: "2026-03-31" } }] });
  const all = () => L.listTransactions({ accountId: acct }).filter((t) => !t.is_starting_balance);
  const only = () => all()[0]!;

  it("aren't changed by a later date a file reports and the row doesn't take", () => {
    open("test:bank", []);
    feed("2026-03-10");
    const before = total();
    const b = send("file:csv:b", "2026-03-12");
    expect(only().date).toBe("2026-03-10");
    expect(recomputed()).toBe(before);
    const rec = L.transactionDetail(only().id)!.records.find((r) => r.source === "file:csv:b")!;
    const { actionId } = L.execute({ type: "unmatch", recordId: rec.id }, "user");
    run({ type: "undoAction", actionId });
    expect(recomputed()).toBe(before);
    run({ type: "undoBatch", batchId: b.batchId });
    expect(recomputed()).toBe(before);
  });

  it("go back with a kept date, before and after the file says the old one again", () => {
    open("file:csv:x", [charge("2026-03-10", { externalId: "r1" })]);
    const before = total();
    run({ type: "approve", id: only().id, version: only().version });
    send("file:csv:x", "2026-03-12", { externalId: "r1" });
    expect(only()).toMatchObject({ date: "2026-03-12", changed_by_bank: true });
    run({ type: "keepDate", id: only().id, version: only().version });
    expect(total()).toBe(before);
    expect(recomputed()).toBe(before);
    send("file:csv:x", "2026-03-10", { externalId: "r1" });
    expect(recomputed()).toBe(before);
  });

  it("stay, with the approval and the kept date, when the import that changed it is undone", () => {
    feed("2026-03-10");
    approve();
    const changed = feed("2026-03-09");
    keep();
    run({ type: "undoBatch", batchId: changed.batchId });
    expect(row()).toMatchObject({ date: "2026-03-10", approved: true, changed_by_bank: false });
  });

  /** A file of the bank's own, which states the balance. */
  const statement = (date: string, balance: number, extra: Partial<ImportTx> = {}) =>
    L.importBatch({ source: "file:ofx:x", accounts: [{ accountId: acct, transactions: [charge(date, extra)], balance, balanceDate: "2026-03-12" }] });

  it("follow a connected bank that says the date an unused file record already had", () => {
    open("test:bank", []);
    send("file:csv:a", "2026-03-10");
    send("file:csv:b", "2026-03-12");
    expect(only().date).toBe("2026-03-10");
    const { batchId } = open("test:bank", [charge("2026-03-12", { externalId: "b1" })]);
    expect(only().date).toBe("2026-03-12");
    const after = total();
    expect(recomputed()).toBe(after);
    run({ type: "undoBatch", batchId });
    const undone = total();
    expect(recomputed()).toBe(undone);
  });

  it("count a later date from the bank's own statement file, though the row keeps its date", () => {
    open("test:bank", []);
    send("file:csv:a", "2026-03-10");
    const before = total();
    const { batchId } = statement("2026-03-12", 80_000);
    expect(only().date).toBe("2026-03-10");
    expect(total()).toBe(80_000);
    expect(recomputed()).toBe(80_000);
    run({ type: "undoBatch", batchId });
    expect(recomputed()).toBe(before);
  });

  it("don't count a balance-less export, which changes neither the date nor the total", () => {
    open("test:bank", [charge("2026-03-10", { externalId: "b1" })]);
    const before = total();
    const { batchId } = send("file:csv:a", "2026-03-12");
    expect(only().date).toBe("2026-03-10");
    expect(total()).toBe(before);
    expect(recomputed()).toBe(before);
    run({ type: "undoBatch", batchId });
    expect(recomputed()).toBe(before);
  });

  it("keep the date a merged row brought, and give it back when the merge is undone", () => {
    open("test:bank", []);
    send("file:csv:a", "2026-03-10", { description: "CASH WITHDRAWAL" });
    statement("2026-03-12", 80_000, { description: "ATM 0042 RIVERTON" });
    expect(all()).toHaveLength(2);
    const [early, late] = [all().find((t) => t.date === "2026-03-10")!, all().find((t) => t.date === "2026-03-12")!];
    const unmerged = recomputed();
    const { actionId } = L.execute({ type: "mergeTransactions", keepId: early.id, keepVersion: early.version, dropId: late.id, dropVersion: late.version }, "user");
    expect(recomputed()).toBe(total());
    run({ type: "undoAction", actionId });
    expect(recomputed()).toBe(unmerged);
  });

  it("still count a connected bank's date the person declined", () => {
    open("test:bank", [charge("2026-03-10", { externalId: "b1" })]);
    run({ type: "approve", id: only().id, version: only().version });
    open("test:bank", [charge("2026-03-12", { externalId: "b1" })]);
    const restated = total();
    const { actionId } = L.execute({ type: "keepDate", id: only().id, version: only().version }, "user");
    expect(only().date).toBe("2026-03-10");
    expect(recomputed()).toBe(restated);
    run({ type: "undoAction", actionId });
    expect(recomputed()).toBe(restated);
  });
});
