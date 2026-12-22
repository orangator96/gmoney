import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, Ledger, openDb, parseAmountSearch, APPROVABLE } from "../src/index.ts";

let L: Ledger;
let acct: string;
const NOW = "2026-12-01T00:00:00.000Z";

function insert(id: string, o: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id, account_id: acct, date: "2026-12-01", amount: -1000, bank_description: "SOMETHING", pending: 0, approved: 0,
    created_at: NOW, updated_at: NOW, ...o,
  };
  const cols = Object.keys(row);
  L.db.prepare(`INSERT INTO transactions (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...(cols.map((c) => row[c]) as any[]));
}

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (L.execute({ type: "createAccount", name: "Checking" }).result as any).id;
});

describe("parseAmountSearch", () => {
  it("reads cents, whole dollars and signs", () => {
    expect(parseAmountSearch("12.5")).toEqual({ lo: 1250, hi: 1250, sign: "any" });
    expect(parseAmountSearch("12.50")).toEqual({ lo: 1250, hi: 1250, sign: "any" });
    expect(parseAmountSearch("12")).toEqual({ lo: 1200, hi: 1299, sign: "any" });
    expect(parseAmountSearch("-12.50")).toEqual({ lo: 1250, hi: 1250, sign: "out" });
    expect(parseAmountSearch("+12.50")).toEqual({ lo: 1250, hi: 1250, sign: "in" });
    expect(parseAmountSearch("$1,2,3")).toEqual({ lo: 12300, hi: 12399, sign: "any" });
    expect(parseAmountSearch("−12")).toMatchObject({ sign: "out" });
    expect(parseAmountSearch("0")).toEqual({ lo: 0, hi: 99, sign: "any" });
    expect(parseAmountSearch("-0")).toEqual({ lo: 0, hi: 99, sign: "out" });
  });
  it("refuses what isn't money", () => {
    for (const t of ["$", "", "-", "abc", "1.234", "1.2.3", "coffee 5"]) expect(parseAmountSearch(t)).toBeNull();
  });
});

describe("paging", () => {
  it("pages 1,200 rows sharing a date and created_at once each, in id order, newest first", () => {
    L.db.exec("BEGIN");
    for (let i = 0; i < 1200; i++) insert(`id${String(i).padStart(4, "0")}`);
    L.db.exec("COMMIT");
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    for (;;) {
      const p = L.pageTransactions({}, { cursor, limit: 200 });
      expect(p.total).toBe(1200);
      seen.push(...p.rows.map((r) => r.id));
      pages++;
      if (!p.next) break;
      cursor = p.next;
    }
    expect(pages).toBe(6);
    expect(seen).toHaveLength(1200);
    expect(new Set(seen).size).toBe(1200);
    expect(seen).toEqual([...seen].sort().reverse());
  });
  it("through returns the window down to the cursor row", () => {
    L.db.exec("BEGIN");
    for (let i = 0; i < 30; i++) insert(`id${String(i).padStart(4, "0")}`, { date: `2026-11-${String(i + 1).padStart(2, "0")}` });
    L.db.exec("COMMIT");
    const first = L.pageTransactions({}, { limit: 10 });
    const w = L.pageTransactions({}, { through: first.next! });
    expect(w.rows.length).toBe(10);
    expect(w.next).toBeNull();
    expect(() => L.pageTransactions({}, { cursor: "nope" })).toThrow(CommandError);
  });
});

describe("search", () => {
  it("ANDs words across payee, description, memo and split memo; case-insensitive; wildcards literal", () => {
    const payee = L.ensurePayee("Blue Bottle");
    insert("a", { payee_id: payee, bank_description: "SQ *BLUE BOTTLE" });
    insert("b", { bank_description: "GROCERY", memo: "birthday cake" });
    insert("c", { bank_description: "100% JUICE" });
    insert("d", { bank_description: "1000 JUICE" });
    insert("e", { bank_description: "OTHER" });
    L.db.prepare("INSERT INTO splits (id, transaction_id, amount, memo) VALUES ('s1','e',-500,'party balloons')").run();
    const ids = (search: string) => L.listTransactions({ search }).map((t) => t.id).sort();
    expect(ids("blue coffee")).toEqual([]);
    expect(ids("BLUE bottle")).toEqual(["a"]);
    expect(ids("cake grocery")).toEqual(["b"]);
    expect(ids("balloons")).toEqual(["e"]);
    expect(ids("100%")).toEqual(["c"]);
    expect(ids("1_00")).toEqual([]);
  });
  it("matches amounts either direction, by sign, by whole dollars, and still finds text", () => {
    insert("o", { amount: -1250 });
    insert("i", { amount: 1250 });
    insert("w", { amount: -1299 });
    insert("n", { amount: -1300 });
    insert("e", { amount: -700, bank_description: "7-ELEVEN" });
    const ids = (search: string) => L.listTransactions({ search }).map((t) => t.id).sort();
    expect(ids("12.5")).toEqual(["i", "o"]);
    expect(ids("12.50")).toEqual(["i", "o"]);
    expect(ids("-12.50")).toEqual(["o"]);
    expect(ids("+12.50")).toEqual(["i"]);
    expect(ids("12")).toEqual(["i", "o", "w"]);
    expect(ids("7")).toEqual(["e"]);
  });
});

describe("total, approvable and resolve", () => {
  it("counts the whole query and agrees with the web rules per needs_review value", () => {
    const values = [null, "possible_duplicate", "split_mismatch", "reconciled_changed", "pending_disappeared"];
    let n = 0;
    for (const approved of [0, 1])
      for (const changed of [0, 1])
        for (const nr of values) insert(`r${n++}`, { approved, changed_by_bank: changed, needs_review: nr });
    const needsApprove = (t: any) => !t.approved || t.changed_by_bank || t.needs_review === "pending_disappeared";
    const blocked = (t: any) => t.needs_review === "split_mismatch" || t.needs_review === "reconciled_changed";
    const all = L.listTransactions({ limit: 100 });
    const want = all.filter((t) => needsApprove(t) && !blocked(t)).length;
    const p = L.pageTransactions({}, { limit: 3 });
    expect(p.rows).toHaveLength(3);
    expect(p.total).toBe(20);
    expect(p.approvable).toBe(want);
    expect(L.db.prepare(`SELECT COUNT(*) AS n FROM transactions t WHERE ${APPROVABLE}`).get()).toEqual({ n: want });
  });
  it("resolves a query minus exceptions with versions, and refuses over 20,000", () => {
    insert("x1", { bank_description: "COFFEE ONE" });
    insert("x2", { bank_description: "COFFEE TWO" });
    insert("x3", { bank_description: "TEA" });
    const rows = L.resolveSelection({ search: "coffee" }, ["x2"]);
    expect(rows.map((r) => r.id)).toEqual(["x1"]);
    expect(rows[0]).toMatchObject({ version: 1, approved: false, has_splits: false, in_suggestion: false });
    L.db.exec("BEGIN");
    const st = L.db.prepare("INSERT INTO transactions (id, account_id, date, amount, bank_description, pending, approved, created_at, updated_at) VALUES (?, ?, '2026-01-01', -1, 'BULK', 0, 0, ?, ?)");
    for (let i = 0; i < 20_001; i++) st.run(`bulk${i}`, acct, NOW, NOW);
    L.db.exec("COMMIT");
    expect(() => L.resolveSelection({ search: "bulk" })).toThrow(/20,000/);
  });
});
