import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { recomputeStartingBalance } from "../src/starting-balance.ts";
import { Ledger, openDb, proposer, q, type ApplySuggestionsResult, type Command, type ProposalItem, type ProposalOrigin } from "../src/index.ts";

const ORIGIN: ProposalOrigin = { kind: "mcp", name: "Assistant", model: "m1" };
const why = { reason: "The receipt says so" };

const setup = () => {
  const L = new Ledger(openDb(":memory:"));
  let at = Date.parse("2026-12-10T12:00:00Z");
  L.now = () => new Date((at += 1000)).toISOString();
  const run = <T = any>(cmd: Command, actionId?: string) => L.execute(cmd, "user", actionId).result as T;
  const account = (name: string) => run<{ id: string }>({ type: "createAccount", name, startingBalance: 0, startingDate: "2026-01-01" }).id;
  const checking = account("Everyday Checking");
  const card = account("Blue Card");
  const imported = (accountId: string, description: string, date: string, amount: number, source = "file:csv:a") => {
    L.importBatch({ source, accounts: [{ accountId, transactions: [{ externalId: `${source}:${description}`, date, amount, description, pending: false }] }] });
    const made = q.get(L.db, "SELECT id FROM transactions WHERE bank_description = ? AND deleted = 0", description);
    if (!made) throw new Error(`${description} was matched to another row`);
    return made.id as string;
  };
  const tx = (id: string) => q.get(L.db, "SELECT * FROM transactions WHERE id = ?", id)!;
  const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
  const approve = (id: string) => void run({ type: "approve", id, version: tx(id).version as number });
  const typed = (accountId: string, date: string, amount: number, payee: string) => run<{ id: string }>({ type: "addTransaction", accountId, date, amount, payee }).id;
  const suggest = (...items: ProposalItem[]) => {
    const results = proposer(L)(ORIGIN, items);
    expect(results.filter((r) => r.status !== "created")).toEqual([]);
    return results.map((r) => (r as { id: string }).id);
  };
  const items = (ids?: string[]) => L.assistantSuggestions().suggestions.filter((s) => !ids || ids.includes(s.id)).map((s) => ({ id: s.id, version: s.version }));
  const apply = (actionId?: string, chosen = items(), categories?: Extract<Command, { type: "applySuggestions" }>["categories"]) =>
    run<ApplySuggestionsResult>({ type: "applySuggestions", items: chosen, ...(categories ? { categories } : {}) }, actionId);
  const setOf = (leaveOut: number[] = []) => {
    const s = L.categoryChanges()!;
    return { id: s.id, version: s.version, basis: s.basis, leaveOut };
  };
  return { L, run, checking, card, account, imported, tx, cat, approve, typed, suggest, items, apply, setOf };
};
type S = ReturnType<typeof setup>;

/** What an apply can write, without what a write and its undo move on, and without the payees it named, which undo keeps. */
const state = (L: Ledger) =>
  JSON.stringify(
    ["transactions", "splits", "proposals", "payees", "categories", "imported_records"].map((t) =>
      q.all(L.db, `SELECT * FROM ${t} ORDER BY id`).map(({ version: _v, updated_at: _u, resolved_at: _r, ...row }) => row).filter((row) => t !== "payees" || !["Better Name", "Water"].includes(row.name as string)),
    ),
  );
const approvals = (L: Ledger) => new Map(q.all(L.db, "SELECT id, approved FROM transactions").map((t) => [t.id as string, t.approved as number]));

/** One suggestion of every kind, on a waiting row and on an approved one. */
const every = (s: S) => {
  const { imported, approve, typed, run, checking, card, cat } = s;
  let day = 0;
  let cents = 0;
  const row = (name: string, { approved = false, accountId = checking, amount = 0 } = {}) => {
    const id = imported(accountId, name, `2026-${String(3 + Math.floor(day / 25)).padStart(2, "0")}-${String((day++ % 25) + 1).padStart(2, "0")}`, amount || -(1000 + 100 * ++cents));
    if (approved) approve(id);
    return id;
  };
  const pair = (name: string, amount: number, approved: boolean) => [row(`${name} OUT`, { approved, amount: -amount }), ((day += 8), row(`${name} IN`, { approved, accountId: card, amount }))] as const;
  const uncleared = (name: string, approved: boolean) => {
    const id = run<{ id: string }>({ type: "addTransaction", accountId: checking, date: "2026-10-01", amount: -(9000 + 100 * ++cents), payee: name, approved }).id;
    return id;
  };
  const split = (id: string) => [{ categoryId: cat("Groceries"), amount: (s.tx(id).amount as number) + 100 }, { categoryId: cat("Dining Out"), amount: -100 }];

  const list: ProposalItem[] = [];
  const category = row("CATEGORY ROW");
  list.push({ kind: "category", transactionId: category, categoryId: cat("Groceries"), ...why });
  const splitRow = row("SPLIT ROW");
  list.push({ kind: "split", transactionId: splitRow, parts: split(splitRow), ...why });
  list.push({ kind: "change", transactionId: row("WAITING PAYEE"), payee: "Better Name", ...why });
  list.push({ kind: "change", transactionId: row("WAITING MEMO"), memo: "a note", ...why });
  list.push({ kind: "change", transactionId: row("APPROVED CATEGORY", { approved: true }), categoryId: cat("Dining Out"), ...why });
  list.push({ kind: "change", transactionId: row("APPROVED PAYEE", { approved: true }), payee: "Better Name", ...why });
  list.push({ kind: "change", transactionId: row("APPROVED MEMO", { approved: true }), memo: "another note", ...why });
  const approvedSplit = row("APPROVED SPLIT", { approved: true });
  list.push({ kind: "change", transactionId: approvedSplit, split: split(approvedSplit), ...why });
  for (const approved of [false, true]) {
    const tag = approved ? "APPROVED" : "WAITING";
    list.push({ kind: "delete", transactionId: row(`${tag} DELETE`, { approved }), ...why });
    list.push({ kind: "cleared", transactionId: uncleared(`${tag} CLEAR`, approved), ...why });
    list.push({ kind: "cleared", to: "uncleared", transactionId: row(`${tag} UNCLEAR`, { approved }), ...why });
    const amount = -(20000 + (approved ? 100 : 200));
    const keep = imported(checking, approved ? "HARDWARE BARN" : "GARDEN CENTRE", approved ? "2026-08-01" : "2026-08-11", amount);
    const drop = imported(checking, approved ? "SOMETHING ELSE ENTIRELY" : "UNRELATED WORDING", approved ? "2026-08-03" : "2026-08-13", amount, "file:csv:b");
    if (approved) approve(keep), approve(drop);
    list.push({ kind: "duplicate", keepId: keep, removeId: drop, ...why });
    const [out, into] = pair(`${tag} LINK`, approved ? 30100 : 30200, approved);
    list.push({ kind: "link", transactionId: out, otherId: into, ...why });
    const a = typed(checking, "2026-09-01", approved ? -40100 : -40200, `${tag} from`);
    const b = typed(card, "2026-09-01", approved ? 40100 : 40200, `${tag} to`);
    run({ type: "linkTransfer", id: a, otherId: b });
    if (!approved) for (const id of [a, b]) run({ type: "unapprove", id, version: s.tx(id).version as number });
    list.push({ kind: "unlink", transactionId: a, ...why });
  }
  list.push({ kind: "add", accountId: checking, date: "2026-11-20", amount: -7700, payee: "Water", categoryId: cat("Groceries"), ...why });
  return { list, category, splitRow };
};

