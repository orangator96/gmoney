import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, reapplyRecords, type Command, type ImportTx } from "../src/index.ts";

let L: Ledger;
let acct: string;
let food: string;
const run = (c: Command) => L.execute(c, "user").result as any;
const rows = () => L.listTransactions({ accountId: acct }).filter((t) => !t.is_starting_balance);
const row = (id: string) => L.getTransaction(id)!;
const version = (id: string) => (L.db.prepare("SELECT version FROM transactions WHERE id = ?").get(id) as { version: number }).version;
const balance = () => L.listTransactions({ accountId: acct }).filter((t) => !t.pending).reduce((n, t) => n + t.amount, 0);

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = run({ type: "createAccount", name: "Checking" }).id;
  const top = run({ type: "createCategory", parentId: null, name: "Things" }).id;
  food = run({ type: "createCategory", parentId: top, name: "Meals" }).id;
});

const tx = (externalId: string | null, over: Partial<ImportTx> = {}): ImportTx => ({ externalId, date: "2026-11-05", amount: -1500, description: "CARD PAYMENT", pending: false, ...over });
const send = (source: string, transactions: ImportTx[], extra: { balance?: number; balanceDate?: string; window?: { start: string; end: string } } = {}) =>
  L.importBatch({ source, accounts: [{ accountId: acct, transactions, ...extra }] });
const bank = (...transactions: ImportTx[]) => send("simplefin:1", transactions, { window: { start: "2026-10-01", end: "2026-12-01" } });
const del = (...ids: string[]) => L.execute({ type: "deleteTransactions", rows: ids.map((id) => ({ id, version: row(id).version })) }, "user");

describe("deleting a row from a bank or a file", () => {
  it("stays deleted when the bank sends it again, or changes only its wording", () => {
    bank(tx("a"));
    del(rows()[0]!.id);
    bank(tx("a"));
    bank(tx("a", { description: "CARD PAYMENT 0001" }));
    expect(rows()).toHaveLength(0);
  });

  it("stays deleted when the feed gives it a new id", () => {
    bank(tx("a"));
    del(rows()[0]!.id);
    bank(tx("b"));
    expect(rows()).toHaveLength(0);
  });

  it("lets an identical second charge in, under a new id beside a live twin", () => {
    bank(tx("a"), tx("b"));
    del(rows()[0]!.id);
    bank(tx("a"), tx("b"));
    expect(rows()).toHaveLength(1);
    bank(tx("a"), tx("b"), tx("c", { date: "2026-11-25" }));
    expect(rows()).toHaveLength(2);
  });

  it("comes back unapproved, keeping its category, when the pending charge posts or the amount is corrected", () => {
    bank(tx("a", { pending: true }));
    const id = rows()[0]!.id;
    run({ type: "categorize", id, version: row(id).version, categoryId: food });
    run({ type: "approve", id, version: row(id).version });
    del(id);
    bank(tx("a", { pending: true }));
    expect(rows()).toHaveLength(0);
    bank(tx("a", { amount: -1800 }));
    expect(row(id)).toMatchObject({ amount: -1800, pending: false, approved: false, category_id: food });
    expect(rows()).toHaveLength(1);
    del(id);
    bank(tx("a", { amount: -1900 }));
    expect(rows().map((t) => t.amount)).toEqual([-1900]);
  });

  it("is not brought back by the same file, and is by another source that reports it", () => {
    send("file:csv:x", [tx(null)]);
    const id = rows()[0]!.id;
    del(id);
    send("file:csv:x", [tx(null)]);
    expect(rows()).toHaveLength(0);
    bank(tx("a"));
    expect(rows().map((t) => t.id)).toEqual([id]);
  });

  it("goes to a live twin first when another source reports the charge", () => {
    bank(tx("a"), tx("b", { date: "2026-11-25" }));
    const [first, second] = rows().sort((a, b) => a.date.localeCompare(b.date));
    del(second!.id);
    send("file:csv:x", [tx(null)]);
    expect(rows().map((t) => t.id)).toEqual([first!.id]);
  });

  it("is deleted by undo and redo alike, and undo brings it back", () => {
    bank(tx("a"));
    const id = rows()[0]!.id;
    const { actionId } = del(id);
    const undone = L.execute({ type: "undoAction", actionId }, "user").actionId;
    expect(rows()).toHaveLength(1);
    L.execute({ type: "undoAction", actionId: undone }, "user");
    expect(rows()).toHaveLength(0);
    bank(tx("a"));
    expect(rows()).toHaveLength(0);
  });

  it("can be put back later", () => {
    bank(tx("a"));
    const id = rows()[0]!.id;
    del(id);
    run({ type: "restoreTransaction", id, version: (L.db.prepare("SELECT version FROM transactions WHERE id = ?").get(id) as { version: number }).version });
    expect(row(id)).toMatchObject({ approved: false });
    expect(rows()).toHaveLength(1);
  });

  it("refuses a reconciled row and a starting balance, and deletes the rest", () => {
    bank(tx("a"), tx("b", { date: "2026-11-25" }));
    const [a, b] = rows().map((t) => t.id);
    L.db.prepare("UPDATE transactions SET cleared = 'reconciled' WHERE id = ?").run(a!);
    expect(() => del(a!)).toThrow(/Reconciled/);
    expect(del(a!, b!).result).toMatchObject({ deleted: 1, refused: [{ id: a }] });
  });

  it("lets the other side of a transfer wait again", () => {
    const savings = run({ type: "createAccount", name: "Savings", accountType: "savings" }).id;
    bank(tx("a"));
    L.importBatch({ source: "test:s", accounts: [{ accountId: savings, transactions: [tx("s", { amount: 1500, description: "DEPOSIT" })] }] });
    const other = L.listTransactions({ accountId: savings })[0]!.id;
    const id = rows()[0]!.id;
    if (!row(id).transfer_peer_id) run({ type: "linkTransfer", id, otherId: other });
    del(id);
    expect(row(other).transfer_peer_id).toBeNull();
  });
});

