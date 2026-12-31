import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, Ledger, openDb, q, type Command, type ImportTx, type TransferPlan } from "../src/index.ts";

let L: Ledger;
let checking: string;
let savings: string;
let card: string;
const run = (cmd: Command, actionId?: string) => L.execute(cmd, "user", actionId);
const account = (name: string, accountType = "checking") => (run({ type: "createAccount", name, accountType }).result as { id: string }).id;
const cat = (name: string) => (run({ type: "createCategory", parentId: null, name }).result as { id: string }).id;
const add = (accountId: string, amount: number, date = "2026-11-10", categoryId: string | null = null) =>
  (run({ type: "addTransaction", accountId, date, amount, payee: "Corner Shop", categoryId }).result as { id: string }).id;
const get = (id: string) => L.getTransaction(id)!;
const plan = (...ids: string[]) => L.planTransfers(ids);
const link = (p: TransferPlan, actionId?: string) => run({ type: "linkTransfers", pairs: p.pairs }, actionId);
const reasons = (p: TransferPlan) => p.left.map((x) => x.reason);
const paired = (p: TransferPlan) => p.pairs.map((x) => [x.id, x.otherId]);

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  checking = account("Everyday Checking");
  savings = account("Rainy Day", "savings");
  card = account("Summit Card", "credit");
});

describe("planning transfers for a selection", () => {
  it("pairs a row with its one match, and writes nothing", () => {
    const out = add(checking, -5000);
    const into = add(savings, 5000, "2026-11-12");
    const before = L.changesSince(0, 500);
    expect(paired(plan(out))).toEqual([[out, into]]);
    expect(L.changesSince(0, 500)).toEqual(before);
  });

  it("lists two ticked sides once, across accounts and both directions", () => {
    const a = add(checking, -5000);
    const b = add(savings, 5000);
    const c = add(card, 700);
    const d = add(checking, -700);
    const p = plan(a, b, c);
    expect(paired(p)).toEqual([[a, b], [c, d]]);
    expect(p.pairs[0]!.bothPicked).toBe(true);
    expect(p.pairs[1]!.bothPicked).toBeUndefined();
  });

  it("leaves a row with no match, with matches in two accounts, or with a tie", () => {
    const none = add(checking, -100);
    const two = add(checking, -200);
    add(savings, 200);
    add(card, 200);
    const tie = add(checking, -300);
    add(savings, 300, "2026-11-09");
    add(savings, 300, "2026-11-11");
    expect(reasons(plan(none, two, tie))).toEqual(["none", "several", "several"]);
  });

  it("pairs weekly transfers of one amount each with its own week", () => {
    const outs = ["2026-11-02", "2026-11-09"].map((d) => add(checking, -5000, d));
    const ins = ["2026-11-03", "2026-11-10"].map((d) => add(savings, 5000, d));
    expect(paired(plan(...outs))).toEqual([[outs[0], ins[0]], [outs[1], ins[1]]]);
  });

  it("gives a contested other side to the closer row, and to neither on a tie", () => {
    const near = add(checking, -5000, "2026-11-10");
    const far = add(checking, -5000, "2026-11-07");
    const into = add(savings, 5000, "2026-11-10");
    const p = plan(far, near);
    expect(paired(p)).toEqual([[near, into]]);
    expect(p.left).toEqual([{ id: far, reason: "several" }]);
    const x = add(checking, -900);
    const y = add(card, -900);
    add(savings, 900);
    expect(reasons(plan(x, y))).toEqual(["several", "several"]);
  });

  it("counts rows that are transfers already, and leaves a split", () => {
    const a = add(checking, -5000);
    const b = add(savings, 5000);
    run({ type: "linkTransfer", id: a, otherId: b });
    const c = add(checking, -600);
    add(savings, 600);
    const food = cat("Test Food");
    run({ type: "split", id: c, version: get(c).version, splits: [{ categoryId: food, amount: -400 }, { categoryId: null, amount: -200 }] });
    const p = plan(a, b, c);
    expect(p.linked).toBe(2);
    expect(reasons(p)).toEqual(["look"]);
  });

  it("takes a ticked row's category, but not one the person didn't tick", () => {
    const food = cat("Test Food");
    const out = add(checking, -5000, "2026-11-10", food);
    const into = add(savings, 5000);
    expect(paired(plan(out))).toEqual([[out, into]]);
    expect(reasons(plan(into))).toEqual(["look"]);
    expect(paired(plan(into, out))).toEqual([[into, out]]);
  });

  it("leaves a pair the person took apart", () => {
    const a = add(checking, -5000);
    const b = add(savings, 5000);
    run({ type: "linkTransfer", id: a, otherId: b });
    run({ type: "unlinkTransfer", id: a });
    expect(reasons(plan(a, b))).toEqual(["look", "look"]);
  });

  it("counts a row with a bank change waiting as a rival, so a farther one isn't taken for the only match", () => {
    const out = add(checking, -5000);
    const near = add(savings, 5000);
    add(card, 5000, "2026-11-14");
    L.db.prepare("UPDATE transactions SET needs_review = 'reconciled_changed' WHERE id = ?").run(near);
    expect(reasons(plan(out))).toEqual(["several"]);
  });

  it("leaves a pair turned down, an unticked row called no transfer, and a row asked about another", () => {
    const question = (id: string, a: string, b: string, status: string) =>
      L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, reasons, status, created_at) VALUES (?, 'transfer', ?, ?, 1, '[]', ?, '2026-11-10')").run(id, a, b, status);
    const [a, b] = [add(checking, -100), add(savings, 100)];
    question("q1", a, b, "rejected");
    const [c, d] = [add(checking, -200), add(savings, 200)];
    L.db.prepare("UPDATE transactions SET transfer_state = 'declined' WHERE id = ?").run(d);
    const [e, f] = [add(checking, -300), add(savings, 300)];
    question("q2", e, add(card, 999), "open");
    expect(reasons(plan(a, c, e))).toEqual(["look", "look", "look"]);
    expect(paired(plan(c, d))).toEqual([[c, d]]);
    expect(f).toBeTruthy();
  });

  it("links a reconciled row without touching its lock", () => {
    const out = add(checking, -5000);
    add(savings, 5000);
    L.db.prepare("UPDATE transactions SET cleared = 'reconciled' WHERE id = ?").run(out);
    link(plan(out));
    expect(get(out)).toMatchObject({ cleared: "reconciled", transfer_state: "linked", amount: -5000 });
  });

  it("refuses a bad list", () => {
    const a = add(checking, -1);
    for (const ids of [[], [a, a], ["nope"]]) expect(() => L.planTransfers(ids)).toThrow();
  });
});

