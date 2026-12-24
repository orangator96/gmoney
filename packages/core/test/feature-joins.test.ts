import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type Command, type HistoryRow, type ImportTx } from "../src/index.ts";

// Where two features meet: imports, history, transfers, duplicate questions, reconciling and undo.
let L: Ledger;
let chk: string;
let sav: string;

const SHOP = "CORNER CAFE 0042";
const run = (cmd: Command) => L.execute(cmd);
const undo = (actionId: string) => run({ type: "undoAction", actionId });
const account = (name: string, accountType: string) => (run({ type: "createAccount", name, accountType } as Command).result as { id: string }).id;
const tx = (externalId: string | null, date: string, amount: number, description = SHOP, extra: Partial<ImportTx> = {}): ImportTx => ({ externalId, date, amount, description, pending: false, ...extra });
const WINDOW = { start: "2026-02-01", end: "2026-03-31" };
const sync = (accountId: string, rows: ImportTx[], extra: { balance?: number } = {}) =>
  L.importBatch({ source: "test:bank", accounts: [{ accountId, transactions: rows, window: WINDOW, ...(extra.balance != null ? { balance: extra.balance, balanceDate: "2026-03-31" } : {}) }] });
const load = (accountId: string, rows: ImportTx[]) => L.importBatch({ source: `file:csv:${accountId}`, accounts: [{ accountId, transactions: rows }] });
const undoImport = (batchId: string) => run({ type: "undoBatch", batchId });
const history = (accountId: string, date: string, amount: number, payee = "Corner Cafe") => {
  const row: HistoryRow = { date, amount, payee, memo: null, cleared: "cleared", raw: { account: "x", lines: [] } };
  return L.importHistory({ origin: "ynab", leftovers: "leave", accounts: [{ accountId, rows: [row], startingBalance: { date: "2026-02-01", amount: 1000_00 } }] });
};
const rows = (accountId = chk) => L.listTransactions({ accountId }).filter((t) => !t.is_starting_balance);
const raw = (id: string) => q.get(L.db, "SELECT * FROM transactions WHERE id = ?", id)!;
const open = (kind = "duplicate") => q.all(L.db, "SELECT * FROM match_suggestions WHERE status = 'open' AND kind = ?", kind);
const total = (accountId = chk) => q.get(L.db, "SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE account_id = ? AND deleted = 0", accountId)!.s as number;
const splitRows = (id: string) => q.all(L.db, "SELECT * FROM splits WHERE transaction_id = ?", id);
const cat = () => L.listCategories().find((c) => c.name === "Groceries")!.id;
const accept = (suggestionId: unknown) => run({ type: "acceptSuggestion", suggestionId: suggestionId as string });
const manual = (accountId: string, date: string, amount: number) =>
  (run({ type: "addTransaction", accountId, date, amount, payee: "Cash" } as Command).result as { id: string }).id;
const versioned = (id: string) => ({ id, version: raw(id).version as number });

/** A transfer pair from two syncs, linked by the person. */
function linkedPair() {
  sync(chk, [tx("a", "2026-03-02", -50_00, "ONLINE TRANSFER TO SAVINGS")]);
  sync(sav, [tx("b", "2026-03-02", 50_00, "ONLINE TRANSFER FROM CHECKING")]);
  const [a, b] = [rows(chk)[0].id, rows(sav)[0].id];
  accept(open("transfer")[0].id);
  return { a, b };
}

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  chk = account("Checking", "checking");
  sav = account("Savings", "savings");
});

