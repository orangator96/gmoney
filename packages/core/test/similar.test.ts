import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, SIMILAR, SimilarModel, featuresOf, openDb, similarBuilds, similarModel, type Command, type ImportTx } from "../src/index.ts";

let L: Ledger;
let chk: string;
let day = 0;

const run = (cmd: Command) => L.execute(cmd, "user");
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const date = () => `2026-${String(1 + Math.floor(day / 28)).padStart(2, "0")}-${String(1 + (day++ % 28)).padStart(2, "0")}`;
const descOf = new Map<string, string>();
const tx = (id: string, description: string, amount = -900): ImportTx => {
  descOf.set(id, description);
  return { externalId: id, date: "2026-12-10", amount, description, pending: false };
};
const sync = (rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: chk, transactions: rows }] });
const row = (id: string) => L.listTransactions({ accountId: chk, limit: 5000 }).find((t) => t.bank_description === descOf.get(id))!;

/** Approved rows through the real path: a bank row, categorized and approved by the user. */
function approvedMany(n: number, description: (i: number) => string, category: string, amount = -900) {
  for (let i = 0; i < n; i++) {
    const id = `${category}-${description(i)}-${i}-${day}`;
    sync([{ externalId: id, date: date(), amount: amount - i, description: description(i), pending: false }]);
    const r = L.listTransactions({ accountId: chk }).find((t) => t.bank_description === description(i) && t.amount === amount - i)!;
    L.execute({ type: "categorize", id: r.id, version: r.version, categoryId: cat(category) }, "user");
    const r2 = L.getTransaction(r.id)!;
    L.execute({ type: "approve", id: r.id, version: r2.version }, "user");
  }
}

function history() {
  approvedMany(14, (i) => `GREENGROCER MARKET ${100 + i}`, "Groceries", -6000);
  approvedMany(10, (i) => `BEAN THERE COFFEE ${200 + i}`, "Coffee", -450);
  approvedMany(10, (i) => `LUNA TAQUERIA ${300 + i}`, "Dining Out", -2500);
}

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  day = 0;
  chk = (run({ type: "createAccount", name: "Checking", startingBalance: 0, startingDate: "2025-12-01" }).result as any).id;
});

describe("features", () => {
  it("keeps words, drops numbers, short and stop words, and adds payee, account, sign and size", () => {
    const f = featuresOf({ text: "SQ *HILLTOP COFFEE #0412 POS DEBIT VISA", payeeId: "p1", accountId: "a1", amount: -450 });
    expect(f).toEqual(["a:a1", "b:0", "p:p1", "s:-", "w:COFFEE", "w:HILLTOP"]);
    expect(featuresOf({ text: "", payeeId: null, accountId: null, amount: 200000 })).toEqual(["b:6", "s:+"]);
    expect(featuresOf({ text: "a b ab abc abc", payeeId: null, accountId: null, amount: -1500 })).toEqual(["b:2", "s:-", "w:ABC"]);
  });
});

describe("the model", () => {
  const rows = (n: number, text: string, categoryId: string) => Array.from({ length: n }, (_, i) => ({ text: `${text} ${i}`, payeeId: null, accountId: "a", amount: -500, categoryId }));
  const visible = () => true;

  it("abstains under 30 training rows", () => {
    const m = new SimilarModel();
    for (const r of rows(20, "COFFEE SHOP", "coffee")) m.add(r);
    expect(m.guess({ text: "NEW COFFEE", payeeId: null, accountId: "a", amount: -500 }, visible)).toBeNull();
  });

  it("guesses from a shared word, counts the similar rows, and is repeatable", () => {
    const m = new SimilarModel();
    for (const r of [...rows(15, "COFFEE SHOP", "coffee"), ...rows(15, "FUEL STOP", "fuel")]) m.add(r);
    const g = m.guess({ text: "HILLTOP COFFEE", payeeId: null, accountId: "a", amount: -500 }, visible);
    expect(g).toMatchObject({ categoryId: "coffee", similarCount: 15 });
    expect(g!.confidence).toBeGreaterThanOrEqual(SIMILAR.minConfidence);
    expect(m.guess({ text: "HILLTOP COFFEE", payeeId: null, accountId: "a", amount: -500 }, visible)).toEqual(g);
  });

  it("abstains when nothing is shared (account, sign and size alone never guess)", () => {
    const m = new SimilarModel();
    for (const r of [...rows(15, "COFFEE SHOP", "coffee"), ...rows(15, "FUEL STOP", "fuel")]) m.add(r);
    expect(m.guess({ text: "ZEBRA TAILORING", payeeId: null, accountId: "a", amount: -500 }, visible)).toBeNull();
  });

  it("abstains with fewer than 3 similar rows or a weak posterior", () => {
    const m = new SimilarModel();
    for (const r of [...rows(2, "UNIQUE COFFEE", "coffee"), ...rows(30, "FUEL STOP", "fuel")]) m.add(r);
    expect(m.guess({ text: "UNIQUE COFFEE", payeeId: null, accountId: "a", amount: -500 }, visible)).toBeNull();
    const mixed = new SimilarModel();
    for (const r of [...rows(15, "MIXED SHOP", "a"), ...rows(15, "MIXED SHOP", "b")]) mixed.add(r);
    expect(mixed.guess({ text: "MIXED SHOP", payeeId: null, accountId: "a", amount: -500 }, visible)).toBeNull();
  });

  it("only a visible category can win", () => {
    const m = new SimilarModel();
    for (const r of [...rows(20, "COFFEE SHOP", "coffee"), ...rows(15, "FUEL STOP", "fuel")]) m.add(r);
    expect(m.guess({ text: "COFFEE SHOP", payeeId: null, accountId: "a", amount: -500 }, (id) => id !== "coffee")).toBeNull();
  });
});

