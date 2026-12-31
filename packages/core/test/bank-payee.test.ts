import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type Command, type ImportTx } from "../src/index.ts";
import { reguessWaiting } from "../src/categorize.ts";
import { bankPayeeName } from "../src/payee.ts";

// Made-up banks: one states a good payee, one a useless one, one none.
let L: Ledger;
let acct: string;
let n = 0;
const run = (cmd: Command) => L.execute(cmd, "user");
const tx = (description: string, payee?: string, amount = -1500, externalId = `x${++n}`): ImportTx => ({ externalId, date: "2026-11-05", amount, description, pending: false, raw: payee === undefined ? undefined : { payee } });
const sync = (...rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: rows }] });
const row = (description: string) => L.listTransactions({ accountId: acct }).find((t) => t.bank_description === description)!;
const name = (description: string) => q.get(L.db, "SELECT name FROM payees WHERE id = ?", row(description).payee_id)!.name;
const cat = (c: string) => L.listCategories().find((x) => x.name === c)!.id;
const rename = (description: string, payee: string) => {
  const t = row(description);
  return L.execute({ type: "setPayee", id: t.id, version: t.version, payee }, "user");
};
const A = "00012345 SPRINGFIELD IL";
const B = "00067890 RIVERTON WY";
const C = "00024680 LAKEWOOD OH";

beforeEach(() => {
  n = 0;
  L = new Ledger(openDb(":memory:"));
  acct = (run({ type: "createAccount", name: "Checking", last4: "1234" }).result as any).id;
});

describe("which of the bank's payees are used", () => {
  const of = (description: string, payee?: string) => bankPayeeName({ description, amount: -1500, raw: payee === undefined ? {} : { payee } });
  it.each([
    [A, "Corner Market", "Corner Market"],
    [A, "CORNER MARKET", "Corner Market"],
    ["BLUE BOTTLE COFFEE SF", "Blue Bottle", "Blue Bottle"],
    ["TRADER JOES 552", "Trader Joe", "Trader Joe"],
    ["VENMO PAYMENT 1029", "Venmo", "Venmo"],
    ["PAYPAL INST XFER", "PayPal", "PayPal"],
    ["VENMO PAYMENT 1029 NEW YORK NY", "Venmo", "Venmo"],
    ["PAYPAL INST XFER SAN JOSE CA", "PayPal", "PayPal"],
    ["PAYPAL INST XFER WEB ID: PAYPALSI77", "PayPal", "PayPal"],
    ["VENMO CASHOUT", "Venmo", "Venmo"],
  ])("%s / %s", (description, payee, expected) => expect(of(description, payee)).toBe(expected));
  it.each([
    ["CORNER MARKET", undefined],
    ["CORNER MARKET", ""],
    ["CORNER MARKET", "Purchase"],
    ["CORNER MARKET", "POS Debit 4411"],
    ["CORNER MARKET", "CORNER MARKET"],
    ["CORNER MARKET", "REF 99812345"],
    ["LANTERN NOODLE HOUSE", "Lantern Noodle Ho"],
    ["PAYPAL *CORNERSHOP", "PayPal"],
    ["ZELLE TO JORDAN LEE", "Zelle"],
    ["SQ *BLUE DOOR", "Square"],
    ["SQ *CAFE21", "Square"],
    ["PAYPAL *STUDIO54", "PayPal"],
    ["PAYPAL *4PAWS", "PayPal"],
    ["ATM WITHDRAWAL FEE", "ATM Withdrawal"],
  ])("not %s / %s", (description, payee) => expect(of(description, payee)).toBeNull());
});

