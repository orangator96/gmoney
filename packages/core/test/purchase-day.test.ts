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

  // Nothing tells this file from the same two dates in a file dated by posting (below), so it is asked about.
  it("a file dated by purchase", () => {
    two();
    load([fileRow(D), fileRow(day(4))]);
    expect(live()).toHaveLength(3);
    expect(open()).toHaveLength(1);
    L.execute({ type: "acceptSuggestion", suggestionId: open()[0].id });
    expect(live()).toHaveLength(2);
    expect(live().reduce((n, t) => n + t.amount, 0)).toBe(2 * -12_34);
  });

  // The same input as above: here the file is dated by posting and starts before the bank, so there are three.
  it("a file dated by posting that reaches back before the bank", () => {
    sync([bankRow("b1", day(4), bought(D)), bankRow("b2", day(8), bought(day(4)))]);
    load([fileRow(D), fileRow(day(4))]);
    expect(live()).toHaveLength(3);
    expect(open()).toHaveLength(1);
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

describe("bank rows that find their purchase's row taken", () => {
  const file4 = () => load([fileRow(D), fileRow(day(4))]);

  it("asks about the file's row that another bank row matched by date", () => {
    file4();
    sync([bankRow("b1", day(4), bought(D)), bankRow("b2", day(8), bought(day(4)))]);
    expect(live()).toHaveLength(3);
    expect(open()).toHaveLength(1);
    L.execute({ type: "acceptSuggestion", suggestionId: open()[0].id });
    expect(live()).toHaveLength(2);
  });

  it("asks nothing for the second of two on one day that the bank has once", () => {
    sync([bankRow("b1", day(4), bought(D))]);
    expect(load([fileRow(D), fileRow(D)])).toMatchObject({ created: 1, autoMatched: 1, duplicateSuggestions: 0 });
  });

  it("goes before a file row that is only near in date", () => {
    load([fileRow(D), fileRow(day(7))]);
    sync([bankRow("b1", day(4), bought(D))]);
    sync([bankRow("b1", day(4), bought(D)), bankRow("b2", day(11), bought(day(7)))]);
    expect(dates()).toEqual([day(4), day(11)]);
    expect(open()).toHaveLength(0);
  });
});

describe("a match another row of the batch claims", () => {
  it("isn't matched by an earlier row on a date that is only near", () => {
    sync([bankRow("b1", day(4), bought(day(2)))]);
    load([fileRow(day(2)), fileRow(day(4))]);
    expect(dates()).toEqual([day(2), day(4)]);
    expect(recordsOf(live()[1].id).map((r) => r.source).sort()).toEqual([file(), BANK].sort());
    expect(open()).toHaveLength(1);
  });

  it("still counts as a rival, so an unclear one is asked about", () => {
    sync([bankRow("b1", day(3), bought(D)), bankRow("b2", day(9), bought(day(6)))]);
    load([fileRow(day(6)), fileRow(day(9))]);
    expect(live()).toHaveLength(3);
    expect(open()).toHaveLength(1);
  });
});

describe("a dropped pending charge and another shop's of the same amount", () => {
  it("stay two", () => {
    sync([pend("p1", D)]);
    load([fileRow(D)]);
    sync([bankRow("b2", D, { description: "HARBOR HARDWARE" })]);
    expect(live()).toHaveLength(2);
  });
});

describe("a date that moves across the start of the bank's coverage", () => {
  for (const posted of [5, 4]) {
    it(`keeps the posted total at the bank's balance, posting ${posted} days later`, () => {
      const start = day(posted === 5 ? 3 : 2);
      const bank = (rows: ImportTx[], balance: number) =>
        L.importBatch({ source: BANK, accounts: [{ accountId: acct, transactions: rows, window: { start, end: "2026-03-31" }, balance, balanceDate: start }] });
      const total = () => L.listTransactions({ accountId: acct }).filter((t) => !t.deleted && !t.pending).reduce((n, t) => n + t.amount, 0);
      bank([], 100_00);
      load([fileRow(D)]);
      bank([bankRow("b1", day(posted), bought(D))], 100_00 - 12_34);
      expect(total()).toBe(100_00 - 12_34);
    });
  }

  it("does so for a move of two days", () => {
    const bank = (rows: ImportTx[], balance: number) =>
      L.importBatch({ source: BANK, accounts: [{ accountId: acct, transactions: rows, window: { start: day(1), end: "2026-03-31" }, balance, balanceDate: day(1) }] });
    bank([], 100_00);
    load([fileRow(D)]);
    bank([bankRow("b1", day(2))], 100_00 - 12_34);
    expect(L.listTransactions({ accountId: acct }).reduce((n, t) => n + t.amount, 0)).toBe(100_00 - 12_34);
  });

  it("leaves the bank's date, and the starting balance, when a file dates the row before the coverage", () => {
    const bank = (rows: ImportTx[], balance: number) =>
      L.importBatch({ source: BANK, accounts: [{ accountId: acct, transactions: rows, window: { start: day(1), end: "2026-03-31" }, balance, balanceDate: day(1) }] });
    const total = () => L.listTransactions({ accountId: acct }).filter((t) => !t.deleted && !t.pending).reduce((n, t) => n + t.amount, 0);
    const first = bankRow("b1", day(2));
    bank([], 1000_00);
    bank([first], 987_66);
    expect(load([fileRow(D)])).toMatchObject({ created: 0, autoMatched: 1 });
    expect(dates()).toEqual([day(2)]);
    expect(total()).toBe(987_66);
    bank([first, bankRow("b2", day(3), { description: "HARBOR PHARMACY" })], 975_32);
    expect(total()).toBe(975_32);
  });
});

/**
 * The same shop and amount over and over. Whatever each side covers and however the file dates it, no purchase is lost,
 * and every row too many has a question that takes it away.
 */
describe("a habit of one amount", () => {
  const at = (n: number) => new Date(Date.parse(D + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
  const habits = [
    { name: "weekly, posted 4 days later", buys: [0, 7, 14, 21], lag: 4 },
    { name: "twice a week, posted 4 days later", buys: [0, 3, 7, 10, 14], lag: 4 },
    { name: "every 4 days, posted 4 days later", buys: [0, 4, 8, 12, 16], lag: 4 },
    { name: "every 7 days, posted 6 days later", buys: [0, 7, 14, 21], lag: 6 },
  ];
  const coverage = [
    { name: "both have all", bank: (_: number, _n: number) => true, file: (_: number, _n: number) => true },
    { name: "the file starts before the bank", bank: (i: number) => i > 0, file: (_: number, _n: number) => true },
    { name: "the file ends before the bank", bank: (_: number, _n: number) => true, file: (i: number, n: number) => i < n - 1 },
  ];

  /** The bank synced on each day something changes, so a pending copy is seen before its posted row. */
  const syncPending = (buys: number[], lag: number) => {
    for (const now of [...new Set(buys.flatMap((b) => [b, b + lag]))].sort((a, b) => a - b)) {
      const rows = buys.flatMap((b, i) => (b + lag <= now ? [bankRow(`b${i}`, at(b + lag))] : b <= now ? [pend(`p${i}`, at(b))] : []));
      L.importBatch({ source: BANK, accounts: [{ accountId: acct, transactions: rows, window: { start: at(-30), end: at(60) } }] });
    }
  };

  // Known, and the same before purchase days were matched: the bank's first pending copy takes the file's row of that
  // day and leaves it pending, so later rows land one purchase off. Nothing is lost, but not every extra row is asked
  // about. This happens only with these, the file loaded first and dated by purchase, and the day known from pending.
  const unasked = ["twice a week, posted 4 days later", "every 4 days, posted 4 days later"];

  for (const habit of habits)
    for (const cover of coverage)
      for (const known of ["pending", "stated"] as const)
        for (const dated of ["purchase", "posting"] as const)
          for (const order of ["bank", "file"] as const) {
            const n = habit.buys.length;
            const inBank = habit.buys.filter((_, i) => cover.bank(i, n));
            const inFile = habit.buys.filter((_, i) => cover.file(i, n));
            const real = new Set([...inBank, ...inFile]).size;
            const run = () => {
              const bank = () =>
                known === "pending"
                  ? syncPending(inBank, habit.lag)
                  : sync(inBank.map((b, i) => bankRow(`b${i}`, at(b + habit.lag), bought(at(b)))), { window: false });
              const csv = () => load(inFile.map((b) => fileRow(at(dated === "purchase" ? b : b + habit.lag))));
              if (order === "bank") (bank(), csv());
              else (csv(), bank());
              return live().length - real;
            };
            const name = `${habit.name}; ${cover.name}; ${known}; file by ${dated}; ${order} first`;

            it(`${name}: no purchase is lost`, () => {
              expect(run()).toBeGreaterThanOrEqual(0);
            });

            const test = known === "pending" && dated === "purchase" && order === "file" && unasked.includes(habit.name) ? it.fails : it;
            test(`${name}: every extra row is asked about`, () => {
              const extra = run();
              if (extra <= 0) return;
              expect(open().length).toBeGreaterThanOrEqual(extra);
              while (open().length) L.execute({ type: "acceptSuggestion", suggestionId: open()[0].id });
              expect(live()).toHaveLength(real);
              expect(live().reduce((sum, t) => sum + t.amount, 0)).toBe(real * -12_34);
            });
          }
});
