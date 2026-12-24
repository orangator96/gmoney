import { beforeEach, describe, expect, it } from "vitest";
import { importRetailOrders, Ledger, openDb, q, type Command, type HistoryRow, type ImportTx } from "../src/index.ts";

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

describe("undoing the sync that dropped one side of a transfer, when the person had edited the other", () => {
  /** A pending row in checking that reads as one transfer with a row in savings, which has a memo. */
  function pendingPair() {
    sync(chk, [tx("a", "2026-03-02", -50_00, "ONLINE TRANSFER TO SAVINGS", { pending: true })]);
    sync(sav, [tx("b", "2026-03-02", 50_00, "ONLINE TRANSFER FROM CHECKING")]);
    const [a, b] = [rows(chk)[0].id, rows(sav)[0].id];
    return { a, b, memo: () => run({ type: "setMemo", ...versioned(b), memo: "rent" }) };
  }

  it("links both sides again", () => {
    const { a, b, memo } = pendingPair();
    accept(open("transfer")[0].id);
    memo();
    const drop = sync(chk, []);
    expect(rows(chk)).toHaveLength(0);
    undoImport(drop.batchId);
    expect([raw(a).transfer_peer_id, raw(b).transfer_peer_id]).toEqual([b, a]);
  });

  it("asks about both sides again", () => {
    const { a, b, memo } = pendingPair();
    memo();
    const drop = sync(chk, []);
    expect(open("transfer")).toHaveLength(0);
    undoImport(drop.batchId);
    expect(open("transfer")).toHaveLength(1);
    expect([raw(a).transfer_state, raw(b).transfer_state]).toEqual(["suggested", "suggested"]);
  });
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
  it("isn't reopened by undoing \"not the same\" once the other row is gone", () => {
    const first = sync(chk, [tx("s1", "2026-03-02", -12_34)]);
    load(chk, [tx(null, "2026-03-06", -12_34)]);
    const { actionId } = run({ type: "rejectSuggestion", suggestionId: open()[0].id as string });
    undoImport(first.batchId);
    undo(actionId);
    expect(open()).toHaveLength(0);
  });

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

const OUT = "ONLINE TRANSFER TO SAVINGS";
const IN = "ONLINE TRANSFER FROM CHECKING";
const patternCounts = () => q.all(L.db, "SELECT count FROM transfer_patterns ORDER BY account_id, payee_key").map((r) => r.count as number);

describe("undoing a sync that took a linked pair apart", () => {
  /** An imported history links a pair, syncs match both rows, and a later sync may change one amount. */
  function historyPair(changed: boolean) {
    const row = (amount: number, transferTo: number): HistoryRow => ({ date: "2026-03-02", amount, payee: "Transfer", memo: null, cleared: "cleared", transferTo, raw: { account: "x", lines: [] } });
    const h = L.importHistory({ origin: "ynab", leftovers: "leave", accounts: [[chk, -50_00, 1] as const, [sav, 50_00, 0] as const].map(([accountId, amount, to]) => ({ accountId, rows: [row(amount, to)], startingBalance: { date: "2026-02-01", amount: 1000_00 } })) });
    const syncs = [sync(chk, [tx("a", "2026-03-02", -50_00, OUT)]), sync(sav, [tx("b", "2026-03-02", 50_00, IN)])];
    const [a, b] = [rows(chk)[0].id, rows(sav)[0].id];
    expect(raw(a).transfer_peer_id).toBe(b);
    if (changed) undoImport(sync(chk, [tx("a", "2026-03-02", -60_00, OUT)]).batchId);
    expect(raw(a).transfer_peer_id).toBe(b);
    return { h, syncs };
  }
  function nextPairIsAsked() {
    sync(chk, [tx("c", "2026-03-20", -70_00, OUT)]);
    sync(sav, [tx("d", "2026-03-20", 70_00, IN)]);
    expect(open("transfer")).toHaveLength(1);
  }

  it("teaches nothing when it links them again", () => {
    historyPair(true);
    expect(patternCounts()).toEqual([]);
    nextPairIsAsked();
  });

  it("doesn't count a confirmed pair twice", () => {
    const { a, b } = linkedPair();
    expect(patternCounts()).toEqual([1, 1]);
    // The answer marked both rows as the person's, which would keep the change.
    q.run(L.db, "UPDATE transactions SET user_touched = 0 WHERE id IN (?, ?)", a, b);
    undoImport(sync(chk, [tx("a", "2026-03-02", -60_00, OUT)]).batchId);
    expect(raw(a).transfer_peer_id).toBe(b);
    expect(patternCounts()).toEqual([1, 1]);
  });

  it("lets the history be undone in full afterwards", () => {
    const undoAll = (changed: boolean) => {
      L = new Ledger(openDb(":memory:"));
      chk = account("Checking", "checking");
      sav = account("Savings", "savings");
      const { h, syncs } = historyPair(changed);
      const kept = [...syncs, h].map((batch) => (undoImport(batch.batchId).result as { kept: number }).kept);
      return { kept, totals: [total(chk), total(sav)] };
    };
    const never = undoAll(false);
    expect(never.kept).toEqual([0, 0, 0]);
    expect(undoAll(true)).toEqual(never);
  });

  describe("a row waiting for another account", () => {
    function accepted() {
      sync(chk, [tx("a", "2026-03-02", -50_00, OUT)]);
      const a = rows(chk)[0].id;
      run({ type: "setTransferWait", ...versioned(a), until: "account" });
      sync(sav, [tx("b", "2026-03-02", 50_00, IN)]);
      accept(open("transfer")[0].id);
      const b = rows(sav)[0].id;
      q.run(L.db, "UPDATE transactions SET user_touched = 0 WHERE id = ?", b);
      return { a, b, change: sync(sav, [tx("b", "2026-03-02", 60_00, IN)]) };
    }

    it("is linked again", () => {
      const { a, b, change } = accepted();
      expect(raw(a).transfer_state).toBe("expected");
      undoImport(change.batchId);
      expect([raw(a).transfer_peer_id, raw(b).transfer_peer_id]).toEqual([b, a]);
    });

    it("stays apart when the person said since that it waits", () => {
      const { a, change } = accepted();
      run({ type: "setTransferWait", ...versioned(a), until: "account" });
      undoImport(change.batchId);
      expect(raw(a).transfer_peer_id).toBeNull();
      expect(raw(a).transfer_state).toBe("expected");
    });
  });
});

describe("transfer sides that stopped being equal and opposite", () => {
  const states = () => [rows(chk)[0].transfer_state, rows(sav)[0].transfer_state];
  const edit = (id: string, amount: number) => run({ type: "editManualTransaction", ...versioned(id), amount } as Command);
  const link = (a: string, b: string) => run({ type: "linkTransfer", id: a, otherId: b });

  /** A typed row and a bank row, with the question about them open. */
  function typedQuestion() {
    const a = manual(chk, "2026-03-02", -50_00);
    sync(sav, [tx("b", "2026-03-02", 50_00, IN)]);
    expect(open("transfer")).toHaveLength(1);
    return a;
  }

  it("closes the question when a typed row's amount changes, until that is undone", () => {
    const a = typedQuestion();
    const e = edit(a, -60_00);
    expect(open("transfer")).toHaveLength(0);
    expect(rows(sav)[0].transfer_state).not.toBe("suggested");
    undo(e.actionId);
    expect(open("transfer")).toHaveLength(1);
    expect(states()).toEqual(["suggested", "suggested"]);
  });

  it("doesn't link the edited row when a similar transfer is accepted", () => {
    const a = typedQuestion();
    edit(a, -60_00);
    sync(chk, [tx("c", "2026-03-20", -70_00, OUT)]);
    sync(sav, [tx("d", "2026-03-20", 70_00, IN)]);
    accept(open("transfer").find((s) => s.transaction_id !== a && s.other_transaction_id !== a)!.id);
    expect(raw(a).transfer_peer_id).toBeNull();
  });

  it("never accepts an unequal question by a learned pattern", () => {
    const a = typedQuestion();
    q.run(L.db, "UPDATE transactions SET amount = -60_00 WHERE id = ?", a);
    sync(chk, [tx("c", "2026-03-20", -70_00, OUT)]);
    sync(sav, [tx("d", "2026-03-20", 70_00, IN)]);
    accept(open("transfer").find((s) => s.transaction_id !== a && s.other_transaction_id !== a)!.id);
    expect(raw(a).transfer_peer_id).toBeNull();
  });

  it("refuses to undo an unlink after the bank changed an amount", () => {
    sync(chk, [tx("a", "2026-03-02", -50_00)]);
    sync(sav, [tx("b", "2026-03-02", 50_00, "GROVE MARKET")]);
    const [a, b] = [rows(chk)[0].id, rows(sav)[0].id];
    link(a, b);
    const u = run({ type: "unlinkTransfer", id: a });
    sync(chk, [tx("a", "2026-03-02", -60_00)]);
    expect(() => undo(u.actionId)).toThrow("This would link two amounts that aren't equal and opposite as a transfer.");
    expect([raw(a).transfer_peer_id, raw(b).transfer_peer_id]).toEqual([null, null]);
  });

  it("refuses to redo a link after the bank changed an amount", () => {
    sync(chk, [tx("a", "2026-03-02", -50_00)]);
    sync(sav, [tx("b", "2026-03-02", 50_00, "GROVE MARKET")]);
    const [a, b] = [rows(chk)[0].id, rows(sav)[0].id];
    const undone = undo(link(a, b).actionId);
    sync(chk, [tx("a", "2026-03-02", -60_00)]);
    expect(() => undo(undone.actionId)).toThrow("equal and opposite");
    expect(raw(a).transfer_peer_id).toBeNull();
  });

  it("refuses to undo an unlink after one of two typed rows was edited", () => {
    const [a, b] = [manual(chk, "2026-03-02", -50_00), manual(sav, "2026-03-02", 50_00)];
    link(a, b);
    const u = run({ type: "unlinkTransfer", id: a });
    edit(a, -60_00);
    expect(() => undo(u.actionId)).toThrow("equal and opposite");
    expect(raw(a).transfer_peer_id).toBeNull();
  });

  it("closes the question that undoing 'not the same transfer' would reopen", () => {
    sync(chk, [tx("a", "2026-03-02", -50_00, OUT)]);
    sync(sav, [tx("b", "2026-03-02", 50_00, IN)]);
    const r = run({ type: "rejectSuggestion", suggestionId: open("transfer")[0].id as string });
    sync(chk, [tx("a", "2026-03-02", -60_00, OUT)]);
    const undone = undo(r.actionId);
    expect(open("transfer")).toHaveLength(0);
    expect(states()).not.toContain("suggested");
    undo(undone.actionId);
    expect(q.all(L.db, "SELECT status FROM match_suggestions").map((s) => s.status)).toEqual(["rejected"]);
  });
});

describe("taking the bank's amount on a reconciled, split row", () => {
  function conflicted(change: { date?: string; amount?: number }) {
    sync(chk, [tx("s1", "2026-03-02", -50_00)]);
    const a = rows(chk)[0].id;
    run({ type: "split", ...versioned(a), splits: [{ categoryId: cat(), amount: -40_00 }, { categoryId: cat(), amount: -10_00 }] });
    run({ type: "approve", ...versioned(a) });
    q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", a);
    sync(chk, [tx("s1", change.date ?? "2026-03-02", change.amount ?? -50_00)]);
    return { a, resolved: run({ type: "resolveConflict", ...versioned(a), acceptBank: true }) };
  }

  it("flags a split that no longer adds up, until that is undone", () => {
    const { a, resolved } = conflicted({ amount: -60_00 });
    expect(raw(a)).toMatchObject({ amount: -60_00, needs_review: "split_mismatch", approved: 0 });
    undo(resolved.actionId);
    expect(raw(a)).toMatchObject({ amount: -50_00, needs_review: "reconciled_changed", approved: 1 });
  });

  it("flags nothing when the parts still add up", () => {
    const { a } = conflicted({ date: "2026-03-03" });
    expect(raw(a)).toMatchObject({ date: "2026-03-03", needs_review: null, approved: 1 });
  });
});

describe("undo and redo after the row moved on", () => {
  const split = (id: string) => run({ type: "split", ...versioned(id), splits: [{ categoryId: cat(), amount: -40_00 }, { categoryId: cat(), amount: -10_00 }] });
  function unlinked() {
    const { a } = linkedPair();
    return { a, u: run({ type: "unlinkTransfer", id: a }) };
  }

  it("works the starting balance out again when the other side it added goes", () => {
    sync(chk, [tx("a", "2026-01-10", -50_00)]);
    const marked = run({ type: "markTransfer", ...versioned(rows(chk)[0].id), accountId: sav } as Command);
    history(sav, "2026-03-02", -12_34);
    // The history's opening balance already held that money.
    expect(total(sav)).toBe(1000_00 - 12_34);
    undo(marked.actionId);
    expect(total(sav)).toBe(1000_00 - 12_34);
  });

  it("works it out again when that side's deletion is undone", () => {
    sync(chk, [tx("a", "2026-01-10", -50_00)]);
    run({ type: "markTransfer", ...versioned(rows(chk)[0].id), accountId: sav } as Command);
    const side = rows(sav)[0].id;
    const removed = run({ type: "deleteManualTransaction", ...versioned(side) });
    history(sav, "2026-03-02", -12_34);
    expect(total(sav)).toBe(1000_00 - 12_34);
    undo(removed.actionId);
    expect(raw(side).deleted).toBe(0);
    expect(total(sav)).toBe(1000_00 - 12_34);
  });

  it("refuses to link a row that has a category since", () => {
    const { a, u } = unlinked();
    run({ type: "categorize", ...versioned(a), categoryId: cat() });
    expect(() => undo(u.actionId)).toThrow("This would link a transaction that has a category or a split as a transfer.");
    expect(raw(a).transfer_peer_id).toBeNull();
  });

  it("refuses to link a row that is split since", () => {
    const { a, u } = unlinked();
    split(a);
    expect(() => undo(u.actionId)).toThrow("category or a split");
    expect(raw(a).transfer_peer_id).toBeNull();
  });

  it("refuses to redo a split the bank's new amount doesn't fit", () => {
    sync(chk, [tx("s1", "2026-03-02", -50_00)]);
    const a = rows(chk)[0].id;
    const undone = undo(split(a).actionId);
    sync(chk, [tx("s1", "2026-03-02", -60_00)]);
    expect(() => undo(undone.actionId)).toThrow("This would leave a split that doesn't add up to its transaction.");
    expect(splitRows(a)).toHaveLength(0);
  });

  it("refuses to change a row reconciled since", () => {
    sync(chk, [tx("s1", "2026-03-02", -12_34)]);
    const id = rows()[0].id;
    load(chk, [tx(null, "2026-03-20", -12_34)]);
    const other = rows().find((t) => t.id !== id)!.id;
    q.run(
      L.db,
      "INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, reasons, status, created_at) VALUES ('d', 'duplicate', ?, ?, 1, '[]', 'open', '2026-03-20')",
      other,
      id,
    );
    const merged = accept("d");
    q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", id);
    expect(() => undo(merged.actionId)).toThrow("This would change a transaction that has been reconciled since.");
    expect(raw(id)).toMatchObject({ date: "2026-03-20", amount: -12_34 });
    expect(raw(other).deleted).toBe(1);
  });

  it("refuses to undo the edit that kept a row whose import is undone", () => {
    const batch = sync(chk, [tx("s1", "2026-03-02", -12_34)]);
    const id = rows()[0].id;
    const edit = run({ type: "setMemo", ...versioned(id), memo: "lunch" });
    undoImport(batch.batchId);
    expect(raw(id).deleted).toBe(0);
    // Without the edit nothing holds the row, and the next import's undo would take it away.
    expect(() => undo(edit.actionId)).toThrow();
    expect(raw(id)).toMatchObject({ deleted: 0, memo: "lunch" });
  });

  it("keeps a row that undoing a history import left as the person's", () => {
    const h = history(chk, "2026-03-02", -12_34);
    const id = rows()[0].id;
    const change = run({ type: "setCleared", ...versioned(id), cleared: "uncleared" });
    undoImport(h.batchId);
    expect(rows()).toHaveLength(1);
    // Another change can be taken back, but not the one that keeps the row.
    undo(run({ type: "setMemo", ...versioned(id), memo: "lunch" }).actionId);
    expect(() => undo(change.actionId)).toThrow();
    // A bank that matches it and is undone at once leaves it there.
    undoImport(sync(chk, [tx("s1", "2026-03-02", -12_34, "Corner Cafe")]).batchId);
    expect(raw(id).deleted).toBe(0);
  });
});

describe("the order of undoing a history and what a bank or a file matched to it", () => {
  const orders = <T,>(list: T[]): T[][] => (list.length < 2 ? [list] : list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest])));

  for (const source of ["bank", "file"]) {
    it(`leaves nothing behind when the history goes first (${source})`, () => {
      const h = history(chk, "2026-03-02", -12_34);
      const later = source === "bank" ? sync(chk, [tx("s1", "2026-03-02", -12_34, "Corner Cafe")]) : load(chk, [tx(null, "2026-03-02", -12_34, "Corner Cafe")]);
      undoImport(h.batchId);
      expect(rows()).toHaveLength(1);
      undoImport(later.batchId);
      expect(rows()).toHaveLength(0);
    });
  }

  for (const [name, change] of [
    ["an edit was made and undone", () => undo(run({ type: "setMemo", ...versioned(rows()[0].id), memo: "x" }).actionId)],
    ["a category was picked and undone", () => undo(run({ type: "categorize", ...versioned(rows()[0].id), categoryId: cat() }).actionId)],
    ["it was linked as a transfer and that was undone", () => {
      const other = manual(sav, "2026-03-02", 12_34);
      undo(run({ type: "linkTransfer", id: rows()[0].id, otherId: other }).actionId);
    }],
    ["it was marked as a transfer and that was undone", () => undo(run({ type: "markTransfer", ...versioned(rows()[0].id), accountId: sav } as Command).actionId)],
    ["its payee was merged into another", () => {
      manual(sav, "2026-03-01", -1_00);
      const payee = (id: string) => q.get(L.db, "SELECT p.id, p.version FROM payees p JOIN transactions t ON t.payee_id = p.id WHERE t.id = ?", id)!;
      const { id, version } = payee(rows()[0].id);
      run({ type: "mergePayees", id, version, intoId: payee(rows(sav)[0].id).id } as Command);
    }],
  ] as [string, () => void][]) {
    for (const first of ["history", "file"]) {
      it(`leaves nothing behind when ${name} (${first} undone first)`, () => {
        const h = history(chk, "2026-03-02", -12_34);
        const f = load(chk, [tx(null, "2026-03-02", -12_34, "Corner Cafe")]);
        change();
        for (const b of first === "history" ? [h, f] : [f, h]) undoImport(b.batchId);
        expect(rows()).toHaveLength(0);
      });
    }
  }

  it("keeps both sides of a pair the person linked", () => {
    const h = history(chk, "2026-03-02", -12_34);
    const f = load(chk, [tx(null, "2026-03-02", -12_34, "Corner Cafe")]);
    const other = history(sav, "2026-03-02", 12_34);
    const id = rows()[0].id;
    expect(raw(id).transfer_peer_id).toBeNull();
    run({ type: "linkTransfer", id, otherId: rows(sav)[0].id });
    for (const b of [other, h, f]) undoImport(b.batchId);
    expect([rows().length, rows(sav).length]).toEqual([1, 1]);
  });

  it("keeps a row whose undone change was made again", () => {
    const h = history(chk, "2026-03-02", -12_34);
    const f = load(chk, [tx(null, "2026-03-02", -12_34, "Corner Cafe")]);
    undo(undo(run({ type: "setMemo", ...versioned(rows()[0].id), memo: "x" }).actionId).actionId);
    for (const b of [h, f]) undoImport(b.batchId);
    expect(rows()).toHaveLength(1);
  });

  it("leaves nothing of a linked pair in any order", () => {
    for (const order of orders([0, 1, 2, 3, 4])) {
      L = new Ledger(openDb(":memory:"));
      chk = account("Checking", "checking");
      sav = account("Savings", "savings");
      const side = (accountId: string, amount: number, to: number): object => ({
        accountId,
        rows: [{ date: "2026-03-02", amount, payee: "Transfer", memo: null, cleared: "cleared", raw: { account: "x", lines: [] }, transferTo: to }],
        startingBalance: { date: "2026-02-01", amount: 0 },
      });
      const pair = L.importHistory({ origin: "ynab", leftovers: "leave", accounts: [side(chk, -50_00, 1), side(sav, 50_00, 0)] } as never);
      const batches = [
        pair,
        sync(chk, [tx("a", "2026-03-02", -50_00, "ONLINE TRANSFER TO SAVINGS")]),
        sync(sav, [tx("b", "2026-03-02", 50_00, "ONLINE TRANSFER FROM CHECKING")]),
        load(chk, [tx(null, "2026-03-02", -50_00, "ONLINE TRANSFER TO SAVINGS")]),
        sync(chk, [tx("a", "2026-03-02", -60_00, "ONLINE TRANSFER TO SAVINGS")]),
      ];
      for (const i of order) undoImport(batches[i].batchId);
      expect([order.join(), rows(chk).length, rows(sav).length]).toEqual([order.join(), 0, 0]);
    }
  });
  // Many orders of imports: a few seconds, more on a busy machine.
}, 30_000);