describe("naming from the bank's payee", () => {
  it("a rule's payee wins, and an approved row stays when its bank payee is renamed", () => {
    run({ type: "createRule", pattern: "RIVERTON", payee: "Riverton Shop" } as Command);
    sync(tx(A, "Corner Market"), tx(B, "Corner Market"), tx(C, "Corner Market"));
    expect(name(B)).toBe("Riverton Shop");
    run({ type: "approve", id: row(C).id, version: row(C).version });
    rename(A, "Market");
    expect([name(B), name(C)]).toEqual(["Riverton Shop", "Corner Market"]);
  });

  it("a bulk change renames nothing outside its list and teaches no bank payee", () => {
    sync(tx(A, "Corner Market"), tx(B, "Corner Market"), tx(C, "Corner Market"));
    const change = (description: string, to: string) => ({ id: row(description).id, payee: { from: "Corner Market", to } });
    run({ type: "applyChanges", changes: [change(A, "Lunch"), change(B, "Dinner")] } as Command);
    expect([name(A), name(B), name(C)]).toEqual(["Lunch", "Dinner", "Corner Market"]);
    expect(q.all(L.db, "SELECT 1 FROM payee_aliases WHERE key LIKE 'bank:%'")).toEqual([]);
  });

  it("changing one of two rows of a description back leaves other descriptions", () => {
    sync(tx(A, "Corner Market"), tx(A, "Corner Market", -1600), tx(B, "Corner Market"));
    const two = () => L.listTransactions({ accountId: acct }).filter((t) => t.bank_description === A);
    const [first, second] = two();
    run({ type: "setPayee", id: first.id, version: first.version, payee: "Market" });
    const now = L.getTransaction(second.id)!;
    run({ type: "setPayee", id: second.id, version: now.version, payee: "Corner Market" });
    expect(name(B)).toBe("Market");
  });

  it("a merge leaves what a rename already taught", () => {
    sync(tx(A, "Corner Market"), tx(B, "Corner Market"), tx("BOOK NOOK"));
    rename(A, "Market");
    rename(B, "Corner Market");
    const from = q.get(L.db, "SELECT * FROM payees WHERE name = 'Corner Market'")!;
    run({ type: "mergePayees", id: from.id, version: from.version, intoId: row("BOOK NOOK").payee_id! });
    sync(tx(C, "Corner Market"));
    expect(name(C)).toBe("Market");
  });

  it("falls back to the description, and a description's rename wins", () => {
    sync(tx(A, "Corner Market"), tx("FUEL STOP", "Purchase"), tx("BOOK NOOK"));
    expect([name(A), name("FUEL STOP"), name("BOOK NOOK")]).toEqual(["Corner Market", "Fuel Stop", "Book Nook"]);
    rename("FUEL STOP", "Gas");
    sync(tx("FUEL STOP", "Corner Market", -1600));
    expect(L.listTransactions({ accountId: acct }).filter((t) => t.bank_description === "FUEL STOP").map((t) => t.payee)).toEqual(["Gas", "Gas"]);
  });

  it("uses the bank payee's history first, then the description-named payee's", () => {
    sync(tx(B));
    const old = row(B);
    run({ type: "categorize", id: old.id, version: old.version, categoryId: cat("Groceries") });
    run({ type: "approve", id: old.id, version: L.getTransaction(old.id)!.version });
    sync(tx(B, "Corner Market", -1600));
    const second = L.listTransactions({ accountId: acct }).find((t) => t.amount === -1600)!;
    expect(second.category_id).toBe(cat("Groceries"));
    sync(tx(A, "Corner Market"));
    run({ type: "categorize", id: row(A).id, version: row(A).version, categoryId: cat("Dining Out") });
    run({ type: "approve", id: row(A).id, version: row(A).version });
    sync(tx(B, "Corner Market", -1700));
    expect(L.listTransactions({ accountId: acct }).find((t) => t.amount === -1700)!.category_id).toBe(cat("Dining Out"));
  });

  it("a rename teaches the bank payee, so another description follows; undo takes both back", () => {
    sync(tx(A, "ATM Withdrawal"), tx(B, "ATM Withdrawal"));
    const { actionId } = rename(A, "Cash");
    expect([name(A), name(B)]).toEqual(["Cash", "Cash"]);
    sync(tx(C, "ATM Withdrawal"));
    expect(name(C)).toBe("Cash");
    run({ type: "undoAction", actionId });
    expect([name(A), name(B)]).toEqual(["ATM Withdrawal", "ATM Withdrawal"]);
    expect(q.all(L.db, "SELECT * FROM payee_aliases")).toEqual([]);
  });

  it("changing a follower back affects only its description", () => {
    sync(tx(A, "Corner Market"), tx(B, "Corner Market"));
    rename(A, "Market");
    rename(B, "Corner Market");
    sync(tx(C, "Corner Market"), tx(A, "Corner Market", -1600), tx(B, "Corner Market", -1700));
    const byAmount = (a: number) => q.get(L.db, "SELECT p.name FROM transactions t JOIN payees p ON p.id = t.payee_id WHERE t.amount = ?", a)!.name;
    expect([name(C), byAmount(-1600), byAmount(-1700)]).toEqual(["Market", "Market", "Corner Market"]);
    sync();
    expect(name(B)).toBe("Corner Market");
  });

  it("a rename of a row named from its description teaches no bank payee", () => {
    sync(tx("FUEL STOP", "Purchase"));
    rename("FUEL STOP", "Gas");
    expect(q.all(L.db, "SELECT key FROM payee_aliases")).toEqual([{ key: "FUEL STOP" }]);
  });

  it("merging the bank's payee away teaches it too", () => {
    sync(tx(A, "Corner Market"));
    sync(tx("BOOK NOOK"));
    const from = q.get(L.db, "SELECT * FROM payees WHERE name = 'Corner Market'")!;
    run({ type: "mergePayees", id: from.id, version: from.version, intoId: row("BOOK NOOK").payee_id! });
    sync(tx(C, "Corner Market"));
    expect(name(C)).toBe("Book Nook");
  });
});

