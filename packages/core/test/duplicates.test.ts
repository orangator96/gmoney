import { describe, expect, it } from "vitest";
import { Ledger, openDb, reapplyRecords, type Command } from "../src/index.ts";

const setup = () => {
  const L = new Ledger(openDb(":memory:"));
  let at = Date.parse("2026-12-10T12:00:00Z");
  L.now = () => new Date((at += 1000)).toISOString();
  const account = (name: string) => (L.execute({ type: "createAccount", name, startingBalance: 0, startingDate: "2026-01-01" } as Command).result as { id: string }).id;
  const checking = account("Everyday Checking");
  const card = account("Blue Card");
  return { L, checking, card };
};

const row = (externalId: string, date: string, amount: number, description: string) => ({ externalId, date, amount, description, pending: false });
const load = (L: Ledger, source: string, accountId: string, transactions: ReturnType<typeof row>[]) => L.importBatch({ source, accounts: [{ accountId, transactions }] });
const ids = (L: Ledger, accountId: string) => L.findDuplicates({ accountId }).pairs.map((p) => p.rows.map((s) => s.row.bank_description));
/** Two copies the importer wouldn't join: typed by hand with different payees. */
const type = (L: Ledger, accountId: string, date: string, amount: number, payee: string) =>
  (L.execute({ type: "addTransaction", accountId, date, amount, payee } as Command).result as { id: string }).id;

