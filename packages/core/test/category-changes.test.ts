import { describe, expect, it } from "vitest";
import { Ledger, openDb, proposer, q, type CategoryChange, type Command, type ProposalOrigin } from "../src/index.ts";

const origin: ProposalOrigin = { kind: "mcp", name: "Assistant", model: "m1" };

const setup = () => {
  const L = new Ledger(openDb(":memory:"));
  let at = Date.parse("2026-12-10T12:00:00Z");
  L.now = () => new Date((at += 1000)).toISOString();
  const account = (L.execute({ type: "createAccount", name: "Everyday Checking", startingBalance: 0, startingDate: "2026-01-01" } as Command).result as { id: string }).id;
  const category = (name: string, parentId: string | null = null) => (L.execute({ type: "createCategory", name, parentId } as Command).result as { id: string }).id;
  const home = category("Household");
  const water = category("Water", home);
  const power = category("Power", home);
  const dining = category("Dining out");
  const coffee = category("Coffee shops");
  const spend = (categoryId: string, amount = -1000) => (L.execute({ type: "addTransaction", accountId: account, date: "2026-12-01", amount, payee: "Shop", categoryId } as Command).result as { id: string }).id;
  return { L, account, category, home, water, power, dining, coffee, spend };
};
type S = ReturnType<typeof setup>;

const suggest = (L: Ledger, changes: CategoryChange[], from: ProposalOrigin = origin) => proposer(L)(from, [{ kind: "categories", changes }])[0]!;
const tree = (L: Ledger) => L.listCategories().map((c) => `${c.path.join("/")}${c.hidden ? " (hidden)" : ""}`);
const apply = (L: Ledger, leaveOut: number[] = []) => {
  const v = L.categoryChanges(leaveOut)!;
  return L.execute({ type: "applyCategoryChanges", id: v.id, version: v.version, basis: v.basis, leaveOut });
};
const example = (s: S): CategoryChange[] => [
  { action: "create", ref: "new:bills", name: "Utilities", parent: null },
  { action: "move", category: s.water, parent: "new:bills" },
  { action: "move", category: s.power, parent: "new:bills" },
  { action: "rename", category: s.power, name: "Electricity" },
  { action: "merge", category: s.coffee, into: s.dining, reason: "Both are meals out" },
];