describe("rows imported before the bank's payee was used", () => {
  // As an earlier version stored them: named from the description, the payee only in the record.
  const old = (rows: ImportTx[], payee: string) => {
    sync(...rows);
    q.run(L.db, "UPDATE imported_records SET raw = ?", JSON.stringify({ payee, posted: 1 }));
  };
  const guesses = () => q.get(L.db, "SELECT COUNT(*) AS n FROM events WHERE type = 'transaction.reguessed'")!.n as number;

  it("keep their names, through a sync and through a rename of that bank payee", () => {
    old([tx(A), tx(B)], "Corner Market");
    const before = [name(A), name(B)];
    sync(tx(C, "Corner Market"));
    expect([name(A), name(B)]).toEqual(before);
    rename(C, "Market");
    expect([name(A), name(B)]).toEqual(before);
  });

  it("thousands of ATM withdrawals are renamed quickly, once, and say why", () => {
    // Spread over many days: 3000 rows on one day make setting up, not the renaming, take most of the test's time.
    const day = (i: number) => new Date(Date.UTC(2025, 0, 1 + (i % 600))).toISOString().slice(0, 10);
    old(Array.from({ length: 3000 }, (_, i) => ({ ...tx(`CARD ${100000 + i} SPRINGFIELD IL`, undefined, -1000 - i, `old${i}`), date: day(i) })), "ATM Withdrawal");
    let started = Date.now();
    sync(tx("BOOK NOOK", undefined, -5));
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(guesses()).toBe(3000);
    started = Date.now();
    sync(tx("BOOK NOOK", undefined, -6));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(guesses()).toBe(3000);
    const one = L.listTransactions({ accountId: acct, limit: 5000 }).find((t) => t.amount === -1000)!;
    expect(L.transactionDetail(one.id)!.history.some((h) => h.kind === "payee_named" && h.how === "bank")).toBe(true);
  }, 30_000);
});

