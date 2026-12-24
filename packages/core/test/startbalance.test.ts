import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, MIGRATIONS, openDb, type ImportTx } from "../src/index.ts";

let L: Ledger;
let card: string;
const tx = (p: Partial<ImportTx> & { externalId: string | null; amount: number; description: string; date: string }): ImportTx => ({ pending: false, ...p });
const posted = () => (L.listAccounts() as any[]).find((a) => a.id === card).posted_balance as number;
const sb = () => L.listTransactions({ accountId: card }).find((t) => t.is_starting_balance)!;
const rest = () => L.listTransactions({ accountId: card }).filter((t) => !t.is_starting_balance);
const migrate10 = () => L.db.exec(MIGRATIONS.find((m) => m.version === 10)!.sql);
const BANK = -50000;
const firstSync = (rows: ImportTx[]) =>
  L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: rows, window: { start: "2026-11-27", end: "2026-12-15" }, balance: BANK, balanceDate: "2026-12-15" }] });
const older = [
  ["2026-01-23", -1500, "STREAMCO 555-0100 CA", "STREAMCO DIGITAL"],
  ["2026-03-14", -6400, "PINE MARKET 0042", "0042 PINE MARKET"],
  ["2026-06-20", -900, "MUSIC SVC", "MUSIC SVC NY"],
] as const;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  card = (L.execute({ type: "createAccount", name: "Harbor Card", accountType: "credit" }).result as any).id;
});

