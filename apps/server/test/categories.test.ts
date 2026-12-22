import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, Secrets, openDb } from "@gmoney/core";
import { createApi } from "../src/app.ts";

let L: Ledger;
let api: ReturnType<typeof createApi>["api"];

const post = (cmd: unknown) => api.request("/commands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cmd) });
const cats = async (usage = false) => (await (await api.request(`/categories${usage ? "?usage=1" : ""}`)).json()) as any[];

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  api = createApi(L, Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-cat-")), "secret.key")) as any, { refreshWaiting: false }).api;
});

describe("categories API", () => {
  it("returns the tree with paths, and /state carries the same list", async () => {
    const list = await cats();
    const coffee = list.find((c) => c.name === "Coffee");
    expect(coffee).toMatchObject({ depth: 2, path: ["Everyday", "Coffee"], leaf: true, visible: true, role: null });
    expect(coffee.usage).toBeUndefined();
    const state = (await (await api.request("/state")).json()) as any;
    expect(state.categories).toEqual(list);
  });

  it("adds usage counts with ?usage=1 (live transactions only)", async () => {
    const acct = (L.execute({ type: "createAccount", name: "Checking" }).result as any).id;
    const coffee = (await cats()).find((c) => c.name === "Coffee");
    const t = L.execute({ type: "addTransaction", accountId: acct, date: "2026-12-05", amount: -500, payee: "Bean", categoryId: coffee.id }).result as any;
    L.execute({ type: "addTransaction", accountId: acct, date: "2026-12-06", amount: -500, payee: "Bean", categoryId: coffee.id });
    L.execute({ type: "deleteManualTransaction", id: t.id, version: L.getTransaction(t.id)!.version });
    L.execute({ type: "createRule", pattern: "BEAN", categoryId: coffee.id });
    const list = await cats(true);
    expect(list.find((c) => c.name === "Coffee").usage).toEqual({ transactions: 1, splits: 0, rules: 1 });
    expect(list.find((c) => c.name === "Gas").usage).toEqual({ transactions: 0, splits: 0, rules: 0 });
  });

  it("creates, renames, moves and deletes through commands; refuses bad ones with 400 and stale ones with 409", async () => {
    const created = await post({ type: "createCategory", parentId: null, name: "Pets" });
    expect(created.status).toBe(200);
    const pets = ((await created.json()) as any).result;
    expect(pets).toMatchObject({ name: "Pets", depth: 1 });
    expect((await post({ type: "createCategory", parentId: null, name: "pets" })).status).toBe(400);
    expect((await post({ type: "renameCategory", id: pets.id, version: pets.version, name: "Animals" })).status).toBe(200);
    const stale = await post({ type: "renameCategory", id: pets.id, version: pets.version, name: "Critters" });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as any).current).toMatchObject({ name: "Animals" });
    const food = (await cats()).find((c) => c.name === "Everyday");
    const now = (await cats()).find((c) => c.name === "Animals");
    expect((await post({ type: "moveCategory", id: food.id, version: food.version, parentId: food.id, index: 0 })).status).toBe(400);
    expect((await post({ type: "moveCategory", id: now.id, version: now.version, parentId: food.id, index: 0 })).status).toBe(200);
    const moved = (await cats()).find((c) => c.name === "Animals");
    expect(moved.path).toEqual(["Everyday", "Animals"]);
    expect((await post({ type: "deleteCategory", id: moved.id, version: moved.version })).status).toBe(200);
    expect((await cats()).some((c) => c.name === "Animals")).toBe(false);
  });

  it("lists the starter schemes and applies one through a command", async () => {
    const schemes = (await (await api.request("/category-schemes")).json()) as any[];
    expect(schemes.map((x) => x.id)).toContain("everyday-detail");
    expect(schemes.every((x) => x.name && x.description && Array.isArray(x.tree))).toBe(true);
    const r = await post({ type: "applyCategoryScheme", schemeId: "everyday-detail", mode: "replace" });
    expect(r.status).toBe(200);
    expect((await cats()).some((c) => c.path.join(" › ") === "Food › Dining out › Coffee")).toBe(true);
    expect((await post({ type: "applyCategoryScheme", schemeId: "nope", mode: "add" })).status).toBe(404);
  });
});