it("closes a question asked since about a row a redo takes away again", () => {
  const typed = manual(chk, "2026-03-02", -12_34);
  const removed = undo(run({ type: "deleteManualTransaction", ...versioned(typed) }).actionId);
  sync(chk, [tx("s1", "2026-03-20", -99_00)]);
  const bank = rows().find((t) => t.id !== typed)!.id;
  q.run(
    L.db,
    "INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, reasons, status, created_at) VALUES ('d', 'duplicate', ?, ?, 1, '[]', 'open', '2026-03-20')",
    bank,
    typed,
  );
  undo(removed.actionId);
  expect(raw(typed).deleted).toBe(1);
  expect(open()).toHaveLength(0);
});

it("lets go of a store order matched since to a row that an undo links again", () => {
  sync(chk, [tx("a", "2026-03-02", -12_34, "AMAZON MKTPL*AB12CD34")]);
  sync(sav, [tx("b", "2026-03-02", 12_34, "REFUND")]);
  const [a, b] = [rows(chk)[0].id, rows(sav)[0].id];
  run({ type: "linkTransfer", id: a, otherId: b });
  const unlinked = run({ type: "unlinkTransfer", id: a });
  importRetailOrders(L, {
    retailer: "amazon", refunds: [],
    orders: [{ orderRef: "112-1", date: "2026-03-02", total: 12_34, tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false, raw: [], items: [{ name: "Lamp", quantity: 1, amount: 12_34, total: null }] }],
  });
  const charges = () => q.all(L.db, "SELECT 1 FROM retail_charges WHERE transaction_id = ? AND state IN ('suggested', 'accepted', 'candidate')", a);
  expect(charges()).toHaveLength(1);
  undo(unlinked.actionId);
  expect(raw(a).transfer_peer_id).toBe(b);
  expect(charges()).toHaveLength(0);
});