describe("undoing a bank import of rows an imported history added", () => {
  it("takes the row away when the history is undone too", () => {
    const h = history(chk, "2026-03-02", -12_34);
    const b = load(chk, [tx(null, "2026-03-03", -12_34)]);
    undoImport(b.batchId);
    undoImport(h.batchId);
    expect(rows()).toHaveLength(0);
  });

  for (const source of ["sync", "file"]) {
    it(`leaves the history's row and balance as they were (${source})`, () => {
      history(chk, "2026-03-02", -12_34);
      const [before, sum] = [rows(), total()];
      const b = source === "sync" ? sync(chk, [tx("s1", "2026-03-03", -12_34)], { balance: 900_00 }) : load(chk, [tx(null, "2026-03-03", -12_34)]);
      expect(rows()).toHaveLength(1);
      undoImport(b.batchId);
      expect(rows().map((t) => [t.id, t.date, t.amount])).toEqual(before.map((t) => [t.id, t.date, t.amount]));
      expect(q.all(L.db, "SELECT 1 FROM imported_records WHERE transaction_id = ? AND source LIKE 'history:%' AND gone = 0", before[0].id)).toHaveLength(1);
      expect(total()).toBe(sum);
      // The row is the history's alone now, so a change to it can still be undone.
      undo(run({ type: "categorize", ...versioned(before[0].id), categoryId: null }).actionId);
    });
  }
});

describe("duplicate questions", () => {
  it("is asked again when a row whose question closed comes back", () => {
    sync(chk, [tx("s1", "2026-03-02", -12_34)]);
    const f = load(chk, [tx(null, "2026-03-06", -12_34)]);
    expect(open()).toHaveLength(1);
    undoImport(f.batchId);
    expect(open()).toHaveLength(0);
    load(chk, [tx(null, "2026-03-06", -12_34)]);
    expect(open()).toHaveLength(1);
  });

  it("stays answered when the person said they differ", () => {
    sync(chk, [tx("s1", "2026-03-02", -12_34)]);
    const f = load(chk, [tx(null, "2026-03-06", -12_34)]);
    run({ type: "rejectSuggestion", suggestionId: open()[0].id as string });
    undoImport(f.batchId);
    load(chk, [tx(null, "2026-03-06", -12_34)]);
    expect(open()).toHaveLength(0);
  });

  it("asks about the row a stale pending row was folded into", () => {
    load(chk, [tx(null, "2026-03-12", -60_00)]);
    sync(chk, [tx("p", "2026-03-02", -100_00, SHOP, { pending: true })]);
    sync(chk, [tx("s", "2026-03-08", -60_00)]);
    expect(rows()).toHaveLength(2);
    expect(open()).toHaveLength(1);
  });

  it("looks again at the other row of a question a dropped pending row closed", () => {
    load(chk, [tx(null, "2026-03-09", -100_00)]);
    sync(chk, [tx("p", "2026-03-02", -100_00, SHOP, { pending: true })]);
    L.importBatch({ source: `file:ofx:${chk}`, accounts: [{ accountId: chk, transactions: [tx("o", "2026-03-05", -100_00, "CORNER BAKERY")] }] });
    const pairs = () => open().map((x) => [raw(x.transaction_id as string).date, raw(x.other_transaction_id as string).date].sort());
    expect(pairs()).toEqual([["2026-03-02", "2026-03-05"]]);
    sync(chk, []);
    expect(pairs()).toEqual([["2026-03-05", "2026-03-09"]]);
  });

  it("asks about a row that posts beside a copy only an imported history knows", () => {
    history(chk, "2026-03-04", -12_34);
    sync(chk, [tx("p", "2026-03-02", -100_00, SHOP, { pending: true })]);
    sync(chk, [tx("p", "2026-03-02", -12_34)]);
    expect(rows()).toHaveLength(2);
    expect(open()).toHaveLength(1);
    const bank = rows().find((t) => t.bank_description === SHOP)!;
    accept(open()[0].id);
    expect(rows().map((t) => [t.date, t.bank_description])).toEqual([["2026-03-02", SHOP]]);
    expect(raw(bank.id).bank_description).toBe(SHOP);
  });
});

