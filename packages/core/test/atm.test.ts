import { describe, expect, it } from "vitest";
import { Ledger, openDb, type Command, type ImportTx } from "../src/index.ts";
import { ATM_PAYEE, bankPayeeName } from "../src/payee.ts";

const of = (description: string, amount = -4000) => bankPayeeName({ description, amount });

describe("cash from an ATM, however a bank words it", () => {
  it.each([
    "ATM WITHDRAWAL 000412 MAIN ST SPRINGFIELD IL",
    "WITHDRAWAL ATM 0042 RIVERTON WY",
    "WITHDRAWAL AT ATM #0042",
    "NON-NETWORK ATM WITHDRAW 0042 MAIN ST",
    "HARBOR ATM 1105 #000001234 WITHDRWL MAIN ST",
    "ATM 0042 CASH WDL",
    "ATM DEBIT WITHDRAWAL 0042",
    "POS ATM WD LAKEWOOD OH",
  ])("%s", (d) => expect(of(d)).toBe(ATM_PAYEE));

  it.each(["ATM WITHDRAWAL FEE", "ATM FEE REBATE", "ATM DEPOSIT 0042", "ATM TRANSFER WITHDRAWAL TO SAVINGS", "ATMOSPHERE CAFE", "WITHDRAWAL MAIN ST"])("not %s", (d) => expect(of(d)).toBeNull());

  it("is filed alike once one is categorized", () => {
    const L = new Ledger(openDb(":memory:"));
    const run = (cmd: Command) => L.execute(cmd, "user");
    const acct = (run({ type: "createAccount", name: "Checking" }).result as { id: string }).id;
    let n = 0;
    const tx = (description: string, amount: number): ImportTx => ({ externalId: `a${++n}`, date: `2026-03-0${n}`, amount, description, pending: false });
    const sync = (...rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: rows }] });
    const rows = () => L.listTransactions({ accountId: acct });
    sync(tx("WITHDRAWAL ATM 0042 RIVERTON WY", -4000), tx("HARBOR ATM 1105 #000001234 WITHDRWL MAIN ST", -10000));
    const cash = (run({ type: "createCategory", parentId: null, name: "Cash spending" }).result as { id: string }).id;
    const first = rows().find((t) => t.amount === -4000)!;
    run({ type: "categorize", id: first.id, version: first.version, categoryId: cash });
    L.reguessPayees([first.payee_id!]);
    sync(tx("ATM 0099 CASH WDL LAKEWOOD OH", -6000));
    expect(rows().map((t) => [t.payee, t.category_id])).toEqual([1, 2, 3].map(() => [ATM_PAYEE, cash]));
  });
});
