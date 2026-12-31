import { describe, expect, it } from "vitest";
import type { Category } from "../src/api.ts";
import { checkNewCategory, defaultParent, isUntouchedSeed, makeNewCategory, parseNewCategory, splitPath, underOptions } from "../src/categoryPaths.ts";

let n = 0;
const cat = (path: string[], extra: Partial<Category> = {}): Category => ({
  id: `c${++n}`,
  name: path.at(-1)!,
  parent_id: null,
  sort: 0,
  hidden: false,
  visible: true,
  depth: path.length,
  path,
  leaf: true,
  role: null,
  income: false,
  version: 1,
  ...extra,
});
const rta = cat(["Income", "Ready to Assign"], { role: "ready_to_assign", income: true });
const food = cat(["Food"]);
const dining = cat(["Food", "Dining out"], { parent_id: food.id });
const travelDining = cat(["Travel", "Dining out"]);
const hidden = cat(["Old"], { hidden: true, visible: false });
const all = [rta, food, dining, hidden];

describe("splitPath", () => {
  it("splits on › or > and drops empty parts", () => {
    expect(splitPath("Dining out › Lunch")).toEqual(["Dining out", "Lunch"]);
    expect(splitPath(" Food>Dining out > Lunch ")).toEqual(["Food", "Dining out", "Lunch"]);
    expect(splitPath(" > ")).toEqual([]);
  });
});

describe("defaultParent", () => {
  it("is the row's current category, or the top level when there is none, it is hidden", () => {
    expect(defaultParent(all, dining.id)).toBe(dining.id);
    expect(defaultParent(all, null)).toBeNull();
    expect(defaultParent(all, hidden.id)).toBeNull();
    expect(defaultParent(all, rta.id)).toBe(rta.id);
  });
});

describe("parseNewCategory", () => {
  it("a plain name goes under the default parent and asks where", () => {
    expect(parseNewCategory("Lunch", all, dining.id)).toMatchObject({ name: "Lunch", parentId: dining.id, resolved: false, exact: null });
    expect(parseNewCategory("Lunch", all, null)).toMatchObject({ parentId: null, resolved: false });
  });
  it("a path whose parent matches one category skips the step", () => {
    expect(parseNewCategory("Dining out › Lunch", all, null)).toMatchObject({ name: "Lunch", parentId: dining.id, resolved: true });
    expect(parseNewCategory("food > dining OUT > Lunch", all, null)).toMatchObject({ name: "Lunch", parentId: dining.id, resolved: true });
  });
  it("a parent that fits two categories, or none, still asks", () => {
    const two = [...all, travelDining];
    const r = parseNewCategory("Dining out › Lunch", two, null)!;
    expect(r.resolved).toBe(false);
    expect(r.candidates).toHaveLength(2);
    expect(parseNewCategory("Nowhere › Lunch", all, food.id)).toMatchObject({ resolved: false, parentId: null, newParent: "Nowhere" });
  });
  it("finds an exact existing path (any case) and ignores hidden ones as parents", () => {
    expect(parseNewCategory("food › dining out", all)!.exact).toBe(dining);
    expect(parseNewCategory("Old › Thing", all)).toMatchObject({ resolved: false });
    expect(parseNewCategory("Ready to Assign › Salary", all)).toMatchObject({ resolved: true, parentId: rta.id });
    expect(parseNewCategory("  ", all)).toBeNull();
  });
});

describe("checkNewCategory", () => {
  it("mirrors the server's refusals", () => {
    expect(checkNewCategory(all, null, " ")).toBe("A category needs a name");
    expect(checkNewCategory(all, null, "x".repeat(61))).toMatch(/60 characters/);
    expect(checkNewCategory(all, food.id, "dining OUT")).toBe("There's already a Dining out under Food");
    expect(checkNewCategory(all, null, "food")).toBe("There's already a Food at the top level");
    expect(checkNewCategory(all, rta.id, "Salary")).toBeNull();
    expect(checkNewCategory(all, food.id, "Lunch")).toBeNull();
  });
});

describe("isUntouchedSeed", () => {
  const seed = [["Income"], ["Income", "Ready to Assign"], ["Food"]];
  const mk = (extra: Partial<Category> = {}) => [cat(["Income"]), cat(["Income", "Ready to Assign"], { role: "ready_to_assign", usage: { transactions: 3, splits: 0, rules: 0 } }), cat(["Food"], extra)];
  it("is true while the paths match and only Ready to Assign is used", () => {
    expect(isUntouchedSeed(mk(), seed)).toBe(true);
  });
  it("is false once something is used, hidden or renamed", () => {
    expect(isUntouchedSeed(mk({ usage: { transactions: 1, splits: 0, rules: 0 } }), seed)).toBe(false);
    expect(isUntouchedSeed(mk({ hidden: true }), seed)).toBe(false);
    expect(isUntouchedSeed(mk({ path: ["Eats"] }), seed)).toBe(false);
  });
});

describe("underOptions", () => {
  it("lists Top level and every possible parent when nothing is typed", () => {
    expect(underOptions(all, "").map((o) => o.label)).toEqual(["Top level", "Income › Ready to Assign", "Food", "Food › Dining out"]);
  });
  it("offers a new top-level parent for a name no category has, and keeps Top level on the list", () => {
    const o = underOptions(all, "Reimbursement");
    expect(o).toEqual([
      { id: null, label: "New “Reimbursement” at the top level", full: "Reimbursement", newParent: "Reimbursement" },
      { id: null, label: "Top level", full: "Top level" },
    ]);
  });
  it("matches come first, with the new-parent offer while no category has that exact name", () => {
    expect(underOptions(all, "din").map((o) => o.newParent ?? o.label)).toEqual(["Food › Dining out", "din", "Top level"]);
    expect(underOptions(all, "dining out").map((o) => o.newParent ?? o.label)).toEqual(["Food › Dining out", "Top level"]);
    expect(underOptions(all, "top").map((o) => o.label)).toEqual(["Top level", "New “top” at the top level"]);
  });
});

describe("makeNewCategory", () => {
  it("makes a new parent first and puts the category inside it", async () => {
    const cmds: unknown[] = [];
    const id = await makeNewCategory({ parentId: null, name: "Acme", newParent: "Reimbursement" }, async (cmd) => (cmds.push(cmd), `id${cmds.length}`));
    expect(cmds).toEqual([
      { type: "createCategory", parentId: null, name: "Reimbursement" },
      { type: "createCategory", parentId: "id1", name: "Acme" },
    ]);
    expect(id).toBe("id2");
  });
});

describe("parseNewCategory with a parent that doesn't exist", () => {
  it("starts the step on making that parent at the top level", () => {
    expect(parseNewCategory("Reimbursement › Acme", all, food.id)).toMatchObject({ name: "Acme", parentId: null, resolved: false, newParent: "Reimbursement" });
  });
});
