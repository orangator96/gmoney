import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, reapplyRecords, type ImportTx } from "../src/index.ts";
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
    ["LNTRN NDL 0042 RIVERTON WY", "LNTRN NDL 0042 RIVERTON WY 5550100 RESTAURANT DINE IN REF 88121", false],
    ["NORTHWIND FUNDS TRANSFER DB", "NORTHWIND", false],
    ["NORTHWIND", "NORTHWIND FUNDS TRANSFER DB", true],
    ["CHECK 1204", "PURCHASE", false],
    ["PURCHASE", "CHECK 1204", true],
    ["CARD PAYMENT TO SAVINGS TRANSFER", "CORNER MARKET", false],
    ["LANTERN NOODLE HO", "LANTERN NOODLE HOUSE", true],
    ["LANTERN NOODLE HO", "LANTERN NOODLE HOUSE RIVERTON WY 42", true],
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
    const before = only().category_id;
    feed("FUEL STOP");
    expect(shown()).toEqual(["FUEL STOP", "Lantern Noodle House"]);
    expect(only().category_id).toBe(before);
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
    const later = csv("LANTERN NOODLE HOUSE RIVERTON");
    L.execute({ type: "undoBatch", batchId: later.batchId }, "user");
    expect(shown()).toEqual(["LANTERN NOODLE HOUSE", "Lantern Noodle House"]);
  });

  it("keeps the payee when a feed restates its row cut off", () => {
    feed("LANTERN NOODLE HOUSE", { pending: true });
    feed("LANTERN NOODLE HO");
    expect(shown()).toEqual(["LANTERN NOODLE HO", "Lantern Noodle House"]);
  });

  it("counts card payment wording as saying something on a card", () => {
    feed("NORTHWIND");
    expect(takesText(L.db, { transactionId: only().id, held: "NORTHWIND", said: "ONLINE PAYMENT", from: CSV, amount: 5000, accountType: "credit" })).toBe(true);
  });

  it("asks a reconciled row only about bank facts", () => {
    imp(CSV, row("NORTHWIND", { raw: { layout: "a" } }));
    imp(FEED, row("NORTHWIND FUNDS TRANSFER DB", { externalId: "far", date: "2026-03-20", amount: -1300 }));
    const [a, b] = ["NORTHWIND", "NORTHWIND FUNDS TRANSFER DB"].map((d) => L.listTransactions({ accountId: acct }).find((t) => t.bank_description === d)!);
    L.db.prepare("UPDATE transactions SET cleared = 'reconciled' WHERE id = ?").run(a!.id);
    L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, reasons, status, created_at) VALUES ('s1', 'duplicate', ?, ?, 0.9, '[]', 'open', '2026-03-21')").run(b!.id, a!.id);
    L.execute({ type: "acceptSuggestion", suggestionId: "s1" }, "user");
    const conflict = q.get(L.db, "SELECT bank_conflict FROM transactions WHERE id = ?", a!.id)!.bank_conflict as string;
    expect(Object.keys(JSON.parse(conflict))).not.toContain("transfer_like");
    expect(JSON.parse(conflict)).toMatchObject({ amount: -1300 });
  });

  const accept = (first: string, second: string) => {
    imp(CSV, row(first, { raw: { layout: "a" } }));
    imp(FEED, row(second, { externalId: "far", date: "2026-03-20" }));
    const [a, b] = [first, second].map((d) => L.listTransactions({ accountId: acct }).find((t) => t.bank_description === d)!);
    L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, reasons, status, created_at) VALUES ('s1', 'duplicate', ?, ?, 0.9, '[]', 'open', '2026-03-21')").run(b!.id, a!.id);
    L.execute({ type: "acceptSuggestion", suggestionId: "s1" }, "user");
    return only();
  };

  it("keeps the good text when a duplicate with a worse one is accepted", () => {
    expect(accept("LANTERN NOODLE HOUSE", "NORTHWIND").bank_description).toBe("LANTERN NOODLE HOUSE");
  });

  it("takes a better text from an accepted duplicate, with its transfer wording", () => {
    expect(accept("NORTHWIND", "NORTHWIND FUNDS TRANSFER DB")).toMatchObject({ bank_description: "NORTHWIND FUNDS TRANSFER DB", transfer_like: true });
  });

  it("takes the standing record's text when the import whose text stood is undone", () => {
    const first = feed("NORTHWIND FUNDS TRANSFER DB");
    csv("NORTHWIND");
    expect(only()).toMatchObject({ bank_description: "NORTHWIND FUNDS TRANSFER DB", transfer_like: true });
    L.execute({ type: "undoBatch", batchId: first.batchId }, "user");
    expect(only()).toMatchObject({ bank_description: "NORTHWIND", transfer_like: false });
  });

  const reread = (description: string, date: string) => {
    const record = q.get(L.db, "SELECT id FROM imported_records WHERE source = ?", CSV)!;
    reapplyRecords(L, CSV, [{ recordId: record.id as string, row: row(description, { date, raw: { layout: "a" } }) }]);
  };

  it("updates a row showing a file's own text when the file is re-read", () => {
    csv("LANTERN NOODLE HOUSE");
    reread("FUEL STOP", "2026-03-05");
    expect(only().bank_description).toBe("FUEL STOP");
  });

  it("leaves better text alone when a file is re-read", () => {
    const padded = "LANTERN NOODLE HOUSE RIVERTON WY 5550100 RESTAURANT DINE IN REF 88121";
    feed("LANTERN NOODLE HOUSE RIVERTON WY");
    csv(padded);
    reread(padded, "2026-03-06");
    expect(only()).toMatchObject({ bank_description: "LANTERN NOODLE HOUSE RIVERTON WY", date: "2026-03-06" });
  });
});
