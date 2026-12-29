import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, Ledger, csvExport, openDb, type TransactionQuery } from "../src/index.ts";

let L: Ledger;
const NOW = "2026-12-01T00:00:00.000Z";
const run = (c: Parameters<Ledger["execute"]>[0]) => L.execute(c, "user").result as any;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  const beta = run({ type: "createAccount", name: "beta" }).id;
  const alpha = run({ type: "createAccount", name: "Alpha" }).id;
  const food = run({ type: "createCategory", parentId: null, name: "Food" }).id;
  const art = run({ type: "createCategory", parentId: null, name: "art" }).id;
  // Ties in every column: repeated dates, amounts, names differing only in case, and blanks.
  const payees = ["Zed", "apple", "Apple", "Mango"];
  for (let i = 0; i < 37; i++) {
    const t = run({ type: "addTransaction", accountId: i % 2 ? alpha : beta, date: `2026-11-${String((i % 5) + 1).padStart(2, "0")}`, amount: ((i % 7) - 3) * 100 || 50, payee: payees[i % 4]!, ...(i % 3 ? { categoryId: i % 2 ? food : art } : {}) });
    L.db.prepare("UPDATE transactions SET created_at = ? WHERE id = ?").run(NOW, t.id);
  }
});

const paged = (query: TransactionQuery, limit = 5) => {
  const out: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const p = L.pageTransactions(query, { cursor, limit });
    out.push(...p.rows.map((t) => t.id));
    if (!p.next) return out;
    cursor = p.next;
  }
};

const VALUES = {
  date: (t: any) => t.date,
  payee: (t: any) => (t.payee ?? "").toLowerCase(),
  category: (t: any) => (t.category ?? "").toLowerCase(),
  account: (t: any) => t.account.toLowerCase(),
  amount: (t: any) => t.amount,
} as const;

describe("sorting the list", () => {
  for (const sort of ["date", "payee", "category", "account", "amount"] as const) {
    for (const sortDir of ["asc", "desc"] as const) {
      it(`pages every row once by ${sort}, ${sortDir}`, () => {
        const all = L.pageTransactions({ sort, sortDir }, { limit: 500 }).rows;
        expect(all).toHaveLength(37);
        expect(paged({ sort, sortDir })).toEqual(all.map((t) => t.id));
        const values = all.map((t) => VALUES[sort](t));
        const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        expect(values).toEqual(sortDir === "asc" ? sorted : sorted.reverse());
        // A refresh of the first two pages gives the same ten rows.
        const two = L.pageTransactions({ sort, sortDir }, { limit: 10 });
        expect(L.pageTransactions({ sort, sortDir }, { through: two.end! }).rows.map((t) => t.id)).toEqual(two.rows.map((t) => t.id));
      });
    }
  }

  it("lists equal values newest first", () => {
    const rows = L.pageTransactions({ sort: "account", sortDir: "asc" }, { limit: 500 }).rows.filter((t) => t.account === "Alpha");
    expect(rows.map((t) => t.date)).toEqual(rows.map((t) => t.date).sort().reverse());
  });

  it("sorts a transfer as its row reads: its payee, and the other account as its category", () => {
    const [a, b] = ["Alpha", "beta"].map((name) => L.listAccounts().find((x) => x.name === name)!.id);
    const out = run({ type: "addTransaction", accountId: a, date: "2026-10-01", amount: -12345, payee: "Aardvark" });
    run({ type: "markTransfer", id: out.id, version: L.getTransaction(out.id)!.version, accountId: b });
    const by = (sort: "payee" | "category") => L.pageTransactions({ sort, sortDir: "asc" }, { limit: 500 }).rows.map((t) => t.id);
    expect(by("payee").slice(0, 2)).toContain(out.id);
    // "To beta" sits after the blanks, art and Food, and after "From Alpha" on the other side.
    const categories = by("category");
    const other = L.getTransaction(out.id)!.transfer_peer_id!;
    expect(categories.indexOf(out.id)).toBe(categories.length - 1);
    expect(categories.indexOf(other)).toBeLessThan(categories.length - 1);
  });

  it("downloads in the list's order", () => {
    const query = { sort: "amount", sortDir: "asc" } as const;
    const csv = [...csvExport(L.db, query)].join("").trim().split("\r\n").slice(1);
    expect(csv.map((line) => line.split(",").at(-1))).toEqual(paged(query));
  });

  it("refuses a page marker from another order", () => {
    const byPayee = L.pageTransactions({ sort: "payee" }, { limit: 3 }).next!;
    const usual = L.pageTransactions({}, { limit: 3 }).next!;
    for (const [query, cursor] of [[{}, byPayee], [{ sort: "amount" }, byPayee], [{ sort: "payee", sortDir: "asc" }, byPayee], [{ sort: "payee" }, usual]] as const) {
      expect(() => L.pageTransactions(query, { cursor })).toThrow(CommandError);
    }
  });
});