describe("applying suggestions", () => {
  it("approves nothing, whatever the kind, alone", () => {
    const count = every(setup()).list.length;
    for (let i = 0; i < count; i++) {
      const s = setup();
      const item = every(s).list[i]!;
      s.suggest(item);
      const before = approvals(s.L);
      expect(s.apply()).toMatchObject({ applied: 1, leftOut: [] });
      for (const [id, approved] of approvals(s.L)) expect([item.kind, i, approved]).toEqual([item.kind, i, before.get(id) ?? 0]);
    }
  });

  it("approves nothing with every kind at once, and undo and redo take the whole thing", () => {
    const s = setup();
    const { list } = every(s);
    s.suggest(...list);
    const before = approvals(s.L);
    const then = state(s.L);
    expect(s.apply("one")).toMatchObject({ applied: list.length, leftOut: [] });
    const added = [...approvals(s.L)].filter(([id]) => !before.has(id));
    expect(added.map(([, approved]) => approved)).toEqual([0]);
    for (const [id, approved] of approvals(s.L)) expect(approved).toBe(before.get(id) ?? 0);
    expect(s.L.assistantSuggestions().suggestions).toEqual([]);
    const applied = state(s.L);
    const undone = s.L.execute({ type: "undoAction", actionId: "one" }, "user").actionId;
    expect(state(s.L)).toBe(then);
    expect(s.items()).toHaveLength(list.length);
    s.run({ type: "undoAction", actionId: undone });
    expect(state(s.L)).toBe(applied);
  });

  it("undoes and redoes each kind alone", () => {
    const count = every(setup()).list.length;
    for (let i = 0; i < count; i++) {
      const s = setup();
      s.suggest(every(s).list[i]!);
      const then = state(s.L);
      s.apply("one");
      const applied = state(s.L);
      const undone = s.L.execute({ type: "undoAction", actionId: "one" }, "user").actionId;
      expect([i, state(s.L)]).toEqual([i, then]);
      s.run({ type: "undoAction", actionId: undone });
      expect([i, state(s.L)]).toEqual([i, applied]);
    }
  });

  it("files a waiting row without finishing it", () => {
    const s = setup();
    const id = s.imported(s.checking, "CORNER MARKET", "2026-03-01", -1500);
    s.suggest({ kind: "category", transactionId: id, categoryId: s.cat("Groceries"), ...why });
    const spent = () => JSON.stringify(s.L.summary({}, { groupBy: "category" }));
    const uncounted = spent();
    expect(s.tx(id)).toMatchObject({ category_source: "model", approved: 0 });
    expect(s.L.assistantSuggestions().suggestions[0]).toMatchObject({ from: { categoryId: null }, to: { categoryId: s.cat("Groceries") }, stale: null });
    s.apply("one");
    expect(s.tx(id)).toMatchObject({ category_id: s.cat("Groceries"), category_source: "user", category_confidence: null, approved: 0 });
    expect(s.L.listTransactions({ show: "review" }).map((t) => t.id)).toContain(id);
    expect(spent()).toBe(uncounted);
    s.run({ type: "undoAction", actionId: "one" });
    expect(s.tx(id)).toMatchObject({ category_id: s.cat("Groceries"), category_source: "model", approved: 0 });
    expect(s.items()).toHaveLength(1);
    s.apply();
    s.approve(id);
    expect(spent()).not.toBe(uncounted);
  });

  it("suggests without changing a transaction but for a waiting row's guess", () => {
    const s = setup();
    const { list, category } = every(s);
    const rows = () => q.all(s.L.db, "SELECT * FROM transactions ORDER BY id").filter((t) => t.id !== category);
    const before = JSON.stringify(rows());
    s.suggest(...list);
    expect(JSON.stringify(rows())).toBe(before);
    expect(s.L.reviewCounts().assistant).toBe(list.length);
  });

  it("lists only what assistants left, and one account's when asked", () => {
    const s = setup();
    const a = s.imported(s.checking, "CORNER MARKET", "2026-03-01", -1500);
    const b = s.imported(s.card, "BOOK SHOP", "2026-03-02", -900);
    s.suggest({ kind: "category", transactionId: a, categoryId: s.cat("Groceries"), ...why });
    proposer(s.L)({ kind: "feature", name: "ask" }, [{ kind: "cleared", to: "uncleared", transactionId: b, ...why }]);
    proposer(s.L)({ kind: "feature", name: "categorize" }, [{ kind: "category", transactionId: b, categoryId: s.cat("Groceries") }]);
    s.suggest({ kind: "rule", pattern: "CORNER", categoryId: s.cat("Groceries") });
    const all = s.L.assistantSuggestions();
    expect(all.suggestions.map((x) => [x.kind, x.row?.id])).toEqual([["category", a], ["cleared", b]]);
    expect(s.L.assistantSuggestions(s.card).suggestions.map((x) => x.kind)).toEqual(["cleared"]);
    expect(s.L.assistantSuggestions(s.card).categories).toBeNull();
    expect(() => s.L.assistantSuggestions("nope")).toThrow(/no account/);
  });

  const ten = (s: S) => {
    const ids = Array.from({ length: 10 }, (_, i) => s.imported(s.checking, `SHOP ${i}`, `2026-03-${10 + i}`, -1000 - i));
    s.suggest(...ids.map((id): ProposalItem => ({ kind: "change", transactionId: id, memo: `note ${id}`, ...why })));
    return ids;
  };

  it("leaves out what is stale or refused, applies the rest and names them", () => {
    const s = setup();
    const ids = ten(s);
    const chosen = s.items();
    // Changed by hand since: out of date.
    s.run({ type: "setMemo", id: ids[2]!, version: s.tx(ids[2]!).version as number, memo: "mine" });
    // Refused by its command: a reconciled row can't be cleared or uncleared.
    const [refused] = s.suggest({ kind: "delete", transactionId: ids[5]!, ...why });
    s.L.db.prepare("UPDATE transactions SET cleared = 'reconciled' WHERE id = ?").run(ids[5]!);
    const done = s.apply(undefined, [...chosen.filter((c) => c.id !== chosen[5]!.id), ...s.items([refused!])]);
    expect(done.applied).toBe(8);
    expect(done.leftOut.map((x) => x.id).sort()).toEqual([chosen[2]!.id, refused!].sort());
    expect(done.leftOut.every((x) => x.reason)).toBe(true);
    expect(s.L.listProposals({}).map((p) => p.id)).toEqual(expect.arrayContaining([chosen[2]!.id, refused!]));
    expect(s.tx(ids[2]!).memo).toBe("mine");
  });

  it("writes nothing on an unexpected error, or when nothing can be applied", () => {
    const s = setup();
    ten(s);
    const chosen = s.items();
    const before = state(s.L);
    const real = s.L.updateRow.bind(s.L);
    let memos = 0;
    s.L.updateRow = ((table: string, id: string, patch: any, type: string, opts?: any) => {
      if (type === "transaction.memo_set" && ++memos === 4) throw new Error("disk full");
      return real(table, id, patch, type, opts);
    }) as Ledger["updateRow"];
    expect(() => s.apply()).toThrow("disk full");
    s.L.updateRow = real;
    expect(state(s.L)).toBe(before);
    expect(() => s.apply(undefined, chosen.map((c) => ({ ...c, version: c.version + 1 })))).toThrow(/changed since/);
    expect(state(s.L)).toBe(before);
  });

  it("shows a hidden payee again for a later item when the one that showed it was rolled back", () => {
    const s = setup();
    const a = s.imported(s.checking, "ONE", "2026-03-01", -100);
    const b = s.imported(s.checking, "TWO", "2026-03-02", -200);
    s.run({ type: "setPayee", id: a, version: s.tx(a).version as number, payee: "Quiet Co" });
    const payee = () => q.get(s.L.db, "SELECT * FROM payees WHERE name = 'Quiet Co'")!;
    s.run({ type: "setPayee", id: a, version: s.tx(a).version as number, payee: "Other" });
    s.run({ type: "setPayeesHidden", payees: [{ id: payee().id as string, version: payee().version as number }], hidden: true });
    s.suggest({ kind: "change", transactionId: a, payee: "Quiet Co", memo: "x", ...why }, { kind: "change", transactionId: b, payee: "Quiet Co", ...why });
    const real = s.L.updateRow.bind(s.L);
    // The first item renames its row, which shows the payee, then fails on the memo with a command's refusal.
    s.L.updateRow = ((table: string, id: string, patch: any, type: string, opts?: any) => {
      if (type === "transaction.memo_set") real(table, "nobody", patch, type, opts);
      return real(table, id, patch, type, opts);
    }) as Ledger["updateRow"];
    expect(s.apply()).toMatchObject({ applied: 1, leftOut: [{ reason: expect.any(String) }] });
    expect(s.tx(b).payee_id).toBe(payee().id);
    expect(payee().hidden_at).toBeNull();
  });

  it("files rows for categories the same Apply merges away, which end up in the target", () => {
    const s = setup();
    const { cat, checking } = s;
    const coffee = s.run<{ id: string }>({ type: "createCategory", parentId: null, name: "Coffee" }).id;
    const shops = s.run<{ id: string }>({ type: "createCategory", parentId: null, name: "Coffee shops" }).id;
    const a = s.imported(checking, "BEANS", "2026-03-01", -500);
    const b = s.imported(checking, "ROASTER", "2026-03-02", -600);
    const c = s.imported(checking, "BAKERY", "2026-03-03", -700);
    s.approve(c);
    s.suggest(
      { kind: "category", transactionId: a, categoryId: shops, ...why },
      { kind: "category", transactionId: b, categoryId: coffee, ...why },
      { kind: "change", transactionId: c, categoryId: shops, ...why },
      { kind: "categories", changes: [{ action: "merge", category: shops, into: coffee }] },
    );
    expect(cat("Coffee shops")).toBe(shops);
    expect(s.L.reviewCounts().assistant).toBe(4);
    const done = s.apply("one", s.items(), s.setOf());
    expect(done).toMatchObject({ applied: 4, leftOut: [] });
    expect([a, b, c].map((id) => s.tx(id).category_id)).toEqual([coffee, coffee, coffee]);
    expect(done.categorizedPayees).toHaveLength(3);
    s.run({ type: "undoAction", actionId: "one" });
    expect(s.tx(c).category_id).toBeNull();
    expect(cat("Coffee shops")).toBe(shops);
    expect(s.items()).toHaveLength(3);
  });

  it("leaves out a category set made against another tree, and takes the rest", () => {
    const s = setup();
    const a = s.imported(s.checking, "BEANS", "2026-03-01", -500);
    s.suggest({ kind: "category", transactionId: a, categoryId: s.cat("Groceries"), ...why }, { kind: "categories", changes: [{ action: "hide", category: s.cat("Dining Out") }] });
    const set = s.setOf();
    s.run({ type: "createCategory", parentId: null, name: "Pets" });
    expect(s.apply(undefined, s.items(), set)).toMatchObject({ applied: 1, leftOut: [{ id: set.id }] });
    expect(s.L.categoryChanges()).not.toBeNull();
  });

  it("keeps a deleted imported row hidden, and gives the difference it showed", () => {
    const s = setup();
    const { L, checking } = s;
    const feed = (balance: number) =>
      L.importBatch({
        source: "simplefin:a",
        accounts: [{ accountId: checking, window: { start: "2026-01-02", end: "2026-12-10" }, balance, balanceDate: "2026-12-10", transactions: [{ externalId: "1", date: "2026-03-01", amount: -1500, description: "HARDWARE BARN", pending: false }, { externalId: "2", date: "2026-03-20", amount: -2500, description: "BOOK SHOP", pending: false }] }],
      });
    feed(-2500);
    const id = q.get(L.db, "SELECT id FROM transactions WHERE bank_description = 'HARDWARE BARN'")!.id as string;
    s.suggest({ kind: "delete", transactionId: id, ...why }, { kind: "add", accountId: checking, date: "2026-04-01", amount: -700, payee: "Water", ...why });
    const before = state(L);
    const outcome = L.suggestionsOutcome({});
    expect(state(L)).toBe(before);
    expect(outcome.accounts).toHaveLength(1);
    expect(outcome.accounts[0]).toMatchObject({ accountId: checking, now: { total: -2500 }, after: { total: -3200 } });
    expect(outcome.refused).toEqual([]);
    const without = L.suggestionsOutcome({ leaveOut: [s.items()[1]!.id] });
    expect(without.accounts[0]!.after.total).toBe(-2500);
    s.apply("one");
    expect(L.reconcileReport(checking).total).toBe(outcome.accounts[0]!.after.total);
    expect(L.reconcileReport(checking).check).toEqual(outcome.accounts[0]!.after.check);
    feed(-2500);
    expect(s.tx(id).deleted).toBe(1);
    s.run({ type: "undoAction", actionId: "one" });
    expect(s.tx(id).deleted).toBe(0);
  });

  it("says what the category set does to To distribute", () => {
    const s = setup();
    s.suggest({ kind: "categories", changes: [{ action: "hide", category: s.cat("Dining Out") }] });
    const budget = s.L.categoryChanges()!.toDistribute;
    expect(s.L.suggestionsOutcome({}).toDistribute).toEqual(budget);
    expect(s.L.suggestionsOutcome({ leaveOutSteps: [1] }).refused).toEqual([]);
  });

  it("refuses a list that isn't one", () => {
    const s = setup();
    for (const items of [[], [{ id: "a", version: 1 }, { id: "a", version: 1 }], [{ id: "a" }]]) {
      expect(() => s.run({ type: "applySuggestions", items } as Command)).toThrow(/suggestion/);
    }
  });
});