describe("splits and transfers", () => {
  const split = (id: string) => run({ type: "split", ...versioned(id), splits: [{ categoryId: cat(), amount: -40_00 }, { categoryId: cat(), amount: -10_00 }] });

  it("refuses to split a linked row", () => {
    const { a } = linkedPair();
    expect(() => split(a)).toThrow("Transfers between your accounts don't take a category. Unlink it first.");
    expect(splitRows(a)).toHaveLength(0);
  });

  it("takes a split off when a transfer question is accepted", () => {
    sync(chk, [tx("a", "2026-03-02", -50_00, "ONLINE TRANSFER TO SAVINGS")]);
    sync(sav, [tx("b", "2026-03-02", 50_00, "ONLINE TRANSFER FROM CHECKING")]);
    const a = rows(chk)[0].id;
    split(a);
    accept(open("transfer")[0].id);
    expect(raw(a).transfer_state).toBe("linked");
    expect(splitRows(a)).toHaveLength(0);
  });

  it("refuses a transfer question whose amounts aren't opposite", () => {
    sync(chk, [tx("a", "2026-03-02", -50_00, "ONLINE TRANSFER TO SAVINGS")]);
    sync(sav, [tx("b", "2026-03-02", 50_00, "ONLINE TRANSFER FROM CHECKING")]);
    q.run(L.db, "UPDATE transactions SET amount = -49_00 WHERE id = ?", rows(chk)[0].id);
    expect(() => accept(open("transfer")[0].id)).toThrow("equal and opposite");
  });
});

describe("redo", () => {
  const redoes = (cmd: Command) => {
    const state = () => [q.all(L.db, "SELECT id, deleted, transfer_peer_id, transfer_state FROM transactions ORDER BY id"), q.all(L.db, "SELECT id, status FROM match_suggestions ORDER BY id")];
    const before = state();
    const r = run(cmd);
    const after = state();
    const u = undo(r.actionId);
    expect(state()).toEqual(before);
    undo(u.actionId);
    expect(state()).toEqual(after);
  };

  it("deletes a typed row that was one side of a transfer again", () => {
    const [a, b] = [manual(chk, "2026-03-02", -500), manual(sav, "2026-03-02", 500)];
    run({ type: "linkTransfer", id: a, otherId: b });
    redoes({ type: "deleteManualTransaction", ...versioned(a) });
  });

  it("merges a duplicate that had a transfer question again", () => {
    sync(sav, [tx("b", "2026-03-06", 50_00, "ONLINE TRANSFER FROM CHECKING")]);
    sync(chk, [tx("s1", "2026-03-02", -50_00, "ONLINE TRANSFER TO SAVINGS")]);
    load(chk, [tx(null, "2026-03-06", -50_00, "ONLINE TRANSFER TO SAVINGS")]);
    expect(open("transfer")).toHaveLength(1);
    redoes({ type: "acceptSuggestion", suggestionId: open()[0].id as string });
  });
});

describe("merging into a reconciled row", () => {
  const reconciled = (amount: number) => {
    sync(chk, [tx("s1", "2026-03-02", -12_34)]);
    const id = rows()[0].id;
    q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", id);
    load(chk, [tx(null, "2026-03-20", amount)]);
    const other = rows().find((t) => t.id !== id)!.id;
    q.run(
      L.db,
      "INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, reasons, status, created_at) VALUES ('d', 'duplicate', ?, ?, 1, '[]', 'open', '2026-03-20')",
      other,
      id,
    );
    accept("d");
    return id;
  };

  it("keeps its facts when only the date differs", () => {
    const id = reconciled(-12_34);
    expect(raw(id)).toMatchObject({ date: "2026-03-02", amount: -12_34, needs_review: null, bank_conflict: null });
  });

  it("asks, as a bank's change would, when the amount differs", () => {
    const id = reconciled(-15_00);
    expect(raw(id)).toMatchObject({ date: "2026-03-02", amount: -12_34, needs_review: "reconciled_changed" });
    expect(JSON.parse(raw(id).bank_conflict as string)).toMatchObject({ date: "2026-03-20", amount: -15_00 });
  });

  it("stays reconciled when the reconciled copy is the one that goes away", () => {
    sync(chk, [tx("s1", "2026-03-02", -12_34)]);
    const id = rows()[0].id;
    load(chk, [tx(null, "2026-03-20", -12_34)]);
    const other = rows().find((t) => t.id !== id)!.id;
    q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", other);
    q.run(
      L.db,
      "INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, reasons, status, created_at) VALUES ('d', 'duplicate', ?, ?, 1, '[]', 'open', '2026-03-20')",
      other,
      id,
    );
    const done = accept("d");
    expect(raw(id)).toMatchObject({ date: "2026-03-20", amount: -12_34, cleared: "reconciled", deleted: 0 });
    undo(done.actionId!);
    expect([raw(id).cleared, raw(other).cleared]).toEqual(["cleared", "reconciled"]);
  });

  it("flags a split that no longer adds up, whoever the copies came from", () => {
    sync(chk, [tx("s1", "2026-03-02", -50_00)]);
    const id = rows()[0].id;
    run({ type: "split", ...versioned(id), splits: [{ categoryId: cat(), amount: -40_00 }, { categoryId: cat(), amount: -10_00 }] });
    load(chk, [tx(null, "2026-03-20", -55_00)]);
    const other = rows().find((t) => t.id !== id)!.id;
    q.run(
      L.db,
      "INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, reasons, status, created_at) VALUES ('d', 'duplicate', ?, ?, 1, '[]', 'open', '2026-03-20')",
      other,
      id,
    );
    accept("d");
    expect(raw(id)).toMatchObject({ amount: -55_00, needs_review: "split_mismatch" });
  });
});

