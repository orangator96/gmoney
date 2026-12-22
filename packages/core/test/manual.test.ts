import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, Ledger, openDb, q, type Command } from "../src/index.ts";

let L: Ledger;
const run = (cmd: Command) => L.execute(cmd).result as any;
const mkAcct = (extra: Record<string, unknown> = {}) => run({ type: "createAccount", name: "Hand Account", ...extra } as Command);
const add = (accountId: string, extra: Record<string, unknown> = {}) =>
  run({ type: "addTransaction", accountId, date: "2026-12-05", amount: -1250, payee: "Corner Cafe", ...extra } as Command);
const refuses = (cmd: Command, re: RegExp) => expect(() => L.execute(cmd)).toThrow(re);
const get = (id: string) => L.getTransaction(id)!;
const ready = () => q.get(L.db, "SELECT id FROM categories WHERE role = 'ready_to_assign'")!.id as string;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
});

describe("createAccount", () => {
  it("adds a reconciled starting balance in Ready to Assign (1)", () => {
    const a = mkAcct({ accountType: "checking", startingBalance: 250000, startingDate: "2026-12-01" });
    const rows = L.listTransactions({ accountId: a.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 250000, date: "2026-12-01", is_starting_balance: 1, cleared: "reconciled", approved: true, category_id: ready(), payee: "Starting Balance" });
    expect(L.getAccount(a.id)!.starting_balance_from).toBe("2026-12-02");
  });

  it("gives a card's row no category, and defaults on-budget by type (2)", () => {
    const card = mkAcct({ accountType: "credit", startingBalance: -30000, startingDate: "2026-12-01" });
    expect(L.listTransactions({ accountId: card.id })[0].category_id).toBeNull();
    expect(mkAcct({ accountType: "loan" }).on_budget).toBe(0);
    expect(mkAcct({ accountType: "investment" }).on_budget).toBe(0);
    expect(mkAcct({ accountType: "cash" }).on_budget).toBe(1);
    expect(mkAcct({ accountType: "loan", onBudget: true }).on_budget).toBe(1);
  });

  it("adds no row for a zero or missing balance (3)", () => {
    const a = mkAcct({ startingBalance: 0 });
    const b = mkAcct();
    expect(L.listTransactions({ accountId: a.id })).toHaveLength(0);
    expect(L.listTransactions({ accountId: b.id })).toHaveLength(0);
    expect(L.getAccount(a.id)!.starting_balance_from).toBeNull();
  });

  it("validates (4)", () => {
    refuses({ type: "createAccount", name: "   " }, /name/);
    refuses({ type: "createAccount", name: "x", accountType: "piggybank" }, /type/);
    refuses({ type: "createAccount", name: "x", startingBalance: 10.5 }, /whole/);
    refuses({ type: "createAccount", name: "x", startingBalance: 1, startingDate: "2026-02-30" }, /date/);
    refuses({ type: "createAccount", name: "x", startingBalance: 1e12 }, /large/);
    refuses({ type: "createAccount", name: "y".repeat(81) }, /80/);
  });
});

describe("addTransaction", () => {
  it("validates, and adds an approved manual row (5)", () => {
    const a = mkAcct().id;
    const base = { type: "addTransaction", accountId: a, date: "2026-12-05", amount: -100, payee: "P" } as const;
    refuses({ ...base, date: "2026-13-01" }, /date/);
    refuses({ ...base, amount: 0 }, /zero/);
    refuses({ ...base, amount: 1.5 }, /whole/);
    refuses({ ...base, payee: "  " }, /payee/i);
    refuses({ ...base, memo: "m".repeat(501) }, /500/);
    const t = add(a);
    expect(t).toMatchObject({ manual: true, approved: true, cleared: "uncleared", hand_entered: true });
    expect(add(a, { cleared: "cleared" }).cleared).toBe("cleared");
    expect(add(a, { memo: "   " }).memo).toBeNull();
  });
});

