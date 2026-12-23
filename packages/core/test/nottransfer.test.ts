import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, readsLikeTransfer, type ImportTx } from "../src/index.ts";

let L: Ledger;
let chk: string;
const tx = (p: Partial<ImportTx> & { externalId: string; amount: number; description: string; date: string }): ImportTx => ({ pending: false, ...p });
const sync = (rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: chk, transactions: rows }] });
const rows = () => L.listTransactions({ accountId: chk });
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  chk = (L.execute({ type: "createAccount", name: "Checking" }).result as any).id;
});

describe("not a transfer", () => {
  it("bill pay leaving a bank account isn't transfer wording; a payment arriving on a card still is", () => {
    expect(readsLikeTransfer("RIVERBEND WASTE ONLINE PMT ***1POS", -4755, "checking")).toBe(false);
    expect(readsLikeTransfer("CITY POWER ONLINE PAYMENT", -12000, null)).toBe(false);
    expect(readsLikeTransfer("HARBOR CARD ONLINE PAYMENT", 12000, "credit")).toBe(true);
    expect(readsLikeTransfer("ONLINE TRANSFER TO SAV ...4321", -5000, "checking")).toBe(true);
    expect(readsLikeTransfer("HARBOR CARD AUTOPAY", -5000, "checking")).toBe(true);
  });

  it("answers for every waiting row of the payee in the account, and new ones don't wait", () => {
    sync([
      tx({ externalId: "v1", date: "2026-11-01", amount: -2000, description: "VENMO TRANSFER 1001" }),
      tx({ externalId: "v2", date: "2026-11-08", amount: -3500, description: "VENMO TRANSFER 1002" }),
    ]);
    const [a, b] = rows();
    expect([a.transfer_state, b.transfer_state]).toEqual(["awaiting", "awaiting"]);
    expect(a.payee_id).toBe(b.payee_id);
    const r = L.execute({ type: "notTransfer", id: a.id, version: a.version }).result as any;
    expect(r.declined).toBe(2);
    expect(rows().map((t) => t.transfer_state)).toEqual(["declined", "declined"]);
    expect(L.reviewQueue().awaitingTransfers).toHaveLength(0);
    expect(L.transactionDetail(a.id)!.history.at(-1)).toMatchObject({ kind: "not_transfer", by: "you" });

    sync([tx({ externalId: "v3", date: "2026-11-15", amount: -900, description: "VENMO TRANSFER 1003" })]);
    const c = rows().find((t) => t.amount === -900)!;
    expect(c.transfer_state).toBe("none");
    expect(L.reviewQueue().awaitingTransfers).toHaveLength(0);
    expect(L.transactionDetail(c.id)!.history.at(-1)).toMatchObject({ kind: "not_transfer", by: "gmoney" });
  });

  it("choosing a category for a waiting row answers it too", () => {
    sync([tx({ externalId: "z1", date: "2026-11-01", amount: -2000, description: "ZELLE TRANSFER TO SAM" })]);
    const t = rows()[0];
    expect(t.transfer_state).toBe("awaiting");
    L.execute({ type: "categorize", id: t.id, version: t.version, categoryId: cat("Dining Out") });
    expect(rows()[0].transfer_state).toBe("declined");
  });

  it("a declined payee's new row doesn't wait, but still pairs when its other side turns up", () => {
    const sav = (L.execute({ type: "createAccount", name: "Savings" }).result as any).id;
    sync([tx({ externalId: "v1", date: "2026-11-01", amount: -2000, description: "VENMO TRANSFER 1001" })]);
    const a = rows()[0];
    L.execute({ type: "notTransfer", id: a.id, version: a.version });
    sync([tx({ externalId: "v2", date: "2026-11-10", amount: -7000, description: "VENMO TRANSFER 1002" })]);
    const b = rows().find((t) => t.amount === -7000)!;
    expect(b.transfer_state).toBe("none");
    expect(L.reviewQueue().awaitingTransfers).toHaveLength(0);
    expect(L.transactionDetail(b.id)!.history.filter((h) => h.kind === "not_transfer")).toHaveLength(1);
    L.importBatch({ source: "test:bank", accounts: [{ accountId: sav, transactions: [tx({ externalId: "x1", date: "2026-11-11", amount: 7000, description: "VENMO CASHOUT" })] }] });
    sync([]);
    const again = rows().find((t) => t.amount === -7000)!;
    expect(["suggested", "linked"]).toContain(again.transfer_peer_id ? "linked" : again.transfer_state);
    expect(L.transactionDetail(b.id)!.history.filter((h) => h.kind === "not_transfer")).toHaveLength(1);
  });

  it("closes an open transfer question and frees the other side; refuses a linked row and a stale version", () => {
    const sav = (L.execute({ type: "createAccount", name: "Savings" }).result as any).id;
    sync([tx({ externalId: "t1", date: "2026-11-01", amount: -5000, description: "ONLINE TRANSFER TO SAV" })]);
    L.importBatch({ source: "test:bank", accounts: [{ accountId: sav, transactions: [tx({ externalId: "t2", date: "2026-11-04", amount: 5000, description: "DEPOSIT" })] }] });
    const t = rows()[0];
    const other = L.listTransactions({ accountId: sav })[0];
    expect(t.transfer_state).toBe("suggested");
    L.execute({ type: "notTransfer", id: t.id, version: t.version });
    expect(rows()[0].transfer_state).toBe("declined");
    expect(L.listTransactions({ accountId: sav })[0].transfer_state).toBe(other.transfer_like ? "awaiting" : "none");
    expect(L.reviewQueue().suggestions.filter((s) => s.kind === "transfer")).toHaveLength(0);
    expect(() => L.execute({ type: "notTransfer", id: t.id, version: t.version })).toThrow();
    // Linked: answered by unlinking, not here.
    const s2 = L.listTransactions({ accountId: sav })[0];
    L.execute({ type: "addTransaction", accountId: chk, date: "2026-11-20", amount: -1200, payee: "Move" });
    L.execute({ type: "addTransaction", accountId: sav, date: "2026-11-20", amount: 1200, payee: "Move" });
    const m1 = rows().find((x) => x.amount === -1200)!;
    const m2 = L.listTransactions({ accountId: sav }).find((x) => x.amount === 1200)!;
    L.execute({ type: "linkTransfer", id: m1.id, otherId: m2.id });
    const linked = L.getTransaction(m1.id)!;
    expect(() => L.execute({ type: "notTransfer", id: linked.id, version: linked.version })).toThrow(/linked/);
    expect(s2).toBeTruthy();
  });
});