it("refuses to redo a deletion of a typed row the bank has reported since", () => {
  const typed = manual(chk, "2026-03-02", -12_34);
  const back = undo(run({ type: "deleteManualTransaction", ...versioned(typed) }).actionId);
  sync(chk, [tx("s1", "2026-03-20", -99_00)]);
  const record = q.get(L.db, "SELECT id, transaction_id FROM imported_records")!;
  // As when the bank's row matches the typed one without changing it.
  q.run(L.db, "UPDATE imported_records SET transaction_id = ? WHERE id = ?", typed, record.id);
  expect(() => undo(back.actionId)).toThrow();
  expect(raw(typed).deleted).toBe(0);
});

describe("undoing something else on a row that was already wrong", () => {
  it("takes a memo back on one side of an unequal link from an older version", () => {
    const { a } = linkedPair();
    q.run(L.db, "UPDATE transactions SET amount = -6000 WHERE id = ?", a);
    undo(run({ type: "setMemo", ...versioned(a), memo: "x" }).actionId);
    expect(raw(a).memo).toBeNull();
  });

  it("takes an approval back on a split that lost its flag", () => {
    sync(chk, [tx("s1", "2026-03-02", -50_00)]);
    const a = rows(chk)[0].id;
    run({ type: "split", ...versioned(a), splits: [{ categoryId: cat(), amount: -40_00 }, { categoryId: cat(), amount: -10_00 }] });
    q.run(L.db, "UPDATE transactions SET amount = -6000, needs_review = 'pending_disappeared', approved = 0 WHERE id = ?", a);
    undo(run({ type: "setMemo", ...versioned(a), memo: "x" }).actionId);
    expect(raw(a).memo).toBeNull();
  });
});
