import { describe, expect, it } from "vitest";
import { Ledger, openDb, proposer, PROPOSAL_LIMITS, q, type Command, type FixItem, type ProposalOrigin } from "../src/index.ts";

const origin: ProposalOrigin = { kind: "mcp", name: "Assistant", model: "m1" };

const setup = () => {
  const L = new Ledger(openDb(":memory:"));
  let at = Date.parse("2026-12-10T12:00:00Z");
  L.now = () => new Date((at += 1000)).toISOString();
  const account = (name: string) => (L.execute({ type: "createAccount", name, startingBalance: 0, startingDate: "2026-01-01" } as Command).result as { id: string }).id;
  const checking = account("Everyday Checking");
  const card = account("Blue Card");
  return { L, checking, card };
};
type S = ReturnType<typeof setup>;

const row = (externalId: string, date: string, amount: number, description: string) => ({ externalId, date, amount, description, pending: false });
const load = (L: Ledger, source: string, accountId: string, transactions: ReturnType<typeof row>[], balance?: number) =>
  L.importBatch({ source, accounts: [{ accountId, transactions, ...(balance === undefined ? {} : { window: { start: "2026-01-02", end: "2026-12-10" }, balance, balanceDate: "2026-12-10" }) }] });
const rows = (L: Ledger, accountId: string) => q.all(L.db, "SELECT * FROM transactions WHERE account_id = ? AND deleted = 0 AND is_starting_balance = 0 ORDER BY date, created_at, rowid", accountId);
const byText = (L: Ledger, text: string) => q.get(L.db, "SELECT * FROM transactions WHERE bank_description = ? AND deleted = 0", text)!;
const type = (L: Ledger, accountId: string, date: string, amount: number, payee: string) => (L.execute({ type: "addTransaction", accountId, date, amount, payee } as Command).result as { id: string }).id;
const link = (L: Ledger, id: string, otherId: string) => L.execute({ type: "linkTransfer", id, otherId } as Command);
const suggest = (L: Ledger, ...items: FixItem[]) => proposer(L)(origin, items);
const dup = (keepId: string, removeId: string): FixItem => ({ kind: "duplicate", keepId, removeId, reason: "Listed by two imports" });
const state = (L: Ledger) => JSON.stringify(q.all(L.db, "SELECT * FROM transactions ORDER BY rowid"));
const open = (L: Ledger) => L.fixesFor(null);
const apply = (L: Ledger, ids?: string[]) => {
  const f = L.fixesFor(null, ids);
  return L.execute({ type: "applyFixes", fixes: f.fixes.filter((x) => !ids || ids.includes(x.id)).map((x) => ({ id: x.id, version: x.version })), expected: f.accounts.map((a) => ({ accountId: a.accountId, total: a.after.total })) });
};

/** Two imports of the same period left every card payment twice, on both sides, differing only in bank text. */
const doubled = (s: S) => {
  const { L, checking, card } = s;
  const out1 = type(L, checking, "2026-03-05", -50000, "Blue Card");
  const in1 = type(L, card, "2026-03-05", 50000, "Payment received");
  link(L, out1, in1);
  const out2 = type(L, checking, "2026-03-06", -50000, "Blue Card copy");
  const in2 = type(L, card, "2026-03-06", 50000, "Payment received copy");
  link(L, out2, in2);
  return { out1, in1, out2, in2 };
};