describe("findDuplicates", () => {
  it("pairs rows of one amount at most three days apart, newest first, older row first", () => {
    const { L, checking, card } = setup();
    type(L, checking, "2026-03-01", -1000, "Cafe");
    type(L, checking, "2026-03-04", -1000, "Cafe Two");
    type(L, checking, "2026-03-09", -1000, "Too Far");
    type(L, checking, "2026-04-01", -2000, "Power");
    type(L, checking, "2026-04-01", -2000, "Power Co");
    type(L, checking, "2026-04-01", -2001, "Other Amount");
    type(L, card, "2026-04-01", -2000, "Other Account");
    const page = L.findDuplicates({ accountId: checking });
    expect(page.total).toBe(2);
    expect(page.next).toBeNull();
    expect(page.pairs.map((p) => p.rows.map((s) => s.row.date))).toEqual([["2026-04-01", "2026-04-01"], ["2026-03-01", "2026-03-04"]]);
    expect(L.findDuplicates({ accountId: checking, dateFrom: "2026-03-04", dateTo: "2026-03-31" }).total).toBe(1);
  });

  it("leaves out deleted rows, starting balances and pairs kept apart", () => {
    const { L, checking } = setup();
    load(L, "simplefin:a", checking, [row("1", "2026-03-01", -1500, "HARDWARE BARN")]);
    load(L, "file:csv:x", checking, [row("2", "2026-03-03", -1500, "SOMETHING ELSE ENTIRELY")]);
    const [pair] = L.findDuplicates({ accountId: checking }).pairs;
    const [a, b] = pair!.rows.map((s) => s.row);
    L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, status, created_at) VALUES ('k', 'duplicate', ?, ?, 1, 'rejected', '2026-12-10')").run(b!.id, a!.id);
    expect(L.findDuplicates({ accountId: checking }).total).toBe(0);
    const typed = type(L, checking, "2026-05-01", -700, "A");
    type(L, checking, "2026-05-01", -700, "B");
    expect(L.findDuplicates({ accountId: checking }).total).toBe(1);
    const t = L.getTransaction(typed)!;
    L.execute({ type: "deleteManualTransaction", id: typed, version: t.version as number } as Command);
    expect(L.findDuplicates({ accountId: checking }).total).toBe(0);
  });

  it("says which imports brought each row and whether one listed both", () => {
    const { L, checking } = setup();
    load(L, "simplefin:a", checking, [row("1", "2026-03-01", -1500, "HARDWARE BARN")]);
    load(L, "file:csv:x", checking, [row("2", "2026-03-03", -1500, "SOMETHING ELSE ENTIRELY")]);
    let [pair] = L.findDuplicates({ accountId: checking }).pairs;
    expect(pair!.sameImport).toBe(false);
    expect(pair!.rows.map((s) => s.broughtBy.map((b) => b.label))).toEqual([["SimpleFIN"], ["CSV file"]]);
    expect(pair!.rows[0].broughtBy[0]!.at < pair!.rows[1].broughtBy[0]!.at).toBe(true);

    // Two purchases that first arrive together.
    load(L, "simplefin:a", checking, [row("3", "2026-04-01", -900, "BAGEL SHOP"), row("4", "2026-04-01", -900, "BAGEL SHOP")]);
    [pair] = L.findDuplicates({ accountId: checking }).pairs;
    expect(pair!.sameImport).toBe(true);

    // Two that arrived apart, and a later sync lists side by side.
    load(L, "simplefin:a", checking, [row("5", "2026-06-01", -300, "PARKING METER")]);
    load(L, "simplefin:a", checking, [row("6", "2026-06-02", -300, "PARKING METER")]);
    load(L, "simplefin:a", checking, [row("5", "2026-06-01", -300, "PARKING METER"), row("6", "2026-06-02", -300, "PARKING METER")]);
    [pair] = L.findDuplicates({ accountId: checking }).pairs;
    expect(pair!.sameImport).toBe(true);
  });

  it("doesn't count a rereading or an undone import as one that listed both", () => {
    const { L, checking } = setup();
    const first = row("1", "2026-03-01", -1500, "HARDWARE BARN");
    const second = row("2", "2026-03-02", -1500, "SOMETHING ELSE ENTIRELY");
    load(L, "file:csv:x", checking, [first]);
    load(L, "file:csv:x", checking, [second]);
    const same = () => L.findDuplicates({ accountId: checking }).pairs[0]!.sameImport;
    expect(same()).toBe(false);
    const records = L.findDuplicates({ accountId: checking }).pairs[0]!.rows.map((s) => L.transactionDetail(s.row.id as string)!.records[0]!.id as string);
    reapplyRecords(L, "file:csv:x", [{ recordId: records[0]!, row: first }, { recordId: records[1]!, row: second }]);
    expect(same()).toBe(false);

    load(L, "simplefin:a", checking, [row("a", "2026-05-01", -300, "PARKING METER")]);
    load(L, "simplefin:a", checking, [row("b", "2026-05-02", -300, "PARKING METER")]);
    const third = load(L, "simplefin:a", checking, [row("a", "2026-05-01", -300, "PARKING METER")]);
    const newest = () => L.findDuplicates({ accountId: checking }).pairs[0]!.sameImport;
    expect(newest()).toBe(false);
    L.execute({ type: "undoBatch", batchId: third.batchId } as Command);
    expect(newest()).toBe(false);
  });

  it("gives the other side of a transfer, and pages at 100", () => {
    const { L, checking, card } = setup();
    const out = type(L, checking, "2026-07-01", -5000, "Card payment");
    type(L, checking, "2026-07-01", -5000, "Card payment copy");
    const into = type(L, card, "2026-07-01", 5000, "Payment received");
    L.execute({ type: "linkTransfer", id: out, otherId: into } as Command);
    const [pair] = L.findDuplicates({ accountId: checking }).pairs;
    const linked = pair!.rows.find((s) => s.row.id === out)!;
    expect(linked.otherSide?.id).toBe(into);
    expect(pair!.rows.find((s) => s.row.id !== out)!.otherSide).toBeNull();

    for (let i = 0; i < 101; i++) {
      type(L, card, "2026-08-01", -100 - i, "x");
      type(L, card, "2026-08-01", -100 - i, "y");
    }
    const first = L.findDuplicates({ accountId: card });
    expect([first.total, first.pairs.length, first.next]).toEqual([101, 100, "100"]);
    const second = L.findDuplicates({ accountId: card, cursor: first.next! });
    expect([second.pairs.length, second.next]).toEqual([1, null]);
    const ten = L.findDuplicates({ accountId: card, limit: 10 });
    expect([ten.pairs.length, ten.next]).toEqual([10, "10"]);
    expect(L.findDuplicates({ accountId: card, limit: 500 }).pairs).toHaveLength(100);
    expect(() => L.findDuplicates({ accountId: card, cursor: "nope" })).toThrow(/cursor/);
    expect(() => L.findDuplicates({ accountId: "nope" })).toThrow(/no account/);
  });
});