/**
 * Accounts whose starting balances rows were counted in, stand on top of, or came before: two made from a bank's balance
 * and one from another app's history.
 */
const balances = () => {
  const s = setup();
  const { L, run, tx, checking, card } = s;
  const savings = s.account("Savings Pot");
  let n = 0;
  const bankRow = (date: string, amount: number, description: string) => ({ externalId: `x${n++}`, date, amount, description, pending: false });
  const find = (description: string) => {
    const made = q.get(L.db, "SELECT id FROM transactions WHERE bank_description = ? AND deleted = 0", description);
    if (!made) throw new Error(`${description} was matched to another row`);
    return made.id as string;
  };
  const file = (accountId: string, source: string, ...rows: ReturnType<typeof bankRow>[]) => L.importBatch({ source, accounts: [{ accountId, transactions: rows }] });
  const sync = (accountId: string, balance: number, ...rows: ReturnType<typeof bankRow>[]) =>
    L.importBatch({ source: `simplefin:${accountId}`, accounts: [{ accountId, transactions: rows, window: { start: "2026-03-01", end: "2026-12-10" }, balance, balanceDate: "2026-12-10" }] });
  // Both copies here before the balance is made: both counted.
  file(checking, "file:csv:a", bankRow("2026-04-01", -1111, "HARDWARE BARN"));
  file(checking, "file:csv:b", bankRow("2026-04-03", -1111, "SOMETHING ELSE ENTIRELY"));
  sync(
    checking,
    500000,
    bankRow("2026-05-01", -2222, "COUNTED DELETE"),
    bankRow("2026-05-10", -3333, "ONE COPY COUNTED"),
    bankRow("2026-06-01", -4444, "STAYS"),
    bankRow("2026-07-01", -45000, "CARD PAYMENT OUT"),
  );
  sync(card, -90000, bankRow("2026-07-02", 45000, "PAYMENT RECEIVED"), bankRow("2026-08-01", -600, "CARD SHOP"));
  // Added since: on top of the balance. Then from before what the bank covers.
  file(checking, "file:csv:c", bankRow("2026-05-12", -3333, "UNRELATED WORDING"), bankRow("2026-09-01", -5555, "ON TOP DELETE"));
  file(checking, "file:csv:d", bankRow("2026-01-15", -6666, "BEFORE DELETE"), bankRow("2026-02-10", -7777, "MOVED TO CARD"), bankRow("2026-01-05", -888, "OLDEST STAYS"));
  const out2 = (file(checking, "file:csv:e", bankRow("2026-07-03", -45000, "TRANSFER AGAIN")), find("TRANSFER AGAIN"));
  const in2 = (file(card, "file:csv:e", bankRow("2026-07-04", 45000, "CREDIT AGAIN")), find("CREDIT AGAIN"));
  const link = (a: string, b: string) => {
    if (!tx(a).transfer_peer_id) run({ type: "linkTransfer", id: a, otherId: b });
  };
  link(find("CARD PAYMENT OUT"), find("PAYMENT RECEIVED"));
  link(out2, in2);
  // The other side gmoney adds for a row dated before the card's coverage, which its starting balance held.
  const moved = find("MOVED TO CARD");
  const added = run<{ otherId: string }>({ type: "markTransfer", id: moved, version: tx(moved).version as number, accountId: card }).otherId;
  // Another app's history, with an opening balance, and a bank file's rows from before and after it began.
  L.importHistory({
    origin: "ynab",
    leftovers: "leave",
    accounts: [{ accountId: savings, startingBalance: { date: "2026-03-01", amount: 100000 }, rows: [{ date: "2026-03-05", amount: -900, payee: "History Shop", memo: null, cleared: "cleared", raw: { account: "Savings Pot", lines: [] } }] }],
  });
  const history = q.get(L.db, "SELECT id FROM transactions WHERE account_id = ? AND is_starting_balance = 0", savings)!.id as string;
  file(savings, "file:csv:f", bankRow("2026-02-01", -1234, "POT BEFORE"), bankRow("2026-04-01", -2345, "POT AFTER"));
  file(savings, "file:csv:g", bankRow("2026-02-03", -1234, "DIFFERENT WORDS"));
  const typedDelete = s.typed(checking, "2026-09-05", -999, "Typed Cafe");

  const fixes: ProposalItem[] = [
    { kind: "duplicate", keepId: find("HARDWARE BARN"), removeId: find("SOMETHING ELSE ENTIRELY"), ...why },
    { kind: "duplicate", keepId: find("UNRELATED WORDING"), removeId: find("ONE COPY COUNTED"), ...why },
    { kind: "duplicate", keepId: find("CARD PAYMENT OUT"), removeId: out2, ...why },
    { kind: "duplicate", keepId: find("POT BEFORE"), removeId: find("DIFFERENT WORDS"), ...why },
    { kind: "delete", transactionId: find("COUNTED DELETE"), ...why },
    { kind: "delete", transactionId: find("ON TOP DELETE"), ...why },
    { kind: "delete", transactionId: find("BEFORE DELETE"), ...why },
    { kind: "delete", transactionId: added, ...why },
    { kind: "delete", transactionId: typedDelete, ...why },
    { kind: "delete", transactionId: history, ...why },
    { kind: "delete", transactionId: find("POT AFTER"), ...why },
    { kind: "add", accountId: checking, date: "2026-11-20", amount: -7001, payee: "Water", ...why },
  ];
  return { ...s, savings, accounts: [checking, card, savings], find, fixes };
};
type B = ReturnType<typeof balances>;

