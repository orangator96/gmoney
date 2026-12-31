import { beforeEach, describe, expect, it } from "vitest";
import { countedInStartingBalance, recomputeStartingBalance } from "../src/starting-balance.ts";
import { ConflictError, fileSource, Ledger, openDb, q, type Command, type ImportTx, type MoveRefusal } from "../src/index.ts";

let L: Ledger;
let from: string;
let to: string;

const run = (cmd: Command) => L.execute(cmd);
const account = (name: string, extra: Record<string, unknown> = {}) => (run({ type: "createAccount", name, ...extra } as Command).result as { id: string }).id;
type R = [date: string, amount: number, description: string, id?: string | null, pending?: boolean];
const txs = (rows: R[]): ImportTx[] => rows.map(([date, amount, description, id, pending]) => ({ externalId: id ?? null, date, amount, description, pending: !!pending }));
const file = (accountId: string, rows: R[], extra: { balance?: number; balanceDate?: string; format?: string } = {}) =>
  L.importBatch({ source: fileSource(extra.format ?? "ofx", accountId), accounts: [{ accountId, transactions: txs(rows), balance: extra.balance, balanceDate: extra.balanceDate }] });
const sync = (accountId: string, rows: R[], balance?: number, balanceDate?: string) =>
  L.importBatch({ source: "simplefin:x", accounts: [{ accountId, transactions: txs(rows), balance, balanceDate }] });
const type = (accountId: string, date: string, amount: number, payee: string, extra: Record<string, unknown> = {}) =>
  (run({ type: "addTransaction", accountId, date, amount, payee, ...extra } as Command).result as { id: string }).id;
const get = (id: string) => L.getTransaction(id)!;
/** The stored row, with its payee's name. */
const stored = (id: string) => q.get(L.db, "SELECT t.*, p.name AS payee FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id WHERE t.id = ?", id)!;
const rows = (accountId: string) => L.listTransactions({ accountId }).filter((t) => !t.is_starting_balance);
const only = (accountId: string) => {
  expect(rows(accountId)).toHaveLength(1);
  return rows(accountId)[0]!;
};
const balance = (accountId: string) => q.get(L.db, "SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE account_id = ? AND deleted = 0", accountId)!.s as number;
const total = () => q.get(L.db, "SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE deleted = 0")!.s as number;
const at = (ids: string[]) => ids.map((id) => ({ id, version: get(id).version as number }));
const move = (ids: string[], accountId = to) => L.execute({ type: "moveTransactions", rows: at(ids), accountId });
const moved = (ids: string[], accountId = to) => move(ids, accountId).result as { moved: number; possibleDuplicates: number };
const undo = (actionId: string) => L.execute({ type: "undoAction", actionId });
const why = (id: string, accountId: string | null = to): MoveRefusal | null => L.previewMove([id], accountId).refused[0]?.reason ?? null;
const questions = () => q.all(L.db, "SELECT * FROM match_suggestions WHERE status = 'open' AND kind = 'duplicate'");
const merge = () => run({ type: "acceptSuggestion", suggestionId: questions()[0]!.id });
const version = (id: string) => get(id).version as number;
const records = (id: string) => q.all(L.db, "SELECT * FROM imported_records WHERE transaction_id = ? ORDER BY rowid", id);
const food = () => q.get(L.db, "SELECT id FROM categories WHERE role IS NULL LIMIT 1")!.id as string;
const approve = (id: string) => run({ type: "approve", id, version: version(id) });
const categorize = (id: string) => run({ type: "categorize", id, version: version(id), categoryId: food() });

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  run({ type: "applyCategoryScheme", schemeId: "simple", mode: "replace" });
  from = account("Everyday Checking");
  to = account("Riverstone Savings", { accountType: "savings" });
});