describe("the balance after a delete", () => {
  const start = () => {
    send("file:csv:x", [tx(null)]);
    send("simplefin:1", [tx("s9", { date: "2026-12-03", amount: -100, description: "OTHER" })], { balance: 100000, balanceDate: "2026-12-05", window: { start: "2026-12-01", end: "2026-12-05" } });
  };

  it("is unchanged for a row dated before the bank's coverage: the starting balance takes it in", () => {
    start();
    expect(balance()).toBe(100000);
    del(rows().find((t) => t.date === "2026-11-05")!.id);
    expect(balance()).toBe(100000);
  });

  it("drops a duplicate that counted on top of the bank's balance", () => {
    start();
    send("simplefin:1", [tx("s9", { date: "2026-12-03", amount: -100, description: "OTHER" }), tx("d1", { date: "2026-12-06", amount: -300 }), tx("d2", { date: "2026-12-06", amount: -300 })], { window: { start: "2026-12-01", end: "2026-12-07" } });
    expect(balance()).toBe(99400);
    del(rows().find((t) => t.amount === -300)!.id);
    expect(balance()).toBe(99700);
  });

  it("is unchanged for a row the starting balance was worked out from", () => {
    send("simplefin:1", [tx("a", { date: "2026-12-02" })], { balance: 100000, balanceDate: "2026-12-05", window: { start: "2026-12-01", end: "2026-12-05" } });
    del(rows()[0]!.id);
    expect(balance()).toBe(100000);
  });
});

describe("undoing an import around a delete", () => {
  it("leaves a deleted row deleted", () => {
    const batch = bank(tx("a")).batchId;
    bank(tx("z", { amount: -7 }));
    del(rows().find((t) => t.amount === -1500)!.id);
    run({ type: "undoBatch", batchId: batch });
    expect(rows().map((t) => t.amount)).toEqual([-7]);
  });

  it("takes away again a row that import brought back", () => {
    send("file:csv:x", [tx(null)]);
    del(rows()[0]!.id);
    const batch = bank(tx("a")).batchId;
    expect(rows()).toHaveLength(1);
    run({ type: "undoBatch", batchId: batch });
    expect(rows()).toHaveLength(0);
  });
});