describe("starting balance", () => {
  it("stays right when older rows arrive twice and the copies are merged", () => {
    firstSync([tx({ externalId: "s1", date: "2026-12-01", amount: -4200, description: "GROCER" })]);
    L.importBatch({ source: "file:ofx:a", accounts: [{ accountId: card, transactions: older.map(([d, a, desc], i) => tx({ externalId: `o${i}`, date: d, amount: a, description: desc })) }] });
    expect(posted()).toBe(BANK);
    expect(sb().date).toBe("2026-01-22");
    // The same charges again as separate rows, each asked about as a duplicate (as older builds did with a second
    // file; today's importer usually folds them in on its own, so set that state up directly).
    const firsts = rest().filter((t) => t.date < "2026-11-27");
    L.importBatch({ source: "file:csv:a", accounts: [{ accountId: card, transactions: older.map(([d, a, , desc]) => tx({ externalId: null, date: d.replace(/..$/, "28"), amount: a, description: desc })) }] });
    const copies = rest().filter((t) => t.date.endsWith("-28") && t.date < "2026-11-27");
    expect(copies).toHaveLength(3);
    for (const c of copies) {
      const first = firsts.find((f) => f.amount === c.amount)!;
      L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, created_at) VALUES (?, 'duplicate', ?, ?, 0.8, '2026-12-12')").run(`s-${c.id}`, c.id, first.id);
      L.execute({ type: "acceptSuggestion", suggestionId: `s-${c.id}` });
    }
    expect(rest()).toHaveLength(4);
    expect(posted()).toBe(BANK);
    // Merging took the copies' dates, so the starting balance is the day before the oldest row left.
    expect(sb().date).toBe("2026-01-27");
    expect(rest().every((t) => t.date > sb().date)).toBe(true);
  });

  it("doesn't take a row out twice when a merge moves a row it already counted before its coverage", () => {
    firstSync([
      tx({ externalId: "s1", date: "2026-11-28", amount: -4200, description: "GROCER" }),
      tx({ externalId: "s2", date: "2026-12-05", amount: -1000, description: "CAFE" }),
    ]);
    L.importBatch({ source: "file:csv:a", accounts: [{ accountId: card, transactions: [tx({ externalId: null, date: "2026-11-25", amount: -4200, description: "GROCER STORE 12" })] }] });
    const copy = rest().find((t) => t.date === "2026-11-25");
    expect(copy).toBeDefined();
    const first = rest().find((t) => t.date === "2026-11-28")!;
    L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, created_at) VALUES ('d1', 'duplicate', ?, ?, 0.8, '2026-12-12')").run(copy!.id, first.id);
    L.execute({ type: "acceptSuggestion", suggestionId: "d1" });
    expect(rest()).toHaveLength(2);
    expect(posted()).toBe(BANK);
    expect(rest().every((t) => t.date > sb().date)).toBe(true);
    migrate10();
    expect(posted()).toBe(BANK);
  });

  it("migration 10 leaves alone an account whose counted row the bank moved before its coverage", () => {
    L.importBatch({
      source: "file:ofx:a",
      accounts: [{ accountId: card, transactions: [tx({ externalId: "f1", date: "2026-11-28", amount: -4200, description: "GROCER STORE" }), tx({ externalId: "f2", date: "2026-12-05", amount: -1000, description: "CAFE" })], balance: BANK, balanceDate: "2026-12-15" }],
    });
    L.importBatch({ source: "file:csv:a", accounts: [{ accountId: card, transactions: [tx({ externalId: null, date: "2026-11-26", amount: -4200, description: "GROCER STORE" })] }] });
    expect(posted()).toBe(BANK);
    const before = sb();
    migrate10();
    expect(posted()).toBe(BANK);
    expect(sb().version).toBe(before.version + (sb().date === before.date ? 0 : 1));
  });

  it("migration 10 repairs a starting balance that kept a merged row's adjustment, and moves it first", () => {
    firstSync([tx({ externalId: "s1", date: "2026-12-01", amount: -4200, description: "GROCER" })]);
    L.importBatch({ source: "file:ofx:a", accounts: [{ accountId: card, transactions: older.map(([d, a, desc], i) => tx({ externalId: `o${i}`, date: d, amount: a, description: desc })) }] });
    // As left by the old code: an extra adjustment still in, and the date still at the sync's start.
    L.db.prepare("UPDATE transactions SET amount = amount + 1500, date = '2026-11-26' WHERE id = ?").run(sb().id);
    expect(posted()).toBe(BANK + 1500);
    migrate10();
    expect(posted()).toBe(BANK);
    expect(sb().date).toBe("2026-01-22");
    expect(L.transactionDetail(sb().id)!.history.at(-1)).toMatchObject({ kind: "starting_balance_adjusted", recomputed: true, delta: 1500 });
  });

  it("migration 10 leaves a right starting balance alone", () => {
    firstSync([tx({ externalId: "s1", date: "2026-12-01", amount: -4200, description: "GROCER" })]);
    const before = sb();
    migrate10();
    expect(sb()).toMatchObject({ amount: before.amount, date: before.date, version: before.version });
  });

  it("a row pending at the first sync that posts later, dated before the coverage, stays counted once", () => {
    firstSync([tx({ externalId: "p1", date: "2026-11-25", amount: -3000, description: "HOTEL HOLD", pending: true })]);
    L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: [tx({ externalId: "p1", date: "2026-11-25", amount: -3000, description: "HOTEL" })] }] });
    const after = posted();
    migrate10();
    expect(posted()).toBe(after);
  });

  it("splitting a record off and undoing an import keep it right", () => {
    firstSync([tx({ externalId: "s1", date: "2026-12-01", amount: -4200, description: "GROCER" })]);
    const b = L.importBatch({ source: "file:ofx:a", accounts: [{ accountId: card, transactions: older.map(([d, a, desc], i) => tx({ externalId: `o${i}`, date: d, amount: a, description: desc })) }] });
    L.importBatch({ source: "file:csv:a", accounts: [{ accountId: card, transactions: [tx({ externalId: null, date: "2026-01-23", amount: -1500, description: "STREAMCO DIGITAL" })] }] });
    const both = rest().find((t) => t.amount === -1500)!;
    const recs = L.transactionDetail(both.id)!.records;
    expect(recs).toHaveLength(2);
    // Older rows never change today's balance: the bank's says what it is, and the starting balance absorbs them.
    L.execute({ type: "unmatch", recordId: recs[1].id });
    expect(rest().filter((t) => t.amount === -1500)).toHaveLength(2);
    expect(posted()).toBe(BANK);
    L.execute({ type: "undoBatch", batchId: b.batchId });
    expect(rest().some((t) => t.date === "2026-03-14")).toBe(false);
    expect(posted()).toBe(BANK);
  });

  const merge = (drop: string, keep: string) => {
    L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, created_at) VALUES (?, 'duplicate', ?, ?, 0.8, '2026-12-12')").run(`m-${drop}`, drop, keep);
    L.execute({ type: "acceptSuggestion", suggestionId: `m-${drop}` });
  };
  /** The same charge twice, imported before the first bank balance, so the starting balance counts both. */
  const twiceThenSync = () => {
    L.importBatch({
      source: "file:ofx:a",
      accounts: [{ accountId: card, transactions: [tx({ externalId: "a1", date: "2026-03-01", amount: -1500, description: "PINE MARKET" }), tx({ externalId: "a2", date: "2026-03-28", amount: -1500, description: "MARKET PINE" })] }],
    });
    firstSync([tx({ externalId: "s1", date: "2026-12-01", amount: -4200, description: "GROCER" })]);
    expect(rest()).toHaveLength(3);
    expect(posted()).toBe(BANK);
    return ["2026-03-01", "2026-03-28"].map((d) => rest().find((t) => t.date === d)!.id);
  };

  it("adds back a copy it had counted when two counted rows are merged", () => {
    const [first, copy] = twiceThenSync();
    merge(copy, first);
    expect(rest()).toHaveLength(2);
    expect(posted()).toBe(BANK);
  });

  it("adds nothing back when a counted row is merged into one that arrived later", () => {
    const [first] = twiceThenSync();
    L.importBatch({ source: "file:csv:a", accounts: [{ accountId: card, transactions: [tx({ externalId: null, date: "2026-12-10", amount: -1500, description: "PINE MKT ONLINE" })] }] });
    const later = rest().find((t) => t.date === "2026-12-10")!;
    expect(posted()).toBe(BANK - 1500);
    merge(first, later.id);
    expect(posted()).toBe(BANK);
  });

  /** Something unrelated that makes the starting balance be worked out again. */
  const recompute = () => {
    const b = L.importBatch({ source: "file:ofx:z", accounts: [{ accountId: card, transactions: [tx({ externalId: "z", date: "2026-02-01", amount: -777, description: "ZEBRA TOYS" })] }] });
    L.execute({ type: "undoBatch", batchId: b.batchId });
  };
  const split = (id: string, date: string) => L.execute({ type: "unmatch", recordId: L.transactionDetail(id)!.records.find((r) => r.date === date)!.id });

  it("adds each counted copy back once, through a chain of merges and later recomputes", () => {
    L.importBatch({
      source: "file:ofx:a",
      accounts: [{ accountId: card, transactions: [["a1", "2026-03-01", "PINE MARKET"], ["a2", "2026-03-28", "MARKET PINE"], ["a3", "2026-04-20", "PINE GROVE"]].map(([externalId, date, description]) => tx({ externalId, date, amount: -1500, description })) }],
    });
    firstSync([tx({ externalId: "s1", date: "2026-12-01", amount: -4200, description: "GROCER" })]);
    const [a, b, c] = ["2026-03-01", "2026-03-28", "2026-04-20"].map((d) => rest().find((t) => t.date === d)!.id);
    merge(c, b);
    expect(posted()).toBe(BANK);
    merge(b, a);
    expect(posted()).toBe(BANK);
    recompute();
    recompute();
    expect(posted()).toBe(BANK);
  });

  it("doesn't add back a copy merged before it was created", () => {
    L.importBatch({
      source: "file:ofx:a",
      accounts: [{ accountId: card, transactions: [tx({ externalId: "a1", date: "2026-03-01", amount: -1500, description: "PINE MARKET" }), tx({ externalId: "a2", date: "2026-03-28", amount: -1500, description: "MARKET PINE" })] }],
    });
    const [first, copy] = ["2026-03-01", "2026-03-28"].map((d) => rest().find((t) => t.date === d)!.id);
    merge(copy, first);
    firstSync([tx({ externalId: "s1", date: "2026-12-01", amount: -4200, description: "GROCER" })]);
    recompute();
    expect(posted()).toBe(BANK);
  });

  it("doesn't add back a pending row replaced in the sync that created it", () => {
    L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: [tx({ externalId: "p", date: "2026-12-01", amount: -1500, description: "PINE MARKET", pending: true })], window: { start: "2026-11-27", end: "2026-12-15" } }] });
    firstSync([tx({ externalId: "q", date: "2026-12-09", amount: -1700, description: "PINE MARKET 0042" })]);
    expect(L.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'transaction.merged'").get()).toMatchObject({ n: 1 });
    recompute();
    expect(posted()).toBe(BANK);
  });

  it.each(["2026-03-01", "2026-03-28"])("stays right when two counted rows are merged, split again (the %s record) and merged again", (date) => {
    const [first, copy] = twiceThenSync();
    merge(copy, first);
    split(first, date);
    expect(rest()).toHaveLength(3);
    expect(posted()).toBe(BANK);
    merge(rest().find((t) => t.id !== first && t.amount === -1500)!.id, first);
    expect(rest()).toHaveLength(2);
    expect(posted()).toBe(BANK);
  });

  /** The same charge from two files with different names, asked about as a duplicate, then the first bank balance. */
  const askedThenSync = () => {
    L.importBatch({ source: "file:ofx:a", accounts: [{ accountId: card, transactions: [tx({ externalId: "a", date: "2026-03-01", amount: -1500, description: "PINE MARKET" })] }] });
    const second = L.importBatch({ source: "file:csv:a", accounts: [{ accountId: card, transactions: [tx({ externalId: null, date: "2026-03-02", amount: -1500, description: "OTTER BOOKS" })] }] });
    firstSync([tx({ externalId: "s1", date: "2026-12-01", amount: -4200, description: "GROCER" })]);
    return second.batchId;
  };
  const recordOf = (batchId: string) => (L.db.prepare("SELECT id FROM imported_records WHERE batch_id = ?").get(batchId) as any).id as string;
  const accept = () => {
    const open = L.db.prepare("SELECT id FROM match_suggestions WHERE status = 'open' AND kind = 'duplicate'").all() as any[];
    expect(open).toHaveLength(1);
    L.execute({ type: "acceptSuggestion", suggestionId: open[0].id });
    expect(posted()).toBe(BANK);
  };

  it("stays right when a merged copy is split off and its import is then undone", () => {
    const second = askedThenSync();
    const record = recordOf(second);
    accept();
    L.execute({ type: "unmatch", recordId: record });
    expect(posted()).toBe(BANK);
    L.execute({ type: "undoBatch", batchId: second });
    // The third row had no import behind it once the batch was gone, and importing again would have doubled it.
    expect(rest()).toHaveLength(2);
    expect(posted()).toBe(BANK);
  });

  it("stays right when the record split off arrived after it was created", () => {
    askedThenSync();
    const third = L.importBatch({ source: "file:qfx:c", accounts: [{ accountId: card, transactions: [tx({ externalId: "q", date: "2026-03-02", amount: -1500, description: "OTTER BOOKS" })] }] });
    expect(third.autoMatched).toBe(1);
    accept();
    L.execute({ type: "unmatch", recordId: recordOf(third.batchId) });
    expect(rest()).toHaveLength(3);
    expect(posted()).toBe(BANK);
  });

  describe("undoing a file import the bank's starting balance came after", () => {
    const file = () =>
      L.importBatch({
        source: "file:ofx:a",
        accounts: [{ accountId: card, transactions: [tx({ externalId: "f1", date: "2026-03-01", amount: -1000, description: "STREAMCO" }), tx({ externalId: "f2", date: "2026-12-01", amount: -4200, description: "GROCER" })] }],
      });
    const sync = () => firstSync([tx({ externalId: "s1", date: "2026-12-01", amount: -4200, description: "GROCER" }), tx({ externalId: "s2", date: "2026-12-05", amount: -700, description: "CAFE" })]);
    const undo = (batchId: string) => L.execute({ type: "undoBatch", batchId }).result as { kept: number };

    it("keeps the bank's total, and the rows the bank also reported", () => {
      const f = file();
      sync();
      expect(posted()).toBe(BANK);
      expect(undo(f.batchId).kept).toBe(0); // counts only rows the user edited
      expect(rest().map((t) => t.amount).sort()).toEqual([-4200, -700].sort());
      expect(posted()).toBe(BANK);
      sync();
      expect(rest()).toHaveLength(2);
      expect(posted()).toBe(BANK);
    });

    it("stays right when the file is imported again, undone again and imported again", () => {
      const f = file();
      sync();
      undo(f.batchId);
      for (let i = 0; i < 2; i++) {
        const again = file();
        expect(rest()).toHaveLength(3);
        expect(posted()).toBe(BANK);
        undo(again.batchId);
        expect(rest()).toHaveLength(2);
        expect(posted()).toBe(BANK);
      }
    });

    it("works when the opening balance came from a later file", () => {
      const f = file();
      L.importBatch({ source: "file:ofx:b", accounts: [{ accountId: card, transactions: [tx({ externalId: "b1", date: "2026-12-05", amount: -700, description: "CAFE" })], balance: BANK, balanceDate: "2026-12-15" }] });
      undo(f.batchId);
      expect(rest()).toHaveLength(1);
      expect(posted()).toBe(BANK);
    });

    it("adds nothing back for a row that wasn't posted when the balance was worked out", () => {
      const row = tx({ externalId: "p1", date: "2026-12-10", amount: -300, description: "BAKERY", pending: true });
      const early = L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: [row] }] });
      sync();
      L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: [{ ...row, pending: false }] }] });
      expect(posted()).toBe(BANK - 300);
      undo(early.batchId);
      expect(posted()).toBe(BANK);
    });
  });

  describe("what the bank's balance already counts", () => {
    const OPEN = -10000;
    const row = (externalId: string, date: string, amount: number) => tx({ externalId, date, amount, description: `SHOP ${externalId}` });
    const sync = (rows: ImportTx[], balance: number, balanceDate = "2026-12-15") =>
      L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: rows, window: { start: "2026-11-27", end: balanceDate }, balance, balanceDate }] });
    const load = (rows: ImportTx[]) => L.importBatch({ source: "file:ofx:a", accounts: [{ accountId: card, transactions: rows }] });
    /** The account's balance at the end of a day, to set beside what the bank held then. */
    const on = (date: string) => L.listTransactions({ accountId: card }).filter((t) => t.date <= date).reduce((s, t) => s + t.amount, 0);

    it("leaves out rows a file had from after the date the first balance is for", () => {
      load([row("f1", "2026-12-02", -4200), row("f2", "2026-12-10", -1000)]);
      sync([row("s1", "2026-12-02", -4200)], OPEN - 4200, "2026-12-05");
      expect(on("2026-12-05")).toBe(OPEN - 4200);
      sync([row("s1", "2026-12-02", -4200), row("s2", "2026-12-10", -1000)], OPEN - 5200, "2026-12-10");
      expect(posted()).toBe(OPEN - 5200);
    });

    it("adds nothing back when the file with a row from after that date is undone", () => {
      const f = load([row("f2", "2026-12-10", -1000)]);
      sync([row("s1", "2026-12-02", -4200)], OPEN - 4200, "2026-12-05");
      L.execute({ type: "undoBatch", batchId: f.batchId });
      expect(posted()).toBe(OPEN - 4200);
    });

    it("counts a later file's rows from between an older file and the first sync once", () => {
      load([row("f1", "2026-10-01", -1500), row("f2", "2026-10-05", -900)]);
      const bank = OPEN - 1500 - 900 - 2000 - 4200;
      sync([row("s1", "2026-12-01", -4200)], bank);
      load([row("f3", "2026-11-10", -2000)]);
      expect(posted()).toBe(bank);
    });

    it("follows the bank when the first sync still has a file's row pending", () => {
      load([row("f1", "2026-12-07", -4520)]);
      const held = row("s1", "2026-12-07", -4520);
      sync([{ ...held, description: "SHOP f1", pending: true }], 100000, "2026-12-08");
      expect(posted()).toBe(100000);
      sync([{ ...held, description: "SHOP f1" }], 95480, "2026-12-10");
      expect(posted()).toBe(95480);
      expect(rest()).toHaveLength(1);
    });

    it("counts a file's row the first sync joins to a day before the balance's date", () => {
      const file = tx({ externalId: "f1", date: "2026-12-10", amount: -4520, description: "PINE MARKET", raw: { user: "20261205" } });
      load([file]);
      sync([tx({ externalId: "s1", date: "2026-12-05", amount: -4520, description: "PINE MARKET" })], 100000, "2026-12-08");
      expect(rest().map((t) => t.date)).toEqual(["2026-12-10"]);
      expect(posted()).toBe(100000);
    });

    it("takes a row in when the bank moves its date to before the coverage", () => {
      const first = row("s1", "2026-12-01", -4200);
      sync([first], OPEN);
      // Reported late: the bank's balance held it all along.
      sync([first, row("s2", "2026-11-28", -700)], OPEN);
      sync([first, row("s2", "2026-11-25", -700)], OPEN);
      expect(posted()).toBe(OPEN);
    });

    it("isn't moved by a file that dates a later bank row before the coverage", () => {
      const first = row("s1", "2026-12-01", -4200);
      sync([first], OPEN);
      sync([first, row("s2", "2026-11-28", -700)], OPEN - 700);
      load([row("s2", "2026-11-26", -700)]);
      expect(rest().map((t) => t.date)).toContain("2026-11-26");
      const other = load([row("z", "2026-11-01", -333)]);
      L.execute({ type: "undoBatch", batchId: other.batchId });
      expect(posted()).toBe(OPEN - 700);
    });
  });

  describe("a purchase a statement's balance didn't hold yet", () => {
    const OPEN = -10000;
    const cafe = tx({ externalId: "a", date: "2026-12-05", amount: -1000, description: "GROVE MARKET" });
    const dinner = { amount: -4200, description: "TAVERN 9" };
    // Dated when the purchase was made.
    const csv = () => L.importBatch({ source: "file:csv:a", accounts: [{ accountId: card, transactions: [tx({ ...cafe, externalId: null }), tx({ externalId: null, date: "2026-12-10", ...dinner })] }] });
    const statement = (rows: ImportTx[], balance: number) => L.importBatch({ source: "file:ofx:a", accounts: [{ accountId: card, transactions: rows, balance, balanceDate: "2026-12-11" }] });
    const feed = () =>
      L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: [cafe, tx({ externalId: "b", date: "2026-12-12", ...dinner })], window: { start: "2026-11-27", end: "2026-12-13" }, balance: OPEN - 5200, balanceDate: "2026-12-13" }] });

    it("goes back into the starting balance when the bank says it posted later", () => {
      csv();
      const ofx = statement([cafe], OPEN - 1000);
      const before = sb().amount;
      const synced = feed();
      expect(rest()).toHaveLength(2);
      expect(sb().amount).toBe(OPEN);
      expect(posted()).toBe(OPEN - 5200);

      L.execute({ type: "undoBatch", batchId: synced.batchId });
      expect(sb().amount).toBe(before);
      expect(posted()).toBe(OPEN - 1000);

      feed();
      // The statement made the starting balance, so it goes with it, and the next sync makes one from the bank's alone.
      L.execute({ type: "undoBatch", batchId: ofx.batchId });
      expect(sb()).toBeUndefined();
      feed();
      expect(sb().amount).toBe(OPEN);
      expect(posted()).toBe(OPEN - 5200);
    });

    it("stays counted when the statement listed it, whatever date the bank gives it", () => {
      csv();
      statement([cafe, tx({ externalId: "o", date: "2026-12-10", ...dinner })], OPEN - 5200);
      const before = sb().amount;
      feed();
      expect(rest()).toHaveLength(2);
      expect(sb().amount).toBe(before);
      expect(posted()).toBe(OPEN - 5200);
    });
  });

  it("is left alone when the amount it was created with wasn't recorded", () => {
    const [first, copy] = twiceThenSync();
    const before = sb();
    L.db.prepare("UPDATE events SET data = json_remove(data, '$.amount') WHERE type = 'transaction.starting_balance'").run();
    merge(copy, first);
    expect(sb()).toMatchObject({ amount: before.amount, date: before.date, version: before.version });
  });

  it("does nothing for an account without a starting balance", () => {
    L.importBatch({ source: "file:ofx:a", accounts: [{ accountId: card, transactions: [tx({ externalId: "o1", date: "2026-01-23", amount: -1500, description: "STREAMCO" })] }] });
    expect(sb()).toBeUndefined();
  });
});
