import { beforeEach, describe, expect, it } from "vitest";
import { clearRedo, clearStacks, newActionId, peekStacks, putRedo, putUndo, recordAction, setHousehold, stacksVersion, subscribeStacks, takeRedo, takeUndo } from "../src/undo.ts";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as any).sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
});
const e = (n: number) => ({ actionId: `a${n}`, label: `Did ${n}` });

describe("the tab's undo stack", () => {
  it("is last in, first out, and a new action empties the redo list", () => {
    recordAction(e(1));
    recordAction(e(2));
    const two = takeUndo()!;
    expect(two.actionId).toBe("a2");
    putRedo({ actionId: "u2", label: two.label });
    expect(takeRedo()).toEqual({ actionId: "u2", label: "Did 2" });
    putRedo({ actionId: "u2", label: "Did 2" });
    recordAction(e(3));
    expect(takeRedo()).toBeUndefined();
    expect(takeUndo()!.actionId).toBe("a3");
    expect(takeUndo()!.actionId).toBe("a1");
    expect(takeUndo()).toBeUndefined();
  });

  it("takes a given entry out of the middle, and redo's undo keeps the redo list", () => {
    recordAction(e(1));
    recordAction(e(2));
    expect(takeUndo("a1")!.actionId).toBe("a1");
    putRedo({ actionId: "r", label: "x" });
    putUndo({ actionId: "back", label: "y" });
    expect(takeRedo()!.actionId).toBe("r");
    expect(takeUndo()!.actionId).toBe("back");
  });

  it("empties only the redo list, as undoing a move does", () => {
    recordAction(e(1));
    recordAction({ ...e(2), noRedo: true });
    takeUndo();
    putRedo(e(3));
    clearRedo();
    expect(peekStacks()).toEqual({ undo: e(1), redo: undefined });
  });

  it("keeps 100, and empties on another household", () => {
    for (let i = 0; i < 120; i++) recordAction(e(i));
    expect(takeUndo()!.actionId).toBe("a119");
    for (let i = 0; i < 99; i++) takeUndo();
    expect(takeUndo()).toBeUndefined();
    recordAction(e(1));
    setHousehold("home");
    expect(takeUndo()!.actionId).toBe("a1");
    recordAction(e(2));
    setHousehold("home");
    setHousehold("other");
    expect(takeUndo()).toBeUndefined();
    recordAction(e(3));
    clearStacks();
    expect(takeUndo()).toBeUndefined();
  });
});

describe("what the top bar reads", () => {
  it("tells listeners on every change and peeks without taking", () => {
    let calls = 0;
    const off = subscribeStacks(() => calls++);
    const v0 = stacksVersion();
    recordAction(e(1));
    recordAction(e(2));
    expect(peekStacks()).toEqual({ undo: e(2), redo: undefined });
    expect(peekStacks().undo).toEqual(e(2)); // still there
    takeUndo();
    putRedo({ actionId: "r2", label: "Did 2" });
    expect(peekStacks()).toEqual({ undo: e(1), redo: { actionId: "r2", label: "Did 2" } });
    clearStacks();
    expect(peekStacks()).toEqual({ undo: undefined, redo: undefined });
    expect(calls).toBe(5);
    expect(stacksVersion()).toBe(v0 + 5);
    off();
    recordAction(e(3));
    expect(calls).toBe(5);
  });

  it("keeps working from memory when sessionStorage refuses writes, even with an older copy stored", () => {
    recordAction(e(1)); // stored
    (globalThis as any).sessionStorage.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    recordAction(e(2));
    expect(peekStacks().undo).toEqual(e(2));
    expect(takeUndo()!.actionId).toBe("a2");
    expect(takeUndo()!.actionId).toBe("a1");
    expect(takeUndo()).toBeUndefined();
  });

  it("goes back to sessionStorage once writes work again", () => {
    (globalThis as any).sessionStorage.setItem = () => {
      throw new Error("no");
    };
    recordAction(e(1));
    (globalThis as any).sessionStorage.setItem = (k: string, v: string) => void store.set(k, v);
    recordAction(e(2));
    expect(JSON.parse(store.get("gmoney.undo")!).undo.map((x: any) => x.actionId)).toEqual(["a1", "a2"]);
    store.clear();
    expect(peekStacks().undo).toBeUndefined();
  });
});

describe("action ids", () => {
  it("are version 4 UUIDs without crypto.randomUUID, which plain HTTP doesn't offer", () => {
    const real = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
    try {
      const ids = new Set(Array.from({ length: 200 }, newActionId));
      expect(ids.size).toBe(200);
      for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      Object.defineProperty(crypto, "randomUUID", { value: real, configurable: true });
    }
  });
});
