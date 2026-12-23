import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type ImportTx } from "../src/index.ts";

// A bank dates a charge when it posted; a file can date the same charge when it was bought.
let L: Ledger;
let acct: string;
const BANK = "test:bank";
const file = () => `file:csv:${acct}`;

const D = "2026-03-02";
const day = (n: number) => `2026-03-${String(2 + n).padStart(2, "0")}`;
const SHOP = "CORNER CAFE 0042";
const bankRow = (id: string, date: string, extra: Partial<ImportTx> = {}): ImportTx => ({ externalId: id, date, amount: -12_34, description: SHOP, pending: false, ...extra });
const pend = (id: string, date: string, extra: Partial<ImportTx> = {}) => bankRow(id, date, { ...extra, pending: true });
const fileRow = (date: string, extra: Partial<ImportTx> = {}): ImportTx => ({ externalId: null, date, amount: -12_34, description: SHOP, pending: false, ...extra });
const epoch = (date: string) => Date.parse(date + "T18:00:00Z") / 1000;
const bought = (date: string) => ({ raw: { transacted_at: epoch(date) } });

const sync = (rows: ImportTx[], opts: { window?: boolean } = {}) =>
  L.importBatch({ source: BANK, accounts: [{ accountId: acct, transactions: rows, ...(opts.window === false ? {} : { window: { start: "2026-02-01", end: "2026-03-31" } }) }] });
const load = (rows: ImportTx[], dryRun = false) => L.importBatch({ source: file(), accounts: [{ accountId: acct, transactions: rows }], dryRun });
const live = () => L.listTransactions({ accountId: acct }).filter((t) => !t.is_starting_balance && !t.deleted).sort((a, b) => a.date.localeCompare(b.date));
const open = () => q.all(L.db, "SELECT * FROM match_suggestions WHERE kind = 'duplicate' AND status = 'open'");
const dates = () => live().map((t) => t.date);
const recordsOf = (txId: string) => q.all(L.db, "SELECT source, date FROM imported_records WHERE transaction_id = ? AND gone = 0 ORDER BY date", txId);

/** The row itself, without its list of records. */
const fields = (id: string) => {
  const { records: _, ...rest } = L.getTransaction(id)!;
  return rest;
};

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (L.execute({ type: "createAccount", name: "Checking" }).result as any).id;
});

describe("a purchase day known from the pending row", () => {
  for (const [name, postedId] of [["a new id", "b2"], ["the same id", "b1"]] as const) {
    it(`bank first, posted under ${name}: the file's row joins it`, () => {
      sync([pend("b1", D)]);
      sync([bankRow(postedId, day(4))]);
      const s = load([fileRow(D)]);
      expect(s).toMatchObject({ created: 0, autoMatched: 1, duplicateSuggestions: 0 });
      expect(dates()).toEqual([day(4)]);
      expect(open()).toHaveLength(0);
      expect(recordsOf(live()[0].id)).toHaveLength(2);
    });

    it(`file first, posted under ${name}: one row dated when it posted`, () => {
      load([fileRow(D)]);
      sync([pend("b1", D)]);
      sync([bankRow(postedId, day(4))]);
      expect(dates()).toEqual([day(4)]);
      expect(open()).toHaveLength(0);
    });
  }
});

describe("a purchase day the source states", () => {
  it("file first, then a posted bank row that says when it was bought", () => {
    load([fileRow(D)]);
    const s = sync([bankRow("b1", day(4), bought(D))]);
    expect(s).toMatchObject({ created: 0, autoMatched: 1 });
    expect(dates()).toEqual([day(4)]);
    expect(open()).toHaveLength(0);
  });

  it("bank first, then the file", () => {
    sync([bankRow("b1", day(4), bought(D))]);
    expect(load([fileRow(D)])).toMatchObject({ created: 0, autoMatched: 1 });
    expect(dates()).toEqual([day(4)]);
  });

  it("reads OFX's DTUSER", () => {
    load([fileRow(D)]);
    sync([bankRow("b1", day(4), { raw: { user: "20260302120000[-5:EST]" } })]);
    expect(dates()).toEqual([day(4)]);
  });

  for (const [name, raw] of [["after the row's date", { transacted_at: epoch(day(9)) }], ["long before it", { user: "20260201" }], ["unreadable", { user: "20261399" }], ["zero", { transacted_at: 0 }]] as const) {
    it(`ignores a stated day ${name}`, () => {
      load([fileRow(D)]);
      sync([bankRow("b1", day(4), { raw })]);
      expect(live()).toHaveLength(2);
    });
  }
});