describe("linking a plan", () => {
  it("links every pair and takes categories off, and one undo puts it all back", () => {
    const food = cat("Test Food");
    const outs = [add(checking, -5000, "2026-11-02", food), add(checking, -700, "2026-11-03")];
    add(savings, 5000, "2026-11-02");
    add(card, 700, "2026-11-03");
    expect(link(plan(...outs), "bulk").result).toEqual({ linked: 2 });
    expect(outs.map((id) => get(id).transfer_state)).toEqual(["linked", "linked"]);
    expect(get(outs[0]!).category_id).toBeNull();
    run({ type: "undoAction", actionId: "bulk" });
    expect(outs.map((id) => get(id).transfer_peer_id)).toEqual([null, null]);
    expect(get(outs[0]!).category_id).toBe(food);
  });

  it("writes nothing when a row changed, or another match arrived", () => {
    const a = add(checking, -5000);
    add(savings, 5000);
    const b = add(checking, -700);
    const other = add(savings, 700);
    const p = plan(a, b);
    run({ type: "setMemo", id: other, version: get(other).version, memo: "x" } as Command);
    expect(() => link(p)).toThrow(ConflictError);
    const fresh = plan(a, b);
    add(card, 700);
    expect(() => link(fresh)).toThrow(ConflictError);
    expect(q.all(L.db, "SELECT 1 FROM transactions WHERE transfer_peer_id IS NOT NULL")).toHaveLength(0);
  });

  it("links a whole selection of bank rows that have open transfer questions, and one undo takes every link back", () => {
    const row = (id: string, date: string, amount: number): ImportTx => ({ externalId: id, date, amount, description: "ONLINE TRANSFER", pending: false });
    L.importBatch({
      source: "simplefin:x",
      accounts: [
        { accountId: checking, transactions: [row("o1", "2026-11-02", -5000), row("o2", "2026-11-16", -6000), row("o3", "2026-11-28", -7000)] },
        { accountId: savings, transactions: [row("i1", "2026-11-02", 5000), row("i2", "2026-11-16", 6000), row("i3", "2026-11-28", 7000)] },
      ],
    });
    const outs = L.listTransactions({ accountId: checking }).filter((t) => t.amount < -1000).map((t) => t.id);
    expect(outs).toHaveLength(3);
    const p = plan(...outs);
    expect(p.pairs).toHaveLength(3);
    link(p, "bulk");
    run({ type: "undoAction", actionId: "bulk" });
    expect(outs.map((id) => get(id).transfer_peer_id)).toEqual([null, null, null]);
  });
});
