import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type ImportTx } from "../src/index.ts";

// Rows from a source without ids (a CSV export): overlapping exports, and a row an export restates.
let L: Ledger;
let acct: string;
const source = () => `file:csv:${acct}`;
const row = (date: string, amount: number, description: string): ImportTx => ({ externalId: null, date, amount, description, pending: false });
const load = (rows: ImportTx[], dryRun = false) => L.importBatch({ source: source(), accounts: [{ accountId: acct, transactions: rows }], dryRun });
const live = () => L.listTransactions({ accountId: acct }).filter((t) => !t.is_starting_balance && !t.deleted);
const open = () => q.all(L.db, "SELECT * FROM match_suggestions WHERE kind = 'duplicate' AND status = 'open'");

const cafe = row("2026-03-05", -1200, "CORNER CAFE 0042");
const gas = row("2026-03-06", -4500, "FUEL STOP PORTLAND");
const rent = row("2026-03-01", -90000, "HARBOR PROPERTIES RENT");

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (L.execute({ type: "createAccount", name: "Checking" }).result as any).id;
});

describe("overlapping exports", () => {
  it("the same rows twice create nothing the second time", () => {
    expect(load([rent, cafe, gas]).created).toBe(3);
    const again = load([rent, cafe, gas]);
    expect(again).toMatchObject({ created: 0, unchanged: 3, duplicateSuggestions: 0 });
    expect(live()).toHaveLength(3);
  });

  it("two identical rows on one day stay two, and a third that appears later is added once", () => {
    const five = row("2026-03-07", -500, "BEAN COUNTER");
    expect(load([five, five]).created).toBe(2);
    expect(load([five, five, five]).created).toBe(1);
    expect(load([five, five, five]).created).toBe(0);
    expect(live()).toHaveLength(3);
    expect(open()).toHaveLength(0);
  });
});

describe("a row the export restated", () => {
  it("an amount that changed becomes a new row plus a duplicate suggestion, never merged", () => {
    load([rent, cafe]);
    const before = live().find((t) => t.amount === -1200)!;
    const s = load([rent, row("2026-03-05", -1440, "CORNER CAFE 0042")]);
    expect(s).toMatchObject({ created: 1, unchanged: 1, duplicateSuggestions: 1 });
    expect(live()).toHaveLength(3);
    const sug = open();
    expect(sug).toHaveLength(1);
    const added = live().find((t) => t.amount === -1440)!;
    expect(sug[0]).toMatchObject({ transaction_id: added.id, other_transaction_id: before.id });
    expect(JSON.parse(sug[0].reasons)).toContain("changed since an earlier file");
    expect(L.getTransaction(before.id)).toMatchObject({ deleted: false, amount: -1200 });
  });

  it("a date moved two days is suggested the same way", () => {
    // The newer file covers the old date through its other rows (the check looks inside the dates a file spans).
    load([rent, cafe, gas]);
    const s = load([rent, row("2026-03-07", -1200, "CORNER CAFE 0042"), gas]);
    expect(s).toMatchObject({ created: 1, duplicateSuggestions: 1 });
    expect(live()).toHaveLength(4);
    expect(open()).toHaveLength(1);
  });

  it("shows in a dry run, so the preview counts it, and writes nothing", () => {
    load([cafe]);
    const dry = load([row("2026-03-05", -1440, "CORNER CAFE 0042")], true);
    expect(dry).toMatchObject({ created: 1, duplicateSuggestions: 1 });
    expect(live()).toHaveLength(1);
    expect(open()).toHaveLength(0);
  });

  it("each earlier row is used once", () => {
    load([cafe]);
    const s = load([row("2026-03-05", -1440, "CORNER CAFE 0042"), row("2026-03-05", -1450, "CORNER CAFE 0042")]);
    expect(s.created).toBe(2);
    expect(s.duplicateSuggestions).toBe(1);
  });
});