describe("what holds a deleted row, and what may show it again", () => {
  const window = { start: "2026-10-01", end: "2026-12-01" };
  const opening = () => send("simplefin:1", [tx("z", { date: "2026-11-20", amount: -100, description: "OTHER" })], { balance: 100000, balanceDate: "2026-12-01", window });
  const undoImport = (batchId: string) => run({ type: "undoBatch", batchId });
  const only = () => rows().find((t) => Math.abs(t.amount) === 1500)!;

  it("keeps a row another import has reported since, when the import that brought it back is undone", () => {
    bank(tx("a", { pending: true }));
    const id = only().id;
    del(id);
    const posted = bank(tx("a"));
    send("file:ofx:x", [tx("F1")]);
    undoImport(posted.batchId);
    expect(only().id).toBe(id);
    bank(tx("a"));
    expect(only().id).toBe(id);
  });

  it.each([
    ["by undo", (_id: string, action: string) => run({ type: "undoAction", actionId: action })],
    ["by putting it back", (id: string) => run({ type: "restoreTransaction", id, version: version(id) })],
  ])("counts a row deleted before the starting balance once when it returns %s", (_name, back) => {
    // Deleted before any bank balance is known, so the starting balance is worked out without the row.
    send("file:csv:x", [tx(null)]);
    const id = only().id;
    const action = del(id).actionId;
    opening();
    const before = balance();
    back(id, action);
    expect(balance()).toBe(before);
  });

  it("refuses to undo a put back of a row that has been reconciled since", () => {
    bank(tx("a"));
    const id = only().id;
    del(id);
    const back = L.execute({ type: "restoreTransaction", id, version: version(id) }, "user").actionId;
    L.db.prepare("UPDATE transactions SET cleared = 'reconciled' WHERE id = ?").run(id);
    expect(() => run({ type: "undoAction", actionId: back })).toThrow("Reconciled");
  });

  it("doesn't show again a pending charge the bank has dropped", () => {
    bank(tx("a", { pending: true }));
    const id = only().id;
    const action = del(id).actionId;
    bank();
    expect(() => run({ type: "restoreTransaction", id, version: version(id) })).toThrow("no longer lists");
    expect(() => run({ type: "undoAction", actionId: action })).toThrow();
    expect(rows()).toHaveLength(0);
  });

  it("deletes both sides of a transfer asked for together", () => {
    const savings = run({ type: "createAccount", name: "Savings", accountType: "savings" }).id;
    bank(tx("a"));
    L.importBatch({ source: "test:s", accounts: [{ accountId: savings, transactions: [tx("s", { amount: 1500, description: "DEPOSIT" })] }] });
    const other = L.listTransactions({ accountId: savings })[0]!;
    run({ type: "linkTransfer", id: only().id, otherId: other.id });
    const r = L.execute({ type: "deleteTransactions", rows: [only(), other].map((t) => ({ id: t.id, version: L.getTransaction(t.id)!.version })) }, "user").result as any;
    expect(r).toEqual({ deleted: 2, refused: [] });
  });
});

it("doesn't count a file read again with a corrected setting as news", () => {
  send("file:csv:x", [tx(null)]);
  const id = rows()[0]!.id;
  del(id);
  const record = L.db.prepare("SELECT id FROM imported_records").get() as { id: string };
  reapplyRecords(L, "file:csv:x", [{ recordId: record.id, row: tx(null, { amount: 1500 }) }]);
  expect(rows()).toHaveLength(0);
});