describe("what a move does", () => {
  it("moves a typed row with everything said about it, uncleared, as one action", () => {
    const id = type(from, "2026-12-03", -450, "Kiosk", { categoryId: food(), memo: "lunch", cleared: "cleared" });
    const before = total();
    expect(moved([id])).toEqual({ moved: 1, possibleDuplicates: 0 });
    expect(stored(id)).toMatchObject({ account_id: to, payee: "Kiosk", category_id: food(), category_source: "user", memo: "lunch", approved: 1, cleared: "uncleared", user_touched: 1 });
    expect([balance(from), balance(to), total()]).toEqual([0, -450, before]);
    expect(L.transactionDetail(id)!.history.at(-1)).toMatchObject({ kind: "moved", from: "Everyday Checking", to: "Riverstone Savings" });
  });

  it("refiles a file row's records without touching what the file sent, and it stays cleared", () => {
    file(from, [["2026-12-03", -900, "CAFE", "a1"]]);
    const id = only(from).id;
    const was = records(id)[0]!;
    moved([id]);
    const now = records(id)[0]!;
    expect(now).toMatchObject({ account_id: to, source: fileSource("ofx", to), external_id: "a1", date: was.date, amount: was.amount, description: was.description, raw: was.raw });
    expect(now.fingerprint).not.toBe(was.fingerprint);
    expect(get(id).cleared).toBe("cleared");
    // The same file, into the right account: nothing new. Into the old one: its own row, the moved one left alone.
    expect(file(to, [["2026-12-03", -900, "CAFE", "a1"]]).created).toBe(0);
    expect(file(from, [["2026-12-03", -900, "CAFE", "a1"]]).created).toBe(1);
    expect(rows(to).map((t) => t.id)).toEqual([id]);
    expect(rows(from)).toHaveLength(1);
  });

  it("numbers identical rows without ids afresh, moved together or one at a time", () => {
    const two: R[] = [["2026-12-03", -300, "PARKING"], ["2026-12-03", -300, "PARKING"]];
    file(from, two, { format: "csv" });
    const [a, b] = rows(from).map((t) => t.id);
    moved([a!, b!]);
    expect(file(to, two, { format: "csv" }).created).toBe(0);
    expect(rows(to)).toHaveLength(2);

    // One at a time: the first is then a row the user did something to, so the second stays, with the reason.
    const other = account("Cash");
    moved([a!], other);
    expect(why(b!, other)).toBe("already_there");
  });

  it("gives a row without an id the next free number when the account already has its fingerprint", () => {
    file(to, [["2026-12-03", -300, "PARKING"]], { format: "csv" });
    file(from, [["2026-12-03", -300, "PARKING"]], { format: "csv" });
    const id = only(from).id;
    expect(moved([id]).possibleDuplicates).toBe(1);
    const prints = rows(to).flatMap((t) => records(t.id)).map((r) => r.fingerprint);
    expect(new Set(prints).size).toBe(2);
    expect(file(to, [["2026-12-03", -300, "PARKING"], ["2026-12-03", -300, "PARKING"]], { format: "csv" }).created).toBe(0);
  });

  it("keeps a split, an approval and an accepted order", () => {
    const id = type(from, "2026-12-03", -1000, "Market");
    run({ type: "split", id, version: version(id), splits: [{ categoryId: food(), amount: -400, memo: "one" }, { categoryId: null, amount: -600 }] });
    q.run(L.db, "INSERT INTO retail_charges (id, retailer, kind, date, amount, state, transaction_id, created_at, updated_at) VALUES ('c1', 'amazon', 'matched', '2026-12-03', -1000, 'accepted', ?, '', '')", id);
    moved([id]);
    expect(stored(id)).toMatchObject({ account_id: to, approved: 1, category_source: "user" });
    expect(q.all(L.db, "SELECT * FROM splits WHERE transaction_id = ?", id)).toHaveLength(2);
    expect(q.get(L.db, "SELECT state FROM retail_charges WHERE transaction_id = ?", id)!.state).toBe("accepted");
  });

  it("previews what the move then does, writing nothing", () => {
    const a = type(from, "2026-12-03", -450, "Kiosk");
    const b = type(from, "2026-12-04", -100, "Parking");
    run({ type: "setCleared", id: b, version: version(b), cleared: "cleared" });
    q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", b);
    const seq = L.latestSeq();
    const p = L.previewMove([a, b], to);
    expect(p).toEqual({
      rows: [{ id: a, version: version(a) }],
      refused: [{ id: b, reason: "reconciled" }],
      possibleDuplicates: 0,
      accounts: [
        { id: from, name: "Everyday Checking", before: -550, after: -100 },
        { id: to, name: "Riverstone Savings", before: 0, after: -450 },
      ],
    });
    expect([L.latestSeq(), get(a).account_id]).toEqual([seq, from]);
    expect(L.previewMove([a, b], null)).toMatchObject({ rows: [{ id: a }], refused: [{ id: b }], accounts: [] });
  });

  it("refuses the whole command for a stale version, a row that can't move, or an account it can't go to", () => {
    const a = type(from, "2026-12-03", -450, "Kiosk");
    const b = type(from, "2026-12-04", -100, "Parking");
    expect(() => run({ type: "moveTransactions", rows: [{ id: a, version: version(a) - 1 }], accountId: to })).toThrow(ConflictError);
    q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", b);
    expect(() => move([a, b])).toThrow("Reconciled");
    expect(get(a).account_id).toBe(from);
    expect(() => move([a], from)).toThrow(/Already in that account/);
    expect(() => move([a], "nope")).toThrow(/Unknown account/);
    expect(() => move([a], account("Brokerage", { accountType: "investment" }))).toThrow(/tracking/);
    const shut = account("Old Savings");
    run({ type: "updateAccount", id: shut, version: L.getAccount(shut)!.version as number, closed: true });
    expect(() => move([a], shut)).toThrow(/closed/);
    expect(() => move([a, a])).toThrow(/twice/);
    expect(() => move([])).toThrow(/Choose/);
  });
});