describe("category changes", () => {
  it("applies a set in order, as one action that undo and redo take whole", () => {
    const s = setup();
    const { L } = s;
    const tx = s.spend(s.coffee);
    s.spend(s.water);
    const before = tree(L);
    const toReview = L.reviewCounts();
    expect(suggest(L, example(s))).toMatchObject({ status: "created" });
    expect(tree(L)).toEqual(before);
    expect(L.reviewCounts()).toEqual({ ...toReview, categoryChanges: 5, assistant: 5 });
    expect(L.reviewQueue().proposals).toEqual([]);
    const v = L.categoryChanges()!;
    expect(v.steps.map((x) => [x.action, x.from?.join("/"), x.to?.join("/"), x.transactions, x.problem])).toEqual([
      ["create", undefined, "Utilities", 0, null],
      ["move", "Household/Water", "Utilities/Water", 1, null],
      ["move", "Household/Power", "Utilities/Power", 0, null],
      ["rename", "Utilities/Power", "Utilities/Electricity", 0, null],
      ["merge", "Coffee shops", "Dining out", 1, null],
    ]);
    expect(tree(L)).toEqual(before);
    const done = apply(L);
    const after = tree(L);
    expect(after).toEqual(expect.arrayContaining(["Utilities/Water", "Utilities/Electricity"]));
    expect(after).not.toContain("Coffee shops");
    expect(L.getTransaction(tx)!.category_id).toBe(s.dining);
    expect(L.categoryChanges()).toBeNull();
    const undo = L.execute({ type: "undoAction", actionId: done.actionId } as Command);
    expect(tree(L)).toEqual(before);
    expect(L.getTransaction(tx)!.category_id).toBe(s.coffee);
    expect(L.reviewCounts().categoryChanges).toBe(5);
    L.execute({ type: "undoAction", actionId: undo.actionId } as Command);
    expect(tree(L)).toEqual(after);
  });

  it("turns off what needs a change that is left out", () => {
    const s = setup();
    suggest(s.L, example(s));
    const v = s.L.categoryChanges([1])!;
    expect(v.steps.map((x) => [x.leftOut, x.problem])).toEqual([[true, null], [false, "Needs Utilities"], [false, "Needs Utilities"], [false, null], [false, null]]);
    expect(() => apply(s.L, [1])).toThrow(/changed since/);
    apply(s.L, [1, 2, 3]);
    expect(tree(s.L)).toContain("Household/Electricity");
    expect(tree(s.L)).not.toContain("Utilities");
    expect(s.L.listProposals({ status: "accepted" })[0]!.changes!.map((c) => c.leftOut)).toEqual([true, true, true, false, false]);
  });

  it("stores nothing when a change can't be made, and names every one", () => {
    const s = setup();
    s.spend(s.water);
    const r = suggest(s.L, [
      { action: "create", ref: "new:a", name: "Dining out", parent: null },
      { action: "delete", category: s.water },
      { action: "rename", category: s.power, name: "Electric" },
    ]);
    expect(r).toMatchObject({ status: "skipped", problems: [{ change: 1 }, { change: 2 }] });
    expect(q.all(s.L.db, "SELECT * FROM proposals")).toEqual([]);
    expect(suggest(s.L, [{ action: "rename", category: "new:later", name: "X" }])).toMatchObject({ status: "skipped", problems: [{ change: 1 }] });
  });

  it("does not merge away something that is inside and was not named", () => {
    const s = setup();
    const { L } = s;
    // Water moves out before its old group goes.
    suggest(L, [
      { action: "move", category: s.water, parent: null },
      { action: "merge", category: s.home, into: s.dining },
    ]);
    expect(L.categoryChanges([1])!.steps[1]!.problem).toBe("Water is inside it");
    s.category("Gas", s.home);
    expect(L.categoryChanges()!.steps[1]!.problem).toBe("Gas is inside it");
  });

  it("says why a step no longer works after the person changed things", () => {
    const s = setup();
    const { L } = s;
    suggest(L, [
      { action: "rename", category: s.water, name: "Water bill" },
      { action: "delete", category: s.coffee },
      { action: "hide", category: s.dining },
    ]);
    const v = L.categoryChanges()!;
    L.execute({ type: "renameCategory", id: s.water, version: L.listCategories().find((c) => c.id === s.water)!.version, name: "Aqua" } as Command);
    s.spend(s.coffee);
    L.execute({ type: "setCategoryHidden", id: s.dining, version: L.listCategories().find((c) => c.id === s.dining)!.version, hidden: true } as Command);
    expect(L.categoryChanges()!.steps.map((x) => x.problem)).toEqual(["It was renamed", expect.stringContaining("in use"), "It's already hidden"]);
    expect(() => L.execute({ type: "applyCategoryChanges", id: v.id, version: v.version, basis: v.basis, leaveOut: [] })).toThrow(/changed since/);
  });

  it("does not refuse the set for a new transaction, which moves along and comes back", () => {
    const s = setup();
    suggest(s.L, [{ action: "merge", category: s.coffee, into: s.dining }]);
    const v = s.L.categoryChanges()!;
    const tx = s.spend(s.coffee);
    s.L.execute({ type: "applyCategoryChanges", id: v.id, version: v.version, basis: v.basis, leaveOut: [] });
    expect(s.L.getTransaction(tx)!.category_id).toBe(s.dining);
  });

  it("flags a change that turns spending into money in", () => {
    const s = setup();
    s.spend(s.coffee);
    const income = s.L.listCategories().find((c) => c.role === "ready_to_assign")!.id;
    suggest(s.L, [{ action: "merge", category: s.coffee, into: income }, { action: "move", category: s.water, parent: income }]);
    expect(s.L.categoryChanges()!.steps.map((x) => x.income)).toEqual(["in", null]);
  });

  it("refuses a delete that would forget a waiting suggestion", () => {
    const s = setup();
    proposer(s.L)(origin, [{ kind: "rule", pattern: "COFFEE", categoryId: s.coffee }]);
    expect(suggest(s.L, [{ action: "delete", category: s.coffee }])).toMatchObject({ status: "skipped", problems: [{ message: expect.stringContaining("suggestion") }] });
  });

  it("keeps one set open, replaced by its own assistant only, and can be dismissed", () => {
    const s = setup();
    const { L } = s;
    const first: CategoryChange[] = [{ action: "hide", category: s.coffee }];
    suggest(L, first);
    expect(suggest(L, first)).toMatchObject({ status: "already_suggested" });
    expect(suggest(L, [{ action: "hide", category: s.water }], { kind: "mcp", name: "Other" })).toMatchObject({ code: "already_proposed" });
    expect(suggest(L, [{ action: "hide", category: s.water }])).toMatchObject({ status: "created" });
    const open = L.listProposals().find((p) => p.kind === "categories")!;
    expect(() => L.execute({ type: "acceptProposal", id: open.id, version: open.version } as Command)).toThrow(/Suggestions screen/);
    L.execute({ type: "dismissProposals", ids: [open.id] } as Command);
    expect(L.categoryChanges()).toBeNull();
    expect(suggest(L, [{ action: "hide", category: s.water }])).toMatchObject({ code: "dismissed_before" });
  });

  it("counts what uses each category", () => {
    const s = setup();
    s.spend(s.water);
    expect(s.L.categoryUses().find((c) => c.id === s.water)).toMatchObject({ transactions: 1, rules: 0, lastUsed: "2026-12-01", goal: false });
  });

  const versionOf = (L: Ledger, id: string) => L.listCategories().find((c) => c.id === id)!.version;
  const open = (L: Ledger) => q.all(L.db, "SELECT id FROM proposals WHERE kind = 'categories' AND status = 'open'").length;

  it.each(["apply", "dismissal"])("keeps one set open when an %s is undone after another was suggested", (how) => {
    const s = setup();
    const { L } = s;
    const a: CategoryChange[] = [{ action: "rename", category: s.water, name: "Aqua" }];
    suggest(L, a);
    const first = L.categoryChanges()!;
    const done = how === "apply" ? apply(L) : L.execute({ type: "dismissProposals", ids: [first.id] } as Command);
    suggest(L, [{ action: "hide", category: s.coffee }]);
    const undo = L.execute({ type: "undoAction", actionId: done.actionId } as Command);
    expect(open(L)).toBe(1);
    expect(L.categoryChanges()!.id).toBe(first.id);
    expect(suggest(L, a)).toMatchObject({ status: "already_suggested" });
    L.execute({ type: "undoAction", actionId: undo.actionId } as Command);
    expect(L.categoryChanges()!.steps[0]!.action).toBe("hide");
    expect(open(L)).toBe(1);
  });

  it("does not call a move of Ready to Assign money out", () => {
    const s = setup();
    const income = s.L.listCategories().find((c) => c.role === "ready_to_assign")!.id;
    s.spend(income, 5000);
    suggest(s.L, [{ action: "move", category: income, parent: s.home }]);
    expect(s.L.categoryChanges()!.steps[0]!.income).toBeNull();
  });

  it("needs the group a category was moved into before it can move it out", () => {
    const s = setup();
    for (const category of [s.coffee, s.water]) {
      suggest(s.L, [
        { action: "create", ref: "new:x", name: `Group ${category.slice(0, 4)}`, parent: null },
        { action: "move", category, parent: "new:x" },
        { action: "move", category, parent: s.dining },
      ]);
      expect(s.L.categoryChanges([1, 2])!.steps[2]!.problem).toMatch(/^Needs Group/);
    }
  });

  it("says a category is gone, or was moved", () => {
    const s = setup();
    const { L } = s;
    suggest(L, [{ action: "hide", category: s.coffee }, { action: "move", category: s.water, parent: null }]);
    L.execute({ type: "deleteCategory", id: s.coffee, version: versionOf(L, s.coffee) } as Command);
    L.execute({ type: "moveCategory", id: s.water, version: versionOf(L, s.water), parentId: s.dining, index: 0 } as Command);
    expect(L.categoryChanges()!.steps.map((x) => x.problem)).toEqual(["Coffee shops is gone", "It was moved"]);
  });

  it("writes nothing when a later change fails, or the set has a newer version", () => {
    const s = setup();
    const { L } = s;
    suggest(L, [{ action: "rename", category: s.water, name: "Aqua" }, { action: "delete", category: s.coffee }]);
    const v = L.categoryChanges()!;
    const run = (version: number) => () => L.execute({ type: "applyCategoryChanges", id: v.id, version, basis: v.basis, leaveOut: [] });
    expect(run(v.version + 1)).toThrow(/changed since/);
    // A new transaction leaves the basis alone, but the delete after the rename can't be made any more.
    s.spend(s.coffee);
    const before = JSON.stringify([q.all(L.db, "SELECT * FROM categories"), q.all(L.db, "SELECT * FROM proposals"), L.latestSeq()]);
    expect(run(v.version)).toThrow(/changed since/);
    expect(JSON.stringify([q.all(L.db, "SELECT * FROM categories"), q.all(L.db, "SELECT * FROM proposals"), L.latestSeq()])).toBe(before);
  });

  it("merges splits, rules, store products and file matches along", () => {
    const s = setup();
    const { L } = s;
    const tx = s.spend(s.water, -3000);
    L.execute({ type: "split", id: tx, version: L.getTransaction(tx)!.version, splits: [{ categoryId: s.coffee, amount: -1000 }, { categoryId: s.water, amount: -2000 }] } as Command);
    L.execute({ type: "createRule", pattern: "BEANS", matchType: "contains", categoryId: s.coffee } as Command);
    const now = L.now();
    q.run(L.db, "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES ('p1', 'amazon', 'beans', ?, 'c1', ?)", s.coffee, now);
    q.run(L.db, "INSERT INTO import_category_settings (key, label, mode, created_at, updated_at, version) VALUES ('app', 'App', 'map', ?, ?, 1)", now, now);
    q.run(L.db, "INSERT INTO import_category_maps (id, key, source_category, category_id, created_at, updated_at, version) VALUES ('m1', 'app', 'Cafes', ?, ?, ?, 1)", s.coffee, now, now);
    const uses = () => ["SELECT category_id AS c FROM splits", "SELECT set_category_id AS c FROM rules", "SELECT category_id AS c FROM retail_product_categories", "SELECT category_id AS c FROM import_category_maps"].map((sql) => q.all(L.db, sql).filter((r) => r.c === s.coffee).length);
    expect(uses()).toEqual([1, 1, 1, 1]);
    suggest(L, [{ action: "merge", category: s.coffee, into: s.dining }]);
    apply(L);
    expect(uses()).toEqual([0, 0, 0, 0]);
  });

  it.each([
    ["Store products", "INSERT INTO retail_product_categories (id, retailer, product_key, category_id, charge_id, taught_at) VALUES ('p1', 'amazon', 'beans', ?, 'c1', '2026-12-01')"],
    ["imported file", "INSERT INTO import_category_maps (id, key, source_category, category_id, created_at, updated_at, version) VALUES ('m1', 'app', 'Cafes', ?, '2026-12-01', '2026-12-01', 1)"],
    ["waiting suggestion", `INSERT INTO proposals (id, kind, status, parts, origin_kind, origin_name, dedupe_key, created_at, updated_at) VALUES ('w1', 'split', 'open', json_array(json_object('category_id', ?)), 'mcp', 'A', 'k', '2026-12-01', '2026-12-01')`],
  ])("refuses a delete that would forget: %s", (words, sql) => {
    const s = setup();
    q.run(s.L.db, "INSERT INTO import_category_settings (key, label, mode, created_at, updated_at, version) VALUES ('app', 'App', 'map', '2026-12-01', '2026-12-01', 1)");
    q.run(s.L.db, sql, s.coffee);
    expect(suggest(s.L, [{ action: "delete", category: s.coffee }])).toMatchObject({ status: "skipped", problems: [{ message: expect.stringContaining(words) }] });
  });
});
