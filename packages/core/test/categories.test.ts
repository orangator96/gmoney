import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, ConflictError, Ledger, UndoConflictError, openDb, q, type CategoryNode, type Command } from "../src/index.ts";
import { categorize } from "../src/categorize.ts";

let L: Ledger;
let acct: string;
const run = (cmd: Command, actionId?: string) => L.execute(cmd, "user", actionId);
const tree = () => L.listCategories() as CategoryNode[];
const find = (name: string) => tree().find((c) => c.name === name)!;
const create = (name: string, parent: CategoryNode | string | null = null, index?: number) =>
  run({ type: "createCategory", name, parentId: parent == null ? null : typeof parent === "string" ? parent : parent.id, index }).result as CategoryNode;
const label = (c: CategoryNode) => c.path.join(" › ");
const undo = (actionId: string) => run({ type: "undoAction", actionId });
const addTx = (categoryId: string | null, payee = "Corner Cafe") =>
  run({ type: "addTransaction", accountId: acct, date: "2026-12-05", amount: -1250, payee, categoryId }).result as any;
const ver = (name: string) => find(name).version;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (run({ type: "createAccount", name: "Checking" }).result as any).id;
});

describe("seeded tree", () => {
  it("has top-level groups with their categories below, and Ready to Assign marked by role", () => {
    const everyday = find("Everyday");
    expect(everyday).toMatchObject({ parent_id: null, depth: 1, leaf: false, visible: true });
    expect(find("Groceries")).toMatchObject({ parent_id: everyday.id, depth: 2, leaf: true, path: ["Everyday", "Groceries"] });
    expect(find("Ready to Assign").role).toBe("ready_to_assign");
  });
});

describe("create, rename, move, hide", () => {
  it("builds a five-level tree, and undo and redo each step", () => {
    let parent: CategoryNode | null = null;
    const made: CategoryNode[] = [];
    for (const n of ["L1", "L2", "L3", "L4", "L5"]) {
      const r = run({ type: "createCategory", name: n, parentId: parent?.id ?? null });
      parent = r.result as CategoryNode;
      made.push(parent);
      expect(r.undoable).toBe(true);
    }
    expect(parent!.depth).toBe(5);
    expect(label(parent!)).toBe("L1 › L2 › L3 › L4 › L5");
    const last = run({ type: "renameCategory", id: parent!.id, version: parent!.version, name: "Five" });
    expect(label(find("Five"))).toBe("L1 › L2 › L3 › L4 › Five");
    const back = undo(last.actionId);
    expect(find("L5")).toBeTruthy();
    undo(back.actionId);
    expect(find("Five")).toBeTruthy();
    // Move the whole branch under another top-level category.
    const l1 = find("L1");
    const mv = run({ type: "moveCategory", id: l1.id, version: l1.version, parentId: find("Fun").id, index: 0 });
    expect(label(find("Five"))).toBe("Fun › L1 › L2 › L3 › L4 › Five");
    expect(tree().find((c) => c.parent_id === find("Fun").id)!.name).toBe("L1");
    undo(mv.actionId);
    expect(find("L1").parent_id).toBeNull();
  });

  it("inserts at an index and renumbers the siblings; move reorders", () => {
    const food = create("Food");
    const a = create("Apples", food);
    const b = create("Bread", food);
    const c = create("Cheese", food, 0);
    const order = () => tree().filter((x) => x.parent_id === food.id).map((x) => x.name);
    expect(order()).toEqual(["Cheese", "Apples", "Bread"]);
    expect(a.sort).toBe(0); // the stored values were renumbered after the insert
    expect(find("Apples").sort).toBe(1);
    run({ type: "moveCategory", id: find("Cheese").id, version: ver("Cheese"), parentId: food.id, index: 2 });
    expect(order()).toEqual(["Apples", "Bread", "Cheese"]);
    void b; void c;
  });

  it("hides a subtree through its parent and brings it back as it was", () => {
    const food = create("Food");
    const kid = create("Kid", food);
    const hid = run({ type: "setCategoryHidden", id: food.id, version: food.version, hidden: true });
    expect(find("Kid")).toMatchObject({ hidden: false, visible: false });
    expect(find("Food")).toMatchObject({ hidden: true, visible: false });
    undo(hid.actionId);
    expect(find("Kid").visible).toBe(true);
    run({ type: "setCategoryHidden", id: kid.id, version: ver("Kid"), hidden: true });
    run({ type: "setCategoryHidden", id: find("Food").id, version: ver("Food"), hidden: true });
    run({ type: "setCategoryHidden", id: find("Food").id, version: ver("Food"), hidden: false });
    expect(find("Kid")).toMatchObject({ hidden: true, visible: false });
  });

  it("writes events for each command", () => {
    const food = create("Food");
    const kid = create("Kid", food);
    run({ type: "renameCategory", id: kid.id, version: kid.version, name: "Kids" });
    run({ type: "setCategoryHidden", id: kid.id, version: ver("Kids"), hidden: true });
    run({ type: "setCategoryHidden", id: kid.id, version: ver("Kids"), hidden: false });
    run({ type: "moveCategory", id: kid.id, version: ver("Kids"), parentId: null, index: 0 });
    run({ type: "deleteCategory", id: kid.id, version: ver("Kids") });
    const types = new Set(q.all(L.db, "SELECT type FROM events WHERE type LIKE 'category.%'").map((e) => e.type));
    for (const t of ["category.created", "category.renamed", "category.hidden", "category.shown", "category.moved", "category.deleted", "category.reordered"]) expect(types.has(t), t).toBe(true);
  });
});

