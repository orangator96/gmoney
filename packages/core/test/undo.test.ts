import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, Ledger, UndoConflictError, openDb, q, type Command, type ImportTx } from "../src/index.ts";

const SRC = "test:bank";
let L: Ledger;
let chk: string;
let sav: string;
let hand: string;

const tx = (p: Partial<ImportTx> & { externalId: string; amount: number; description: string; date: string }): ImportTx => ({ pending: false, ...p });
const sync = (accountId: string, rows: ImportTx[]) => L.importBatch({ source: SRC, accounts: [{ accountId, transactions: rows }] });
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const byDesc = (d: string) => L.listTransactions({ includeDeleted: true }).find((t) => t.bank_description === d)!;
const handRow = (payee: string) => L.listTransactions({ accountId: hand }).find((t) => t.payee === payee)!;
const run = (cmd: Command, actionId?: string) => L.execute(cmd, "user", actionId);
const undo = (actionId: string) => run({ type: "undoAction", actionId });
const withV = (c: any, id: string, extra: object = {}) => ({ ...c, id, version: L.getTransaction(id)!.version, ...extra }) as Command;

/**
 * Every table except the event log and what isn't the user's to undo: the learned transfer patterns and the
 * subscribers' cursor (follow-ups after commit stay), and payees nothing refers to (never removed). Versions and
 * updated_at are ignored.
 */
function snapshot() {
  const out: Record<string, string[]> = {};
  const tables = q.all(L.db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((t) => t.name as string);
  for (const t of tables) {
    if (["events", "subscribers", "transfer_patterns", "schema_migrations"].includes(t)) continue;
    let rows = q.all(L.db, `SELECT * FROM ${t}`);
    if (t === "payees") rows = rows.filter((p) => q.get(L.db, "SELECT 1 FROM transactions WHERE payee_id = ? UNION SELECT 1 FROM payee_aliases WHERE payee_id = ?", p.id, p.id));
    out[t] = rows
      .map((r) => {
        const { version: _v, updated_at: _u, ...rest } = r;
        return JSON.stringify(Object.fromEntries(Object.entries(rest).sort()));
      })
      .sort();
  }
  return out;
}

/** command -> undo -> redo, each time the whole ledger as it was. */
function roundTrip(cmd: Command) {
  const before = snapshot();
  const r = run(cmd);
  expect(r.undoable).toBe(true);
  const after = snapshot();
  expect(after).not.toEqual(before);
  const u = undo(r.actionId);
  expect(snapshot()).toEqual(before);
  undo(u.actionId);
  expect(snapshot()).toEqual(after);
}

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  chk = (run({ type: "createAccount", name: "Checking", last4: "1234" }).result as any).id;
  sav = (run({ type: "createAccount", name: "Savings", accountType: "savings", last4: "4321" }).result as any).id;
  hand = (run({ type: "createAccount", name: "Hand", accountType: "cash", startingBalance: 50000, startingDate: "2026-11-01" }).result as any).id;
  sync(chk, [
    tx({ externalId: "c1", date: "2026-11-02", amount: -450, description: "BEAN CO #12 PORTLAND OR" }),
    tx({ externalId: "c2", date: "2026-11-03", amount: -500, description: "BEAN CO #12 PORTLAND OR" }),
    tx({ externalId: "g1", date: "2026-11-04", amount: -3100, description: "GREEN GROCER" }),
    tx({ externalId: "s1", date: "2026-11-05", amount: -2000, description: "SPLIT SHOP" }),
    tx({ externalId: "v1", date: "2026-11-06", amount: -2500, description: "VENMO TRANSFER 1001" }),
    tx({ externalId: "v2", date: "2026-11-07", amount: -3500, description: "VENMO TRANSFER 1002" }),
    tx({ externalId: "d1", date: "2026-11-08", amount: -1200, description: "DUP SHOP A" }),
    tx({ externalId: "d2", date: "2026-11-08", amount: -1200, description: "DUP SHOP B" }),
    tx({ externalId: "m1", date: "2026-11-09", amount: -700, description: "MULTI RECORD" }),
    tx({ externalId: "k1", date: "2026-11-10", amount: -999, description: "CONFLICT SHOP" }),
    tx({ externalId: "l1", date: "2026-11-11", amount: -8888, description: "LINK A" }),
    tx({ externalId: "o1", date: "2026-11-12", amount: -50000, description: "ONLINE TRANSFER TO SAV ...4321" }),
  ]);
  sync(sav, [tx({ externalId: "i1", date: "2026-11-14", amount: 50000, description: "ONLINE TRANSFER FROM CHK ...1234" }), tx({ externalId: "l2", date: "2026-11-11", amount: 8888, description: "LINK B" })]);
  run({ type: "addTransaction", accountId: hand, date: "2026-11-05", amount: -1250, payee: "Corner Cafe" });
  run({ type: "addTransaction", accountId: hand, date: "2026-11-06", amount: -2250, payee: "Kiosk" });
  const split = byDesc("SPLIT SHOP");
  run({ type: "split", id: split.id, version: split.version, splits: [{ categoryId: cat("Groceries"), amount: -1200 }, { categoryId: cat("Household"), amount: -800 }] });
  // A second bank record on one row, a duplicate question, and a bank change waiting for an answer.
  const m = byDesc("MULTI RECORD");
  L.db.prepare("INSERT INTO imported_records (id, source, external_id, account_id, fingerprint, date, amount, description, pending, transaction_id, match_kind, first_seen_at, last_seen_at) VALUES ('rec2', ?, 'm1b', ?, 'fp2', '2026-11-09', -700, 'MULTI RECORD', 0, ?, 'auto', '2026-11-09', '2026-11-09')").run(SRC, chk, m.id);
  L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, status, created_at) VALUES ('dup1', 'duplicate', ?, ?, 0.8, 'open', '2026-11-09')").run(byDesc("DUP SHOP B").id, byDesc("DUP SHOP A").id);
  L.db.prepare("UPDATE transactions SET bank_conflict = '{\"amount\":-1099}', needs_review = 'bank_conflict' WHERE id = ?").run(byDesc("CONFLICT SHOP").id);
});