describe("fixes", () => {
  it("removes both sides of a doubled transfer in one action that one undo restores", () => {
    const s = setup();
    const { L, checking, card } = s;
    const t = doubled(s);
    const before = state(L);
    const counts = L.reviewCounts();
    const [r] = suggest(L, dup(t.out1, t.out2));
    expect(r).toMatchObject({ status: "created" });
    expect(state(L)).toBe(before);
    expect(L.reviewCounts()).toEqual({ ...counts, assistant: 1 });
    expect(L.reviewQueue().proposals).toEqual([]);
    const f = open(L);
    expect(f.fixes[0]).toMatchObject({ kind: "duplicate", stale: null, remove: { id: t.out2 }, keep: { id: t.out1 }, removeOther: { id: t.in2 }, keepOther: { id: t.in1 } });
    expect(f.accounts.map((a) => [a.accountId, a.now.total, a.after.total]).sort()).toEqual([[card, 100000, 50000], [checking, -100000, -50000]].sort());
    expect(L.listAccounts().map((a) => a.fixes)).toEqual([1, 1]);
    const { actionId } = apply(L);
    expect(rows(L, checking).map((x) => x.id)).toEqual([t.out1]);
    expect(rows(L, card).map((x) => x.id)).toEqual([t.in1]);
    expect(L.listProposals({ status: "accepted" })).toHaveLength(1);
    L.execute({ type: "undoAction", actionId } as Command);
    expect(rows(L, checking).map((x) => x.id)).toEqual([t.out1, t.out2]);
    expect(rows(L, card).map((x) => x.id)).toEqual([t.in1, t.in2]);
    expect(rows(L, checking).map((x) => x.transfer_peer_id)).toEqual([t.in1, t.in2]);
    expect(L.listProposals({})).toHaveLength(1);
  });

  it("puts the fix in the history of both rows", () => {
    const { L, checking } = setup();
    const a = type(L, checking, "2026-03-01", -1000, "A");
    const b = type(L, checking, "2026-03-01", -1000, "B");
    suggest(L, dup(a, b));
    const kinds = (id: string) => L.transactionDetail(id)!.history.map((h) => h.kind);
    expect([kinds(a), kinds(b)]).toEqual([expect.arrayContaining(["proposed"]), expect.arrayContaining(["proposed"])]);
    apply(L);
    expect(kinds(a)).toContain("proposal_accepted");
  });

  it("merges a plain duplicate, keeping the memo, and the same file again brings nothing back", () => {
    const { L, checking } = setup();
    load(L, "file:csv:a", checking, [row("1", "2026-03-01", -1500, "HARDWARE BARN")]);
    const second = [row("2", "2026-03-03", -1500, "SOMETHING ELSE ENTIRELY")];
    load(L, "file:csv:b", checking, second);
    const [a, b] = [byText(L, "HARDWARE BARN"), byText(L, "SOMETHING ELSE ENTIRELY")];
    L.execute({ type: "setMemo", id: b.id, version: b.version, memo: "paint" } as Command);
    expect(suggest(L, dup(a.id as string, b.id as string))[0]).toMatchObject({ status: "created" });
    apply(L);
    expect(rows(L, checking).map((x) => [x.id, x.memo])).toEqual([[a.id, "paint"]]);
    load(L, "file:csv:b", checking, second);
    expect(rows(L, checking)).toHaveLength(1);
  });

  it("marks a row cleared and adds a missing one, with after equal to what applying gives", () => {
    const { L, checking } = setup();
    load(L, "simplefin:a", checking, [row("1", "2026-03-01", -1500, "HARDWARE BARN")], -4000);
    const typed = type(L, checking, "2026-03-02", -500, "Market");
    const results = suggest(L, { kind: "cleared", transactionId: typed, reason: "The bank has it" }, { kind: "add", accountId: checking, date: "2026-03-09", amount: -700, payee: "Water", reason: "Missing from the import" });
    expect(results.map((r) => r.status)).toEqual(["created", "created"]);
    const f = open(L);
    const after = f.accounts[0]!.after;
    apply(L);
    const total = rows(L, checking).filter((t) => !t.pending).reduce((n, t) => n + (t.amount as number), 0) + 0;
    expect(L.reconcileReport(checking).total).toBe(after.total);
    expect(L.reconcileReport(checking).check).toEqual(after.check);
    expect(total).toBeLessThan(0);
    expect(rows(L, checking).map((t) => [t.cleared, t.amount])).toEqual([["cleared", -1500], ["cleared", -500], ["cleared", -700]]);
  });

  it("gives the real total when the removed row is counted in the starting balance", () => {
    const { L, checking } = setup();
    load(L, "simplefin:a", checking, [row("1", "2026-03-01", -1500, "HARDWARE BARN")]);
    const old = type(L, checking, "2025-12-30", -900, "Old");
    const older = type(L, checking, "2025-12-30", -900, "Older");
    expect(suggest(L, dup(old, older))[0]).toMatchObject({ status: "created" });
    const after = open(L).accounts[0]!.after.total;
    apply(L);
    expect(rows(L, checking).filter((t) => !t.pending).length).toBe(2);
    expect(L.listAccounts().find((x) => x.id === checking)!.posted_balance).toBe(after);
  });

  it("says why each fix is skipped", () => {
    const s = setup();
    const { L, checking, card } = s;
    const a = type(L, checking, "2026-03-01", -1000, "A");
    const b = type(L, checking, "2026-03-02", -1000, "B");
    const far = type(L, checking, "2026-03-20", -1000, "C");
    const other = type(L, checking, "2026-03-01", -1001, "D");
    const elsewhere = type(L, card, "2026-03-01", -1000, "E");
    load(L, "simplefin:a", checking, [row("1", "2026-05-01", -300, "PARKING"), row("2", "2026-05-01", -300, "PARKING")]);
    const [p1, p2] = rows(L, checking).filter((t) => t.amount === -300).map((t) => t.id as string);
    const code = (item: FixItem) => (suggest(L, item)[0] as { code?: string }).code;
    expect(code(dup(a, "nope"))).toBe("not_found");
    expect(code(dup(a, a))).toBe("invalid");
    expect(code(dup(a, elsewhere))).toBe("different_account");
    expect(code(dup(a, other))).toBe("different_amount");
    expect(code(dup(a, far))).toBe("too_far_apart");
    expect(code(dup(p1!, p2!))).toBe("same_import");
    expect(code({ kind: "duplicate", keepId: a, removeId: b, reason: " " })).toBe("invalid");
    expect(code({ kind: "cleared", transactionId: p1!, reason: "x" })).toBe("already_cleared");
    expect(code({ kind: "add", accountId: checking, date: "2026-03-02", amount: -1000, payee: "X", reason: "x" })).toBe("already_there");
    expect(code({ kind: "add", accountId: checking, date: "2026-13-02", amount: -5, payee: "X", reason: "x" })).toBe("invalid");
    expect(code({ kind: "add", accountId: checking, date: "2026-07-02", amount: -5, payee: "X", categoryId: "nope", reason: "x" })).toBe("bad_category");
    const reconciled = (id: string) => q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", id);
    reconciled(b);
    expect(code(dup(a, b))).toBe("reconciled");
    expect(code(dup(b, a))).toBeUndefined();
  });

  it("skips what is kept apart, open already, in another fix or dismissed", () => {
    const { L, checking } = setup();
    const a = type(L, checking, "2026-03-01", -1000, "A");
    const b = type(L, checking, "2026-03-01", -1000, "B");
    const c = type(L, checking, "2026-03-02", -1000, "C");
    const [first] = suggest(L, dup(a, b));
    expect(suggest(L, dup(b, a))[0]).toMatchObject({ status: "already_suggested", id: (first as { id: string }).id });
    expect(suggest(L, dup(a, c))[0]).toMatchObject({ code: "in_another_fix" });
    L.execute({ type: "dismissProposals", ids: [(first as { id: string }).id] } as Command);
    expect(suggest(L, dup(a, b))[0]).toMatchObject({ code: "dismissed_before" });
    q.run(L.db, "INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, status, created_at) VALUES ('k', 'duplicate', ?, ?, 1, 'rejected', '2026-12-10')", a, c);
    expect(suggest(L, dup(a, c))[0]).toMatchObject({ code: "kept_apart" });
  });

  it("refuses a pair whose other sides don't look alike, or that would lose a memo", () => {
    const s = setup();
    const { L, checking, card } = s;
    const t = doubled(s);
    const peer = q.get(L.db, "SELECT version FROM transactions WHERE id = ?", t.in2)!;
    L.execute({ type: "setMemo", id: t.in2, version: peer.version, memo: "kept" } as Command);
    expect(suggest(L, dup(t.out1, t.out2))[0]).toMatchObject({ code: "refused", message: expect.stringContaining("other way round") });
    expect(suggest(L, dup(t.out2, t.out1))[0]).toMatchObject({ status: "created" });
    q.run(L.db, "UPDATE transactions SET date = '2026-04-20' WHERE id = ?", t.in1);
    L.execute({ type: "dismissProposals", ids: open(L).fixes.map((f) => f.id) } as Command);
    const out3 = type(L, checking, "2026-03-07", -50000, "Third");
    const in3 = type(L, card, "2026-04-25", 50000, "Third in");
    link(L, out3, in3);
    expect(suggest(L, dup(t.out1, out3))[0]).toMatchObject({ code: "refused", message: expect.stringContaining("don't look like copies") });
  });

  it("writes nothing when a pair was reconciled, a total differs or a fix is out of date", () => {
    const s = setup();
    const { L, checking } = s;
    const t = doubled(s);
    const [r] = suggest(L, dup(t.out1, t.out2));
    const id = (r as { id: string }).id;
    const good = open(L);
    const version = good.fixes[0]!.version;
    const expected = good.accounts.map((a) => ({ accountId: a.accountId, total: a.after.total }));
    const run = (exp = expected) => L.execute({ type: "applyFixes", fixes: [{ id, version }], expected: exp } as Command);
    const before = state(L);
    expect(() => run(expected.map((e) => ({ ...e, total: e.total + 1 })))).toThrow(/changed since/);
    expect(() => run([expected[0]!])).toThrow(/changed since/);
    expect(state(L)).toBe(before);
    q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", t.in2);
    const locked = state(L);
    expect(() => run()).toThrow(/changed since/);
    expect(state(L)).toBe(locked);
    expect(open(L).fixes[0]!.stale).toBeTruthy();
    expect(rows(L, checking)).toHaveLength(2);
    q.run(L.db, "UPDATE transactions SET cleared = 'uncleared', deleted = 1 WHERE id = ?", t.out1);
    expect(open(L).fixes[0]!.stale).toBe("a transaction is gone");
    expect(() => run()).toThrow(/changed since/);
  });

  it("leaves a fix alone when its row is approved, and doesn't accept it like a guess", () => {
    const { L, checking } = setup();
    const a = type(L, checking, "2026-03-01", -1000, "A");
    const b = type(L, checking, "2026-03-01", -1000, "B");
    const [r] = suggest(L, dup(a, b));
    const id = (r as { id: string }).id;
    expect(() => L.execute({ type: "acceptProposal", id, version: 1 } as Command)).toThrow(/Reconcile/);
    const t = q.get(L.db, "SELECT version FROM transactions WHERE id = ?", b)!;
    L.execute({ type: "unapprove", id: b, version: t.version } as Command);
    L.execute({ type: "approve", id: b, version: (t.version as number) + 1 } as Command);
    expect(L.listProposals({})).toHaveLength(1);
  });

  it("won't remove a pair whose other sides were listed together or kept apart, from either side", () => {
    const { L, checking, card } = setup();
    load(L, "simplefin:a", card, [row("c1", "2026-03-05", 50000, "PAYMENT RECEIVED"), row("c2", "2026-03-05", 50000, "PAYMENT RECEIVED")]);
    const [in1, in2] = rows(L, card).map((t) => t.id as string);
    const out1 = type(L, checking, "2026-03-05", -50000, "Blue Card");
    const out2 = type(L, checking, "2026-03-05", -50000, "Blue Card copy");
    link(L, out1, in1!);
    link(L, out2, in2!);
    expect(suggest(L, dup(out1, out2))[0]).toMatchObject({ code: "same_import" });
    const k = setup();
    const t = doubled(k);
    q.run(k.L.db, "INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, status, created_at) VALUES ('k', 'duplicate', ?, ?, 1, 'rejected', '2026-12-10')", t.in1, t.in2);
    expect(suggest(k.L, dup(t.out1, t.out2))[0]).toMatchObject({ code: "kept_apart" });
  });

  it("remembers a dismissed pair from its other side", () => {
    const s = setup();
    const t = doubled(s);
    const [r] = suggest(s.L, dup(t.out1, t.out2));
    s.L.execute({ type: "dismissProposals", ids: [(r as { id: string }).id] } as Command);
    expect(suggest(s.L, dup(t.in1, t.in2))[0]).toMatchObject({ code: "dismissed_before" });
  });

  it("lets a new fix in once the row an open one removes is deleted by hand", () => {
    const { L, checking } = setup();
    const a = type(L, checking, "2026-03-01", -1000, "A");
    const b = type(L, checking, "2026-03-01", -1000, "B");
    const c = type(L, checking, "2026-03-01", -1000, "C");
    suggest(L, dup(a, b));
    L.execute({ type: "deleteManualTransaction", id: b, version: L.getTransaction(b)!.version } as Command);
    expect(suggest(L, dup(a, c))[0]).toMatchObject({ status: "created" });
  });

  it("goes with a row the person's undo takes back, and returns with a redo", () => {
    const { L, checking } = setup();
    const a = type(L, checking, "2026-03-01", -1000, "A");
    const added = L.execute({ type: "addTransaction", accountId: checking, date: "2026-03-01", amount: -1000, payee: "B" } as Command);
    const b = (added.result as { id: string }).id;
    suggest(L, dup(a, b));
    const undone = L.execute({ type: "undoAction", actionId: added.actionId } as Command);
    expect(L.listProposals({ status: "all" })).toEqual([]);
    L.execute({ type: "undoAction", actionId: undone.actionId } as Command);
    expect(L.listProposals({})).toHaveLength(1);
  });

  it("still loads when two open fixes come to want the same row, and counts only one of them", () => {
    const { L, checking } = setup();
    const a = type(L, checking, "2026-03-01", -1000, "A");
    const b = type(L, checking, "2026-03-01", -1000, "B");
    const c = type(L, checking, "2026-03-01", -1000, "C");
    suggest(L, dup(a, b));
    const gone = L.execute({ type: "deleteManualTransaction", id: a, version: L.getTransaction(a)!.version } as Command);
    expect(suggest(L, dup(c, b))[0]).toMatchObject({ status: "created" });
    L.execute({ type: "undoAction", actionId: gone.actionId } as Command);
    const f = open(L);
    expect(f.fixes.map((x) => !!x.stale)).toEqual([false, true]);
    expect(f.accounts[0]!.after.total).toBe(-2000);
    const usable = f.fixes.filter((x) => !x.stale).map((x) => ({ id: x.id, version: x.version }));
    L.execute({ type: "applyFixes", fixes: usable, expected: f.accounts.map((x) => ({ accountId: x.accountId, total: x.after.total })) } as Command);
    expect(rows(L, checking).map((t) => t.id)).toEqual([a, c]);
  });

  it("won't let the typing of a kept row be undone once its fix removed the other copy", () => {
    const { L, checking } = setup();
    const added = L.execute({ type: "addTransaction", accountId: checking, date: "2026-03-01", amount: -1000, payee: "A" } as Command);
    const b = type(L, checking, "2026-03-01", -1000, "B");
    suggest(L, dup((added.result as { id: string }).id, b));
    apply(L);
    expect(() => L.execute({ type: "undoAction", actionId: added.actionId } as Command)).toThrow(/changed since/);
    expect(rows(L, checking)).toHaveLength(1);
  });

  it("drops an open add with its deleted account", () => {
    const { L, checking, card } = setup();
    suggest(L, { kind: "add", accountId: checking, date: "2026-03-09", amount: -700, payee: "Water", reason: "x" });
    L.execute({ type: "deleteAccount", id: checking, version: L.getAccount(checking)!.version, confirm: "Everyday Checking" } as Command);
    expect(L.listProposals({ status: "all" })).toEqual([]);
    expect(open(L)).toEqual({ fixes: [], accounts: [] });
    expect(suggest(L, { kind: "add", accountId: card, date: "2026-03-09", amount: -700, payee: "Water", reason: "x" })[0]).toMatchObject({ status: "created" });
  });

  it("brings two doubled imports into line with the bank, and importing again changes nothing", () => {
    const { L, checking, card } = setup();
    const feed = [row("1", "2026-03-05", -50000, "PAYMENT TO BLUE CARD")];
    const feedCard = [row("2", "2026-03-05", 50000, "PAYMENT THANK YOU")];
    load(L, "simplefin:a", checking, feed, -50000);
    load(L, "simplefin:a", card, feedCard, 50000);
    const out2 = type(L, checking, "2026-03-07", -50000, "Copy");
    const in2 = type(L, card, "2026-03-07", 50000, "Copy in");
    link(L, out2, in2);
    const [out1, in1] = [byText(L, "PAYMENT TO BLUE CARD").id as string, byText(L, "PAYMENT THANK YOU").id as string];
    if (!byText(L, "PAYMENT TO BLUE CARD").transfer_peer_id) link(L, out1, in1);
    expect(suggest(L, dup(out1, out2))[0]).toMatchObject({ status: "created" });
    apply(L);
    const agree = () => [checking, card].map((id) => L.reconcileReport(id).check.agrees);
    expect(agree()).toEqual([true, true]);
    load(L, "simplefin:a", checking, feed, -50000);
    load(L, "simplefin:a", card, feedCard, 50000);
    expect([rows(L, checking).length, rows(L, card).length]).toEqual([1, 1]);
  });

  it("adds the difference so a statement adds up, and undoes", () => {
    const { L, checking } = setup();
    type(L, checking, "2026-03-01", -1000, "A");
    suggest(L, { kind: "add", accountId: checking, date: "2026-03-31", amount: -250, payee: "Adjustment", reason: "Statement difference" });
    const { actionId } = apply(L);
    expect(L.statementCheck(checking, "2026-03-31", -1250).status).toBe("adds_up");
    L.execute({ type: "undoAction", actionId } as Command);
    expect(L.statementCheck(checking, "2026-03-31", -1250).status).toBe("off");
    expect(L.listProposals({})).toHaveLength(1);
  });

  it("skips pending rows, starting balances and more than the limit", () => {
    const { L, checking } = setup();
    L.db.exec("UPDATE accounts SET starting_balance_from = NULL");
    L.execute({ type: "createAccount", name: "Jar", startingBalance: 100, startingDate: "2026-01-01" } as Command);
    load(L, "simplefin:a", checking, [{ ...row("p", "2026-03-01", -800, "HOLD"), pending: true }]);
    const start = q.get(L.db, "SELECT id FROM transactions WHERE is_starting_balance = 1");
    const held = byText(L, "HOLD").id as string;
    expect(suggest(L, { kind: "cleared", transactionId: held, reason: "x" })[0]).toMatchObject({ code: "pending" });
    expect(start).toBeTruthy();
    expect(suggest(L, { kind: "cleared", transactionId: start!.id as string, reason: "x" })[0]).toMatchObject({ code: "starting_balance" });
    const many = Array.from({ length: PROPOSAL_LIMITS.itemsPerCall + 1 }, (_, i): FixItem => ({ kind: "add", accountId: checking, date: "2026-04-01", amount: -1 - i, payee: "x", reason: "x" }));
    expect(suggest(L, ...many).at(-1)).toMatchObject({ code: "limit_reached" });
  });

  it("leaves a fix open through an undone import", () => {
    const { L, checking } = setup();
    const a = type(L, checking, "2026-03-01", -1000, "A");
    const batch = load(L, "file:csv:a", checking, [row("1", "2026-03-02", -1000, "B COPY")]);
    suggest(L, dup(a, byText(L, "B COPY").id as string));
    L.execute({ type: "undoBatch", batchId: batch.batchId } as Command);
    expect(open(L).fixes).toEqual([]);
    expect(L.listAccounts().find((x) => x.id === checking)!.fixes).toBe(0);
  });

  it("refuses a dry run inside another transaction", () => {
    const { L } = setup();
    expect(() => L.transaction(() => L.transaction(() => 1, { dryRun: true }))).toThrow(/dry run/);
  });

  it("goes with an account that is deleted, kept row and all", () => {
    const { L, checking } = setup();
    const a = type(L, checking, "2026-03-01", -1000, "A");
    const b = type(L, checking, "2026-03-01", -1000, "B");
    suggest(L, dup(a, b));
    L.execute({ type: "deleteAccount", id: checking, version: L.getAccount(checking)!.version, confirm: "Everyday Checking" } as Command);
    expect(L.listProposals({ status: "all" })).toEqual([]);
  });

  it("says what brought each copy of a duplicate", () => {
    const { L, checking } = setup();
    load(L, "file:one", checking, [row("a", "2026-03-05", -700, "SHOP WEB PMT")]);
    const typed = type(L, checking, "2026-03-06", -700, "Shop");
    suggest(L, dup(byText(L, "SHOP WEB PMT").id as string, typed));
    const [f] = open(L).fixes;
    expect(f!.brought!.remove).toEqual([]);
    expect(f!.brought!.keep).toHaveLength(1);
  });
});