describe("setCleared", () => {
  it("toggles, bumps the version and writes history (6)", () => {
    const t = add(mkAcct().id);
    const c = run({ type: "setCleared", id: t.id, version: t.version, cleared: "cleared" });
    expect(c.cleared).toBe("cleared");
    expect(c.version).toBe(t.version + 1);
    const same = run({ type: "setCleared", id: t.id, version: c.version, cleared: "cleared" });
    expect(same.version).toBe(c.version);
    const u = run({ type: "setCleared", id: t.id, version: c.version, cleared: "uncleared" });
    expect(u.cleared).toBe("uncleared");
    const kinds = L.transactionDetail(t.id)!.history.filter((h) => h.kind === "cleared_set");
    expect(kinds.map((h: any) => h.cleared)).toEqual([true, false]);
    expect(() => L.execute({ type: "setCleared", id: t.id, version: 1, cleared: "cleared" })).toThrow(ConflictError);
  });

  it("refuses reconciled, pending and starting balance rows", () => {
    const a = mkAcct({ startingBalance: 1000, startingDate: "2026-12-01" });
    const sb = L.listTransactions({ accountId: a.id })[0];
    refuses({ type: "setCleared", id: sb.id, version: sb.version, cleared: "uncleared" }, /starting balance/i);
    const t = add(a.id);
    q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", t.id);
    refuses({ type: "setCleared", id: t.id, version: t.version, cleared: "cleared" }, /Reconciled/);
    const p = add(a.id);
    q.run(L.db, "UPDATE transactions SET pending = 1 WHERE id = ?", p.id);
    refuses({ type: "setCleared", id: p.id, version: p.version, cleared: "cleared" }, /pending/i);
    refuses({ type: "setCleared", id: "nope", version: 1, cleared: "cleared" }, /not found/);
  });
});

describe("editManualTransaction", () => {
  it("changes date and amount and writes history (7)", () => {
    const t = add(mkAcct().id);
    const e = run({ type: "editManualTransaction", id: t.id, version: t.version, date: "2026-12-06", amount: -1300 });
    expect(e).toMatchObject({ date: "2026-12-06", amount: -1300 });
    const h = L.transactionDetail(t.id)!.history.find((x) => x.kind === "manual_edited") as any;
    expect(h.changes).toEqual([
      { field: "date", before: "2026-12-05", after: "2026-12-06" },
      { field: "amount", before: -1250, after: -1300 },
    ]);
    const n = run({ type: "editManualTransaction", id: t.id, version: e.version, amount: -1300 });
    expect(n.version).toBe(e.version);
    expect(() => L.execute({ type: "editManualTransaction", id: t.id, version: t.version, amount: -5 })).toThrow(ConflictError);
  });

  it("refuses bank rows, reconciled rows, linked transfer amounts and broken splits", () => {
    const a = mkAcct().id;
    const b = mkAcct({ name: "Other" }).id;
    L.importBatch({ source: "t:b", accounts: [{ accountId: a, transactions: [{ externalId: "x", date: "2026-12-02", amount: -999, description: "BANK ROW", pending: false }] }] });
    const bank = L.listTransactions({ accountId: a }).find((r) => r.amount === -999)!;
    refuses({ type: "editManualTransaction", id: bank.id, version: bank.version, amount: -1 }, /bank owns/);
    const rec = add(a);
    q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", rec.id);
    refuses({ type: "editManualTransaction", id: rec.id, version: rec.version, amount: -1 }, /Reconciled/);
    const m1 = add(a, { amount: -5000 });
    const m2 = add(b, { amount: 5000 });
    run({ type: "linkTransfer", id: m1.id, otherId: m2.id });
    const linked = get(m1.id);
    refuses({ type: "editManualTransaction", id: m1.id, version: linked.version, amount: -4000 }, /Unlink/);
    expect(run({ type: "editManualTransaction", id: m1.id, version: linked.version, date: "2026-12-07" }).date).toBe("2026-12-07");
    const s = add(a, { amount: -1000 });
    const cats = L.listCategories();
    run({ type: "split", id: s.id, version: s.version, splits: [{ categoryId: cats[1].id, amount: -400 }, { categoryId: cats[2].id, amount: -600 }] });
    const sp = get(s.id);
    refuses({ type: "editManualTransaction", id: s.id, version: sp.version, amount: -2000 }, /split/i);
  });
});