describe("what is left alone", () => {
  it("a row missing from a newer export stays, unflagged", () => {
    load([rent, cafe, gas]);
    const s = load([rent, row("2026-03-08", -2500, "ELECTRIC CO AUTOPAY")]);
    expect(s).toMatchObject({ created: 1, duplicateSuggestions: 0 });
    const old = live().find((t) => t.amount === -1200)!;
    expect(old).toMatchObject({ deleted: false, needs_review: null });
    expect(q.get(L.db, "SELECT gone FROM imported_records WHERE transaction_id = ?", old.id)!.gone).toBe(0);
    expect(open()).toHaveLength(0);
  });

  it("an unrelated new row on the date of an unseen record gets no suggestion", () => {
    load([rent, cafe]);
    const s = load([rent, row("2026-03-05", -7788, "PHARMACY SQUARE"), row("2026-03-06", 12000, "REFUND FROM SHOP")]);
    expect(s.created).toBe(2);
    expect(s.duplicateSuggestions).toBe(0);
    expect(open()).toHaveLength(0);
  });

  it("the same amount with an unrelated description is suggested only when the dates are close", () => {
    const end = row("2026-03-12", -100, "BOOKEND");
    load([rent, cafe, end]);
    // Rewritten description, one day later: likely the same purchase, so ask.
    expect(load([rent, row("2026-03-06", -1200, "PHARMACY SQUARE"), end]).duplicateSuggestions).toBe(1);
  });

  it("the same amount with an unrelated description five days away gets no suggestion", () => {
    const end = row("2026-03-12", -100, "BOOKEND");
    load([rent, cafe, end]);
    expect(load([rent, row("2026-03-10", -1200, "PHARMACY SQUARE"), end]).duplicateSuggestions).toBe(0);
    expect(open()).toHaveLength(0);
  });

  it("rows with ids never qualify", () => {
    const withId = (id: string, amount: number): ImportTx => ({ externalId: id, date: "2026-03-05", amount, description: "CORNER CAFE 0042", pending: false });
    load([withId("a", -1200)]);
    const s = load([withId("b", -1440)]);
    expect(s).toMatchObject({ created: 1, duplicateSuggestions: 0 });
  });
});

describe("a bank feed that changes a row's id along with the row", () => {
  const feed = (externalId: string, date: string, amount: number, window: { start: string; end: string } | undefined = { start: "2026-02-20", end: "2026-03-20" }) =>
    L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ ...row(date, amount, "CORNER CAFE 0042"), externalId }], window }] });

  it("asks about the new row when it is dated a day later, and merges nothing", () => {
    feed("a1", "2026-03-05", -1200);
    const before = live()[0]!;
    expect(feed("b1", "2026-03-06", -1200)).toMatchObject({ created: 1, duplicateSuggestions: 1 });
    const added = live().find((t) => t.id !== before.id)!;
    expect(open()).toMatchObject([{ transaction_id: added.id, other_transaction_id: before.id }]);
    expect(JSON.parse(open()[0]!.reasons)).toContain("the bank no longer lists the earlier one");
  });

  it("asks nothing about another amount", () => {
    feed("a1", "2026-03-05", -1200);
    expect(feed("b1", "2026-03-05", -1500)).toMatchObject({ created: 1, duplicateSuggestions: 0 });
  });

  it("asks nothing about an earlier row dated before what the bank sent", () => {
    feed("a1", "2026-03-05", -1200);
    expect(feed("b1", "2026-03-06", -1200, { start: "2026-03-06", end: "2026-03-20" })).toMatchObject({ created: 1, duplicateSuggestions: 0 });
  });

  it("asks up to three days apart, and not four", () => {
    feed("a1", "2026-03-05", -1200);
    expect(feed("b1", "2026-03-08", -1200)).toMatchObject({ created: 1, duplicateSuggestions: 1 });
    feed("c1", "2026-03-12", -900);
    expect(feed("d1", "2026-03-16", -900)).toMatchObject({ created: 1, duplicateSuggestions: 0 });
  });

  it("asks nothing about an unlike description", () => {
    feed("a1", "2026-03-05", -1200);
    const other = L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ ...row("2026-03-06", -1200, "FUEL STOP PORTLAND"), externalId: "b1" }], window: { start: "2026-02-20", end: "2026-03-20" } }] });
    expect(other).toMatchObject({ created: 1, duplicateSuggestions: 0 });
  });

  it("asks nothing about a row that was only pending", () => {
    const pending = { ...row("2026-03-07", -1200, "CORNER CAFE 0042"), externalId: "p1", pending: true };
    L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [pending], window: { start: "2026-02-20", end: "2026-03-20" } }] });
    // Dated too early to be the pending row posting.
    expect(feed("b1", "2026-03-05", -1200)).toMatchObject({ created: 1, duplicateSuggestions: 0 });
  });

  it("asks nothing for a file, which has no window", () => {
    const file = (externalId: string, date: string) => L.importBatch({ source: "file:ofx:a", accounts: [{ accountId: acct, transactions: [{ ...row(date, -1200, "CORNER CAFE 0042"), externalId }] }] });
    file("a1", "2026-03-05");
    expect(file("b1", "2026-03-06")).toMatchObject({ created: 1, duplicateSuggestions: 0 });
    // Nor does a file that lacks an id say the row has a new one.
    expect(file("c1", "2026-03-05")).toMatchObject({ created: 1 });
  });
});
