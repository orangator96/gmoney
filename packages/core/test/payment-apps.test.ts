import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, readsLikeTransfer, type ImportTx } from "../src/index.ts";

let L: Ledger;
let chk: string;
const account = (name: string, type: string) => (L.execute({ type: "createAccount", name, accountType: type } as any).result as any).id as string;
const tx = (externalId: string, date: string, amount: number, description: string): ImportTx => ({ externalId, date, amount, description, pending: false });
const sync = (accountId: string, rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId, transactions: rows }] });
const one = (accountId: string, description: string) => L.listTransactions({ accountId }).find((t) => t.bank_description === description)!;
const dining = () => L.listCategories().find((c) => c.name === "Dining Out")!.id;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  chk = account("Riverbend Checking", "checking");
});

describe("payment apps and cash", () => {
  it("start as ordinary spending when only the name suggests a transfer", () => {
    for (const d of ["VENMO PAYMENT 1001", "ZELLE TO SAM", "VENMO CASHOUT", "ATM WITHDRAWAL 0042"]) expect(readsLikeTransfer(d, -100, "checking")).toBe(false);
    expect(readsLikeTransfer("ZELLE TRANSFER TO SAV", -100, "checking")).toBe(true);
    sync(chk, [tx("v1", "2026-11-01", -2000, "VENMO PAYMENT 1001")]);
    expect(one(chk, "VENMO PAYMENT 1001")).toMatchObject({ transfer_state: "none", transfer_like: false });
    expect(L.reviewCounts().awaitingTransfers).toBe(0);
  });

  it("still ask about a matching row in an account the description names", () => {
    const venmo = account("Venmo", "cash");
    sync(venmo, [tx("a1", "2026-11-02", -5000, "Standard cash out")]);
    sync(chk, [tx("v1", "2026-11-03", 5000, "VENMO CASHOUT")]);
    expect(one(chk, "VENMO CASHOUT").transfer_state).toBe("suggested");
  });

  it("can be marked a transfer by hand and back, and a later sync keeps the answer", () => {
    const cash = account("Wallet", "cash");
    sync(chk, [tx("v1", "2026-11-01", -2000, "VENMO PAYMENT 1001")]);
    let t = one(chk, "VENMO PAYMENT 1001");
    L.execute({ type: "markTransfer", id: t.id, version: t.version, accountId: cash });
    sync(chk, [tx("v1", "2026-11-01", -2000, "VENMO PAYMENT 1001")]);
    expect(one(chk, "VENMO PAYMENT 1001").transfer_account).toBe("Wallet");
    L.execute({ type: "unlinkTransfer", id: t.id });
    t = one(chk, "VENMO PAYMENT 1001");
    L.execute({ type: "categorize", id: t.id, version: t.version, categoryId: dining() });
    sync(chk, [tx("v1", "2026-11-01", -2000, "VENMO PAYMENT 1001")]);
    expect(one(chk, "VENMO PAYMENT 1001")).toMatchObject({ category_id: dining(), transfer_peer_id: null });
  });

  it.each(["categorize", "approve"])("a learned pair never takes over a category the user gave (%s)", (how) => {
    const sav = account("Savings", "savings");
    // Teach the pair: the user marks one by hand.
    sync(sav, [tx("s1", "2026-10-01", 2000, "DEPOSIT")]);
    sync(chk, [tx("v1", "2026-10-01", -2000, "VENMO PAYMENT 1001")]);
    let t = one(chk, "VENMO PAYMENT 1001");
    L.execute({ type: "markTransfer", id: t.id, version: t.version, accountId: sav });
    // The next one is spending, on the user's word, before its look-alike deposit shows up.
    sync(chk, [tx("v2", "2026-11-01", -3000, "VENMO PAYMENT 1001")]);
    t = L.listTransactions({ accountId: chk }).find((x) => x.amount === -3000)!;
    if (how === "categorize") L.execute({ type: "categorize", id: t.id, version: t.version, categoryId: dining() });
    else {
      L.execute({ type: "createRule", pattern: "VENMO", categoryId: dining() } as any);
      t = L.listTransactions({ accountId: chk }).find((x) => x.amount === -3000)!;
      L.execute({ type: "approve", id: t.id, version: t.version });
    }
    sync(sav, [tx("s2", "2026-11-02", 3000, "DEPOSIT")]);
    expect(L.listTransactions({ accountId: chk }).find((x) => x.amount === -3000)).toMatchObject({ category_id: dining(), transfer_peer_id: null });
  });
});