describe("rows that stay", () => {
  it("synced, from a history, reconciled, pending, starting balance", () => {
    sync(from, [["2026-12-03", -900, "CAFE", "s1"], ["2026-12-04", -100, "GAS", "s2", true]], 5000, "2026-12-03");
    const [pending, posted] = rows(from);
    expect([why(posted!.id), why(pending!.id)]).toEqual(["synced", "synced"]);
    const opening = L.listTransactions({ accountId: from }).find((t) => t.is_starting_balance)!;
    expect(why(opening.id)).toBe("starting_balance");

    file(from, [["2026-12-05", -200, "BAKERY", "f1", true]]);
    expect(why(rows(from)[0]!.id)).toBe("pending");

    const h = type(from, "2026-12-06", -700, "Florist");
    q.run(L.db, "INSERT INTO imported_records (id, source, account_id, fingerprint, date, amount, pending, transaction_id, first_seen_at, last_seen_at) VALUES ('h1', ?, ?, 'x', '2026-12-06', -700, 0, ?, '', '')", `history:ynab:${from}`, from, h);
    expect(why(h)).toBe("history");
  });

  it("a linked transfer, either side, and one gmoney added even after it is unlinked", () => {
    const a = type(from, "2026-12-03", -5000, "To savings");
    run({ type: "markTransfer", id: a, version: version(a), accountId: to });
    const added = rows(to)[0]!.id;
    const other = account("Cash");
    expect([why(a, other), why(added, other)]).toEqual(["linked", "linked"]);
    run({ type: "unlinkTransfer", id: a });
    expect([why(a, other), why(added, other)]).toEqual([null, "linked"]);
  });

  it("counted in the starting balance", () => {
    const before = type(from, "2026-12-01", -100, "Typed before");
    file(from, [["2026-12-02", -900, "CAFE", "f1"]], { balance: 4000, balanceDate: "2026-12-02" });
    const after = type(from, "2026-12-03", -450, "Typed after");
    const imported = rows(from).find((t) => t.amount === -900)!.id;
    expect([why(before), why(imported), why(after)]).toEqual(["counted", "counted", null]);
    const total0 = total();
    moved([after]);
    expect(total()).toBe(total0);
  });

  it("not counted when dated after the day the bank's balance reached, though it was already there", () => {
    file(from, [["2026-12-01", -1000, "CAFE", "f1"], ["2026-12-10", -4520, "PINE MARKET", "f2"]]);
    sync(from, [["2026-12-01", -1000, "CAFE", "s1"]], 100000, "2026-12-05");
    const early = rows(from).find((t) => t.amount === -1000)!.id;
    const late = rows(from).find((t) => t.amount === -4520)!.id;
    // The synced row was counted too, but being synced is the reason given first.
    expect([why(early), why(late)]).toEqual(["synced", null]);
    expect(countedInStartingBalance(L.db, get(early))).toBe(true);
    expect(balance(from)).toBe(95480);
    const action = move([late]).actionId;
    expect([balance(from), balance(to)]).toEqual([100000, -4520]);
    undo(action);
    expect([balance(from), balance(to)]).toEqual([95480, 0]);
  });

  it("merged: one another row went into, and one that was part of another row", () => {
    file(from, [["2026-12-03", -900, "CAFE", "f1"]]);
    const bank = only(from).id;
    const hand = type(from, "2026-12-03", -950, "Cafe");
    run({ type: "useBankAmount", handId: hand, handVersion: version(hand), bankId: bank, bankVersion: version(bank) });
    expect(why(bank)).toBe("merged");
    const rec = records(bank)[0]!;
    q.run(L.db, "DELETE FROM events WHERE type = 'transaction.merged'");
    L.transaction(() => L.updateRow("imported_records", rec.id, { transaction_id: bank }, "record.relinked"));
    L.transaction(() => L.appendEvent("record.relinked", "imported_records", rec.id, { undo: { table: "imported_records", op: "update", id: rec.id, before: { transaction_id: hand } } }));
    expect(why(bank)).toBe("merged");
  });

  it("a row that took the place of one the opening balance counted", () => {
    file(from, [["2026-12-02", -900, "CAFE", "f1"]], { balance: 5000, balanceDate: "2026-12-02" });
    const counted = only(from).id;
    file(from, [["2026-12-03", -900, "CAFE", "f2"]], { format: "csv" });
    expect(rows(from)).toHaveLength(1);
    const split = (run({ type: "unmatch", recordId: records(counted).find((r) => r.source === fileSource("csv", from))!.id as string }).result as { id: string }).id;
    expect(why(split)).toBe("merged");
  });

  it("an open duplicate question", () => {
    sync(from, [["2026-12-03", -900, "CAFE", "s1"]]);
    file(from, [["2026-12-05", -900, "SOMEWHERE ELSE", "f1"]]);
    const asked = questions()[0]!;
    expect(why(asked.transaction_id)).toBe("question");
  });

  it("an id the new account already has, live or from an undone import", () => {
    file(from, [["2026-12-03", -900, "CAFE", "same"]]);
    const id = only(from).id;
    file(to, [["2026-11-01", -100, "OTHER", "same"]]);
    expect(why(id)).toBe("already_there");
    L.undoLastImport();
    expect(why(id)).toBe("undone_there");
  });

  it("two rows of one move that bring the same id", () => {
    const third = account("Cash");
    file(from, [["2026-12-03", -900, "CAFE", "same"]]);
    file(third, [["2026-11-03", -100, "OTHER", "same"]]);
    const p = L.previewMove([only(from).id, only(third).id], to);
    expect([p.rows.length, p.refused.map((r) => r.reason)]).toEqual([1, ["already_there"]]);
    expect(() => move([only(from).id, only(third).id])).toThrow(/Already/);
  });

  it("moves the others of a mixed selection", () => {
    const a = type(from, "2026-12-03", -450, "Kiosk");
    sync(from, [["2026-11-20", -900, "CAFE", "s1"]]);
    const synced = rows(from).find((t) => t.amount === -900)!.id;
    const p = L.previewMove([a, synced], to);
    expect(p.rows.map((r) => r.id)).toEqual([a]);
    expect(p.refused).toEqual([{ id: synced, reason: "synced" }]);
    L.execute({ type: "moveTransactions", rows: p.rows, accountId: to });
    expect([rows(to).length, rows(from).length]).toEqual([1, 1]);
  });
});