describe("deleteManualTransaction", () => {
  it("hides the row, frees a transfer peer and shows in history (8)", () => {
    const a = mkAcct().id;
    const b = mkAcct({ name: "Other" }).id;
    const m1 = add(a, { amount: -5000 });
    const m2 = add(b, { amount: 5000 });
    run({ type: "linkTransfer", id: m1.id, otherId: m2.id });
    const cur = get(m1.id);
    run({ type: "deleteManualTransaction", id: m1.id, version: cur.version });
    expect(L.listTransactions({ accountId: a })).toHaveLength(0);
    expect(get(m2.id).transfer_peer_id).toBeNull();
    expect(L.listTransactions({ accountId: a, includeDeleted: true })).toHaveLength(1);
    expect(L.transactionDetail(m1.id)!.history.some((h) => h.kind === "deleted")).toBe(true);
    expect(() => L.execute({ type: "deleteManualTransaction", id: m2.id, version: 1 })).toThrow(ConflictError);
  });

  it("refuses bank-matched and reconciled rows", () => {
    const a = mkAcct().id;
    L.importBatch({ source: "t:b", accounts: [{ accountId: a, transactions: [{ externalId: "x", date: "2026-12-02", amount: -999, description: "BANK ROW", pending: false }] }] });
    const bank = L.listTransactions({ accountId: a }).find((r) => r.amount === -999)!;
    refuses({ type: "deleteManualTransaction", id: bank.id, version: bank.version }, /bank owns/);
    const rec = add(a);
    q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", rec.id);
    refuses({ type: "deleteManualTransaction", id: rec.id, version: rec.version }, /Reconciled/);
  });
});

describe("manual meets bank", () => {
  it("clears a matched row, locks it and keeps the user's fields (9)", () => {
    const a = mkAcct().id;
    const cat = L.listCategories().find((c) => c.name === "Coffee")!.id;
    const m = add(a, { amount: -450, payee: "My Cafe", categoryId: cat, memo: "latte", date: "2026-12-05" });
    expect(m.cleared).toBe("uncleared");
    const s = L.importBatch({ source: "t:b", accounts: [{ accountId: a, transactions: [{ externalId: "b1", date: "2026-12-06", amount: -450, description: "CAFE 0042", pending: false }] }] });
    expect(s.autoMatched).toBe(1);
    const after = get(m.id);
    expect(after).toMatchObject({ cleared: "cleared", hand_entered: false, payee: "My Cafe", category_id: cat, memo: "latte" });
    refuses({ type: "editManualTransaction", id: m.id, version: after.version, amount: -1 }, /bank owns/);
  });

  it("leaves a pending match uncleared", () => {
    const a = mkAcct().id;
    const m = add(a, { amount: -450, date: "2026-12-05" });
    L.importBatch({ source: "t:b", accounts: [{ accountId: a, transactions: [{ externalId: "b1", date: "2026-12-05", amount: -450, description: "CAFE", pending: true }] }] });
    expect(get(m.id).cleared).toBe("uncleared");
  });

  it("keeps a manual starting balance covering older bank rows once (10)", () => {
    const card = mkAcct({ accountType: "credit", startingBalance: -50000, startingDate: "2026-12-01" }).id;
    L.importBatch({
      source: "t:b",
      accounts: [
        {
          accountId: card,
          transactions: [
            { externalId: "o", date: "2026-11-20", amount: -3000, description: "OLD", pending: false },
            { externalId: "n", date: "2026-12-05", amount: -2000, description: "NEW", pending: false },
          ],
        },
      ],
    });
    const total = (L.listAccounts() as any[]).find((x) => x.id === card).balance;
    expect(total).toBe(-50000 - 2000);
    expect(L.listTransactions({ accountId: card }).filter((t) => t.is_starting_balance)).toHaveLength(1);
  });
});

describe("starting balance with hand-entered rows", () => {
  it("doesn't move when an unrelated import is undone after a bank row matched a hand-entered one", () => {
    const a = mkAcct({ startingBalance: 100000, startingDate: "2026-12-01" }).id;
    run({ type: "addTransaction", accountId: a, date: "2026-12-01", amount: -1000, payee: "Coffee" } as Command);
    const bal = () => (L.listAccounts() as any[]).find((x) => x.id === a).balance;
    expect(bal()).toBe(99000);
    const bank = (extra: any[] = []) =>
      L.importBatch({ source: "t:b", accounts: [{ accountId: a, transactions: [{ externalId: "c", date: "2026-12-01", amount: -1000, description: "COFFEE", pending: false }, ...extra] }] });
    bank();
    expect(bal()).toBe(99000);
    const second = bank([{ externalId: "z", date: "2026-12-09", amount: -77, description: "OTHER", pending: false }]);
    expect(bal()).toBe(98923);
    run({ type: "undoBatch", batchId: second.batchId } as Command);
    expect(bal()).toBe(99000);
  });
});