describe("transfers", () => {
  // Made-up: what banks put in the payee of a transfer between the user's own accounts.
  const PAYEES = [undefined, "Transfer", "Online Payment", "Online Banking Transfer", "Transfer to Savings", "Harbor Card"];

  it.each(PAYEES)("link as they do without a payee: %s", (payee) => {
    const links = (withPayee: string | undefined) => {
      L = new Ledger(openDb(":memory:"));
      const checking = (run({ type: "createAccount", name: "Checking" }).result as any).id;
      const savings = (run({ type: "createAccount", name: "Savings" }).result as any).id;
      const side = (description: string, amount: number) => ({ ...tx(description, withPayee, amount), externalId: description });
      L.importBatch({
        source: "test:bank",
        accounts: [
          { accountId: checking, transactions: [side("ONLINE TRANSFER TO SAVINGS 4411", -50000), side("HARBOR ONLINE PMT", -12345)] },
          { accountId: savings, transactions: [side("ONLINE TRANSFER FROM CHECKING 4411", 50000)] },
        ],
      });
      const rows = L.listTransactions({});
      const open = q.all(L.db, "SELECT kind FROM match_suggestions WHERE status = 'open'").map((s) => s.kind);
      return { linked: rows.filter((r) => r.transfer_peer_id).map((r) => r.bank_description).sort(), like: rows.filter((r) => r.transfer_like).length, open };
    };
    expect(links(payee)).toEqual(links(undefined));
  });
});

describe("a bank's spelled-out ACH entry", () => {
  // Made-up, in the shape an OFX file gives it: a name and a labelled memo.
  const memo = "TYPE: TRANSFER ID: 1234500000 CO: ACMEBK CK WEBXFR NAME: JORDAN LEE Entry Class Code: WEB ACH Trace Number: 000111222333444";
  const description = `Withdrawal ACMEBK CK WEBXFR ${memo}`;

  it("names the payee from what comes before the labels, and reads as a transfer", () => {
    sync({ ...tx(description), raw: { type: "OTHER", name: "Withdrawal ACMEBK CK WEBXFR", memo } });
    expect(name(description)).toBe("Acmebk Ck Webxfr");
    expect(row(description).transfer_like).toBeTruthy();
  });

  const payment = (service: string) => `Withdrawal ${service} TYPE: PAYMENT ID: 5544332211 CO: ${service} NAME: JORDAN LEE Entry Class Code: WEB ACH Trace Number: 000999888777666`;

  it("names a payment by the service when that is the only name, and the memo makes it no transfer", () => {
    sync(tx(payment("PAYPAL")), tx(payment("VENMO")));
    expect([name(payment("PAYPAL")), name(payment("VENMO"))]).toEqual(["Paypal", "Venmo"]);
    expect(row(payment("PAYPAL")).transfer_like).toBeFalsy();
  });

  it("keeps the service's name when a source states it too", () => {
    sync(tx(payment("VENMO"), "Venmo"), tx(payment("PAYPAL"), "PayPal Inc"));
    expect([name(payment("VENMO")), name(payment("PAYPAL"))]).toEqual(["Venmo", "PayPal Inc"]);
  });
});

describe('names that leave out "AplPay"', () => {
  it.each([
    ["AplPay LANTERN NOODLE HOUSE", "AplPay LANTERN NOODLE HO", "Lantern Noodle House"],
    ["AplPay FUEL STOP", "AplPay FUEL STOP PORTLA", "Fuel Stop"],
    ["LANTERN NOODLE HOUSE", "AplPay LANTERN NOODLE HO", "Lantern Noodle House"],
  ])("finds the payee of %s for %s", (first, second, expected) => {
    sync(tx(first));
    sync(tx(second, undefined, -2200));
    expect(name(first)).toBe(expected);
    expect(name(second)).toBe(expected);
  });

  it("renames no row already stored, and keeps the key of the bank's own payee", () => {
    sync(tx("AplPay CORNER MARKET"), tx(A, "APPLE.COM/BILL"));
    const t = row("AplPay CORNER MARKET");
    L.updateRow("transactions", t.id, { payee_id: L.ensurePayee("Aplpay Corner Market") }, "transaction.updated");
    reguessWaiting(L);
    expect(name("AplPay CORNER MARKET")).toBe("Aplpay Corner Market");
    expect(name(A)).toBe(bankPayeeName({ description: A, amount: -1500, raw: { payee: "APPLE.COM/BILL" } }));
    expect(name(A)).not.toBe("Apple");
  });
});