describe("no purchase day known", () => {
  for (const order of ["bank", "file"] as const) {
    const run = (n: number) => {
      if (order === "bank") {
        sync([bankRow("b1", day(n))]);
        return load([fileRow(D)]);
      }
      load([fileRow(D)]);
      return sync([bankRow("b1", day(n))]);
    };

    it(`${order} first, 4 days apart: asks, never merges`, () => {
      const s = run(4);
      expect(s).toMatchObject({ created: 1, duplicateSuggestions: 1 });
      expect(live()).toHaveLength(2);
      const sug = open();
      expect(sug).toHaveLength(1);
      expect(JSON.parse(sug[0].reasons)).toEqual(["same amount", "similar description", "4 days apart"]);
    });

    it(`${order} first, 7 days apart: two purchases`, () => {
      expect(run(7)).toMatchObject({ created: 1, duplicateSuggestions: 0 });
      expect(live()).toHaveLength(2);
      expect(open()).toHaveLength(0);
    });
  }

  it("says so in a dry run and writes nothing", () => {
    sync([bankRow("b1", day(4))]);
    expect(load([fileRow(D)], true)).toMatchObject({ created: 1, duplicateSuggestions: 1 });
    expect(live()).toHaveLength(1);
    expect(open()).toHaveLength(0);
  });
});

describe("two real purchases stay two", () => {
  const two = () => {
    sync([pend("p1", D)]);
    sync([pend("p1", D), pend("p2", day(4))]);
    sync([bankRow("b1", day(4)), pend("p2", day(4))]);
    sync([bankRow("b1", day(4)), bankRow("b2", day(8))]);
    expect(dates()).toEqual([day(4), day(8)]);
  };
  const each = () => expect(live().map((t) => recordsOf(t.id).filter((r) => r.source === file()).length)).toEqual([1, 1]);

  it("a file dated by purchase", () => {
    two();
    load([fileRow(D), fileRow(day(4))]);
    expect(live()).toHaveLength(2);
    each();
  });

  it("a file dated by posting", () => {
    two();
    load([fileRow(day(4)), fileRow(day(8))]);
    expect(live()).toHaveLength(2);
    each();
  });

  it("two identical ones bought on one day, posted on different days", () => {
    sync([pend("p1", D), pend("p2", D)]);
    sync([bankRow("b1", day(4)), bankRow("b2", day(5))]);
    expect(load([fileRow(D), fileRow(D)])).toMatchObject({ created: 0, duplicateSuggestions: 0 });
    expect(live()).toHaveLength(2);
    expect(open()).toHaveLength(0);
    each();
  });

  it("the file has a second one the bank doesn't", () => {
    sync([pend("p1", D)]);
    sync([bankRow("b1", day(4))]);
    load([fileRow(D), fileRow(day(4))]);
    expect(live()).toHaveLength(2);
  });

  it("a different shop with the same amount is not merged", () => {
    sync([pend("p1", D)]);
    sync([bankRow("b1", day(4))]);
    expect(load([fileRow(D, { description: "HARBOR PHARMACY" })])).toMatchObject({ created: 1, autoMatched: 0 });
    expect(live()).toHaveLength(2);
  });

  it("asks when two different descriptions fit equally well", () => {
    sync([pend("p1", D), pend("p2", D, { description: `${SHOP} NORTH` })]);
    sync([bankRow("b1", day(4)), bankRow("b2", day(5), { description: `${SHOP} NORTH` })]);
    expect(load([fileRow(D)])).toMatchObject({ created: 1, autoMatched: 0, duplicateSuggestions: 1 });
    expect(open()).toHaveLength(1);
  });
});

