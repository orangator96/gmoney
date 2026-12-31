import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type Command, type ImportTx } from "../src/index.ts";
import { compareGuesses } from "../src/compare-guesses.ts";
import { rowsForModel } from "../src/rows-for-model.ts";
import { isBlankCheck } from "../src/payee.ts";

let L: Ledger;
let bank: string;
let day = 0;

const run = (cmd: Command) => L.execute(cmd, "user");
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const sync = (rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: bank, transactions: rows }] });
const check = (n: number, amount: number): ImportTx => ({ date: `2026-03-${String(++day).padStart(2, "0")}`, amount, description: `Check #${n}`, externalId: `c${n}`, pending: false });
const row = (n: number) => q.get(L.db, "SELECT t.id, t.version, t.category_id, t.category_source, t.approved, p.name AS payee FROM transactions t JOIN payees p ON p.id = t.payee_id WHERE t.bank_description = ?", `Check #${n}`)!;
const name = (n: number, payee: string) => run({ type: "setPayee", id: row(n).id, payee, version: row(n).version });
const file = (n: number, category: string) => run({ type: "categorize", id: row(n).id, categoryId: cat(category), version: row(n).version });
const approve = (n: number) => run({ type: "approve", id: row(n).id, version: row(n).version });

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  day = 0;
  bank = (run({ type: "createAccount", name: "Checking" }).result as { id: string }).id;
  for (const name of ["Rent/Mortgage", "Electric"]) run({ type: "createCategory", parentId: null, name });
});

describe("what counts as a check the bank says nothing about", () => {
  it("is the word and a number, however padded", () => {
    for (const d of ["Check", "CHECK 1042", "Check # Xxxxxx1234", "CHK#001042", "CHECK1042", "CHECK PAID #88", "SHARE DRAFT 12", "CHECK 1042 REF 99812AB", "CHECK 1042 REF NO 99812", "CHECK 1042 REF# 99812", "CHECK 1042 TRACE 998877", "Check 1042 Ref", "INCLEARING CHECK 1042", "DDA CHECK 1042", "CHECK CLEARED 1042", "REGULAR CHECK 1042", "CHECK SERIAL 1042", "CHECKS 1042", "CK 1042", "CK#1042", "MOBILE CHECK DEPOSIT"]) expect(isBlankCheck(d), d).toBe(true);
    for (const d of ["CHECK 1042 CITY WATER", "CHECKCARD 0305 LUNA TAQUERIA", "CHECK CARD PURCHASE", "CHECK ORDER FEE", "DEPOSIT", "TRANSFER TO CHECKING"]) expect(isBlankCheck(d), d).toBe(false);
  });
});

describe("blank checks", () => {
  beforeEach(() => {
    sync([check(101, -80000), check(102, -4500), check(103, -12000)]);
  });

  it("naming and filing one leaves the other waiting checks alone", () => {
    const res = name(101, "Harbor Rentals").result as { followed: number };
    file(101, "Rent/Mortgage");
    approve(101);
    expect(res.followed).toBe(0);
    for (const n of [102, 103]) expect(row(n)).toMatchObject({ payee: "Check", category_id: null });
    sync([check(104, -3000)]);
    expect(row(104)).toMatchObject({ payee: "Check", category_id: null });
  });

  it("guesses payee and category once two checks of one amount agree", () => {
    name(101, "Harbor Rentals");
    file(101, "Rent/Mortgage");
    approve(101);
    sync([check(104, -80000)]);
    expect(row(104)).toMatchObject({ payee: "Check", category_id: null });
    name(104, "Harbor Rentals");
    file(104, "Rent/Mortgage");
    approve(104);
    sync([check(105, -80000), check(106, -80100)]);
    expect(row(105)).toMatchObject({ payee: "Harbor Rentals", category_id: cat("Rent/Mortgage"), approved: 0 });
    expect(row(106)).toMatchObject({ payee: "Check", category_id: null });
  });

  it("stops guessing when checks of that amount disagree", () => {
    for (const [n, payee] of [[104, "Harbor Rentals"], [105, "Harbor Rentals"], [106, "Cedar Roofing"]] as const) {
      sync([check(n, -80000)]);
      name(n, payee);
      approve(n);
    }
    sync([check(107, -80000)]);
    expect(row(107).payee).toBe("Check");
  });

  it("gives a check a person named that payee's category, and keeps it through a refresh", () => {
    name(101, "City Water");
    file(101, "Electric");
    approve(101);
    name(102, "City Water");
    L.refreshWaiting();
    expect(row(102)).toMatchObject({ payee: "City Water", category_id: cat("Electric") });
    L.reguessPayees([q.get(L.db, "SELECT id FROM payees WHERE name = 'City Water'")!.id as string]);
    expect(row(102)).toMatchObject({ category_id: cat("Electric") });
    expect(compareGuesses(L, row(102).id)!.find((w) => w.way === "history")).toMatchObject({ categoryId: cat("Electric") });
    expect(row(103)).toMatchObject({ payee: "Check", category_id: null });
  });

  it("asks no model about a check nobody named, and gives an unnamed one no history", () => {
    name(101, "City Water");
    expect(rowsForModel(L).map((r) => r.id)).toEqual([row(101).id]);
    expect(compareGuesses(L, row(102).id)!.find((w) => w.way === "history")).toMatchObject({ categoryId: null });
  });

  it("is not named by a bank's payee that only says it is a check", () => {
    sync([{ ...check(201, -3100), raw: { payee: "Paper Check" } }, { ...check(202, -3200), raw: { payee: "Share Draft" } }]);
    expect([row(201).payee, row(202).payee]).toEqual(["Check", "Check"]);
    file(201, "Electric");
    approve(201);
    L.refreshWaiting();
    expect(row(202).category_id).toBeNull();
  });

  it("takes back a name and category an earlier version spread", () => {
    const water = L.ensurePayee("City Water");
    name(101, "City Water");
    file(101, "Electric");
    approve(101);
    // As a rename used to leave the others: the learned payee and that payee's category.
    L.transaction(() => L.updateRow("transactions", row(102).id, { payee_id: water, category_id: cat("Electric"), category_source: "history" }, "transaction.reguessed", { extra: { payee_by: "alias" } }), { actor: "system" });
    L.refreshWaiting();
    expect(row(102)).toMatchObject({ payee: "Check", category_id: null });
  });
});
