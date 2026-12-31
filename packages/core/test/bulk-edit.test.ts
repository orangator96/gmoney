import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, Ledger, openDb, q, type BulkResult, type Command, type ImportTx } from "../src/index.ts";

let L: Ledger;
let acct: string;
let n = 0;
const run = (cmd: Command) => L.execute(cmd, "user", `act-${++n}`);
const tx = (description: string, amount = -10000): ImportTx => ({ externalId: `x${++n}`, date: "2026-10-28", amount, description, pending: false });
const sync = (...rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: rows }] });
const rows = () => L.listTransactions({ accountId: acct });
const byDesc = (d: string) => rows().find((t) => t.bank_description === d)!;
const cat = (name: string) => L.listCategories().find((c) => c.name === name)?.id ?? (run({ type: "createCategory", parentId: null, name } as Command).result as any).id;
const apply = (changes: unknown) => run({ type: "applyChanges", changes } as Command);

beforeEach(() => {
  n = 0;
  L = new Ledger(openDb(":memory:"));
  acct = (L.execute({ type: "createAccount", name: "Checking" } as Command).result as any).id;
  sync(tx("Check # 23997"), tx("Check # 23998"), tx("Check # 23999"), tx("CORNER CAFE", -900));
});

describe("applyChanges", () => {
  it("renames rows that share a description one by one, without teaching the description a name", () => {
    const [a, b, c] = ["Check # 23997", "Check # 23998", "Check # 23999"].map(byDesc);
    const r = apply([a, b, c].map((t) => ({ id: t.id, payee: { from: t.payee, to: `Check #${t.bank_description!.slice(-5)}` } }))).result as BulkResult;
    expect(r).toEqual({ applied: 3, unchanged: 0, skipped: [], categorizedPayees: [] });
    expect(["Check # 23997", "Check # 23998", "Check # 23999"].map((d) => byDesc(d).payee)).toEqual(["Check #23997", "Check #23998", "Check #23999"]);
    expect(q.all(L.db, "SELECT * FROM payee_aliases WHERE key = 'CHECK'")).toHaveLength(0);
  });

  const learnedName = (key = "OAK DINER") => q.get(L.db, "SELECT p.name FROM payee_aliases a JOIN payees p ON p.id = a.payee_id WHERE a.key = ?", key)?.name;
  const diner = ["OAK DINER #1", "OAK DINER #2", "OAK DINER #3"];
  const named = (descriptions: string[]) => apply(descriptions.map(byDesc).map((t) => ({ id: t.id, payee: { from: t.payee, to: "The Oak" } })));

  it("one name for every row with a description still learns it", () => {
    sync(...diner.map((d) => tx(d)));
    named(diner);
    expect(learnedName()).toBe("The Oak");
  });

  it("renames no row outside its list, and learns nothing when one has another name", () => {
    sync(...diner.map((d) => tx(d)));
    const other = byDesc(diner[2]).payee;
    named(diner.slice(0, 2));
    expect(byDesc(diner[2]).payee).toBe(other);
    expect(learnedName()).toBeUndefined();
  });

  it("learns nothing for checks, even when every one gets the same name", () => {
    named(["Check # 23997", "Check # 23998", "Check # 23999"]);
    expect(learnedName("CHECK")).toBeUndefined();
  });

  it("is one action: one undo puts every row back", () => {
    const before = rows().map((t) => [t.id, t.payee, t.category_id, t.memo, t.approved]);
    const groceries = cat("Groceries");
    const res = apply(rows().map((t) => ({ id: t.id, categoryId: { from: t.category_id, to: groceries }, memo: { from: t.memo, to: "bulk" }, approve: true })));
    expect((res.result as BulkResult).applied).toBe(4);
    expect(rows().every((t) => t.category_id === groceries && t.memo === "bulk" && t.approved)).toBe(true);
    L.execute({ type: "undoAction", actionId: res.actionId } as Command);
    expect(rows().map((t) => [t.id, t.payee, t.category_id, t.memo, t.approved])).toEqual(before);
  });

  it("leaves a row alone when it changed after the preview, and skips what is already done", () => {
    const cafe = byDesc("CORNER CAFE");
    const check = byDesc("Check # 23997");
    const fun = cat("Fun");
    const preview = [
      { id: cafe.id, categoryId: { from: cafe.category_id, to: fun } },
      { id: check.id, memo: { from: null, to: "rent" } },
    ];
    run({ type: "categorize", id: cafe.id, version: cafe.version, categoryId: cat("Dining") } as Command);
    run({ type: "setMemo", id: check.id, version: check.version, memo: "rent" } as Command);
    const r = apply(preview).result as BulkResult;
    expect(r.applied).toBe(0);
    expect(r.unchanged).toBe(1);
    expect(r.skipped).toEqual([{ id: cafe.id, reason: "It changed after the preview." }]);
    expect(byDesc("CORNER CAFE").category_id).toBe(cat("Dining"));
  });

  it("refuses a malformed request before writing anything", () => {
    const t = rows()[0]!;
    expect(() => apply([])).toThrow(CommandError);
    expect(() => apply([{ id: t.id }])).toThrow(/change something/);
    expect(() => apply([{ id: t.id, payee: { from: null, to: " " } }])).toThrow(/empty/);
    expect(() => apply([{ id: t.id, approve: true }, { id: t.id, approve: true }])).toThrow(/twice/);
    expect(rows().some((x) => x.approved)).toBe(false);
  });

  it("says why it left a row alone: gone, a transfer, a split, a missing category", () => {
    const savings = (L.execute({ type: "createAccount", name: "Savings" } as Command).result as any).id;
    const [gone, xfer, split, nocat] = ["Check # 23997", "Check # 23998", "Check # 23999", "CORNER CAFE"].map(byDesc);
    const groceries = cat("Groceries");
    const fun = cat("Fun");
    q.run(L.db, "UPDATE transactions SET deleted = 1 WHERE id = ?", gone.id);
    const other = (L.execute({ type: "addTransaction", accountId: savings, date: "2026-10-28", amount: 10000, payee: "From checking" } as Command).result as any).id;
    run({ type: "linkTransfer", id: xfer.id, otherId: other } as Command);
    run({ type: "split", id: split.id, version: byDesc("Check # 23999").version, splits: [{ categoryId: groceries, amount: -4000 }, { categoryId: fun, amount: -6000 }] } as Command);
    const r = apply([gone, xfer, split, nocat].map((t) => ({ id: t.id, categoryId: { from: t.category_id ?? null, to: t === nocat ? "no-such-category" : groceries } }))).result as BulkResult;
    expect(r.applied).toBe(0);
    expect(r.skipped.map((s) => s.reason)).toEqual([
      "It's gone.",
      "It's a transfer between your accounts, which takes no category.",
      "It's split; change its parts in its details.",
      "That category no longer exists.",
    ]);
  });

  it("undo puts back every row and forgets the learned name", () => {
    const before = rows().map((t) => [t.id, t.payee]);
    const res = apply(["Check # 23997", "Check # 23998", "Check # 23999"].map(byDesc).map((t) => ({ id: t.id, payee: { from: t.payee, to: "Paper checks" } })));
    L.execute({ type: "undoAction", actionId: res.actionId } as Command);
    expect(learnedName()).toBeUndefined();
    expect(rows().map((t) => [t.id, t.payee])).toEqual(before);
  });
});
