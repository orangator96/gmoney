import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type ImportTx } from "../src/index.ts";
import { takesText } from "../src/bank-text.ts";

let L: Ledger;
let acct: string;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (L.execute({ type: "createAccount", name: "Northwind Checking", institution: "Northwind" } as any, "user").result as any).id;
});

const FEED = "test:bank";
const CSV = `file:csv:x`;
const row = (description: string, over: Partial<ImportTx> = {}): ImportTx => ({ externalId: null, date: "2026-03-05", amount: -1200, description, pending: false, ...over });
const imp = (source: string, ...rows: ImportTx[]) => L.importBatch({ source, accounts: [{ accountId: acct, transactions: rows }] });
const feed = (description: string, over: Partial<ImportTx> = {}) => imp(FEED, row(description, { externalId: "f1", ...over }));
const csv = (description: string, over: Partial<ImportTx> = {}) => imp(CSV, row(description, { raw: { layout: "a" }, ...over }));
const only = () => {
  const all = L.listTransactions({ accountId: acct }).filter((t) => !t.is_starting_balance);
  expect(all).toHaveLength(1);
  return all[0];
};
const shown = () => [only().bank_description, q.get(L.db, "SELECT name FROM payees WHERE id = ?", only().payee_id)!.name];

describe("takesText", () => {
  it.each([
    ["LNTRN NDL 0042 DAYTON OH", "LNTRN NDL 0042 DAYTON OH 5550100 RESTAURANT DINE IN REF 88121", false],
    ["NORTHWIND FUNDS TRANSFER DB", "NORTHWIND", false],
    ["NORTHWIND", "NORTHWIND FUNDS TRANSFER DB", true],
    ["CHECK 1204", "PURCHASE", false],
    ["PURCHASE", "CHECK 1204", true],
    ["CARD PAYMENT TO SAVINGS TRANSFER", "CORNER MARKET", false],
    ["LANTERN NOODLE HO", "LANTERN NOODLE HOUSE", true],
    ["LANTERN NOODLE HO", "LANTERN NOODLE HOUSE DAYTON OH 42", true],
    ["LANTERN NOODLE HO", "LANTERN NOODLE HOUSE AND FOUR MORE WORDS", false],
    ["LANTERN NOODLE HOUSE", "LANTERN NOODLE HO", false],
    ["CORNER MARKET RIVERTON WY STORE 42 GROCERY", "CORNER MARKET", true],
    ["CORNER MARKET RIVERTON WY 42", "CORNER MARKET", false],
    ["CORNER MARKET", "CORNER MARKET RIVERTON WY", false],
  ])("held %s, said %s: %s", (held, said, expected) => {
    feed(held);
    expect(takesText(L.db, { transactionId: only().id, held, said, from: CSV, amount: -1200, accountType: "checking" })).toBe(expected);
  });
});

describe("a matched row's text", () => {
  it.each([
    ["LANTERN NOODLE HOUSE RIVERTON WY", "LANTERN NOODLE HOUSE RIVERTON WY 5550100 RESTAURANT DINE IN REF 88121", "Lantern Noodle House"],
    ["NORTHWIND FUNDS TRANSFER DB", "NORTHWIND", "Northwind Funds Transfer Db"],
  ])("keeps the feed's %s over %s", (good, worse, payee) => {
    feed(good);
    csv(worse);
    expect(shown()).toEqual([good, payee]);
    expect(q.all(L.db, "SELECT description FROM imported_records ORDER BY rowid").map((r) => r.description)).toEqual([good, worse]);
  });

  it("takes the better text when the worse came first", () => {
    csv("LANTERN NOODLE HOUSE RIVERTON WY 5550100 RESTAURANT DINE IN REF 88121");
    feed("LANTERN NOODLE HOUSE RIVERTON WY");
    expect(shown()).toEqual(["LANTERN NOODLE HOUSE RIVERTON WY", "Lantern Noodle House"]);
  });

  it("still follows a source restating its own row", () => {
    feed("LANTERN NOODLE HO", { pending: true });
    feed("LANTERN NOODLE HOUSE");
    expect(shown()).toEqual(["LANTERN NOODLE HOUSE", "Lantern Noodle House"]);
    feed("FUEL STOP");
    expect(shown()).toEqual(["FUEL STOP", "Fuel Stop"]);
  });

  it("leaves an approved row's payee when its text changes", () => {
    feed("LANTERN NOODLE HOUSE");
    L.execute({ type: "approve", id: only().id, version: only().version }, "user");
    feed("FUEL STOP");
    expect(shown()).toEqual(["FUEL STOP", "Lantern Noodle House"]);
  });

  it("still completes a feed's cut-off row under a new id", () => {
    feed("LANTERN NOODLE HO", { pending: true });
    imp(FEED, row("LANTERN NOODLE HOUSE", { externalId: "f2" }));
    expect(shown()).toEqual(["LANTERN NOODLE HOUSE", "Lantern Noodle House"]);
  });

  it("keeps the good text when two rows are merged by hand", () => {
    feed("LANTERN NOODLE HOUSE");
    imp(CSV, row("NORTHWIND", { date: "2026-03-20", raw: { layout: "a" } }));
    const [a, b] = ["LANTERN NOODLE HOUSE", "NORTHWIND"].map((d) => L.listTransactions({ accountId: acct }).find((t) => t.bank_description === d)!);
    L.execute({ type: "mergeTransactions", keepId: a.id, keepVersion: a.version, dropId: b.id, dropVersion: b.version }, "user");
    expect(shown()).toEqual(["LANTERN NOODLE HOUSE", "Lantern Noodle House"]);
  });

  it("goes back to the standing record's text when the import that said it is undone", () => {
    const first = csv("LANTERN NOODLE HO");
    feed("LANTERN NOODLE HOUSE");
    L.execute({ type: "undoBatch", batchId: first.batchId }, "user");
    expect(shown()).toEqual(["LANTERN NOODLE HOUSE", "Lantern Noodle House"]);
    const later = csv("LANTERN NOODLE HOUSE DAYTON");
    L.execute({ type: "undoBatch", batchId: later.batchId }, "user");
    expect(shown()).toEqual(["LANTERN NOODLE HOUSE", "Lantern Noodle House"]);
  });
});
