import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type Command, type ImportTx } from "../src/index.ts";
import { bankPayeeName } from "../src/payee.ts";

let L: Ledger;
let acct: string;
let n = 0;
const run = (cmd: Command) => L.execute(cmd, "user");
const tx = (description: string, raw?: Record<string, unknown>, amount = -6000, externalId = `x${++n}`): ImportTx => ({ externalId, date: "2026-11-05", amount, description, pending: false, raw });
const sync = (...rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: rows }] });
const rows = () => L.listTransactions({ accountId: acct });
const row = (description: string) => rows().find((t) => t.bank_description === description)!;
const name = (description: string) => q.get(L.db, "SELECT name FROM payees WHERE id = ?", row(description).payee_id)!.name;
const cat = (n: string) => L.listCategories().find((c) => c.name === n)!.id;
const said = { payee: "ATM Withdrawal", memo: "ATM WITHDRAWAL" };
const TOWN = "00012345 Springfield IL";
const OTHER = "00067890 Riverton WY";

beforeEach(() => {
  n = 0;
  L = new Ledger(openDb(":memory:"));
  acct = (run({ type: "createAccount", name: "Checking", last4: "1234" }).result as any).id;
});

describe("bankPayeeName", () => {
  const of = (description: string, raw?: Record<string, unknown>, amount = -6000) => bankPayeeName({ description, raw, amount });
  it("reads a withdrawal however the bank says it", () => {
    expect(of(TOWN, { payee: "ATM Withdrawal" })).toBe("ATM Withdrawal");
    expect(of(TOWN, { payee: "", memo: "ATM CASH WITHDRAWAL" })).toBe("ATM Withdrawal");
    expect(of(TOWN, { type: "ATM", name: "SPRINGFIELD BRANCH" })).toBe("ATM Withdrawal");
    expect(of("ATM WITHDRAWAL 000412 MAIN ST SPRINGFIELD IL")).toBe("ATM Withdrawal");
    expect(of("ATM W/D 0042 RIVERTON")).toBe("ATM Withdrawal");
    expect(of("Cash Withdrawal at ATM 17", { payee: "Withdrawal" })).toBe("ATM Withdrawal");
  });
  it("leaves fees, rebates, money in and everything else alone", () => {
    expect(of("ATM WITHDRAWAL FEE")).toBeNull();
    expect(of(TOWN, { type: "ATM", memo: "SURCHARGE" })).toBeNull();
    expect(of("ATM FEE REBATE", said, 300)).toBeNull();
    expect(of(TOWN, said, 6000)).toBeNull();
    expect(of("ATM DEPOSIT", { type: "ATM" }, 6000)).toBeNull();
    expect(of("CORNER MARKET", { payee: "Purchase" })).toBeNull();
    expect(of("ATMOSPHERE COFFEE")).toBeNull();
    expect(of(TOWN)).toBeNull();
  });
});

describe("ATM withdrawals on import", () => {
  it("share one payee across towns, and its category", () => {
    sync(tx(TOWN, said));
    expect(name(TOWN)).toBe("ATM Withdrawal");
    const first = row(TOWN);
    run({ type: "categorize", id: first.id, version: first.version, categoryId: cat("Dining Out") });
    run({ type: "approve", id: first.id, version: L.getTransaction(first.id)!.version });
    sync(tx(OTHER, said));
    expect(name(OTHER)).toBe("ATM Withdrawal");
    expect(row(OTHER).category_id).toBe(cat("Dining Out"));
  });

  it("asks nothing about merging the new payee, and keeps a fee out of it", () => {
    sync(tx(TOWN, said));
    sync(tx("ATM WITHDRAWAL FEE", undefined, -300));
    expect(name("ATM WITHDRAWAL FEE")).not.toBe("ATM Withdrawal");
  });

  it("keeps a user's rename of the description, and a rule's payee", () => {
    sync(tx(TOWN, said));
    const first = row(TOWN);
    run({ type: "setPayee", id: first.id, version: first.version, payee: "Pocket Money" });
    run({ type: "createRule", pattern: "RIVERTON", payee: "Riverton Cash" } as Command);
    sync(tx(TOWN, said), tx(OTHER, said));
    expect(rows().filter((t) => t.bank_description === TOWN).map((t) => t.payee_id)).toEqual([row(TOWN).payee_id, row(TOWN).payee_id]);
    expect(name(TOWN)).toBe("Pocket Money");
    expect(name(OTHER)).toBe("Riverton Cash");
  });
});

describe("rows imported before", () => {
  // As an earlier version stored them: named from the description, with the bank's words only in the record.
  const old = (...descriptions: string[]) => {
    sync(...descriptions.map((d) => tx(d, undefined, -6000, d)));
    q.run(L.db, "UPDATE imported_records SET raw = ?", JSON.stringify(said));
  };

  it("are renamed by the next sync while they wait for review", () => {
    old(TOWN);
    expect(name(TOWN)).toBe("Springfield");
    sync(tx("CORNER MARKET", undefined, -900));
    expect(name(TOWN)).toBe("ATM Withdrawal");
    expect(name("CORNER MARKET")).toBe("Corner Market");
  });

  it("but not approved or renamed ones", () => {
    old(TOWN, OTHER);
    run({ type: "approve", id: row(TOWN).id, version: row(TOWN).version });
    run({ type: "setPayee", id: row(OTHER).id, version: row(OTHER).version, payee: "Pocket Money" });
    sync(tx("CORNER MARKET", undefined, -900));
    expect(name(TOWN)).toBe("Springfield");
    expect(name(OTHER)).toBe("Pocket Money");
  });
});