describe("refusals", () => {
  it("refuses empty, long and duplicate sibling names (any case), but allows the same name elsewhere", () => {
    const food = create("Food");
    create("Groceries", food);
    expect(() => create("   ", food)).toThrow(CommandError);
    expect(() => create("x".repeat(61), food)).toThrow(/60/);
    expect(() => create(" groceries ", food)).toThrow(/already a Groceries under Food/);
    expect(() => create("FOOD")).toThrow(/already a Food/);
    expect(create("Groceries", find("Fun")).name).toBe("Groceries");
    const k = create("Other", food);
    expect(() => run({ type: "renameCategory", id: k.id, version: k.version, name: "groceries" })).toThrow(/already/);
    expect(() => run({ type: "moveCategory", id: find("Groceries").id, version: ver("Groceries"), parentId: find("Fun").id, index: 0 })).not.toThrow(/x/);
  });

  it("refuses a cycle, and a missing parent", () => {
    const a = create("A");
    const b = create("B", a);
    const c = create("C", b);
    expect(() => run({ type: "moveCategory", id: a.id, version: a.version, parentId: c.id, index: 0 })).toThrow(/inside itself/);
    expect(() => run({ type: "moveCategory", id: a.id, version: a.version, parentId: a.id, index: 0 })).toThrow(/inside itself/);
    expect(() => create("X", "nope")).toThrow(/not found/);
  });

  it("answers a stale version with a conflict", () => {
    const a = create("A");
    run({ type: "renameCategory", id: a.id, version: a.version, name: "A2" });
    expect(() => run({ type: "renameCategory", id: a.id, version: a.version, name: "A3" })).toThrow(ConflictError);
    expect(() => run({ type: "setCategoryHidden", id: a.id, version: a.version, hidden: true })).toThrow(ConflictError);
    expect(() => run({ type: "deleteCategory", id: a.id, version: a.version })).toThrow(ConflictError);
  });

  it("protects Ready to Assign: rename and move are fine, delete, hide and children are not", () => {
    const r = find("Ready to Assign");
    expect(() => run({ type: "setCategoryHidden", id: r.id, version: r.version, hidden: true })).toThrow(/needed for starting balances/);
    expect(() => run({ type: "deleteCategory", id: r.id, version: r.version })).toThrow(/needed for starting balances/);
    expect(() => run({ type: "deleteCategory", id: r.parent_id!, version: find("Income").version })).toThrow(/needed for starting balances/);
    expect(() => create("Kid", r)).toThrow(/can't have/);
    run({ type: "renameCategory", id: r.id, version: r.version, name: "To budget" });
    run({ type: "moveCategory", id: r.id, version: ver("To budget"), parentId: find("Fun").id, index: 0 });
    expect(find("To budget").role).toBe("ready_to_assign");
    // Starting balances still find it after the rename.
    const card = run({ type: "createAccount", name: "Savings", accountType: "savings", startingBalance: 1000, startingDate: "2026-12-01" }).result as any;
    expect(L.listTransactions({ accountId: card.id })[0].category_id).toBe(find("To budget").id);
  });
});

describe("adding a child to a used category", () => {
  it("leaves transactions, splits and rules on the parent", () => {
    const dining = find("Dining Out");
    const t = addTx(dining.id);
    const t2 = addTx(find("Gas").id, "Shell");
    run({ type: "split", id: t2.id, version: L.getTransaction(t2.id)!.version, splits: [{ categoryId: dining.id, amount: -1000 }, { categoryId: find("Gas").id, amount: -250 }] });
    run({ type: "createRule", pattern: "TACO", categoryId: dining.id });
    create("Lunch", dining);
    expect(L.getTransaction(t.id)!.category_id).toBe(dining.id);
    expect(q.get(L.db, "SELECT COUNT(*) AS n FROM splits WHERE category_id = ?", dining.id)!.n).toBe(1);
    expect(q.get(L.db, "SELECT COUNT(*) AS n FROM rules WHERE set_category_id = ?", dining.id)!.n).toBe(1);
  });
});

describe("delete and merge", () => {
  function used() {
    const food = create("Meals");
    const diner = create("Diner", food);
    const coffee = create("Beans", diner);
    const t1 = addTx(diner.id);
    const t2 = addTx(coffee.id, "Bean");
    run({ type: "split", id: t2.id, version: L.getTransaction(t2.id)!.version, splits: [{ categoryId: coffee.id, amount: -1000 }, { categoryId: diner.id, amount: -250 }] });
    run({ type: "createRule", pattern: "BEAN", categoryId: coffee.id });
    return { food, diner, coffee, t1, t2 };
  }
  const snap = () => ({
    cats: q.all(L.db, "SELECT id, parent_id, name, sort, hidden FROM categories ORDER BY id"),
    tx: q.all(L.db, "SELECT id, category_id FROM transactions ORDER BY id"),
    sp: q.all(L.db, "SELECT id, category_id FROM splits ORDER BY id"),
    ru: q.all(L.db, "SELECT id, set_category_id FROM rules ORDER BY id"),
  });

  it("deletes an unused category right away", () => {
    const a = create("Empty");
    run({ type: "deleteCategory", id: a.id, version: a.version });
    expect(tree().some((c) => c.id === a.id)).toBe(false);
  });

  it("refuses a used subtree without a target, or with one inside it", () => {
    const { food, coffee } = used();
    expect(() => run({ type: "deleteCategory", id: food.id, version: food.version })).toThrow(/in use/);
    expect(() => run({ type: "deleteCategory", id: food.id, version: food.version, mergeInto: coffee.id })).toThrow(/outside/);
    expect(() => run({ type: "deleteCategory", id: food.id, version: food.version, mergeInto: "nope" })).toThrow(/doesn't exist/);
  });

  it("moves every reference to the target (a parent too), deletes the subtree, and one undo restores it all", () => {
    const { food, t1, t2 } = used();
    const before = snap();
    const gro = find("Groceries");
    const r = run({ type: "deleteCategory", id: food.id, version: food.version, mergeInto: gro.id });
    expect(r.result).toMatchObject({ deleted: 3, moved: 4 });
    expect(tree().some((c) => ["Meals", "Diner", "Beans"].includes(c.name))).toBe(false);
    expect(L.getTransaction(t1.id)!.category_id).toBe(gro.id);
    expect(L.getTransaction(t2.id)!.splits.every((s: any) => s.category_id === gro.id)).toBe(true);
    expect(q.get(L.db, "SELECT set_category_id AS c FROM rules")!.c).toBe(gro.id);
    const back = undo(r.actionId);
    expect(snap()).toEqual(before);
    const again = undo(back.actionId);
    expect(again.undoable).toBe(true);
    expect(tree().some((c) => c.name === "Meals")).toBe(false);
  });

  it("refuses to undo when a moved row was changed afterwards", () => {
    const { food, t1 } = used();
    const gro = find("Groceries");
    const r = run({ type: "deleteCategory", id: food.id, version: food.version, mergeInto: gro.id });
    run({ type: "categorize", id: t1.id, version: L.getTransaction(t1.id)!.version, categoryId: find("Gas").id });
    expect(() => undo(r.actionId)).toThrow(UndoConflictError);
  });

  it("only deleted transactions in a category don't block its deletion", () => {
    const a = create("Temp");
    const t = addTx(a.id);
    run({ type: "deleteManualTransaction", id: t.id, version: L.getTransaction(t.id)!.version });
    const r = run({ type: "deleteCategory", id: a.id, version: a.version });
    expect(q.get(L.db, "SELECT category_id AS c FROM transactions WHERE id = ?", t.id)!.c).toBeNull();
    undo(r.actionId);
    expect(q.get(L.db, "SELECT category_id AS c FROM transactions WHERE id = ?", t.id)!.c).toBe(a.id);
  });
});

describe("assigning categories", () => {
  it("accepts a parent and a hidden category, and refuses an unknown one", () => {
    const parent = find("Everyday");
    const hidden = find("Pharmacy");
    run({ type: "setCategoryHidden", id: hidden.id, version: hidden.version, hidden: true });
    const t = addTx(parent.id);
    expect(L.getTransaction(t.id)!.category_id).toBe(parent.id);
    run({ type: "categorize", id: t.id, version: L.getTransaction(t.id)!.version, categoryId: hidden.id });
    expect(() => run({ type: "categorize", id: t.id, version: L.getTransaction(t.id)!.version, categoryId: "nope" })).toThrow(/Unknown category/);
    expect(() => addTx("nope")).toThrow(/Unknown category/);
    expect(() => run({ type: "createRule", pattern: "ZZ", categoryId: "nope" })).toThrow(/Unknown category/);
    expect(() => run({ type: "createRule", pattern: "ZZ", categoryId: hidden.id })).not.toThrow();
    expect(() => run({ type: "split", id: t.id, version: L.getTransaction(t.id)!.version, splits: [{ categoryId: parent.id, amount: -1000 }, { categoryId: "nope", amount: -250 }] })).toThrow(/Unknown category/);
  });
});

describe("guesses skip hidden categories", () => {
  it("a rule or payee history pointing at a hidden category gives no guess; the rule stays", () => {
    const coffee = find("Coffee");
    run({ type: "createRule", pattern: "BEAN", categoryId: coffee.id, payee: "Bean There" });
    const g = () => categorize(L, { description: "BEAN HOUSE", key: "BEAN HOUSE", payeeId: null, amount: -500, date: "2026-12-01" });
    expect(g().categoryId).toBe(coffee.id);
    run({ type: "setCategoryHidden", id: coffee.id, version: coffee.version, hidden: true });
    expect(g()).toMatchObject({ categoryId: null, source: null, payee: "Bean There" });
    expect(q.get(L.db, "SELECT COUNT(*) AS n FROM rules")!.n).toBe(1);
    // Hiding the parent does the same for its children.
    run({ type: "setCategoryHidden", id: coffee.id, version: ver("Coffee"), hidden: false });
    expect(g().categoryId).toBe(coffee.id);
    run({ type: "setCategoryHidden", id: find("Everyday").id, version: ver("Everyday"), hidden: true });
    expect(g().categoryId).toBeNull();
  });

  it("the add row's last-time category is dropped when hidden", () => {
    const t = addTx(find("Gas").id, "Shell");
    expect(L.listPayees().find((p) => p.name === "Shell")!.defaultCategoryId).toBe(find("Gas").id);
    run({ type: "setCategoryHidden", id: find("Gas").id, version: ver("Gas"), hidden: true });
    expect(L.listPayees().find((p) => p.name === "Shell")!.defaultCategoryId).toBeNull();
    void t;
  });
});