/** Every line of the duplicates table: which row is kept, and that Merge loses nothing of either. */
describe("duplicates", () => {
  const handled = (id: string) => {
    approve(id);
    run({ type: "setMemo", id, version: version(id), memo: "mine" });
  };
  const typedThere = () => type(to, "2026-12-03", -900, "Cafe", {});
  const fileThere = (pending = false) => {
    file(to, [["2026-12-04", -900, "CAFE DOWNTOWN", "t1", pending]]);
    return rows(to).find((t) => t.bank_description === "CAFE DOWNTOWN")!.id;
  };
  const fileMoving = () => {
    file(from, [["2026-12-03", -900, "CAFE", "m1"]]);
    return only(from).id;
  };
  const kept = () => questions()[0]!.other_transaction_id as string;

  it.each([["typed"], ["file"]])("%s row moved onto an untouched bank row: asked, the moved row kept with all it had", (kind) => {
    const there = fileThere();
    const id = kind === "typed" ? type(from, "2026-12-03", -900, "My cafe", { categoryId: food(), memo: "mine" }) : fileMoving();
    if (kind === "file") handled(id);
    expect(moved([id])).toEqual({ moved: 1, possibleDuplicates: 1 });
    expect(kept()).toBe(id);
    const sum = total();
    merge();
    expect(only(to).id).toBe(id);
    expect(stored(id)).toMatchObject({ memo: "mine", approved: 1, bank_description: "CAFE DOWNTOWN" });
    expect(total()).toBe(sum + 900);
    expect(get(there).deleted).toBeTruthy();
  });

  it("typed row moved onto a pending bank row: asked; a file row is refused", () => {
    fileThere(true);
    const f = fileMoving();
    expect(why(f)).toBe("already_there");
    const t = type(from, "2026-12-03", -900, "Cafe");
    moved([t]);
    expect(kept()).toBe(t);
  });

  it.each([["untouched", false], ["worked on", true]])("untouched file row moved onto a typed row, %s: asked, the typed row kept", (_, work) => {
    const there = typedThere();
    if (work) handled(there);
    const id = fileMoving();
    moved([id]);
    expect(kept()).toBe(there);
    merge();
    expect(only(to).id).toBe(there);
    expect(stored(there)).toMatchObject({ payee: "Cafe", bank_description: "CAFE", ...(work ? { memo: "mine" } : {}) });
  });

  it.each([
    ["a file row the user worked on onto a typed one", () => typedThere(), () => { const id = fileMoving(); handled(id); return id; }],
    ["a typed row onto a worked-on bank row", () => { const id = fileThere(); categorize(id); return id; }, () => type(from, "2026-12-03", -900, "Cafe")],
    ["a file row onto a reconciled bank row", () => { const id = fileThere(); q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", id); return id; }, () => fileMoving()],
    ["a file row onto a reconciled typed row", () => { const id = typedThere(); q.run(L.db, "UPDATE transactions SET cleared = 'reconciled' WHERE id = ?", id); return id; }, () => fileMoving()],
  ])("refuses %s", (_, there, moving) => {
    there();
    const id = moving();
    expect(why(id)).toBe("already_there");
  });

  it("doesn't compare two typed rows, or rows a week apart", () => {
    typedThere();
    expect(moved([type(from, "2026-12-03", -900, "Cafe")]).possibleDuplicates).toBe(0);
    expect(moved([type(from, "2026-12-20", -900, "Cafe")]).possibleDuplicates).toBe(0);
  });

  it("pairs one to one", () => {
    fileThere();
    const a = type(from, "2026-12-03", -900, "Cafe");
    const b = type(from, "2026-12-02", -900, "Cafe");
    expect(moved([a, b])).toEqual({ moved: 2, possibleDuplicates: 1 });
  });

  /** A transfer's other side waiting in a third account. */
  const otherSide = () => {
    const third = account("Cash");
    sync(third, [["2026-12-04", 900, "TRANSFER FROM SAVINGS", "z1"]]);
    return only(third).id;
  };

  it("Merge doesn't pass the dropped row's link to a row the user categorized", () => {
    const there = fileThere();
    const id = type(from, "2026-12-03", -900, "Cafe", { categoryId: food() });
    moved([id]);
    const peer = otherSide();
    run({ type: "linkTransfer", id: there, otherId: peer });
    merge();
    expect(get(id)).toMatchObject({ category_id: food(), transfer_peer_id: null });
    expect(get(peer).transfer_peer_id).toBeNull();
  });

  it("Merge doesn't pass on a link a later import made to the dropped row", () => {
    fileThere();
    const id = type(from, "2026-12-03", -900, "Cafe", { categoryId: food() });
    moved([id]);
    const there = questions()[0]!.transaction_id as string;
    const peer = account("Cash");
    sync(peer, [["2026-12-04", 900, "TRANSFER FROM SAVINGS", "z1"]]);
    if (!get(there).transfer_peer_id) run({ type: "linkTransfer", id: there, otherId: only(peer).id });
    merge();
    expect(get(id)).toMatchObject({ category_id: food(), transfer_peer_id: null });
    expect(only(peer).transfer_peer_id).toBeNull();
  });

  it("never merges a duplicate question between two accounts", () => {
    fileThere();
    const id = type(from, "2026-12-03", -900, "Cafe");
    moved([id]);
    q.run(L.db, "UPDATE transactions SET account_id = ? WHERE id = ?", from, id);
    expect(merge).toThrow(/different accounts/);
  });
});

describe("transfers", () => {
  it("pairs a moved row afresh, but never clears a category the user chose", () => {
    sync(to, []);
    const peer = account("Cash");
    sync(peer, [["2026-12-03", 2000, "TRANSFER FROM CHECKING", "p1"]]);
    file(from, [["2026-12-03", -2000, "TRANSFER TO SAVINGS", "f1"], ["2026-12-09", -100, "TRANSFER TO SAVINGS", "f2"]]);
    const id = rows(from).find((t) => t.amount === -2000)!.id;
    // Waiting or asked about in the old account.
    moved([id]);
    expect(get(id).account_id).toBe(to);
    expect(get(id).transfer_state).toBe("suggested");
    const chosen = rows(from)[0]!.id;
    categorize(chosen);
    moved([chosen]);
    expect(get(chosen).category_id).toBe(food());
  });
});

describe("learned pairs and imported histories", () => {
  it("links a moved row to its learned pair at once, and leaves one the user categorized", () => {
    const peer = account("Cash");
    file(to, [["2026-10-03", -700, "TRANSFER TO CASH", "l1"]]);
    sync(peer, [["2026-10-03", 700, "TRANSFER FROM SAVINGS", "l2"]]);
    const first = only(to).id;
    if (!get(first).transfer_peer_id) run({ type: "linkTransfer", id: first, otherId: only(peer).id });
    sync(peer, [["2026-12-03", 2000, "TRANSFER FROM SAVINGS", "p1"]]);
    file(from, [["2026-12-03", -2000, "TRANSFER TO CASH", "f1"]]);
    const id = only(from).id;
    moved([id]);
    expect(get(id).transfer_peer_id).toBe(rows(peer).find((t) => t.amount === 2000)!.id);
  });

  it("works an imported history's opening balance out again in the account a row leaves or joins", () => {
    L.importHistory({
      origin: "ynab",
      leftovers: "review",
      accounts: [{ accountId: to, startingBalance: { date: "2026-12-01", amount: 5000 }, rows: [{ date: "2026-12-05", amount: -100, payee: "Gas", memo: null, cleared: "cleared", raw: {} }] }],
    });
    const opening = balance(to);
    file(from, [["2026-11-01", -900, "CAFE", "f1"]]);
    const id = only(from).id;
    const { actionId } = move([id]);
    // Dated before the history began, so the opening balance already held it.
    expect(balance(to)).toBe(opening);
    undo(actionId);
    expect([balance(to), balance(from)]).toEqual([opening, -900]);
  });
});

describe("starting balances", () => {
  it("a file row from before the new account's history comes out of its opening balance; a typed one adds", () => {
    sync(to, [["2026-12-10", -100, "GAS", "s1"]], 10000, "2026-12-10");
    file(from, [["2026-12-01", -900, "CAFE", "f1"]]);
    const typed = type(from, "2026-12-02", -450, "Kiosk");
    const sum = total();
    moved([rows(from).find((t) => t.amount === -900)!.id]);
    expect([balance(to), total()]).toEqual([10000, sum + 900]);
    moved([typed]);
    expect(balance(to)).toBe(10000 - 450);
  });

  it("gives back what the old account's opening balance had taken out", () => {
    file(from, [["2026-12-10", -100, "GAS", "f0"]], { balance: 10000, balanceDate: "2026-12-10" });
    file(from, [["2026-11-01", -900, "CAFE", "f1"]]);
    expect(balance(from)).toBe(10000);
    moved([rows(from).find((t) => t.amount === -900)!.id]);
    expect([balance(from), balance(to)]).toEqual([10000, -900]);
  });

  it("the new account's first sync counts what was moved in, so the move can't be undone", () => {
    file(from, [["2026-12-02", -900, "CAFE", "f1"]]);
    const { actionId } = move([only(from).id]);
    sync(to, [["2026-12-02", -900, "CAFE", "s1"]], 5000, "2026-12-05");
    expect(balance(to)).toBe(5000);
    expect(why(only(to).id, from)).toBe("synced");
    expect(() => undo(actionId)).toThrow();
  });
});

describe("matching after a move", () => {
  it.each([["before"], ["after"]])("a sync of the new account matches a moved typed and file row, syncing %s", (when) => {
    const typed = type(from, "2026-12-03", -450, "Kiosk");
    file(from, [["2026-12-04", -900, "CAFE", "f1"]]);
    const filed = rows(from).find((t) => t.amount === -900)!.id;
    const bank: R[] = [["2026-12-03", -450, "KIOSK", "s1"], ["2026-12-04", -900, "CAFE", "s2"]];
    if (when === "before") sync(to, []);
    moved([typed, filed]);
    const out = sync(to, bank);
    expect(out.created).toBe(0);
    expect(rows(to).map((t) => t.id).sort()).toEqual([typed, filed].sort());
  });
});

describe("undo and redo", () => {
  const sbOf = (id: string) => q.get(L.db, "SELECT amount FROM transactions WHERE account_id = ? AND is_starting_balance = 1", id)?.amount;

  it.each([["ids", "i1"], ["no ids", null]])("takes a move back, files with %s", (_, ext) => {
    file(from, [["2026-12-10", -100, "GAS", ext]], { balance: 10000, balanceDate: "2026-12-10" });
    file(from, [["2026-11-01", -900, "CAFE", ext && "i2"]]);
    sync(to, [["2026-12-09", -5, "FEE", "s1"]], 2000, "2026-12-09");
    const id = rows(from).find((t) => t.amount === -900)!.id;
    const was = { rec: records(id)[0], sb: [sbOf(from), sbOf(to)], total: total() };
    const { actionId } = move([id]);
    undo(actionId);
    expect(get(id).account_id).toBe(from);
    expect([sbOf(from), sbOf(to), total()]).toEqual([...was.sb, was.total]);
    expect(records(id)[0]).toMatchObject({ source: was.rec!.source, fingerprint: was.rec!.fingerprint, account_id: from });
  });

  it("never redoes a move, and moving again after the file went into the right account finds it there", () => {
    file(from, [["2026-12-03", -900, "CAFE", "f1"]]);
    const id = only(from).id;
    const { actionId } = move([id]);
    const u = undo(actionId);
    expect(() => undo(u.actionId)).toThrow(/Move them again/);
    file(to, [["2026-12-03", -900, "CAFE", "f1"]]);
    expect(why(id)).toBe("already_there");
  });

  it("doesn't redo a change on a row that has since moved back", () => {
    const id = type(from, "2026-12-03", -900, "Cafe", { cleared: "cleared" });
    move([id]);
    move([id], from);
    run({ type: "setCleared", id, version: version(id), cleared: "cleared" });
    const c = run({ type: "setMemo", id, version: version(id), memo: "x" });
    const u = undo(c.actionId);
    undo(u.actionId); // still in the same account: redone
    expect(get(id).memo).toBe("x");
  });

  it("doesn't redo a reconcile once its row is back in the old account", () => {
    const id = type(from, "2026-12-03", -900, "Cafe");
    const m = move([id]);
    run({ type: "setCleared", id, version: version(id), cleared: "cleared" });
    const c = L.execute({ type: "reconcile", accountId: to, throughDate: "2026-12-03", balance: -900 });
    const u = undo(c.actionId);
    run({ type: "setCleared", id, version: version(id), cleared: "uncleared" });
    // The move's own undo compares fields: the row is as the move left it again.
    undo(m.actionId);
    expect(get(id).account_id).toBe(from);
    expect(() => undo(u.actionId)).toThrow(/another account/);
  });

  describe("refuses", () => {
    let id: string;
    let actionId: string;
    const setup = () => {
      file(from, [["2026-12-03", -900, "CAFE", "f1"]]);
      id = only(from).id;
      actionId = move([id]).actionId;
    };
    const refused = (message: RegExp) => {
      expect(() => undo(actionId)).toThrow(message);
      expect(get(id).account_id).toBe(to);
    };
    beforeEach(setup);

    it("after another source reported the row", () => {
      sync(to, [["2026-12-03", -900, "CAFE", "s1"]]);
      refused(/matched or merged/);
    });
    it("after it was reconciled", () => {
      L.execute({ type: "reconcile", accountId: to, throughDate: "2026-12-03", balance: -900 });
      refused(/reconciled/);
    });
    it("after a starting balance in either account", () => {
      sync(from, [["2026-12-08", -1, "FEE", "s9"]], 100, "2026-12-08");
      refused(/starting balance/);
    });
    it("after the old account got the same row again, by id", () => {
      file(from, [["2026-12-03", -900, "CAFE", "f1"]]);
      refused(/has this transaction again/);
    });
    it("after that import was undone again", () => {
      file(from, [["2026-12-03", -900, "CAFE", "f1"]]);
      L.undoLastImport();
      refused(/has this transaction again/);
    });
    it("after the import that brought the row was undone", () => {
      const batch = q.get(L.db, "SELECT id FROM import_batches ORDER BY rowid LIMIT 1")!.id as string;
      run({ type: "undoBatch", batchId: batch });
      // The row stays in its new account, as one a person changed does.
      expect(only(to).id).toBe(id);
      refused(/has been undone/);
    });
    it("once the old account is closed, gone or tracking", () => {
      const version = () => L.getAccount(from)!.version as number;
      run({ type: "updateAccount", id: from, version: version(), closed: true });
      refused(/closed/);
      run({ type: "updateAccount", id: from, version: version(), closed: false });
      run({ type: "updateAccount", id: from, version: version(), onBudget: false });
      refused(/tracking/);
      run({ type: "deleteAccount", id: from, version: version(), confirm: "Everyday Checking" });
      refused(/deleted/);
    });
  });

  it("the same, for a file without ids: the old account has the same fingerprint again", () => {
    file(from, [["2026-12-03", -900, "CAFE"]], { format: "csv" });
    const { actionId } = move([only(from).id]);
    file(from, [["2026-12-03", -900, "CAFE"]], { format: "csv" });
    expect(() => undo(actionId)).toThrow(/has this transaction again/);
  });

  it("doesn't undo an older unmatch once the row it was split off has moved", () => {
    file(from, [["2026-12-03", -900, "CAFE", "f1"]]);
    const x = only(from).id;
    const { actionId } = move([x]);
    sync(to, [["2026-12-03", -900, "CAFE", "s1"]]);
    const u = run({ type: "unmatch", recordId: records(x).find((r) => r.source === "simplefin:x")!.id as string });
    // The sync's record is its own row now, so the move can be taken back; the unmatch then would reach across it.
    undo(actionId);
    expect(() => undo(u.actionId)).toThrow(/moved to another account/);
    expect([balance(from), balance(to)]).toEqual([-900, -900]);
  });

  it("doesn't undo a move once one of the row's records has been split off in the new account", () => {
    file(from, [["2026-12-03", -900, "CAFE", "f1"]]);
    file(from, [["2026-12-03", -900, "CAFE", "c1"]], { format: "csv" });
    const x = only(from).id;
    const { actionId } = move([x]);
    run({ type: "unmatch", recordId: records(x).find((r) => r.source === fileSource("csv", to))!.id as string });
    const before = [balance(from), balance(to)];
    expect(() => undo(actionId)).toThrow(/moved to another account/);
    expect([balance(from), balance(to)]).toEqual(before);
  });

  it("closes a transfer question an undone move leaves inside one account", () => {
    file(from, [["2026-12-03", -2000, "TRANSFER TO SAVINGS", "f1"]]);
    const x = only(from).id;
    const { actionId } = move([x]);
    sync(from, [["2026-12-04", 2000, "TRANSFER FROM SAVINGS", "s1"]]);
    const asked = q.get(L.db, "SELECT id FROM match_suggestions WHERE status = 'open' AND kind = 'transfer'")!.id as string;
    undo(actionId);
    expect(q.get(L.db, "SELECT status FROM match_suggestions WHERE id = ?", asked)!.status).toBe("superseded");
    expect(rows(from).map((t) => t.transfer_state)).not.toContain("suggested");
    q.run(L.db, "UPDATE match_suggestions SET status = 'open' WHERE id = ?", asked);
    expect(() => run({ type: "acceptSuggestion", suggestionId: asked })).toThrow(/two different accounts/);
  });

  it("takes back two moves with an old row typed between them", () => {
    file(from, [["2026-12-10", -100, "GAS", "g"]], { balance: 1000, balanceDate: "2026-12-10" });
    file(from, [["2026-12-01", -200, "CAFE", "c"], ["2026-12-02", -300, "SHOP", "d"]]);
    const [shop, cafe] = [-300, -200].map((n) => rows(from).find((t) => t.amount === n)!.id);
    const first = move([cafe!]);
    const added = run({ type: "addTransaction", accountId: from, date: "2026-11-01", amount: -5, payee: "Old" });
    const second = move([shop!]);
    for (const a of [second, added, first]) undo(a.actionId);
    expect(balance(from)).toBe(1000);
  });

  it("takes back a move, a merge and then both again", () => {
    file(to, [["2026-12-04", -900, "CAFE DOWNTOWN", "t1"]]);
    const id = type(from, "2026-12-03", -900, "Cafe");
    const m = move([id]);
    const merged = merge();
    expect(() => undo(m.actionId)).toThrow();
    undo(merged.actionId);
    undo(m.actionId);
    expect([get(id).account_id, rows(to).length, questions().length]).toEqual([from, 1, 0]);
  });

  it("doesn't undo an older unlink when both rows are now in one account", () => {
    const a = type(from, "2026-12-03", -5000, "Out");
    const third = account("Cash");
    const b = type(third, "2026-12-03", 5000, "In");
    run({ type: "linkTransfer", id: a, otherId: b });
    const u = run({ type: "unlinkTransfer", id: a });
    move([a], third);
    expect(() => undo(u.actionId)).toThrow();
    expect(get(a).transfer_peer_id).toBeNull();
  });
});

describe("any order of imports, syncs, moves, merges and undo", { timeout: 30_000 }, () => {
  /** A small seeded generator, so a failure repeats. */
  const rng = (seed: number) => () => ((seed = (seed * 48271) % 2147483647) / 2147483647);

  const names = () => {
    const accounts = [account("A"), account("B"), account("C")];
    file(accounts[0]!, [["2026-12-05", -100, "GAS", "g"]], { balance: 1000, balanceDate: "2026-12-05" });
    file(accounts[0]!, [["2026-12-01", -200, "CAFE", "c"], ["2026-12-02", -300, "SHOP", null]]);
    return accounts;
  };
  /** What a row adds to an account's total there: nothing if the opening balance holds it already. */
  const adds = (accountId: string, t: Record<string, unknown>) => {
    const since = q.get(L.db, "SELECT starting_balance_from AS f FROM accounts WHERE id = ?", accountId)!.f as string | null;
    // As the balance reads it: posted when the row says, or a bank or file record later than that.
    const said = q.get(L.db, "SELECT MAX(date) AS d FROM imported_records WHERE transaction_id = ? AND pending = 0 AND gone = 0", t.id as string)!.d as string | null;
    const posted = said && said > (t.date as string) ? said : (t.date as string);
    return since && !t.manual && posted < since ? 0 : (t.amount as number);
  };
  const sound = () =>
    q.get(
      L.db,
      `SELECT
        (SELECT COUNT(*) FROM imported_records r JOIN transactions t ON t.id = r.transaction_id WHERE r.account_id != t.account_id) AS records,
        (SELECT COUNT(*) FROM transactions t JOIN transactions p ON p.id = t.transfer_peer_id WHERE p.account_id = t.account_id) AS links,
        (SELECT COUNT(*) FROM match_suggestions s JOIN transactions x ON x.id = s.transaction_id JOIN transactions y ON y.id = s.other_transaction_id
          WHERE s.status = 'open' AND x.account_id = y.account_id AND s.kind = 'transfer') AS questions`,
    );
  const expected = (e: unknown) => e instanceof Error && /^(CommandError|UndoConflictError|ConflictError)$/.test(e.constructor.name);

  /** One random thing a person or their bank does. Returns the action to undo, when there is one. */
  const step = (r: () => number, accounts: string[], n: number, imports: boolean): string | null => {
    const pick = <T,>(list: T[]) => list[Math.floor(r() * list.length)]!;
    const a = pick(accounts);
    const amount = pick([-100, -200, -300, 200]);
    const date = `2026-12-0${1 + Math.floor(r() * 6)}`;
    const all = accounts.flatMap(rows);
    const kind = Math.floor(r() * (imports ? 8 : 6));
    if (kind === 6) file(a, [[date, amount, "CAFE", r() < 0.5 ? `e${n}` : null]], { format: "csv" });
    else if (kind === 7) sync(a, [[date, amount, "CAFE", `s${n}`]], 1000, "2026-12-07");
    else if (kind === 0) return run({ type: "addTransaction", accountId: a, date, amount, payee: "Cafe" }).actionId;
    else if (kind <= 2 && all.length) {
      const t = pick(all);
      const target = pick(accounts.filter((x) => x !== t.account_id));
      // A bank that moves a row's date can leave an opening balance stale until the next recompute; the move is one.
      if (imports) L.transaction(() => [t.account_id as string, target].forEach((id) => recomputeStartingBalance(L, id)));
      const was = [balance(t.account_id as string), balance(target)];
      const stored_ = stored(t.id);
      const out = move([t.id], target);
      // The totals change by what the row adds to each, and by nothing else.
      expect([n, balance(t.account_id as string), balance(target)]).toEqual([n, was[0]! - adds(t.account_id as string, stored_), was[1]! + adds(target, stored_)]);
      return out.actionId;
    } else if (kind === 3 && questions().length) return merge().actionId;
    else if (kind === 4) {
      const rec = q.all(L.db, "SELECT id FROM imported_records WHERE transaction_id IS NOT NULL");
      if (rec.length) return run({ type: "unmatch", recordId: pick(rec).id as string }).actionId;
    } else if (kind === 5) {
      const open = q.all(L.db, "SELECT id FROM match_suggestions WHERE status = 'open'");
      if (open.length) return run({ type: "rejectSuggestion", suggestionId: pick(open).id as string }).actionId;
    }
    return null;
  };

  it("never leaves a record, a link or a question across the wrong accounts, undoing in any order", () => {
    for (let seed = 1; seed <= 60; seed++) {
      L = new Ledger(openDb(":memory:"));
      const accounts = names();
      const r = rng(seed);
      const actions: string[] = [];
      for (let n = 0; n < 25; n++) {
        try {
          if (r() < 0.2 && actions.length) undo(actions.splice(Math.floor(r() * actions.length), 1)[0]!);
          else {
            const done = step(r, accounts, n, true);
            if (done) actions.push(done);
          }
        } catch (e) {
          if (!expected(e)) throw e;
        }
        expect([seed, n, sound()]).toEqual([seed, n, { records: 0, links: 0, questions: 0 }]);
      }
    }
  });

  it("undoing everything a person did, newest first, gets back to the start", () => {
    for (let seed = 1; seed <= 60; seed++) {
      L = new Ledger(openDb(":memory:"));
      const accounts = names();
      // A second copy of one purchase elsewhere, so moves raise questions to merge.
      file(accounts[1]!, [["2026-12-01", -200, "CAFE DOWNTOWN", "d"]]);
      const snapshot = () => [
        accounts.map(balance),
        q.all(L.db, "SELECT id, account_id, amount, date, payee_id, category_id, transfer_peer_id, transfer_state, cleared FROM transactions WHERE deleted = 0 ORDER BY id"),
        q.all(L.db, "SELECT id, account_id, source, fingerprint, transaction_id FROM imported_records ORDER BY id"),
      ];
      const start = snapshot();
      const r = rng(seed);
      const actions: string[] = [];
      for (let n = 0; n < 12; n++) {
        try {
          const done = step(r, accounts, n, false);
          if (done) actions.push(done);
        } catch (e) {
          if (!expected(e)) throw e;
        }
      }
      for (const a of actions.reverse()) undo(a);
      expect([seed, snapshot()]).toEqual([seed, start]);
    }
  });
});