describe("in the importer", () => {
  it("guesses an unseen payee that shares a word, and writes the count into the event", () => {
    history();
    sync([tx("new1", "SQ *HILLTOP COFFEE 0412", -475)]);
    const t = row("new1");
    expect(t.category_id).toBe(cat("Coffee"));
    expect(t.category_source).toBe("similar");
    expect(t.category_confidence).toBeGreaterThanOrEqual(0.8);
    const ev = L.db.prepare("SELECT data FROM events WHERE type = 'transaction.imported' AND entity_id = ?").get(t.id) as any;
    expect(JSON.parse(ev.data).similar_count).toBeGreaterThanOrEqual(3);
    const h = L.transactionDetail(t.id)!.history;
    const g = h.find((e) => e.kind === "category_guessed") as any;
    expect(g).toMatchObject({ how: "similar", category: expect.stringContaining("Coffee") });
    expect(g.similarCount).toBeGreaterThanOrEqual(3);
  });

  it("switched off in Settings → AI: waiting rows drop its guesses at once, new rows get none, and undo brings them back", () => {
    history();
    sync([tx("new1", "SQ *HILLTOP COFFEE 0412", -475)]);
    expect(row("new1").category_source).toBe("similar");
    const r = L.execute({ type: "setAiSetting", key: "similar_guess", value: "off" }, "user");
    expect(row("new1").category_id).toBeNull();
    sync([tx("new2", "HILLTOP COFFEE ROASTERS", -500)]);
    expect(row("new2").category_source).not.toBe("similar");
    L.execute({ type: "undoAction", actionId: r.actionId }, "user");
    expect(row("new1").category_source).toBe("similar");
  });

  it("leaves a merchant with nothing like it uncategorized", () => {
    history();
    sync([tx("odd1", "ZEBRA TAILORING 22", -9000)]);
    expect(row("odd1").category_id).toBeNull();
  });

  it("a rule, the inflow rule and payee history win over it", () => {
    history();
    run({ type: "createRule", pattern: "HILLTOP", categoryId: cat("Dining Out"), payee: "Hilltop" });
    sync([tx("r1", "HILLTOP COFFEE 1", -475)]);
    expect(row("r1")).toMatchObject({ category_source: "rule", category_id: cat("Dining Out") });
    sync([tx("in1", "COFFEE REFUND PAYROLL", 250000)]);
    expect(row("in1").category_source).toBe("inflow");
    sync([tx("h1", "BEAN THERE COFFEE 200", -450)]);
    expect(row("h1").category_source).toBe("history");
  });

  it("does nothing without enough approved rows (the scorecard corpus approves nothing)", () => {
    sync([tx("a", "COFFEE ONE"), tx("b", "COFFEE TWO"), tx("c", "COFFEE THREE")]);
    expect(L.listTransactions({ accountId: chk }).every((t) => t.category_source !== "similar")).toBe(true);
    expect(similarModel(L).guess({ text: "COFFEE", payeeId: null, accountId: chk, amount: -500 }, () => true)).toBeNull();
  });

  it("retrains after an approval, not after an import of unapproved rows", () => {
    history();
    sync([tx("x1", "HILLTOP COFFEE 1", -475)]);
    const before = similarBuilds.count;
    sync([tx("x2", "ORCHARD COFFEE 2", -475), tx("x3", "SUMMIT FUEL 3", -4000)]);
    expect(similarBuilds.count).toBe(before);
    const t = row("x1");
    L.execute({ type: "approve", id: t.id, version: t.version }, "user");
    sync([tx("x4", "HILLTOP COFFEE 4", -475)]);
    expect(similarBuilds.count).toBe(before + 1);
  });
});

describe("re-guessing the rows waiting", () => {
  it("leaves approved, split, user-categorized and model-guessed rows alone", () => {
    sync([tx("w1", "HILLTOP COFFEE 1", -475), tx("w2", "ORCHARD COFFEE 2", -475), tx("w3", "COFFEE THREE 3", -475), tx("w4", "COFFEE FOUR 4", -475)]);
    const [w1, w2, w3, w4] = ["w1", "w2", "w3", "w4"].map(row);
    L.execute({ type: "categorize", id: w1.id, version: w1.version, categoryId: cat("Dining Out") }, "user");
    L.execute({ type: "approve", id: w2.id, version: w2.version }, "user");
    L.db.prepare("UPDATE transactions SET category_id = ?, category_source = 'model' WHERE id = ?").run(cat("Groceries"), w3.id);
    history();
    // A new rule triggers a re-guess of everything waiting.
    run({ type: "createRule", pattern: "NOTHING MATCHES THIS", categoryId: cat("Groceries") });
    expect(row("w1")).toMatchObject({ category_id: cat("Dining Out"), category_source: "user" });
    expect(row("w2").category_source).not.toBe("similar");
    expect(row("w3")).toMatchObject({ category_id: cat("Groceries"), category_source: "model" });
    expect(row("w4").category_source).toBe("similar");
  });
});
