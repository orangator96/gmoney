import { compareGuesses } from "../src/compare-guesses.ts";
import { ATM_PAYEE } from "../src/payee.ts";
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

  it("keeps fees out of the payee once it exists", () => {
    sync(tx(TOWN, said));
    sync(tx("ATM WITHDRAWAL FEE", undefined, -300), tx("ATM WITHDRAWAL 0077 MAIN ST", { memo: "SURCHARGE" }, -301), tx("ATM WITHDRAWAL SVC CHG 12", undefined, -302));
    for (const t of rows().filter((r) => r.amount > -6000)) expect(name(t.bank_description!)).not.toBe("ATM Withdrawal");
  });

  it("asks nothing about merging the new payee, also when a pending row posts", () => {
    sync(tx("ATM Withdrawals", undefined, -500));
    const pending = { ...tx("HOLD 1234", undefined, -6000, "p1"), pending: true };
    sync(pending);
    sync({ ...pending, description: TOWN, raw: said, pending: false });
    expect(name(TOWN)).toBe("ATM Withdrawal");
    expect(L.listProposals({ status: "all" }).filter((p) => p.kind === "payee_merge")).toEqual([]);
  });

  it("leaves a hand-entered row's payee alone, also once the bank's row matches it and unapproves it", () => {
    const added = (run({ type: "addTransaction", accountId: acct, date: "2026-11-05", amount: -6000, payee: "Springfield" } as Command).result as any).id;
    run({ type: "split", id: added, version: L.getTransaction(added)!.version, splits: [{ categoryId: cat("Dining Out"), amount: -4000 }, { categoryId: cat("Dining Out"), amount: -2000 }] } as Command);
    sync(tx(TOWN, said, -6000, "h1"));
    sync(tx(TOWN, said, -6300, "h1"));
    const after = L.getTransaction(added)!;
    expect(after.approved).toBeFalsy();
    expect(q.get(L.db, "SELECT name FROM payees WHERE id = ?", after.payee_id)!.name).toBe("Springfield");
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

  it("keep their new name, category and approval when that sync is undone", () => {
    sync(tx(OTHER, said));
    run({ type: "categorize", id: row(OTHER).id, version: row(OTHER).version, categoryId: cat("Dining Out") });
    run({ type: "approve", id: row(OTHER).id, version: row(OTHER).version });
    old(TOWN);
    q.run(L.db, "UPDATE transactions SET payee_id = ? WHERE id = ?", L.ensurePayee("Springfield"), row(TOWN).id);
    const { batchId } = sync(tx("CORNER MARKET", undefined, -900));
    expect(name(TOWN)).toBe("ATM Withdrawal");
    run({ type: "approve", id: row(TOWN).id, version: row(TOWN).version });
    run({ type: "undoBatch", batchId });
    expect(name(TOWN)).toBe("ATM Withdrawal");
    expect(row(TOWN).category_id).toBe(cat("Dining Out"));
  });

  it("follow a rule's payee, and a rename of their description", () => {
    old(TOWN, OTHER);
    q.run(L.db, "UPDATE transactions SET payee_id = ? WHERE bank_description = ?", L.ensurePayee("Springfield"), TOWN);
    q.run(L.db, "INSERT INTO payee_aliases (key, payee_id) VALUES ('SPRINGFIELD', ?)", L.ensurePayee("Pocket Money"));
    run({ type: "createRule", pattern: "RIVERTON", payee: "Riverton Cash" } as Command);
    sync(tx("CORNER MARKET", undefined, -900));
    expect(name(TOWN)).not.toBe("ATM Withdrawal");
    expect(name(OTHER)).toBe("Riverton Cash");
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

const word = (description: string) => bankPayeeName({ description, amount: -4000 });

describe("other ways a bank words it", () => {
  it.each([
    "ATM WITHDRAWAL 000412 MAIN ST SPRINGFIELD IL",
    "WITHDRAWAL ATM 0042 RIVERTON WY",
    "WITHDRAWAL AT ATM #0042",
    "NON-NETWORK ATM WITHDRAW 0042 MAIN ST",
    "HARBOR ATM 1105 #000001234 WITHDRWL MAIN ST",
    "ATM 0042 CASH WDL",
    "ATM DEBIT WITHDRAWAL 0042",
    "POS ATM WD LAKEWOOD OH",
    "ATM WITHDRAWAL 12 FIRST DEPOSIT BANK",
    "ATM WITHDRAWAL 0042 TRANSFER STATION RD",
  ])("%s", (d) => expect(word(d)).toBe(ATM_PAYEE));

  it.each(["ACH WITHDRAWAL ACME ATM LEASING", "WITHDRAWAL ATM SERVICES LLC INVOICE 12", "CORNER HARDWARE WD-40 ATM", "POS WITHDRAWAL CORNER MARKET ATM", "ATM WITHDRAWAL FEE", "ATM FEE REBATE", "ATM DEPOSIT 0042", "ATM TRANSFER WITHDRAWAL TO SAVINGS", "ATMOSPHERE CAFE", "WITHDRAWAL MAIN ST"])("not %s", (d) => expect(word(d)).toBeNull());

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

it("reads a long reference number beside a withdrawal quickly", () => {
  const started = Date.now();
  expect(word(`POS WITHDRAWAL ${"1234567890".repeat(4)} CORNER MARKET ATM`)).toBeNull();
  expect(Date.now() - started).toBeLessThan(200);
});

// Approved rows keep the name an earlier version read from the description, one per machine.
it("guesses the category approved on withdrawals still named after their machine", () => {
  const L = new Ledger(openDb(":memory:"));
  const run = (cmd: Command) => L.execute(cmd, "user");
  const acct = (run({ type: "createAccount", name: "Checking" }).result as { id: string }).id;
  let n = 0;
  const tx = (description: string, amount: number): ImportTx => ({ externalId: `p${++n}`, date: `2026-03-0${n}`, amount, description, pending: false });
  const sync = (...rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: rows }] });
  const row = (amount: number) => L.listTransactions({ accountId: acct }).find((t) => t.amount === amount)!;
  const cash = (run({ type: "createCategory", parentId: null, name: "Cash spending" }).result as { id: string }).id;
  sync(tx("WITHDRAWAL ATM 0042 RIVERTON WY", -4000), tx("HARBOR ATM 1105 #000001234 WITHDRWL MAIN ST", -10000));
  for (const amount of [-4000, -10000]) {
    const old = L.ensurePayee(`Machine ${amount}`);
    L.transaction(() => L.updateRow("transactions", row(amount).id, { payee_id: old, category_id: cash, category_source: "user", approved: 1 }, "transaction.payee_set"), { actor: "user" });
  }
  L.transaction(() => L.db.exec("DELETE FROM payees WHERE name = 'ATM Withdrawal'"), { actor: "user" });
  sync(tx("ATM 0099 CASH WDL LAKEWOOD OH", -6000));
  expect(row(-6000)).toMatchObject({ payee: ATM_PAYEE, category_id: cash, approved: false });
});

// Withdrawals approved under per-machine payees in one category, and a new ledger to add to.
function machines(rows: { description: string; raw?: unknown }[]) {
  const L = new Ledger(openDb(":memory:"));
  const run = (cmd: Command) => L.execute(cmd, "user");
  const acct = (run({ type: "createAccount", name: "Checking" }).result as { id: string }).id;
  let n = 0;
  const sync = (description: string, amount: number, raw?: unknown) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId: `m${++n}`, date: `2026-03-0${n}`, amount, description, pending: false, raw }] }] });
  const row = (amount: number) => L.listTransactions({ accountId: acct }).find((t) => t.amount === amount)!;
  const category = (name: string) => (run({ type: "createCategory", parentId: null, name }).result as { id: string }).id;
  const cash = category("Cash spending");
  rows.forEach((r, i) => {
    sync(r.description, -1000 * (i + 1), r.raw);
    const old = L.ensurePayee(`Machine ${i}`);
    L.transaction(() => L.updateRow("transactions", row(-1000 * (i + 1)).id, { payee_id: old, category_id: cash, category_source: "user", approved: 1 }, "transaction.payee_set"), { actor: "user" });
  });
  return { L, run, sync, row, category, cash };
}

