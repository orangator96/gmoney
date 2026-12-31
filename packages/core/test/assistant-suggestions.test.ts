import { describe, expect, it } from "vitest";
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