describe("a bank changes the amount of one side of a transfer", () => {
  const change = () => sync(chk, [tx("a", "2026-03-02", -60_00, "ONLINE TRANSFER TO SAVINGS")]);
  const peers = (a: string, b: string) => [raw(a).transfer_peer_id, raw(b).transfer_peer_id];

  it("takes the link apart on both sides", () => {
    const { a, b } = linkedPair();
    change();
    expect(peers(a, b)).toEqual([null, null]);
    expect(raw(a).transfer_state).not.toBe("linked");
    expect(raw(b).transfer_state).not.toBe("linked");
    expect(L.transactionDetail(a)!.history.map((e) => e.kind)).toContain("transfer_unlinked");
  });

  it("closes an open question", () => {
    sync(chk, [tx("a", "2026-03-02", -50_00, "ONLINE TRANSFER TO SAVINGS")]);
    sync(sav, [tx("b", "2026-03-02", 50_00, "ONLINE TRANSFER FROM CHECKING")]);
    change();
    expect(open("transfer")).toHaveLength(0);
    expect(rows(sav)[0].transfer_state).not.toBe("suggested");
  });

  it("links them again when that import is undone", () => {
    const { a, b } = linkedPair();
    const s = change();
    undoImport(s.batchId);
    expect(raw(a).amount).toBe(-50_00);
    expect(peers(a, b)).toEqual([b, a]);
  });

  it("asks again when the import that closed the question is undone", () => {
    sync(chk, [tx("a", "2026-03-02", -50_00, "ONLINE TRANSFER TO SAVINGS")]);
    sync(sav, [tx("b", "2026-03-02", 50_00, "ONLINE TRANSFER FROM CHECKING")]);
    const s = change();
    undoImport(s.batchId);
    expect(open("transfer")).toHaveLength(1);
    expect([rows(chk)[0].transfer_state, rows(sav)[0].transfer_state]).toEqual(["suggested", "suggested"]);
  });

  it("leaves them apart when the person kept one side", () => {
    const { a, b } = linkedPair();
    const s = change();
    run({ type: "setMemo", ...versioned(a), memo: "kept" });
    undoImport(s.batchId);
    expect(raw(a).amount).toBe(-60_00);
    expect(peers(a, b)).toEqual([null, null]);
  });

  it("is put back by undoing the person's resolve of a reconciled row", () => {
    const { a, b } = linkedPair();
    q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", a);
    change();
    const r = run({ type: "resolveConflict", ...versioned(a), acceptBank: true });
    expect(peers(a, b)).toEqual([null, null]);
    undo(r.actionId);
    expect(peers(a, b)).toEqual([b, a]);
  });
});