describe("starting balance with hand-entered rows: the incremental path agrees", () => {
  const setup = () => {
    const a = mkAcct({ startingBalance: 100000, startingDate: "2026-12-01" }).id;
    run({ type: "addTransaction", accountId: a, date: "2026-12-01", amount: -1000, payee: "Coffee" } as Command);
    const bal = () => (L.listAccounts() as any[]).find((x) => x.id === a).balance;
    const batch = (rows: any[]) => L.importBatch({ source: "t:b", accounts: [{ accountId: a, transactions: rows }] });
    return { a, bal, batch };
  };
  it("a pending match, an unrelated undo, then the post: the hand-entered amount counts once throughout", () => {
    const { bal, batch } = setup();
    const sb = () => (q.get(L.db, "SELECT amount FROM transactions WHERE is_starting_balance = 1") as any).amount;
    batch([{ externalId: "c", date: "2026-12-01", amount: -1000, description: "COFFEE", pending: true }]);
    expect(sb()).toBe(100000);
    const other = batch([
      { externalId: "c", date: "2026-12-01", amount: -1000, description: "COFFEE", pending: true },
      { externalId: "z", date: "2026-12-09", amount: -77, description: "OTHER", pending: false },
    ]);
    run({ type: "undoBatch", batchId: other.batchId } as Command);
    expect(sb()).toBe(100000);
    batch([{ externalId: "c", date: "2026-12-01", amount: -1000, description: "COFFEE", pending: false }]);
    expect(sb()).toBe(100000);
    expect(bal()).toBe(99000);
  });
  it("a bank amount change after a match, then an unrelated undo: the starting balance doesn't move", () => {
    const { bal, batch } = setup();
    batch([{ externalId: "c", date: "2026-12-01", amount: -1000, description: "COFFEE", pending: false }]);
    batch([{ externalId: "c", date: "2026-12-01", amount: -1200, description: "COFFEE", pending: false }]);
    const after = bal();
    const other = batch([
      { externalId: "c", date: "2026-12-01", amount: -1200, description: "COFFEE", pending: false },
      { externalId: "z", date: "2026-12-09", amount: -77, description: "OTHER", pending: false },
    ]);
    run({ type: "undoBatch", batchId: other.batchId } as Command);
    expect(bal()).toBe(after);
  });
});

describe("payees and the ids filter (11)", () => {
  it("lists each payee with its default category (moves on the second time, YNAB's 2 of 3)", () => {
    const a = mkAcct({ startingBalance: 1000, startingDate: "2026-12-01" }).id;
    const cats = L.listCategories();
    const gro = cats.find((c) => c.name === "Groceries")!.id;
    const cof = cats.find((c) => c.name === "Coffee")!.id;
    add(a, { payee: "Corner Cafe", categoryId: gro, date: "2026-11-01" });
    add(a, { payee: "Corner Cafe", categoryId: cof, date: "2026-12-01" });
    add(a, { payee: "Corner Cafe", date: "2026-12-04" });
    add(a, { payee: "Plain" });
    expect(L.listPayees()[0]).toMatchObject({ name: "Corner Cafe", n: 3, defaultCategoryId: gro });
    add(a, { payee: "Corner Cafe", categoryId: cof, date: "2026-12-05" });
    const p = L.listPayees();
    expect(p.find((x) => x.name === "Starting Balance")).toBeUndefined();
    expect(p[0]).toMatchObject({ name: "Corner Cafe", n: 4, defaultCategoryId: cof });
    expect(p.find((x) => x.name === "Plain")).toMatchObject({ n: 1, defaultCategoryId: null });
  });

  it("filters by ids and combines with show", () => {
    const a = mkAcct().id;
    const approved = add(a);
    const waiting = add(a, { amount: -3 });
    q.run(L.db, "UPDATE transactions SET approved = 0 WHERE id = ?", waiting.id);
    expect(L.listTransactions({ ids: [approved.id, waiting.id] })).toHaveLength(2);
    expect(L.listTransactions({ ids: [approved.id, waiting.id], show: "review" }).map((t) => t.id)).toEqual([waiting.id]);
    expect(L.listTransactions({ ids: [] })).toHaveLength(0);
  });
});