describe("what the match leaves alone", () => {
  const posted = () => {
    sync([pend("b1", D)]);
    sync([bankRow("b1", day(4))]);
    return live()[0];
  };

  for (const cleared of ["approved", "reconciled"] as const) {
    it(`${cleared === "approved" ? "an approved" : "a reconciled"} row isn't flagged or changed`, () => {
      const t = posted();
      if (cleared === "approved") L.execute({ type: "approve", id: t.id, version: t.version });
      else q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", t.id);
      const before = fields(t.id);
      expect(load([fileRow(D)])).toMatchObject({ created: 0, autoMatched: 1, conflicts: 0 });
      expect(fields(t.id)).toEqual(before);
    });
  }

  it("the file twice adds nothing", () => {
    posted();
    load([fileRow(D)]);
    const { id } = live()[0];
    const before = fields(id);
    expect(load([fileRow(D)])).toMatchObject({ created: 0, unchanged: 1 });
    expect(live()).toHaveLength(1);
    expect(fields(id)).toEqual(before);
  });

  it("undoing the file import leaves the bank's row, and importing again is still one", () => {
    const t = posted();
    const { batchId } = load([fileRow(D)]);
    L.execute({ type: "undoBatch", batchId });
    expect(dates()).toEqual([day(4)]);
    expect(L.getTransaction(t.id)).toMatchObject({ deleted: false, date: day(4), amount: -12_34 });
    expect(recordsOf(t.id).filter((r) => r.source === file())).toHaveLength(0);
    expect(load([fileRow(D)])).toMatchObject({ created: 0 });
    expect(dates()).toEqual([day(4)]);
    expect(open()).toHaveLength(0);
  });

  it("a dry run reports what the import would", () => {
    posted();
    const { batchId: _a, dryRun: _b, ...dry } = load([fileRow(D)], true);
    const { batchId: _c, dryRun: _d, ...real } = load([fileRow(D)]);
    expect(dry).toEqual(real);
  });
});

describe("a row that shares its look with another source's", () => {
  const rows = [fileRow(day(-1)), fileRow(D)];
  const other = () => L.importBatch({ source: "file:csv:other", accounts: [{ accountId: acct, transactions: rows }] });

  it("isn't lost when that row is already taken, and importing again adds nothing", () => {
    load([fileRow(D)]);
    expect(other()).toMatchObject({ created: 1, autoMatched: 1 });
    expect(live()).toHaveLength(2);
    expect(other()).toMatchObject({ created: 0, unchanged: 2 });
    expect(live()).toHaveLength(2);
  });
});

describe("another source posted the bank's pending row first", () => {
  const start = () => {
    sync([pend("b1", D)]);
    load([fileRow(D)]);
    expect(live()).toMatchObject([{ pending: false }]);
  };

  for (const [name, postedId] of [["a new id", "b2"], ["the same id", "b1"]] as const) {
    it(`the bank posts it under ${name}: one row dated when it posted`, () => {
      start();
      expect(sync([bankRow(postedId, day(4))])).toMatchObject({ created: 0 });
      expect(dates()).toEqual([day(4)]);
      expect(open()).toHaveLength(0);
    });
  }

  it("a different amount under a new id isn't matched", () => {
    start();
    expect(sync([bankRow("b2", day(4), { amount: -15_00 })])).toMatchObject({ created: 1, autoMatched: 0 });
    expect(live()).toHaveLength(2);
  });
});

describe("a pending row that posts beside a file's row", () => {
  const tipped = { amount: -20_00 };
  const start = () => {
    sync([pend("b1", D, { amount: -16_26 })]);
    load([fileRow(D, tipped)]);
    expect(live()).toHaveLength(2);
  };
  const post = () => sync([bankRow("b1", day(5), tipped)]);

  it("asks, and not again once rejected", () => {
    start();
    expect(post()).toMatchObject({ created: 0, duplicateSuggestions: 1 });
    expect(live()).toHaveLength(2);
    L.execute({ type: "rejectSuggestion", suggestionId: open()[0].id });
    expect(post()).toMatchObject({ duplicateSuggestions: 0 });
    expect(open()).toHaveLength(0);
  });

  it("merging keeps the date it posted", () => {
    start();
    post();
    L.execute({ type: "acceptSuggestion", suggestionId: open()[0].id });
    expect(dates()).toEqual([day(5)]);
  });

  it("merging keeps the row the person approved", () => {
    start();
    const id = live().find((t) => t.pending)!.id;
    L.execute({ type: "approve", id, version: L.getTransaction(id)!.version });
    post();
    L.execute({ type: "acceptSuggestion", suggestionId: open()[0].id });
    expect(live().map((t) => t.id)).toEqual([id]);
  });
});