describe("the balance and open questions when a deleted row moves about", () => {
  const window = { start: "2026-12-01", end: "2026-12-05" };
  const other = tx("s9", { date: "2026-12-03", amount: -100, description: "OTHER" });
  const opening = (balanceNow = 98500) => send("simplefin:1", [other], { balance: balanceNow, balanceDate: "2026-12-05", window });
  const inFile = () => tx(null, { date: "2026-12-04" });
  const both = () => rows().filter((t) => Math.abs(t.amount) === 1500);
  const putBack = (id: string) => run({ type: "restoreTransaction", id, version: version(id) });
  const undoAction = (actionId: string) => run({ type: "undoAction", actionId });
  const undoBatch = (batchId: string) => run({ type: "undoBatch", batchId });

  it("isn't shifted by deleting a row after a merge of it was undone", () => {
    send("file:csv:x", [tx(null, { date: "2026-12-02" })]);
    const a = rows()[0]!.id;
    send("simplefin:1", [other], { balance: 100000, balanceDate: "2026-12-05", window });
    send("simplefin:1", [other, tx("n", { date: "2026-12-10" })], { window: { start: "2026-12-01", end: "2026-12-12" } });
    const b = rows().find((t) => t.date === "2026-12-10")!.id;
    const before = balance();
    undoAction(L.execute({ type: "mergeTransactions", keepId: b, keepVersion: version(b), dropId: a, dropVersion: version(a) }, "user").actionId);
    del(a);
    expect(balance()).toBe(before);
  });

  it("counts a row once after undo and redo of its delete, then a put back", () => {
    send("file:csv:x", [inFile()]);
    const id = rows()[0]!.id;
    const undo = L.execute({ type: "undoAction", actionId: del(id).actionId }, "user").actionId;
    undoAction(undo);
    opening();
    putBack(id);
    expect(balance()).toBe(98500);
  });

  it("counts a row once when the file that brought it back was undone before the starting balance", () => {
    send("file:csv:x", [inFile()]);
    const id = rows()[0]!.id;
    del(id);
    undoBatch(send("file:ofx:x", [tx("F", { date: "2026-12-04" })]).batchId);
    opening();
    putBack(id);
    expect(balance()).toBe(98500);
  });

  it("counts a typed row a file matched once when its delete is undone", () => {
    const id = run({ type: "addTransaction", accountId: acct, date: "2026-12-04", amount: -1500, payee: "Card Payment", categoryId: null }).id as string;
    send("file:ofx:x", [tx("F", { date: "2026-12-04" })]);
    const action = del(id).actionId;
    opening();
    undoAction(action);
    expect(balance()).toBe(98500);
  });

  it("follows the bank when the row comes back with a corrected amount", () => {
    const listed = [other, tx("a", { date: "2026-12-04" })];
    const first = opening().batchId;
    send("simplefin:1", listed, { balance: 98500, balanceDate: "2026-12-05", window });
    del(both()[0]!.id);
    undoBatch(first);
    send("simplefin:1", listed, { balance: 98500, balanceDate: "2026-12-05", window });
    expect(balance()).toBe(98500);
    send("simplefin:1", [other, tx("a", { date: "2026-12-04", amount: -1800 })], { balance: 98200, balanceDate: "2026-12-05", window });
    expect(balance()).toBe(98200);
  });

  it.each([0, 1])("counts once when a returned row is merged with a counted twin, keeping number %i", (keep) => {
    send("file:csv:x", [inFile(), inFile()]);
    const ids = both().map((t) => t.id);
    const action = del(ids[0]!).actionId;
    opening();
    undoAction(action);
    run({ type: "mergeTransactions", keepId: ids[keep]!, keepVersion: version(ids[keep]!), dropId: ids[1 - keep]!, dropVersion: version(ids[1 - keep]!) });
    expect(balance()).toBe(98500);
  });

  it("counts once when a returned row is merged into a later one", () => {
    send("file:csv:x", [inFile()]);
    const id = rows()[0]!.id;
    const action = del(id).actionId;
    opening();
    undoAction(action);
    send("simplefin:1", [other, tx("n", { date: "2026-12-12" })], { window: { start: "2026-12-01", end: "2026-12-12" } });
    const later = rows().find((t) => t.date === "2026-12-12")!.id;
    run({ type: "mergeTransactions", keepId: later, keepVersion: version(later), dropId: id, dropVersion: version(id) });
    expect(balance()).toBe(98500);
  });

  it("follows the bank when a returned row moves before its coverage with a new amount", () => {
    const wide = { window: { start: "2026-11-20", end: "2026-12-05" } };
    send("simplefin:1", [tx("a", { date: "2026-12-04" })], wide);
    const id = rows()[0]!.id;
    const action = del(id).actionId;
    send("simplefin:1", [tx("a", { date: "2026-12-04" }), other], { balance: 98500, balanceDate: "2026-12-05", window });
    undoAction(action);
    send("simplefin:1", [tx("a", { date: "2026-11-25", amount: -1800 }), other], wide);
    expect(balance()).toBe(98200);
  });

  it("closes the transfer question when the import holding a brought-back row is undone", () => {
    const savings = run({ type: "createAccount", name: "Savings", accountType: "savings" }).id;
    const wording = { description: "ONLINE TRANSFER TO SAVINGS" };
    send("file:csv:x", [tx(null, wording)]);
    const id = rows()[0]!.id;
    del(id);
    const synced = bank(tx("a", wording)).batchId;
    const file = send("file:ofx:x", [tx("F", wording)]).batchId;
    undoBatch(synced);
    L.importBatch({ source: "test:s", accounts: [{ accountId: savings, transactions: [tx("s", { amount: 1500, description: "ONLINE TRANSFER FROM CHECKING" })] }] });
    undoBatch(file);
    expect(rows()).toHaveLength(0);
    expect(L.listTransactions({ accountId: savings }).map((t) => t.transfer_state)).not.toContain("suggested");
  });
});