it("puts a renamed payee's own past ahead of the older withdrawals", () => {
  const { L, run, sync, row, category } = machines([{ description: "ATM WITHDRAWAL 0001 MAIN ST" }, { description: "ATM WITHDRAWAL 0002 OAK ST" }]);
  sync("ATM WITHDRAWAL 0099 LAKEWOOD OH", -5000);
  const gifts = category("Gifts");
  run({ type: "setPayee", id: row(-5000).id, version: row(-5000).version, payee: "Pocket Money" });
  run({ type: "categorize", id: row(-5000).id, version: row(-5000).version, categoryId: gifts });
  run({ type: "approve", id: row(-5000).id, version: row(-5000).version });
  sync("ATM WITHDRAWAL 0100 LAKEWOOD OH", -6000);
  expect(row(-6000)).toMatchObject({ payee: "Pocket Money", category_id: gifts });
  expect(compareGuesses(L, row(-6000).id)!.find((w) => w.way === "history")).toMatchObject({ categoryId: gifts });
});

it("knows a withdrawal the bank names only in its payee field", () => {
  const raw = { payee: "ATM Withdrawal" };
  const { L, sync, row, cash } = machines([{ description: "00012345 SPRINGFIELD IL", raw }, { description: "00067890 RIVERTON WY", raw }]);
  sync("00024680 LAKEWOOD OH", -7000, raw);
  expect(row(-7000)).toMatchObject({ payee: ATM_PAYEE, category_id: cash });
  L.refreshWaiting();
  expect(row(-7000)).toMatchObject({ category_id: cash });
  expect(compareGuesses(L, row(-7000).id)!.find((w) => w.way === "history")).toMatchObject({ categoryId: cash });
});

it("knows one by the bank's memo when the description was renamed", () => {
  const raw = { memo: "ATM WITHDRAWAL" };
  const { run, sync, row, cash } = machines([{ description: "00012345 SPRINGFIELD IL", raw }, { description: "00067890 RIVERTON WY", raw }]);
  sync("00024680 LAKEWOOD OH", -7000, raw);
  run({ type: "setPayee", id: row(-7000).id, version: row(-7000).version, payee: "Pocket Money" });
  sync("00024680 LAKEWOOD OH", -8000, raw);
  expect(row(-8000)).toMatchObject({ payee: "Pocket Money", category_id: cash });
});
