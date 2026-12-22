import { beforeEach, describe, expect, it } from "vitest";
import { CATEGORY_SCHEMES, CommandError, Ledger, openDb, flattenScheme, type CategoryNode, type Command } from "../src/index.ts";

let L: Ledger;
let acct: string;
const run = (cmd: Command, actionId?: string) => L.execute(cmd, "user", actionId);
const tree = () => L.listCategories() as CategoryNode[];
const paths = () => tree().map((c) => c.path.join(" › "));
const find = (name: string) => tree().find((c) => c.name === name)!;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (run({ type: "createAccount", name: "Checking" }).result as any).id;
});

describe("starter schemes", () => {
  it("are four trees, each with exactly one Ready to Assign, original and unique by path", () => {
    expect(CATEGORY_SCHEMES.map((s) => s.id)).toEqual(["simple", "everyday-detail", "envelope-starter", "needs-wants-savings"]);
    for (const s of CATEGORY_SCHEMES) {
      const flat = flattenScheme(s.tree);
      expect(flat.filter((e) => e.role === "ready_to_assign")).toHaveLength(1);
      const keys = flat.map((e) => e.path.join("|").toLowerCase());
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("replace on fresh data installs the scheme, keeps Ready to Assign's row and role, in one undoable action", () => {
    const before = find("Ready to Assign");
    const r = run({ type: "applyCategoryScheme", schemeId: "everyday-detail", mode: "replace" });
    expect(r.undoable).toBe(true);
    expect(paths()).toContain("Food › Dining out › Coffee");
    expect(paths()).not.toContain("Bills");
    expect(paths().sort()).toEqual(flattenScheme(CATEGORY_SCHEMES.find((s) => s.id === "everyday-detail")!.tree).map((e) => e.path.join(" › ")).sort());
    const after = find("Ready to Assign");
    expect(after.id).toBe(before.id);
    expect(after.role).toBe("ready_to_assign");
    // Undo puts the seed back.
    run({ type: "undoAction", actionId: r.actionId });
    expect(paths()).toContain("Bills › Utilities");
    expect(paths()).not.toContain("Food");
    expect(find("Ready to Assign").id).toBe(before.id);
  });

  it("replace is refused once a transaction uses a category, but not for Ready to Assign alone", () => {
    const cat = find("Groceries");
    run({ type: "addTransaction", accountId: acct, date: "2026-12-05", amount: -1250, payee: "Market", categoryId: cat.id });
    expect(() => run({ type: "applyCategoryScheme", schemeId: "simple", mode: "replace" })).toThrow(CommandError);
    expect(paths()).toContain("Everyday › Groceries");
  });

  it("replace still works when only a starting balance (Ready to Assign) is filed", () => {
    run({ type: "createAccount", name: "Savings", startingBalance: 5000 });
    run({ type: "applyCategoryScheme", schemeId: "simple", mode: "replace" });
    expect(paths()).toContain("Groceries");
    expect(find("Ready to Assign").role).toBe("ready_to_assign");
  });

  it("replace is refused when a rule uses a category", () => {
    run({ type: "createRule", pattern: "Market", categoryId: find("Groceries").id });
    expect(() => run({ type: "applyCategoryScheme", schemeId: "simple", mode: "replace" })).toThrow(CommandError);
  });

  it("add inserts only missing paths, ignoring case, and keeps everything", () => {
    run({ type: "createCategory", name: "food", parentId: null });
    const food = find("food");
    run({ type: "createCategory", name: "GROCERIES", parentId: food.id });
    const r = run({ type: "applyCategoryScheme", schemeId: "everyday-detail", mode: "add" });
    const p = paths();
    expect(p.filter((x) => x.toLowerCase() === "food")).toHaveLength(1);
    expect(p.filter((x) => x.toLowerCase() === "food › groceries")).toHaveLength(1);
    expect(p).toContain("food › Dining out › Coffee");
    expect(p).toContain("Everyday › Groceries");
    expect(tree().filter((c) => c.role === "ready_to_assign")).toHaveLength(1);
    // Adding again changes nothing.
    const again = run({ type: "applyCategoryScheme", schemeId: "everyday-detail", mode: "add" });
    expect(again.result).toEqual({ added: 0, removed: 0 });
    expect(again.undoable).toBe(false);
    run({ type: "undoAction", actionId: r.actionId });
    expect(paths()).not.toContain("food › Dining out");
    expect(paths()).toContain("food › GROCERIES");
  });

  it("add works once categories are in use", () => {
    run({ type: "addTransaction", accountId: acct, date: "2026-12-05", amount: -1250, payee: "Market", categoryId: find("Groceries").id });
    run({ type: "applyCategoryScheme", schemeId: "needs-wants-savings", mode: "add" });
    expect(paths()).toContain("Needs › Housing");
    expect(paths()).toContain("Everyday › Groceries");
  });

  it("rejects an unknown scheme", () => {
    expect(() => run({ type: "applyCategoryScheme", schemeId: "nope", mode: "add" })).toThrow(CommandError);
  });
});