describe("undo and redo give the ledger back as it was", () => {
  const cases: [string, () => Command][] = [
    ["approve", () => withV({ type: "approve" }, byDesc("GREEN GROCER").id)],
    ["unapprove", () => {
      const id = byDesc("GREEN GROCER").id;
      run(withV({ type: "approve" }, id));
      return withV({ type: "unapprove" }, id);
    }],
    ["categorize", () => withV({ type: "categorize", categoryId: cat("Groceries") }, byDesc("GREEN GROCER").id)],
    ["categorize a split row", () => withV({ type: "categorize", categoryId: cat("Groceries") }, byDesc("SPLIT SHOP").id)],
    ["setPayee with alias and the other rows", () => withV({ type: "setPayee", payee: "Bean Counter" }, byDesc("BEAN CO #12 PORTLAND OR").id)],
    ["setMemo", () => withV({ type: "setMemo", memo: "birthday" }, byDesc("GREEN GROCER").id)],
    ["split", () => withV({ type: "split", splits: [{ categoryId: cat("Groceries"), amount: -2000 }, { categoryId: cat("Gifts"), amount: -1100 }] }, byDesc("GREEN GROCER").id)],
    ["setCleared", () => withV({ type: "setCleared", cleared: "uncleared" }, byDesc("GREEN GROCER").id)],
    ["editManualTransaction", () => withV({ type: "editManualTransaction", date: "2026-11-07", amount: -999 }, handRow("Corner Cafe").id)],
    ["deleteManualTransaction", () => withV({ type: "deleteManualTransaction" }, handRow("Kiosk").id)],
    ["addTransaction", () => ({ type: "addTransaction", accountId: hand, date: "2026-11-08", amount: -4000, payee: "Brand New Payee", categoryId: cat("Coffee") }) as Command],
    ["acceptSuggestion (transfer)", () => ({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions.find((s) => s.kind === "transfer")!.id })],
    ["acceptSuggestion (duplicate)", () => ({ type: "acceptSuggestion", suggestionId: "dup1" })],
    ["rejectSuggestion", () => ({ type: "rejectSuggestion", suggestionId: L.reviewQueue().suggestions.find((s) => s.kind === "transfer")!.id })],
    ["linkTransfer", () => ({ type: "linkTransfer", id: byDesc("LINK A").id, otherId: byDesc("LINK B").id })],
    ["markTransfer (links the other side)", () => withV({ type: "markTransfer", accountId: L.getTransaction(byDesc("LINK B").id)!.account_id }, byDesc("LINK A").id)],
    ["markTransfer (adds the other side)", () => withV({ type: "markTransfer", accountId: hand }, byDesc("GREEN GROCER").id)],
    ["notTransfer", () => withV({ type: "notTransfer" }, byDesc("VENMO TRANSFER 1001").id)],
    ["unmatch", () => ({ type: "unmatch", recordId: "rec2" })],
    ["resolveConflict (take the bank)", () => withV({ type: "resolveConflict", acceptBank: true }, byDesc("CONFLICT SHOP").id)],
    ["resolveConflict (keep mine)", () => withV({ type: "resolveConflict", acceptBank: false }, byDesc("CONFLICT SHOP").id)],
    ["reconcile", () => ({ type: "reconcile", accountId: chk, throughDate: "2026-11-30", balance: L.db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE account_id = ? AND deleted = 0 AND pending = 0 AND cleared != 'uncleared' AND date <= '2026-11-30'").get(chk)!.s as number })],
    ["createRule", () => ({ type: "createRule", pattern: "BEAN CO", categoryId: cat("Coffee"), payee: "Bean Co" })],
    ["createAccount with a balance", () => ({ type: "createAccount", name: "New Card", accountType: "credit", startingBalance: -30000, startingDate: "2026-11-01" })],
    ["updateAccount", () => ({ type: "updateAccount", id: hand, version: L.getAccount(hand)!.version, name: "Wallet", last4: "0001" })],
    ["reorderAccounts", () => ({ type: "reorderAccounts", ids: [hand, sav, chk] })],
  ];
  for (const [name, make] of cases) it(name, () => roundTrip(make()));

  it("unlinkTransfer", () => {
    run({ type: "linkTransfer", id: byDesc("LINK A").id, otherId: byDesc("LINK B").id });
    roundTrip({ type: "unlinkTransfer", id: byDesc("LINK A").id });
  });
});

describe("one action over several commands", () => {
  it("is reversed by one undo", () => {
    const id = byDesc("GREEN GROCER").id;
    const before = snapshot();
    const a = run(withV({ type: "categorize", categoryId: cat("Groceries") }, id), "act-1");
    run(withV({ type: "approve" }, id), "act-1");
    expect(a.actionId).toBe("act-1");
    expect(L.getTransaction(id)).toMatchObject({ category: "Groceries", approved: true });
    const u = undo("act-1");
    expect((u.result as any).undone).toBe(2);
    expect(snapshot()).toEqual(before);
    expect(L.getTransaction(id)).toMatchObject({ category: null, approved: false });
  });

  it("has no undo when nothing changed", () => {
    const g = byDesc("GREEN GROCER");
    run(withV({ type: "setMemo", memo: "x" }, g.id));
    const again = run(withV({ type: "setMemo", memo: "x" }, g.id));
    expect(again.undoable).toBe(false);
    expect(() => undo(again.actionId)).toThrow(CommandError);
  });
});

describe("a newer change blocks the undo", () => {
  it("refuses when the bank changed the same field, and writes nothing", () => {
    const g = byDesc("GREEN GROCER");
    const a = run(withV({ type: "categorize", categoryId: cat("Groceries") }, g.id));
    L.db.prepare("UPDATE transactions SET category_id = ? WHERE id = ?").run(cat("Gifts"), g.id);
    const seq = L.latestSeq();
    let err: unknown;
    try {
      undo(a.actionId);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(UndoConflictError);
    expect((err as UndoConflictError).changed).toEqual([g.id]);
    expect(L.latestSeq()).toBe(seq);
    expect(L.getTransaction(g.id)!.category).toBe("Gifts");
  });

  it("goes ahead when only another field changed", () => {
    const g = byDesc("GREEN GROCER");
    const a = run(withV({ type: "categorize", categoryId: cat("Groceries") }, g.id));
    L.db.prepare("UPDATE transactions SET amount = -3200, pending = 1 WHERE id = ?").run(g.id);
    undo(a.actionId);
    expect(L.getTransaction(g.id)).toMatchObject({ category_id: null, amount: -3200, pending: true });
  });

  it("is all or nothing across rows", () => {
    const a1 = byDesc("GREEN GROCER");
    const a2 = byDesc("BEAN CO #12 PORTLAND OR");
    run(withV({ type: "approve" }, a1.id), "bulk");
    run(withV({ type: "approve" }, a2.id), "bulk");
    L.db.prepare("UPDATE transactions SET approved = 0 WHERE id = ?").run(a2.id);
    expect(() => undo("bulk")).toThrow(UndoConflictError);
    expect(L.getTransaction(a1.id)!.approved).toBe(true);
  });

  it("refuses a row deleted since", () => {
    const g = byDesc("GREEN GROCER");
    const a = run(withV({ type: "approve" }, g.id));
    L.db.prepare("UPDATE transactions SET deleted = 1 WHERE id = ?").run(g.id);
    expect(() => undo(a.actionId)).toThrow(UndoConflictError);
  });
});

describe("the chain", () => {
  it("undoes once, and undo, redo, undo works", () => {
    const g = byDesc("GREEN GROCER");
    const a = run(withV({ type: "approve" }, g.id));
    const u = undo(a.actionId);
    expect(L.getTransaction(g.id)!.approved).toBe(false);
    expect(() => undo(a.actionId)).toThrowError(expect.objectContaining({ code: "already_undone" }));
    const r = undo(u.actionId);
    expect(L.getTransaction(g.id)!.approved).toBe(true);
    undo(r.actionId);
    expect(L.getTransaction(g.id)!.approved).toBe(false);
  });

  it("refuses an unknown action", () => {
    expect(() => undo("nope")).toThrowError(expect.objectContaining({ code: "not_found" }));
  });

  it("never offers undoing an import through this", () => {
    const batchId = L.listBatches()[0].id;
    const r = run({ type: "undoBatch", batchId });
    expect(r.undoable).toBe(false);
    expect(L.changesSince(0, 5000).events.filter((e) => e.actionId === r.actionId)).toHaveLength(0);
  });
});

describe("hand-entered rows", () => {
  it("undoing a delete brings the row back with its transfer link", () => {
    const k = handRow("Kiosk");
    run({ type: "addTransaction", accountId: sav, date: "2026-11-06", amount: 2250, payee: "Kiosk Peer" });
    const peer = L.listTransactions({ accountId: sav }).find((t) => t.payee === "Kiosk Peer")!;
    run({ type: "linkTransfer", id: k.id, otherId: peer.id });
    const del = run(withV({ type: "deleteManualTransaction" }, k.id));
    expect(L.getTransaction(peer.id)).toMatchObject({ transfer_peer_id: null });
    undo(del.actionId);
    expect(L.getTransaction(k.id)).toMatchObject({ deleted: false, transfer_peer_id: peer.id, transfer_state: "linked" });
    expect(L.getTransaction(peer.id)).toMatchObject({ transfer_peer_id: k.id, transfer_state: "linked" });
  });

  it("undoing an add is a conflict once a bank row matched it", () => {
    const a = run({ type: "addTransaction", accountId: chk, date: "2026-11-20", amount: -4321, payee: "Matched Later" });
    sync(chk, [tx({ externalId: "late", date: "2026-11-20", amount: -4321, description: "MATCHED LATER" })]);
    const row = L.getTransaction((a.result as any).id)!;
    expect(row.records.length).toBeGreaterThan(0);
    expect(() => undo(a.actionId)).toThrow(UndoConflictError);
    expect(L.getTransaction(row.id)).toBeTruthy();
  });

  it("undoing an add removes the row, redo puts back the same one", () => {
    const a = run({ type: "addTransaction", accountId: hand, date: "2026-11-20", amount: -100, payee: "Gone" });
    const id = (a.result as any).id;
    const u = undo(a.actionId);
    expect(L.getTransaction(id)).toBeUndefined();
    undo(u.actionId);
    expect(L.getTransaction(id)).toMatchObject({ amount: -100, payee: "Gone" });
  });
});

describe("facts in the event log", () => {
  it("payee_by_user is false again after undoing setPayee, true after the redo", () => {
    const t = byDesc("GREEN GROCER");
    const a = run(withV({ type: "setPayee", payee: "The Green Grocer" }, t.id));
    expect(L.getTransaction(t.id)!.payee_by_user).toBe(true);
    const u = undo(a.actionId);
    expect(L.getTransaction(t.id)!.payee_by_user).toBe(false);
    undo(u.actionId);
    expect(L.getTransaction(t.id)!.payee_by_user).toBe(true);
  });

  it("after undoing notTransfer the next import lets the payee wait again", () => {
    const t = byDesc("VENMO TRANSFER 1001");
    expect(t.transfer_state).toBe("awaiting");
    const a = run(withV({ type: "notTransfer" }, t.id));
    sync(chk, [tx({ externalId: "v3", date: "2026-11-15", amount: -900, description: "VENMO TRANSFER 1003" })]);
    expect(byDesc("VENMO TRANSFER 1003").transfer_state).toBe("none");
    undo(a.actionId);
    sync(chk, [tx({ externalId: "v4", date: "2026-11-16", amount: -901, description: "VENMO TRANSFER 1004" })]);
    expect(byDesc("VENMO TRANSFER 1004").transfer_state).toBe("awaiting");
    expect(byDesc("VENMO TRANSFER 1001").transfer_state).toBe("awaiting");
  });
});

describe("events", () => {
  it("carry the action id, and the undo is recorded and shown in history", () => {
    const t = byDesc("GREEN GROCER");
    const a = run(withV({ type: "categorize", categoryId: cat("Groceries") }, t.id));
    const ev = L.changesSince(0, 5000).events;
    expect(ev.filter((e) => e.actionId === a.actionId).map((e) => e.type)).toEqual(["transaction.categorized"]);
    const u = undo(a.actionId);
    const mine = L.changesSince(0, 5000).events.filter((e) => e.actionId === u.actionId);
    expect(mine.map((e) => e.type)).toEqual(["undo.applied", "action.undone"]);
    expect(mine[0].data).toMatchObject({ of: "transaction.categorized", redo: false });
  });
});
