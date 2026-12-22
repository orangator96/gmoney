import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, ConflictError, Ledger, openDb, q, type Command } from "../src/index.ts";

let L: Ledger;
const run = (cmd: Command) => L.execute(cmd);
const result = (cmd: Command) => run(cmd).result as any;
const acct = (name: string, extra: Record<string, unknown> = {}) => result({ type: "createAccount", name, ...extra } as Command);
const add = (accountId: string, amount: number, payee = "Corner Cafe") => result({ type: "addTransaction", accountId, date: "2026-12-05", amount, payee } as Command);
const del = (id: string, confirm?: string) => {
  const a = L.getAccount(id)!;
  return run({ type: "deleteAccount", id, version: a.version as number, confirm: confirm ?? (a.name as string) });
};

/** Every table but the event log and what undo leaves alone (as in undo.test.ts), versions and updated_at aside. */
function snapshot() {
  const out: Record<string, string[]> = {};
  for (const { name: t } of q.all(L.db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")) {
    if (["events", "subscribers", "transfer_patterns", "schema_migrations", "payees"].includes(t as string)) continue;
    out[t as string] = q
      .all(L.db, `SELECT * FROM ${t}`)
      .map(({ version: _v, updated_at: _u, ...rest }) => JSON.stringify(Object.fromEntries(Object.entries(rest).sort())))
      .sort();
  }
  return out;
}

/** An account with a bit of everything: a starting balance, bank rows with records, a split, a deleted row, a bank link, and a transfer to another account. */
function busyAccount() {
  const card = acct("Summit Visa", { accountType: "credit", startingBalance: -12000, startingDate: "2026-11-30" });
  const other = acct("Everyday Checking", { startingBalance: 50000, startingDate: "2026-11-30" });
  const ds = L.createDataSource("simplefin", "Bridge", null);
  q.run(L.db, "INSERT INTO source_accounts (data_source_id, external_account_id, account_id, external_name) VALUES (?, ?, ?, ?)", ds, "ACT-1", card.id, "Summit Visa");
  L.importBatch({
    source: `simplefin:${ds}`,
    accounts: [{ accountId: card.id, transactions: [
      { externalId: "b1", date: "2026-12-02", amount: -4200, description: "GROCER 0042", pending: false },
      { externalId: "b2", date: "2026-12-03", amount: -1500, description: "FUEL STOP", pending: false },
    ] }],
  });
  const grocer = L.listTransactions({ accountId: card.id }).find((t) => t.amount === -4200)!;
  const cats = L.listCategories();
  run({ type: "split", id: grocer.id, version: grocer.version, splits: [{ categoryId: cats[1].id, amount: -2000 }, { categoryId: cats[2].id, amount: -2200 }] });
  const gone = add(card.id, -300, "Typo");
  run({ type: "deleteManualTransaction", id: gone.id, version: gone.version });
  const pay = add(card.id, 10000, "Payment");
  const out = add(other.id, -10000, "Card payment");
  run({ type: "linkTransfer", id: pay.id, otherId: out.id });
  return { card, other, ds, out };
}

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
});

describe("deleteAccount", () => {
  it("asks for the account's name and the current version", () => {
    const a = acct("Cash Jar");
    expect(() => del(a.id, "Cash")).toThrow(CommandError);
    expect(() => run({ type: "deleteAccount", id: a.id, version: a.version, confirm: undefined as unknown as string })).toThrow(/Type the account's name/);
    expect(() => run({ type: "deleteAccount", id: a.id, version: a.version + 1, confirm: "Cash Jar" })).toThrow(ConflictError);
    expect(() => run({ type: "deleteAccount", id: "nope", version: 1, confirm: "x" })).toThrow(/not found/);
    expect(result({ type: "deleteAccount", id: a.id, version: a.version, confirm: "  cash   JAR " })).toMatchObject({ deleted: true, transactions: 0 });
    expect(L.getAccount(a.id)).toBeUndefined();
  });

  it("removes the account and everything of it, leaves other accounts alone, and frees a transfer's other side", () => {
    const { card, other, out } = busyAccount();
    const before = L.listTransactions({ accountId: other.id, includeDeleted: true }).length;
    const r = del(card.id).result as any;
    expect(r).toMatchObject({ deleted: true, transactions: 4, wasLinked: true });
    expect(L.getAccount(card.id)).toBeUndefined();
    for (const t of ["transactions", "imported_records", "import_profiles", "source_accounts"]) {
      expect(q.get(L.db, `SELECT COUNT(*) AS n FROM ${t} WHERE account_id = ?`, card.id)!.n).toBe(0);
    }
    expect(q.get(L.db, "SELECT COUNT(*) AS n FROM splits s LEFT JOIN transactions t ON t.id = s.transaction_id WHERE t.id IS NULL")!.n).toBe(0);
    expect(L.listTransactions({ accountId: other.id, includeDeleted: true })).toHaveLength(before);
    const freed = L.getTransaction(out.id)!;
    expect(freed.transfer_peer_id).toBeNull();
    expect(L.listAccounts().map((a) => a.id)).toEqual([other.id]);
    expect(L.listClosedAccounts()).toHaveLength(0);
  });

  it("is one action: Undo puts every row back, Redo takes it away again", () => {
    const { card } = busyAccount();
    const was = snapshot();
    const d = del(card.id);
    expect(d.undoable).toBe(true);
    const u = run({ type: "undoAction", actionId: d.actionId });
    expect(snapshot()).toEqual(was);
    expect(L.listTransactions({ accountId: card.id })).toHaveLength(4);
    const back = L.listTransactions({ accountId: card.id }).find((t) => t.amount === -1500)!;
    expect(L.transactionDetail(back.id)!.history.some((h: any) => h.kind === "undone" && h.items.some((i: any) => i.kind === "deleted"))).toBe(true);
    run({ type: "undoAction", actionId: u.actionId });
    expect(L.getAccount(card.id)).toBeUndefined();
  });

  it("deletes a closed account too", () => {
    const a = acct("Old Savings", { accountType: "savings", startingBalance: 100, startingDate: "2026-01-01" });
    run({ type: "updateAccount", id: a.id, version: a.version, closed: true });
    del(a.id);
    expect(L.listClosedAccounts()).toHaveLength(0);
  });

  it("a bank that still reports it brings it back as a new account on the next sync", () => {
    const { card, ds } = busyAccount();
    del(card.id);
    const back = L.ensureSourceAccount(ds, { id: "ACT-1", name: "Summit Visa" });
    expect(back).not.toBe(card.id);
    expect(L.listTransactions({ accountId: back })).toHaveLength(0);
  });
});