describe("delete, link, unlink and uncleared", () => {
  const get = (L: Ledger, id: string) => q.get(L.db, "SELECT * FROM transactions WHERE id = ?", id)!;
  const del = (transactionId: string): FixItem => ({ kind: "delete", transactionId, reason: "Not mine" });
  const tie = (transactionId: string, otherId: string): FixItem => ({ kind: "link", transactionId, otherId, reason: "Same money" });
  const untie = (transactionId: string): FixItem => ({ kind: "unlink", transactionId, reason: "Two separate charges" });
  const mark = (transactionId: string, to?: "cleared" | "uncleared"): FixItem => ({ kind: "cleared", transactionId, ...(to ? { to } : {}), reason: "The statement says so" });
  const code = (r: ReturnType<typeof suggest>[number]) => (r.status === "skipped" ? r.code : r.status);
  const stale = (L: Ledger) => L.listProposals({}).map((p) => p.stale);
  const kinds = (L: Ledger, id: string) => L.transactionDetail(id)!.history.map((h) => h.kind);
  it("suggests each without writing on a transaction, and Reconcile lists none of them", () => {
    const { L, checking, card } = setup();
    const gone = type(L, checking, "2026-03-01", -1000, "A");
    const out = type(L, checking, "2026-03-05", -5000, "Card payment");
    const into = type(L, card, "2026-03-05", 5000, "Payment received");
    const l1 = type(L, checking, "2026-04-05", -700, "Out");
    const l2 = type(L, card, "2026-04-05", 700, "In");
    link(L, l1, l2);
    const cleared = type(L, checking, "2026-05-01", -900, "B");
    L.execute({ type: "setCleared", id: cleared, version: get(L, cleared).version as number, cleared: "cleared" } as Command);
    const before = state(L);
    expect(suggest(L, del(gone), tie(out, into), untie(l1), mark(cleared, "uncleared")).map(code)).toEqual(["created", "created", "created", "created"]);
    expect(state(L)).toBe(before);
    expect(stale(L)).toEqual([null, null, null, null]);
    expect(L.fixesFor(null)).toEqual({ fixes: [], accounts: [] });
    expect(L.listAccounts().map((a) => a.fixes)).toEqual([0, 0]);
    expect(L.reviewQueue().proposals).toEqual([]);
    expect(L.reviewCounts().proposals).toBe(0);
    expect(kinds(L, gone)).toContain("proposed");
    expect(kinds(L, l2)).toContain("proposed");
  });

  it("refuses what the commands would refuse", () => {
    const { L, checking, card } = setup();
    const a = type(L, checking, "2026-03-01", -1000, "A");
    const b = type(L, card, "2026-03-01", 2000, "B");
    const locked = type(L, checking, "2026-03-02", -300, "C");
    L.execute({ type: "setCleared", id: locked, version: get(L, locked).version as number, cleared: "cleared" } as Command);
    L.execute({ type: "reconcile", accountId: checking, throughDate: "2026-03-31", balance: -300 } as Command);
    const start = type(L, checking, "2026-04-01", -100, "D");
    const results = suggest(L, del(locked), tie(a, b), tie(a, a), untie(a), mark(start, "uncleared"), del("nope"));
    expect(results.map(code)).toEqual(["reconciled", "refused", "invalid", "refused", "no_difference", "not_found"]);
  });

  it("takes a deleted pending row, and no other fix on a row that would be removed", () => {
    const { L, checking, card } = setup();
    load(L, "test:bank", checking, [{ ...row("p", "2026-03-01", -100, "PENDING SHOP"), pending: true }]);
    expect(suggest(L, del(byText(L, "PENDING SHOP").id as string)).map(code)).toEqual(["created"]);
    const out = type(L, checking, "2026-03-05", -5000, "Card payment");
    const into = type(L, card, "2026-03-05", 5000, "Payment received");
    expect(suggest(L, del(out)).map(code)).toEqual(["created"]);
    expect(suggest(L, tie(out, into), mark(out, "cleared")).map(code)).toEqual(["in_another_fix", "in_another_fix"]);
    // The other way round: a removal of a row that another fix is on.
    expect(suggest(L, mark(into, "cleared"), del(into)).map(code)).toEqual(["created", "in_another_fix"]);
  });

  it("lets one row have one open fix of each kind", () => {
    const { L, checking, card } = setup();
    const out = type(L, checking, "2026-03-05", -5000, "Card payment");
    const into = type(L, card, "2026-03-05", 5000, "Payment received");
    const other = type(L, card, "2026-03-06", 5000, "Another");
    expect(suggest(L, tie(out, into), mark(out, "cleared"), tie(out, other)).map(code)).toEqual(["created", "created", "in_another_fix"]);
    expect(suggest(L, tie(into, out)).map(code)).toEqual(["already_suggested"]);
    // The row a duplicate keeps takes other fixes.
    const keep = type(L, checking, "2026-06-01", -100, "K");
    const drop = type(L, checking, "2026-06-01", -100, "K2");
    expect(suggest(L, dup(keep, drop), mark(keep, "cleared"), mark(drop, "cleared"), del(keep)).map(code)).toEqual(["created", "created", "in_another_fix", "in_another_fix"]);
  });

  it("goes out of date when the rows change", () => {
    const { L, checking, card } = setup();
    const a = type(L, checking, "2026-03-01", -1000, "A");
    const l1 = type(L, checking, "2026-04-05", -700, "Out");
    const l2 = type(L, card, "2026-04-05", 700, "In");
    link(L, l1, l2);
    const c = type(L, checking, "2026-05-01", -900, "B");
    L.execute({ type: "setCleared", id: c, version: get(L, c).version as number, cleared: "cleared" } as Command);
    suggest(L, del(a), untie(l1), mark(c, "uncleared"));
    L.execute({ type: "setCleared", id: a, version: get(L, a).version as number, cleared: "cleared" } as Command);
    L.execute({ type: "reconcile", accountId: checking, throughDate: "2026-03-31", balance: -1000 } as Command);
    L.execute({ type: "unlinkTransfer", id: l1 } as Command);
    L.execute({ type: "setCleared", id: c, version: get(L, c).version as number, cleared: "uncleared" } as Command);
    expect(stale(L).every((s) => s !== null)).toBe(true);
  });

  it("goes with its row when the change that added it is undone", () => {
    const { L, checking, card } = setup();
    const out = type(L, checking, "2026-03-05", -5000, "Card payment");
    const made = L.execute({ type: "addTransaction", accountId: card, date: "2026-03-05", amount: 5000, payee: "Payment" } as Command);
    const into = (made.result as { id: string }).id;
    suggest(L, tie(out, into), del(into));
    L.execute({ type: "undoAction", actionId: made.actionId } as Command);
    expect(L.listProposals({})).toEqual([]);
  });

  it("goes with its account", () => {
    const { L, checking, card } = setup();
    const out = type(L, checking, "2026-03-05", -5000, "Card payment");
    const into = type(L, card, "2026-03-05", 5000, "Payment received");
    suggest(L, tie(out, into), del(into));
    const a = L.getAccount(card)!;
    L.execute({ type: "deleteAccount", id: card, version: a.version, confirm: a.name } as Command);
    expect(L.listProposals({})).toEqual([]);
  });

  describe("applied", () => {
    const posted = (L: Ledger, accountId: string) => q.get(L.db, "SELECT COALESCE(SUM(amount), 0) AS n FROM transactions WHERE account_id = ? AND deleted = 0 AND pending = 0", accountId)!.n as number;
    const pick = (L: Ledger, ...ids: string[]) => ids.map((id) => q.get(L.db, "SELECT deleted, cleared, approved, transfer_peer_id AS peer FROM transactions WHERE id = ?", id)!);
    /** Applies every open suggestion as the person would, then undoes and redoes it, reading the rows after each. */
    const roundTrip = (L: Ledger, accounts: string[], totals: number[], read: () => unknown) => {
      const before = read();
      const fixes = L.listProposals({}).map((p) => ({ id: p.id, version: p.version }));
      const done = L.execute({ type: "applyFixes", fixes, expected: accounts.map((accountId, i) => ({ accountId, total: totals[i]! })) } as Command);
      const after = read();
      expect(L.listProposals({})).toEqual([]);
      const undone = L.execute({ type: "undoAction", actionId: done.actionId } as Command);
      expect(read()).toEqual(before);
      expect(L.listProposals({}).map((p) => p.stale)).toEqual(fixes.map(() => null));
      L.execute({ type: "undoAction", actionId: undone.actionId } as Command);
      expect(read()).toEqual(after);
      expect(L.listProposals({})).toEqual([]);
      return after;
    };

    it("deletes a row", () => {
      const { L, checking } = setup();
      const gone = type(L, checking, "2026-03-01", -1000, "A");
      type(L, checking, "2026-03-02", -500, "B");
      suggest(L, del(gone));
      expect(roundTrip(L, [checking], [-500], () => pick(L, gone))).toMatchObject([{ deleted: 1 }]);
    });

    it("links two rows as a transfer, approving neither", () => {
      const { L, checking, card } = setup();
      load(L, "test:bank", checking, [row("1", "2026-03-05", -5000, "PAY CARD")]);
      load(L, "test:bank", card, [row("2", "2026-03-20", 5000, "THANK YOU")]);
      const [out, into] = [byText(L, "PAY CARD").id as string, byText(L, "THANK YOU").id as string];
      expect(pick(L, out, into)).toMatchObject([{ peer: null }, { peer: null }]);
      expect(suggest(L, tie(out, into)).map(code)).toEqual(["created"]);
      expect(roundTrip(L, [checking, card], [-5000, 5000], () => pick(L, out, into))).toMatchObject([
        { peer: into, approved: 0 },
        { peer: out, approved: 0 },
      ]);
    });

    it("unlinks a transfer", () => {
      const { L, checking, card } = setup();
      const out = type(L, checking, "2026-03-05", -5000, "Out");
      const into = type(L, card, "2026-03-05", 5000, "In");
      link(L, out, into);
      suggest(L, untie(out));
      expect(roundTrip(L, [checking, card], [-5000, 5000], () => pick(L, out, into))).toMatchObject([{ peer: null }, { peer: null }]);
    });

    it("takes the cleared mark off", () => {
      const { L, checking } = setup();
      const c = type(L, checking, "2026-05-01", -900, "B");
      L.execute({ type: "setCleared", id: c, version: get(L, c).version as number, cleared: "cleared" } as Command);
      suggest(L, mark(c, "uncleared"));
      expect(roundTrip(L, [checking], [posted(L, checking)], () => pick(L, c))).toMatchObject([{ cleared: "uncleared" }]);
    });
  });
});