const starting = (L: Ledger, accountId: string) => q.get(L.db, "SELECT * FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", accountId)!;
const figures = (b: { L: Ledger }, accounts: string[]) =>
  accounts.map((id) => {
    const { amount, date } = starting(b.L, id);
    const account = b.L.listAccounts().find((a) => a.id === id)!;
    return { id, amount, date, total: account.posted_balance, check: account.bank_check };
  });
const startingWrites = (L: Ledger, since: number) =>
  q.all(L.db, "SELECT t.account_id AS a FROM events e JOIN transactions t ON t.id = e.entity_id AND t.is_starting_balance = 1 WHERE e.seq > ? AND e.type = 'transaction.starting_balance_adjusted'", since).map((r) => r.a as string);

/** The same ledger again, ids and all. */
const copy = (L: Ledger) => {
  const dir = mkdtempSync(join(tmpdir(), "gmoney-copy-"));
  try {
    L.db.exec(`VACUUM INTO '${join(dir, "copy.db")}'`);
    const made = new Ledger(openDb(join(dir, "copy.db")));
    made.now = L.now;
    return made;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Each suggestion by the command a person would use, in the order Apply takes them. */
const byHand = (L: Ledger, list: ReturnType<Ledger["assistantSuggestions"]>["suggestions"]) => {
  const run = (cmd: Command) => L.execute(cmd, "user").result;
  const version = (id: string) => q.get(L.db, "SELECT version FROM transactions WHERE id = ?", id)!.version as number;
  const remove = (...ids: string[]) => run({ type: "deleteTransactions", rows: ids.map((id) => ({ id, version: version(id) })) });
  for (const kind of ["add", "duplicate", "delete"]) {
    for (const x of list.filter((y) => y.kind === kind)) {
      if (x.kind === "add") run({ type: "addTransaction", accountId: x.add!.accountId, date: x.add!.date, amount: x.add!.amount, payee: x.add!.payee, cleared: "cleared", approved: false });
      else if (x.kind === "delete") remove(x.row!.id);
      else if (x.rowPeer) remove(x.row!.id, x.rowPeer.id);
      else run({ type: "mergeTransactions", keepId: x.other!.id, keepVersion: version(x.other!.id), dropId: x.row!.id, dropVersion: version(x.row!.id) });
    }
  }
};

describe("starting balances, worked out once", () => {
  it("writes each account's starting balance once per Apply", () => {
    const b = balances();
    b.suggest(...b.fixes);
    const since = b.L.latestSeq();
    expect(b.apply()).toMatchObject({ applied: b.fixes.length, leftOut: [] });
    const writes = startingWrites(b.L, since);
    expect(writes.sort()).toEqual([...new Set(writes)].sort());
    expect(writes.length).toBeGreaterThan(1);
  });

  it("gives the same figures as removing the rows one by one", () => {
    const b = balances();
    b.suggest(...b.fixes);
    const other = copy(b.L);
    const before = figures(b, b.accounts);
    const list = b.L.assistantSuggestions().suggestions;
    expect(figures({ L: other }, b.accounts)).toEqual(before);
    expect(b.apply()).toMatchObject({ applied: b.fixes.length, leftOut: [] });
    byHand(other, list);
    const after = figures(b, b.accounts);
    expect(after).toEqual(figures({ L: other }, b.accounts));
    // Every one of the three really moved.
    expect(after.map((x, i) => x.amount !== before[i]!.amount)).toEqual([true, true, true]);
    // Worked out again from scratch, nothing moves.
    const since = b.L.latestSeq();
    for (const id of b.accounts) b.L.transaction(() => recomputeStartingBalance(b.L, id));
    expect(b.L.latestSeq()).toBe(since);
    expect(figures(b, b.accounts)).toEqual(after);
  });

  it("dates it as a fresh working-out would when the oldest row was typed", () => {
    const s = balances();
    const { L, checking } = s;
    const oldest = s.typed(checking, "2025-11-01", -321, "Old Typed");
    L.transaction(() => recomputeStartingBalance(L, checking));
    expect(starting(L, checking).date).toBe("2025-10-31");
    s.suggest({ kind: "delete", transactionId: s.find("COUNTED DELETE"), ...why }, { kind: "delete", transactionId: oldest, ...why });
    const other = copy(L);
    const list = L.assistantSuggestions().suggestions;
    s.apply();
    byHand(other, list);
    const deferred = starting(L, checking);
    const single = starting(other, checking);
    expect(deferred.amount).toBe(single.amount);
    // One by one the typed row's removal works nothing out, so the date can stay behind it.
    other.transaction(() => recomputeStartingBalance(other, checking));
    expect(deferred.date).toBe(starting(other, checking).date);
    const since = L.latestSeq();
    L.transaction(() => recomputeStartingBalance(L, checking));
    expect(L.latestSeq()).toBe(since);
  });

  it("leaves an account alone when its removal is rolled back", () => {
    const b = balances();
    const { L, card } = b;
    b.suggest(b.fixes[0]!, { kind: "delete", transactionId: b.find("CARD SHOP"), ...why });
    // Off already, so a working-out of this account would show.
    L.db.prepare("UPDATE transactions SET amount = amount + 1 WHERE account_id = ? AND is_starting_balance = 1").run(card);
    const before = starting(L, card);
    const since = L.latestSeq();
    // Refused after it has removed the row and noted the account.
    const real = L.updateRow.bind(L);
    L.updateRow = ((table: string, id: string, patch: any, type: string, opts?: any) => {
      if (table === "proposals" && patch.status === "accepted" && q.get(L.db, "SELECT kind FROM proposals WHERE id = ?", id)!.kind === "delete") real(table, "nobody", patch, type, opts);
      return real(table, id, patch, type, opts);
    }) as Ledger["updateRow"];
    expect(b.apply()).toMatchObject({ applied: 1, leftOut: [{ reason: expect.any(String) }] });
    expect(starting(L, card)).toEqual(before);
    expect(startingWrites(L, since)).not.toContain(card);
  });

  it("writes nothing on an unexpected error, and works the next removal out at once", () => {
    const b = balances();
    const { L, checking } = b;
    b.suggest(...b.fixes);
    const before = state(L);
    const real = L.updateRow.bind(L);
    let removed = 0;
    L.updateRow = ((table: string, id: string, patch: any, type: string, opts?: any) => {
      if (type === "transaction.deleted" && ++removed === 2) throw new Error("disk full");
      return real(table, id, patch, type, opts);
    }) as Ledger["updateRow"];
    expect(() => b.apply()).toThrow("disk full");
    L.updateRow = real;
    expect(state(L)).toBe(before);
    const since = L.latestSeq();
    const id = b.find("COUNTED DELETE");
    b.run({ type: "deleteTransactions", rows: [{ id, version: b.tx(id).version as number }] });
    expect(startingWrites(L, since)).toEqual([checking]);
  });

  it("shows the totals and To distribute that applying gives", () => {
    const b = balances();
    const { L, cat, run } = b;
    // The budget began on the real day, so the clock goes back to it.
    let at = Date.now();
    L.now = () => new Date(at++).toISOString();
    const envelope = L.listCategories().find((c) => c.id === cat("Groceries"))!.parent_id!;
    run({ type: "distribute", amounts: [{ to: { categoryId: envelope }, amount: 1000 }], date: new Date(L.now()).toISOString().slice(0, 10), lastMoveId: null });
    b.suggest(...b.fixes, { kind: "categories", changes: [{ action: "hide", category: envelope }] });
    const outcome = L.suggestionsOutcome({});
    expect(outcome.refused).toEqual([]);
    expect(outcome.toDistribute!.after).not.toBe(outcome.toDistribute!.now);
    b.apply(undefined, b.items(), b.setOf());
    for (const a of outcome.accounts) {
      const account = L.listAccounts().find((x) => x.id === a.accountId)!;
      expect(account.posted_balance).toBe(a.after.total);
      expect(account.bank_check).toEqual(a.after.check);
    }
    const day = L.now().slice(0, 10);
    expect(L.budgetView({ today: day, from: `${day.slice(0, 7)}-01`, to: `${day.slice(0, 7)}-31` }).toDistribute.amount).toBe(outcome.toDistribute!.after);
  });

  it("puts the exact amount and date back on undo, and again on redo", () => {
    const b = balances();
    b.suggest(...b.fixes);
    const before = figures(b, b.accounts);
    b.apply("one");
    const after = figures(b, b.accounts);
    const undone = b.L.execute({ type: "undoAction", actionId: "one" }, "user").actionId;
    expect(figures(b, b.accounts)).toEqual(before);
    b.run({ type: "undoAction", actionId: undone });
    expect(figures(b, b.accounts)).toEqual(after);
  });

  it("says what a command refuses without working a starting balance out, and writes nothing", () => {
    const b = balances();
    const { L } = b;
    const since = L.latestSeq();
    const before = state(L);
    const drop = b.find("ONE COPY COUNTED");
    expect(L.fixRefusal({ kind: "delete", transactionId: drop, ...why })).toBeNull();
    const out = b.find("CARD PAYMENT OUT");
    expect(L.fixRefusal({ kind: "link", transactionId: out, otherId: b.find("CARD SHOP"), ...why })).toMatchObject({ code: "refused", message: expect.any(String) });
    expect(state(L)).toBe(before);
    expect(L.latestSeq()).toBe(since);
  });
});

describe("a suggestion over gmoney's own guess", () => {
  it("lists the guess it replaced, files the row without approving it, and undo gives back the suggestion", () => {
    const s = setup();
    const { L, cat, checking } = s;
    const first = s.imported(checking, "CORNER MARKET", "2026-03-01", -1500);
    s.run({ type: "categorize", id: first, version: s.tx(first).version as number, categoryId: cat("Groceries") });
    s.approve(first);
    s.imported(checking, "CORNER MARKET", "2026-04-01", -1600, "file:csv:b");
    const id = q.get(L.db, "SELECT id FROM transactions WHERE amount = -1600")!.id as string;
    expect(s.tx(id)).toMatchObject({ category_id: cat("Groceries"), category_source: "history", approved: 0 });
    s.suggest({ kind: "category", transactionId: id, categoryId: cat("Dining Out"), ...why });
    expect(L.assistantSuggestions().suggestions).toMatchObject([{ from: { categoryId: cat("Groceries") }, to: { categoryId: cat("Dining Out") }, stale: null }]);
    // gmoney's own refresh doesn't take the row back while it waits.
    L.refreshWaiting();
    expect(s.apply("one")).toMatchObject({ applied: 1, leftOut: [] });
    expect(s.tx(id)).toMatchObject({ category_id: cat("Dining Out"), category_source: "user", approved: 0 });
    s.run({ type: "undoAction", actionId: "one" });
    expect(s.tx(id)).toMatchObject({ category_id: cat("Dining Out"), category_source: "model", approved: 0 });
    expect(s.items()).toHaveLength(1);
    // Dismissed, the row is guessed again.
    s.run({ type: "dismissProposals", ids: s.items().map((x) => x.id) });
    expect(s.tx(id)).toMatchObject({ category_id: cat("Groceries"), category_source: "history", approved: 0 });
  });
});

describe("figures that match what Apply does", () => {
  const totals = (L: Ledger, outcome: ReturnType<Ledger["suggestionsOutcome"]>) => outcome.accounts.map((a) => [a.accountId, L.listAccounts().find((x) => x.id === a.accountId)!.posted_balance]);
  const promised = (outcome: ReturnType<Ledger["suggestionsOutcome"]>) => outcome.accounts.map((a) => [a.accountId, a.after.total]);
  /**
   * The budget begins on the real day, so the clock goes back to it. Each call is a millisecond later than the last: what
   * counts as spending depends on whether a row was entered before or after the budget began, and equal times vary by run.
   */
  const budgeting = (s: S) => {
    let at = Date.now();
    s.L.now = () => new Date(at++).toISOString();
    const day = s.L.now().slice(0, 10);
    return {
      day,
      envelope: (name: string) => s.L.listCategories().find((c) => c.id === s.cat(name))!.parent_id!,
      toDistribute: () => s.L.budgetView({ today: day, from: `${day.slice(0, 7)}-01`, to: `${day.slice(0, 7)}-31` }).toDistribute.amount,
    };
  };

  it("says To distribute as it is before anything, beside a suggestion that moves money and a category set", () => {
    const s = setup();
    const b = budgeting(s);
    const id = s.typed(s.checking, b.day, -700, "Market");
    s.run({ type: "distribute", amounts: [{ to: { categoryId: b.envelope("Groceries") }, amount: 1000 }], date: b.day, lastMoveId: null });
    s.suggest({ kind: "delete", transactionId: id, ...why }, { kind: "categories", changes: [{ action: "hide", category: b.envelope("Groceries") }] });
    const before = b.toDistribute();
    const outcome = s.L.suggestionsOutcome({});
    expect(outcome.toDistribute!.now).toBe(before);
    s.apply(undefined, s.items(), s.setOf());
    expect(outcome.toDistribute!.after).toBe(b.toDistribute());
  });

  it("counts a refiled approved row in To distribute, beside a category set", () => {
    const s = setup();
    const b = budgeting(s);
    s.run({ type: "distribute", amounts: [{ to: { categoryId: b.envelope("Groceries") }, amount: 1000 }], date: b.day, lastMoveId: null });
    const id = s.typed(s.checking, b.day, -700, "Market");
    s.suggest({ kind: "change", transactionId: id, categoryId: s.cat("Groceries"), ...why }, { kind: "categories", changes: [{ action: "hide", category: b.envelope("Entertainment") }] });
    const before = b.toDistribute();
    const outcome = s.L.suggestionsOutcome({});
    s.apply(undefined, s.items(), s.setOf());
    expect(b.toDistribute()).not.toBe(before);
    expect(outcome.toDistribute).toEqual({ now: before, after: b.toDistribute() });
  });

  it("runs a link that gets in a removal's way, as Apply does", () => {
    const s = setup();
    const keep = s.imported(s.checking, "HARDWARE BARN", "2026-03-01", -5000);
    const drop = s.imported(s.checking, "SOMETHING ELSE ENTIRELY", "2026-03-03", -5000, "file:csv:b");
    const other = s.imported(s.card, "PAYMENT RECEIVED", "2026-03-20", 5000);
    s.suggest({ kind: "duplicate", keepId: keep, removeId: drop, ...why }, { kind: "link", transactionId: keep, otherId: other, ...why });
    const outcome = s.L.suggestionsOutcome({});
    const done = s.apply();
    expect(done.leftOut).toHaveLength(1);
    expect(outcome.refused).toEqual(done.leftOut);
    expect(promised(outcome)).toEqual(totals(s.L, outcome));
  });

  it("matches Apply for any mix, ticked or not", () => {
    for (let seed = 1; seed <= 60; seed++) {
      let x = seed;
      const random = (n: number) => (x = (x * 48271) % 2147483647) % n;
      const s = setup();
      const b = budgeting(s);
      const { L, checking, card, cat } = s;
      const ids: string[] = [];
      for (let i = 0; i < 14; i++) {
        const accountId = random(2) ? checking : card;
        const id = s.typed(accountId, b.day, (random(3) ? -1 : 1) * (random(3) + 1) * 500, `Shop ${i}`);
        if (random(3) === 0) L.db.prepare("UPDATE transactions SET approved = 0 WHERE id = ?").run(id);
        ids.push(id);
      }
      for (let i = 0; i < 3; i++) {
        const out = s.typed(checking, b.day, -9000 - i, `Out ${i}`);
        const into = s.typed(card, b.day, 9000 + i, `In ${i}`);
        s.run({ type: "linkTransfer", id: out, otherId: into });
        ids.push(out, into);
      }
      s.run({ type: "distribute", amounts: [{ to: { categoryId: b.envelope("Groceries") }, amount: 1000 }], date: b.day, lastMoveId: null });
      const any = () => ids[random(ids.length)]!;
      const opposite = (id: string) => ids.filter((y) => s.tx(y).amount === -(s.tx(id).amount as number) && s.tx(y).account_id !== s.tx(id).account_id)[0] ?? any();
      const twin = (id: string) => ids.filter((y) => y !== id && s.tx(y).amount === s.tx(id).amount && s.tx(y).account_id === s.tx(id).account_id)[random(3)] ?? any();
      for (let i = 0; i < 40; i++) {
        const id = any();
        const item = (
          [
            () => ({ kind: "delete", transactionId: id }),
            () => ({ kind: "duplicate", keepId: id, removeId: twin(id) }),
            () => ({ kind: "cleared", transactionId: id, to: s.tx(id).cleared === "cleared" ? "uncleared" : "cleared" }),
            () => ({ kind: "link", transactionId: id, otherId: opposite(id) }),
            () => ({ kind: "unlink", transactionId: id }),
            () => ({ kind: "change", transactionId: id, memo: `note ${i}` }),
            () => ({ kind: "change", transactionId: id, categoryId: cat(random(2) ? "Groceries" : "Dining Out") }),
            () => ({ kind: "category", transactionId: id, categoryId: cat("Groceries") }),
            () => ({ kind: "add", accountId: checking, date: b.day, amount: -12345 - i, payee: "Water" }),
          ] as const
        )[random(9)]!();
        proposer(L)(ORIGIN, [{ ...item, ...why } as ProposalItem]);
      }
      if (random(2)) proposer(L)(ORIGIN, [{ kind: "categories", changes: [{ action: "hide", category: b.envelope("Groceries") }] }]);
      const listed = L.assistantSuggestions();
      const set = listed.categories;
      const leaveOut = listed.suggestions.filter((y) => y.stale || random(5) === 0).map((y) => y.id);
      const ticked = s.items().filter((y) => !leaveOut.includes(y.id));
      const outcome = L.suggestionsOutcome({ leaveOut });
      const before = b.toDistribute();
      if (!ticked.length && !set) continue;
      const done = s.apply(undefined, ticked, set ? s.setOf() : undefined);
      expect([seed, totals(L, outcome)]).toEqual([seed, promised(outcome)]);
      // What was tried and refused is what Apply left out; what shares no row with a change of money isn't tried.
      expect([seed, done.leftOut]).toEqual([seed, expect.arrayContaining(outcome.refused)]);
      const money = listed.suggestions.filter((y) => ["cleared", "add", "duplicate", "delete"].includes(y.kind)).map((y) => y.id);
      expect([seed, done.leftOut.filter((y) => money.includes(y.id))]).toEqual([seed, outcome.refused.filter((y) => money.includes(y.id))]);
      if (outcome.toDistribute) expect([seed, outcome.toDistribute]).toEqual([seed, { now: before, after: b.toDistribute() }]);
    }
  });
});

describe("what the screen needs", () => {
  it("counts each account's suggestions, and names the other side of a transfer a delete would leave", () => {
    const s = setup();
    const out = s.typed(s.checking, "2026-03-05", -5000, "Card payment");
    const into = s.typed(s.card, "2026-03-05", 5000, "Payment received");
    s.run({ type: "linkTransfer", id: out, otherId: into });
    const memo = s.typed(s.card, "2026-03-06", -700, "Shop");
    s.suggest({ kind: "delete", transactionId: out, ...why }, { kind: "change", transactionId: memo, memo: "a note", ...why });
    const counts = () => Object.fromEntries(s.L.listAccounts().map((a) => [a.id, a.suggestions]));
    expect(counts()).toEqual({ [s.checking]: 1, [s.card]: 1 });
    for (const id of [s.checking, s.card]) expect(s.L.assistantSuggestions(id).suggestions).toHaveLength(counts()[id] as number);
    const deleted = s.L.assistantSuggestions().suggestions.find((x) => x.kind === "delete")!;
    expect(deleted.other?.id).toBe(into);
  });
});

describe("a category that is only suggested", () => {
  const create = { action: "create" as const, ref: "new:pets", name: "Pets", parent: null };
  const set = (s: S, ...changes: object[]) => s.suggest({ kind: "categories", changes: (changes.length ? changes : [create]) as never });
  const toPets = (s: S, id: string) => s.suggest({ kind: "change", transactionId: id, categoryId: "new:pets", ...why });
  const pets = (s: S) => s.L.listCategories().find((c) => c.name === "Pets")?.id;
  const view = (s: S, id: string) => s.L.assistantSuggestions().suggestions.find((x) => x.id === id)!;
  const both = (s: S) => {
    const waiting = s.imported(s.checking, "PET SHOP", "2026-03-01", -1500);
    const approved = s.imported(s.checking, "VET", "2026-03-02", -2500);
    s.approve(approved);
    set(s);
    const [a] = toPets(s, waiting);
    const [b] = toPets(s, approved);
    return { waiting, approved, a: a!, b: b! };
  };

  it("is refused without a create of that ref in the same assistant's open set", () => {
    const s = setup();
    const id = s.imported(s.checking, "PET SHOP", "2026-03-01", -1500);
    const item: ProposalItem = { kind: "change", transactionId: id, categoryId: "new:pets", ...why };
    expect(proposer(s.L)(ORIGIN, [item])[0]).toMatchObject({ status: "skipped", code: "bad_category" });
    set(s);
    expect(proposer(s.L)({ kind: "mcp", name: "Other" }, [item])[0]).toMatchObject({ status: "skipped", code: "bad_category" });
  });

  it("is stored as a change on a waiting row and an approved one, writing nothing on either", () => {
    const s = setup();
    const { waiting, approved, a, b } = both(s);
    for (const id of [waiting, approved]) expect(s.tx(id).category_id).toBeNull();
    expect(s.tx(approved).approved).toBe(1);
    for (const id of [a, b]) {
      expect(view(s, id)).toMatchObject({ kind: "change", stale: null, made: { step: 1, name: "Pets" }, to: { categoryId: null, categoryPath: "Pets" } });
      expect(s.L.listProposals({}).find((p) => p.id === id)).toMatchObject({ categoryPath: "Pets" });
    }
    // The question under the row can't offer a category that isn't there.
    expect(s.L.getTransaction(approved)!.change_id).toBeNull();
    expect(proposer(s.L)(ORIGIN, [{ kind: "change", transactionId: waiting, categoryId: "new:pets", ...why }])[0]).toMatchObject({ status: "already_suggested" });
  });

  it("runs after the set, approves nothing, and undoes and redoes with it", () => {
    const s = setup();
    const { waiting, approved } = both(s);
    const then = state(s.L);
    const outcome = s.L.suggestionsOutcome({});
    expect(outcome.refused).toEqual([]);
    expect(pets(s)).toBeUndefined();
    expect(s.apply("one", s.items(), s.setOf())).toMatchObject({ applied: 3, leftOut: [] });
    for (const id of [waiting, approved]) expect(s.tx(id)).toMatchObject({ category_id: pets(s), category_source: "user" });
    expect(s.tx(waiting).approved).toBe(0);
    expect(s.tx(approved).approved).toBe(1);
    const applied = state(s.L);
    const undone = s.L.execute({ type: "undoAction", actionId: "one" }, "user").actionId;
    expect(state(s.L)).toBe(then);
    s.run({ type: "undoAction", actionId: undone });
    expect(state(s.L)).toBe(applied);
  });

  it("says it needs the category when its step is left out, and stays", () => {
    const s = setup();
    const { approved, a, b } = both(s);
    set(s, create, { action: "create", ref: "new:boats", name: "Boats", parent: null });
    // The new set took the place of the one the rows were suggested with.
    expect(view(s, a).stale).toBe("Needs Pets");
    for (const id of [a, b]) toPets(s, id === a ? (view(s, a).row!.id) : approved);
    const chosen = s.items(s.L.assistantSuggestions().suggestions.filter((x) => !x.stale).map((x) => x.id));
    expect(chosen).toHaveLength(2);
    expect(s.L.suggestionsOutcome({ leaveOutSteps: [1] }).refused.map((r) => r.reason)).toEqual(["Needs Pets", "Needs Pets"]);
    const done = s.apply("one", chosen, s.setOf([1]));
    expect(done.applied).toBe(1);
    expect(done.leftOut.map((x) => x.reason)).toEqual(["Needs Pets", "Needs Pets"]);
    for (const x of s.L.assistantSuggestions().suggestions) expect(x.stale).toBe("Needs Pets");
  });

  it("can be applied later once the set has made it", () => {
    const s = setup();
    const { waiting, approved, a, b } = both(s);
    s.apply(undefined, [], s.setOf());
    expect(view(s, a)).toMatchObject({ stale: null, made: null, to: { categoryId: pets(s), categoryPath: "Pets" } });
    expect(s.L.getTransaction(approved)!.change_id).toBeNull();
    expect(s.apply(undefined, s.items([a, b]))).toMatchObject({ applied: 2, leftOut: [] });
    expect(s.tx(waiting)).toMatchObject({ category_id: pets(s), approved: 0 });
  });

  it("files a row whose old category the same set merges away", () => {
    const s = setup();
    const id = s.imported(s.checking, "PET SHOP", "2026-03-01", -1500);
    s.run({ type: "categorize", id, version: s.tx(id).version as number, categoryId: s.cat("Groceries") });
    s.approve(id);
    set(s, create, { action: "merge", category: s.cat("Groceries"), into: s.cat("Dining Out") });
    toPets(s, id);
    expect(s.apply(undefined, s.items(), s.setOf())).toMatchObject({ applied: 3, leftOut: [] });
    expect(s.tx(id).category_id).toBe(pets(s));
  });

  it("takes the place of the assistant's own suggestion of another category", () => {
    const s = setup();
    const id = s.imported(s.checking, "PET SHOP", "2026-03-01", -1500);
    s.suggest({ kind: "category", transactionId: id, categoryId: s.cat("Groceries"), ...why });
    set(s);
    toPets(s, id);
    expect(s.L.assistantSuggestions().suggestions.map((x) => x.kind)).toEqual(["change"]);
    expect(s.tx(id).category_id).toBeNull();
  });
});

describe("To distribute with a row for a suggested category", () => {
  it.each([["ticked", [] as number[]], ["unticked", [1]]])("is what Apply leaves, with the step %s", (_, off) => {
    const s = setup();
    const { L, cat, run } = s;
    // The budget began on the real day, so the clock goes back to it.
    let at = Date.now();
    L.now = () => new Date(at++).toISOString();
    const day = L.now().slice(0, 10);
    const budget = () => L.budgetView({ today: day, from: `${day.slice(0, 7)}-01`, to: `${day.slice(0, 7)}-31` }).toDistribute.amount;
    const envelope = L.listCategories().find((c) => c.id === cat("Groceries"))!.parent_id!;
    run({ type: "distribute", amounts: [{ to: { categoryId: envelope }, amount: 5000 }], date: day, lastMoveId: null });
    const id = s.imported(s.checking, "PET SHOP", day, -1500);
    run({ type: "categorize", id, version: s.tx(id).version as number, categoryId: cat("Groceries") });
    s.approve(id);
    s.suggest({ kind: "categories", changes: [{ action: "create", ref: "new:pets", name: "Pets", parent: null }, { action: "create", ref: "new:boats", name: "Boats", parent: null }] });
    s.suggest({ kind: "change", transactionId: id, categoryId: "new:pets", ...why });
    const before = budget();
    const outcome = L.suggestionsOutcome({ leaveOutSteps: off });
    expect(budget()).toBe(before);
    s.apply(undefined, s.items(), s.setOf(off));
    expect(outcome.toDistribute).toEqual({ now: before, after: budget() });
    if (!off.length) expect(budget()).not.toBe(before);
  });
});

describe("the reasons before Apply", () => {
  it("are the ones Apply gives for a row another suggestion changed first", () => {
    const s = setup();
    const a = s.imported(s.checking, "PET SHOP", "2026-03-01", -1500);
    const b = s.imported(s.card, "PET SHOP CARD", "2026-03-01", 1500);
    s.suggest({ kind: "categories", changes: [{ action: "create", ref: "new:pets", name: "Pets", parent: null }] });
    s.suggest({ kind: "change", transactionId: a, categoryId: "new:pets", ...why }, { kind: "link", transactionId: a, otherId: b, ...why });
    const outcome = s.L.suggestionsOutcome({});
    const done = s.apply(undefined, s.items(), s.setOf());
    expect(outcome.refused).toEqual(done.leftOut);
    expect(done.leftOut).toHaveLength(1);
  });
});
