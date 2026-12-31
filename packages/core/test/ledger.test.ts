import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, Ledger, openDb, descriptionKey, isTransferLike, payeeNameFromDescription, q, type ImportTx } from "../src/index.ts";
import { MIGRATIONS } from "../src/migrations.ts";

const SRC = "test:bank";
let L: Ledger;
let chk: string;
let sav: string;

const tx = (p: Partial<ImportTx> & { externalId: string; amount: number; description: string; date: string }): ImportTx => ({ pending: false, ...p });
const sync = (accountId: string, rows: ImportTx[], window?: { start: string; end: string }) => L.importBatch({ source: SRC, accounts: [{ accountId, transactions: rows, window }] });
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const live = (accountId?: string) => L.listTransactions({ accountId });

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  chk = (L.execute({ type: "createAccount", name: "Checking", last4: "1234" }).result as any).id;
  sav = (L.execute({ type: "createAccount", name: "Savings", accountType: "savings", last4: "4321" }).result as any).id;
});

describe("payee cleanup", () => {
  it("strips processor prefixes, store numbers and city/state", () => {
    expect(descriptionKey("SQ *BLUE BOTTLE #1234 OAKLAND CA")).toBe("BLUE BOTTLE");
    expect(payeeNameFromDescription("TST* LANTERN NOODLE HOUSE PORTLAND OR")).toBe("Lantern Noodle House");
    expect(descriptionKey("FUEL STOP #0412 SALEM OR")).toBe("FUEL STOP");
  });
  it("leaves short store numbers and billing words out of payee names, but not the description key", () => {
    expect(payeeNameFromDescription("TST* LUNA TAQUERIA 88")).toBe("Luna Taqueria");
    // How the phone paid isn't who was paid.
    expect(payeeNameFromDescription("AplPay CORNER MARKET RIVERTON WY")).toBe("Corner Market");
    expect(payeeNameFromDescription("APLPAY SQ *BLUE BOTTLE COFFEE")).toBe("Blue Bottle Coffee");
    // Apple's own charges: what follows is Apple's town, not a shop.
    expect(payeeNameFromDescription("APPLE.COM/BILL CUPERTINO CA")).toBe("Apple");
    expect(payeeNameFromDescription("APPLE.COM/BILL 866-000-0000 CA")).toBe("Apple");
    expect(descriptionKey("TST* LUNA TAQUERIA 88")).toBe("LUNA TAQUERIA 88");
    expect(payeeNameFromDescription("FOREVER 21 #0331 PORTLAND OR")).toBe("Forever 21");
    expect(payeeNameFromDescription("CITY POWER AUTOPAY PPD ID: 99887766")).toBe("City Power");
    expect(payeeNameFromDescription("CITI CARD ONLINE PAYMENT")).toBe("Citi Card");
    expect(payeeNameFromDescription("PAYMENT THANK YOU")).toBe("Payment Thank You");
    expect(payeeNameFromDescription("AUTOPAY")).toBe("Autopay");
    // Initials joined by "&" keep their capitals.
    expect(payeeNameFromDescription("AT&T WIRELESS")).toBe("AT&T Wireless");
    expect(payeeNameFromDescription("H&M #0412")).toBe("H&M");
    expect(payeeNameFromDescription("BED BATH&BEYOND")).toBe("Bed Bath&beyond");
    // Names that only look like billing words stay whole.
    for (const [d, name] of [
      ["OREILLY AUTO 1234 GAINESVILLE FL", "Oreilly Auto"],
      ["APPLE PAY", "Apple Pay"],
      ["AMAZON PAY", "Amazon Pay"],
      ["KIDS ONLINE", "Kids Online"],
      ["BUFFALO BILL", "Buffalo Bill"],
      ["ONLINE BILL PAY", "Online Bill Pay"],
      ["ACH DEBIT", "ACH Debit"],
      ["GEICO AUTOPAY", "Geico Autopay"],
    ])
      expect(payeeNameFromDescription(d)).toBe(name);
  });

  it("on open, waiting rows named the old way get today's name; approved rows and names the user typed stay", () => {
    const d = "TST* LUNA TAQUERIA 88";
    sync(chk, ["a", "b", "c", "d"].map((externalId, i) => tx({ externalId, date: `2026-10-0${i + 1}`, amount: -1400 - i, description: d })));
    // Named the way older versions did, straight from the cleaned description.
    L.db.prepare("UPDATE payees SET name = 'Luna Taqueria 88' WHERE name = 'Luna Taqueria'").run();
    const row = (amt: number) => live(chk).find((t) => t.amount === amt)!;
    L.execute({ type: "categorize", id: row(-1400).id, version: row(-1400).version, categoryId: cat("Dining Out") });
    L.execute({ type: "approve", id: row(-1400).id, version: row(-1400).version });
    L.db.prepare("INSERT INTO events (ts, type, entity, entity_id, actor) VALUES ('2026-10-05', 'transaction.payee_set', 'transactions', ?, 'user')").run(row(-1403).id);
    // Three change: two get today's name, and all three waiting rows pick up the category from history.
    expect(L.refreshWaiting()).toBe(3);
    expect([-1400, -1401, -1402, -1403].map((a) => row(a).payee)).toEqual(["Luna Taqueria 88", "Luna Taqueria", "Luna Taqueria", "Luna Taqueria 88"]);
    expect(row(-1401)).toMatchObject({ approved: false, category: "Dining Out", category_source: "history" });
    expect(L.refreshWaiting()).toBe(0);
    // The next import takes today's name and still finds the history behind the old one.
    sync(chk, [tx({ externalId: "e", date: "2026-10-06", amount: -1500, description: d })]);
    expect(row(-1500)).toMatchObject({ payee: "Luna Taqueria", category: "Dining Out", category_source: "history" });
  });

  it("re-guessing keeps what it can't improve and leaves splits, starting balances and transfers to their rules", () => {
    sync(chk, [
      tx({ externalId: "a", date: "2026-10-01", amount: -2500, description: "ONLINE TRANSFER TO SAV ...4321" }),
      tx({ externalId: "b", date: "2026-10-02", amount: -1000, description: "BIG BOX STORE" }),
      tx({ externalId: "c", date: "2026-10-03", amount: -700, description: "CORNER DELI" }),
    ]);
    const row = (amt: number) => live(chk).find((t) => t.amount === amt)!;
    L.execute({ type: "split", id: row(-1000).id, version: row(-1000).version, splits: [{ categoryId: cat("Groceries"), amount: -600 }, { categoryId: cat("Household"), amount: -400 }] });
    L.db.prepare("UPDATE transactions SET category_id = ?, category_source = 'history', category_confidence = 0.7 WHERE id = ?").run(cat("Dining Out"), row(-700).id);
    // A payee-only rule names the deli and keeps its guessed category; nothing is approved.
    L.execute({ type: "createRule", pattern: "CORNER DELI", payee: "Corner Deli & Co" });
    expect(row(-700)).toMatchObject({ payee: "Corner Deli & Co", category: "Dining Out", approved: false });
    // A transfer-like row takes a category from a rule, never from history; the split keeps its parts.
    L.execute({ type: "createRule", pattern: "BIG BOX", categoryId: cat("Household") });
    L.execute({ type: "createRule", pattern: "TRANSFER TO SAV", categoryId: cat("Subscriptions") });
    expect(row(-2500)).toMatchObject({ category: "Subscriptions", category_source: "rule" });
    expect(row(-1000).splits).toHaveLength(2);
    expect(row(-1000).category_id).toBeNull();
  });

  it("a truncated pending description still finds the longer payee", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -1800, description: "LANTERN NOODLE HO", pending: true })]);
    sync(chk, [tx({ externalId: "b", date: "2026-10-02", amount: -2200, description: "LANTERN NOODLE HOUSE" })]);
    sync(chk, [tx({ externalId: "c", date: "2026-10-03", amount: -1900, description: "LANTERN NOODLE HO", pending: true })]);
    expect(live(chk).find((t) => t.amount === -1900)!.payee).toBe("Lantern Noodle House");
  });

  it("drops the first word of a two-word city from payee names", () => {
    expect(payeeNameFromDescription("StubHub SAN FRANCISCO CA")).toBe("Stubhub");
    expect(payeeNameFromDescription("Payment SAN FRANCISCO CA")).toBe("Payment");
    expect(payeeNameFromDescription("BLUE DOOR CAFE LOS ANGELES CA")).toBe("Blue Door Cafe");
    expect(payeeNameFromDescription("TACOS EL GUERO AUSTIN TX")).toBe("Tacos El Guero");
    expect(payeeNameFromDescription("NEW SEASONS MARKET")).toBe("New Seasons Market");
    expect(descriptionKey("StubHub SAN FRANCISCO CA")).toBe("STUBHUB SAN");
  });

  it("keeps an existing payee named the old way", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -1420, description: "TST* LUNA TAQUERIA 88" })]);
    L.db.prepare("UPDATE payees SET name = 'Luna Taqueria 88' WHERE name = 'Luna Taqueria'").run();
    const t = live(chk)[0];
    L.execute({ type: "categorize", id: t.id, version: t.version, categoryId: cat("Dining Out") });
    L.execute({ type: "approve", id: t.id, version: t.version + 1 });
    sync(chk, [tx({ externalId: "b", date: "2026-10-02", amount: -1190, description: "TST* LUNA TAQUERIA 88" })]);
    expect(live(chk).find((x) => x.amount === -1190)).toMatchObject({ payee: "Luna Taqueria 88", category: "Dining Out", category_source: "history" });
  });
  it("recognizes transfer wording", () => {
    expect(isTransferLike("ONLINE TRANSFER TO SAV ...4321")).toBe(true);
    expect(isTransferLike("PAYMENT - THANK YOU")).toBe(true);
    expect(isTransferLike("PINE MARKET 0098 PORTLAND OR")).toBe(false);
  });
});

describe("imports", () => {
  it("is idempotent: the same rows imported twice create nothing new", () => {
    const rows = [tx({ externalId: "a", date: "2026-10-01", amount: -500, description: "COFFEE" })];
    sync(chk, rows);
    const second = sync(chk, rows);
    expect(second.created).toBe(0);
    expect(live(chk)).toHaveLength(1);
  });

  it("keeps the user's category when the bank later changes the description", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -1250, description: "PINE MKT" })]);
    const t = live(chk)[0];
    L.execute({ type: "categorize", id: t.id, version: t.version, categoryId: cat("Groceries") });
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -1250, description: "PINE MARKET 0098 PORTLAND OR" })]);
    const after = live(chk)[0];
    expect(after.category).toBe("Groceries");
    expect(after.bank_description).toBe("PINE MARKET 0098 PORTLAND OR");
  });

  it("flags an approved transaction when the bank changes its amount", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -5000, description: "LANTERN NOODLE", pending: true })]);
    const t = live(chk)[0];
    L.execute({ type: "approve", id: t.id, version: t.version });
    sync(chk, [tx({ externalId: "a", date: "2026-10-02", amount: -6000, description: "LANTERN NOODLE" })]);
    const after = live(chk)[0];
    expect(after.amount).toBe(-6000);
    expect(after.changed_by_bank).toBe(true);
    expect(L.reviewQueue().changedByBank).toHaveLength(1);
  });

  it("sends a split back to review when the amount no longer adds up", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -10000, description: "EVERYTHING STORE", pending: true })]);
    const t = live(chk)[0];
    L.execute({ type: "split", id: t.id, version: t.version, splits: [{ categoryId: cat("Household"), amount: -6000 }, { categoryId: cat("Gifts"), amount: -4000 }] });
    sync(chk, [tx({ externalId: "a", date: "2026-10-02", amount: -10500, description: "EVERYTHING STORE" })]);
    const after = live(chk)[0];
    expect(after.needs_review).toBe("split_mismatch");
    expect(after.approved).toBe(false);
    expect(() => L.execute({ type: "approve", id: after.id, version: after.version })).toThrow(/splits/);
  });

  it("does not edit a reconciled transaction; it records a conflict instead", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -2000, description: "HARDWARE" })]);
    L.execute({ type: "reconcile", accountId: chk, throughDate: "2026-10-31", balance: -2000 });
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -2100, description: "HARDWARE" })]);
    const t = live(chk)[0];
    expect(t.amount).toBe(-2000);
    expect(t.needs_review).toBe("reconciled_changed");
    L.execute({ type: "resolveConflict", id: t.id, version: t.version, acceptBank: true });
    expect(live(chk)[0].amount).toBe(-2100);
  });

  it("removes a pending row that disappears, unless the user touched it", () => {
    const w = { start: "2026-09-20", end: "2026-10-05" };
    sync(chk, [tx({ externalId: "p1", date: "2026-10-01", amount: -900, description: "GADGETS", pending: true }), tx({ externalId: "p2", date: "2026-10-01", amount: -1900, description: "BOOKS", pending: true })], w);
    const books = live(chk).find((t) => t.amount === -1900)!;
    L.execute({ type: "setMemo", id: books.id, version: books.version, memo: "gift" });
    const s = sync(chk, [], w);
    expect(s.pendingRemoved).toBe(1);
    expect(s.pendingFlagged).toBe(1);
    expect(live(chk).map((t) => t.amount)).toEqual([-1900]);
    expect(live(chk)[0].needs_review).toBe("pending_disappeared");
  });

  it("matches a manual entry when the bank row arrives", () => {
    L.execute({ type: "addTransaction", accountId: chk, date: "2026-10-03", amount: -650, payee: "Bean There Coffee", categoryId: cat("Coffee") });
    const s = sync(chk, [tx({ externalId: "a", date: "2026-10-04", amount: -650, description: "SQ *BEAN THERE COFFEE Portland OR" })]);
    expect(s.autoMatched).toBe(1);
    const t = live(chk);
    expect(t).toHaveLength(1);
    expect(t[0].category).toBe("Coffee");
    expect(t[0].date).toBe("2026-10-04");
  });
});

describe("commands", () => {
  it("rejects a stale version with the current row", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -500, description: "COFFEE" })]);
    const t = live(chk)[0];
    L.execute({ type: "setMemo", id: t.id, version: t.version, memo: "first" });
    try {
      L.execute({ type: "setMemo", id: t.id, version: t.version, memo: "second" });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConflictError);
      expect((e as ConflictError).current).toMatchObject({ memo: "first" });
    }
  });

  it("learns a payee rename and applies it to the next import", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -500, description: "SQ *BLUE BOTTLE #1234 OAKLAND CA" })]);
    const t = live(chk)[0];
    L.execute({ type: "setPayee", id: t.id, version: t.version, payee: "Blue Bottle" });
    sync(chk, [tx({ externalId: "b", date: "2026-10-02", amount: -450, description: "SQ *BLUE BOTTLE #5678 BERKELEY CA" })]);
    expect(live(chk).map((x) => x.payee)).toEqual(["Blue Bottle", "Blue Bottle"]);
  });

  it("a payee typed with different capitals takes the user's capitals, unless typed all lowercase", () => {
    sync(chk, [
      tx({ externalId: "a", date: "2026-10-01", amount: -500, description: "ATT*BILL PAYMENT DALLAS TX" }),
      tx({ externalId: "b", date: "2026-10-02", amount: -600, description: "STARBUCKS STORE 1234" }),
    ]);
    const att = L.ensurePayee("At&t");
    const [a, b] = [-500, -600].map((amt) => live(chk).find((t) => t.amount === amt)!);
    L.execute({ type: "setPayee", id: a.id, version: a.version, payee: "AT&T" });
    expect(live(chk).find((t) => t.id === a.id)!.payee).toBe("AT&T");
    expect(L.ensurePayee("at&t")).toBe(att);
    L.execute({ type: "setPayee", id: b.id, version: b.version, payee: "Starbucks" });
    const b2 = live(chk).find((t) => t.id === b.id)!;
    L.execute({ type: "setPayee", id: b2.id, version: b2.version, payee: "starbucks" });
    expect(live(chk).find((t) => t.id === b.id)!.payee).toBe("Starbucks");
  });

  it("a payee's new capitals are undone with the action, and never touch Starting Balance", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -500, description: "ATT*BILL PAYMENT DALLAS TX" })]);
    const att = L.ensurePayee("At&t");
    const a = live(chk)[0];
    const { actionId } = L.execute({ type: "setPayee", id: a.id, version: a.version, payee: "AT&T" });
    expect(q.get(L.db, "SELECT name FROM payees WHERE id = ?", att)!.name).toBe("AT&T");
    L.execute({ type: "undoAction", actionId });
    expect(q.get(L.db, "SELECT name FROM payees WHERE id = ?", att)!.name).toBe("At&t");
    // A typed-in row takes the user's capitals too.
    L.execute({ type: "addTransaction", accountId: chk, date: "2026-10-05", amount: -100, payee: "AT&T" });
    expect(q.get(L.db, "SELECT name FROM payees WHERE id = ?", att)!.name).toBe("AT&T");
    const sb = L.ensurePayee("Starting Balance");
    const b = live(chk).find((t) => t.id === a.id)!;
    L.execute({ type: "setPayee", id: b.id, version: b.version, payee: "STARTING BALANCE" });
    expect(q.get(L.db, "SELECT name FROM payees WHERE id = ?", sb)!.name).toBe("Starting Balance");
  });

  it("a rename also renames the rows waiting for review, but not approved rows or a payee the user typed", () => {
    const d = "SQ *BLUE BOTTLE #1234 OAKLAND CA";
    sync(chk, ["a", "b", "c", "d"].map((externalId, i) => tx({ externalId, date: `2026-10-0${i + 1}`, amount: -500 - i, description: d })));
    const [a, b, c, dd] = [-500, -501, -502, -503].map((amt) => live(chk).find((t) => t.amount === amt)!);
    L.execute({ type: "approve", id: c.id, version: c.version });
    const before = live(chk).find((t) => t.id === c.id)!.payee;
    const now = (id: string) => live(chk).find((t) => t.id === id)!;
    // The first rename reaches its waiting siblings too; the approved row keeps its payee.
    L.execute({ type: "setPayee", id: dd.id, version: dd.version, payee: "Coffee" });
    expect([now(a.id).payee, now(b.id).payee, now(c.id).payee]).toEqual(["Coffee", "Coffee", before]);
    // Renaming again leaves the row whose payee the user typed.
    const r = L.execute({ type: "setPayee", id: a.id, version: now(a.id).version, payee: "Blue Bottle" }).result as { alsoUpdated: number };
    expect(r.alsoUpdated).toBe(1);
    expect([now(a.id).payee, now(b.id).payee, now(c.id).payee, now(dd.id).payee]).toEqual(["Blue Bottle", "Blue Bottle", before, "Coffee"]);
    expect(now(b.id).approved).toBe(false);
  });

  it("a new rule also applies to the rows waiting for review, never to approved rows or a category the user picked", () => {
    const d = "STREAMBOX.COM 866-555-0173 CA";
    sync(chk, ["a", "b", "c"].map((externalId, i) => tx({ externalId, date: `2026-10-0${i + 1}`, amount: -1549 - i, description: d })));
    const [a, b, c] = [-1549, -1550, -1551].map((amt) => live(chk).find((t) => t.amount === amt)!);
    L.execute({ type: "approve", id: b.id, version: b.version });
    L.execute({ type: "categorize", id: c.id, version: c.version, categoryId: cat("Dining Out") });
    const r = L.execute({ type: "createRule", pattern: "STREAMBOX", categoryId: cat("Subscriptions") }).result as { applied: number };
    expect(r.applied).toBe(1);
    const now = (id: string) => live(chk).find((t) => t.id === id)!;
    expect(now(a.id)).toMatchObject({ category: "Subscriptions", category_source: "rule", approved: false });
    expect(now(b.id).category_id).toBeNull();
    expect(now(c.id)).toMatchObject({ category: "Dining Out", category_source: "user" });
  });

  it("categorizes from rules first, then the payee's history", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -4000, description: "PINE MARKET 0098 PORTLAND OR" }), tx({ externalId: "b", date: "2026-10-03", amount: -3000, description: "PINE MARKET 0098 PORTLAND OR" })]);
    for (const t of live(chk)) L.execute({ type: "categorize", id: t.id, version: t.version, categoryId: cat("Groceries") });
    sync(chk, [tx({ externalId: "c", date: "2026-10-05", amount: -2000, description: "PINE MARKET 0112 BEAVERTON OR" })]);
    const c = live(chk).find((t) => t.amount === -2000)!;
    expect(c).toMatchObject({ category: "Groceries", category_source: "history" });

    L.execute({ type: "createRule", pattern: "STREAMBOX", categoryId: cat("Subscriptions") });
    sync(chk, [tx({ externalId: "d", date: "2026-10-06", amount: -1549, description: "STREAMBOX.COM 866-555-0173 CA" })]);
    expect(live(chk).find((t) => t.amount === -1549)).toMatchObject({ category: "Subscriptions", category_source: "rule" });
  });

  it("refreshes a payee's waiting guesses from history once the user categorizes one of its rows", () => {
    sync(chk, [
      tx({ externalId: "a", date: "2026-10-01", amount: -41372, description: "NORTHWIND PROPERTY AND CASUALTY INSURANCE" }),
      tx({ externalId: "b", date: "2026-10-25", amount: -41378, description: "NORTHWIND INSURANCE PAYMENT WWW.NORTHWIND.EXAMPLE TX" }),
      tx({ externalId: "c", date: "2026-11-25", amount: -41378, description: "NORTHWIND INSURANCE PAYMENT WWW.NORTHWIND.EXAMPLE TX" }),
    ]);
    const rows = () => live(chk).sort((x, y) => x.date.localeCompare(y.date));
    // The user files every row under one payee; nothing was guessed when they came in.
    for (const t of rows()) L.execute({ type: "setPayee", id: t.id, version: t.version, payee: "Northwind Insurance" });
    expect(rows().every((t) => t.category_id === null)).toBe(true);
    const [a, b, c] = rows();
    L.execute({ type: "categorize", id: a.id, version: a.version, categoryId: cat("Insurance") });
    expect(L.reguessPayees([a.payee_id!])).toBe(2);
    expect(rows().find((t) => t.id === b.id)).toMatchObject({ category: "Insurance", category_source: "history", approved: false });
    expect(rows().find((t) => t.id === c.id)).toMatchObject({ category: "Insurance", category_source: "history", approved: false });
    // A category the user picked is theirs: a later refresh leaves it alone.
    const b2 = rows().find((t) => t.id === b.id)!;
    L.execute({ type: "categorize", id: b.id, version: b2.version, categoryId: cat("Groceries") });
    L.reguessPayees([a.payee_id!]);
    expect(rows().find((t) => t.id === b.id)).toMatchObject({ category: "Groceries", category_source: "user" });
  });

  it("undoes the last import, keeping transactions the user has edited", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -500, description: "COFFEE" })]);
    const s = sync(chk, [tx({ externalId: "b", date: "2026-10-02", amount: -700, description: "LUNCH" }), tx({ externalId: "c", date: "2026-10-02", amount: -900, description: "DINNER" })]);
    const dinner = live(chk).find((t) => t.amount === -900)!;
    L.execute({ type: "setMemo", id: dinner.id, version: dinner.version, memo: "keep me" });
    const u = L.undoLastImport();
    expect(u.batchId).toBe(s.batchId);
    expect(u.kept).toBe(1);
    expect(live(chk).map((t) => t.amount).sort()).toEqual([-500, -900]);
    // re-import after undo works normally
    sync(chk, [tx({ externalId: "b", date: "2026-10-02", amount: -700, description: "LUNCH" })]);
    expect(live(chk)).toHaveLength(3);
  });
});

describe("transfers", () => {
  const out = () => tx({ externalId: `o${Math.random()}`, date: "2026-10-02", amount: -50000, description: "ONLINE TRANSFER TO SAV ...4321" });
  const inn = (d = "2026-10-05") => tx({ externalId: `i${Math.random()}`, date: d, amount: 50000, description: "ONLINE TRANSFER FROM CHK ...1234" });

  it("waits for the other side, then suggests the pair days later", () => {
    sync(chk, [out()]);
    expect(L.reviewQueue().awaitingTransfers).toHaveLength(1);
    const s = L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [inn()] }] });
    expect(s.transferSuggestions).toBe(1);
    const sug = L.reviewQueue().suggestions[0];
    expect(sug.kind).toBe("transfer");
    expect(sug.reasons).toContain("account number in description");
  });

  it("the review counts agree with the review queue, and rows: false leaves the row lists out", () => {
    sync(chk, [out()]);
    L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [inn()] }] });
    sync(chk, [out()]);
    const full = L.reviewQueue();
    expect(L.reviewCounts()).toMatchObject({
      suggestions: full.suggestions.length,
      transfersToConfirm: full.suggestions.filter((s) => s.kind === "transfer").length,
      possibleDuplicates: full.suggestions.filter((s) => s.kind === "duplicate").length,
      awaitingTransfers: full.awaitingTransfers.length,
      changedByBank: full.changedByBank.length,
      needsReview: full.needsReview.length,
      unapproved: full.unapproved,
    });
    expect(full.awaitingTransfers.length).toBeGreaterThan(0);
    const light = L.reviewQueue({ rows: false });
    expect(light.suggestions.map((s) => s.id)).toEqual(full.suggestions.map((s) => s.id));
    expect(light.awaitingTransfers).toEqual([]);
  });

  it("links automatically once the user has confirmed the same pattern", () => {
    sync(chk, [out()]);
    L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [inn()] }] });
    L.execute({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
    L.importBatch({ source: SRC, accounts: [{ accountId: chk, transactions: [{ ...out(), date: "2026-11-02" }] }, { accountId: sav, transactions: [inn("2026-11-04")] }] });
    const linked = live().filter((t) => t.transfer_state === "linked");
    expect(linked).toHaveLength(4);
    expect(linked.every((t) => t.category_id === null)).toBe(true);
  });

  it("confirming one transfer links waiting suggestions with the same pattern", () => {
    sync(chk, [out(), { ...out(), date: "2026-11-02" }]);
    L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [inn(), inn("2026-11-04")] }] });
    const open = L.reviewQueue().suggestions;
    expect(open).toHaveLength(2);
    L.execute({ type: "acceptSuggestion", suggestionId: open[0].id });
    expect(L.reviewQueue().suggestions).toHaveLength(0);
    expect(live().filter((t) => t.transfer_state === "linked")).toHaveLength(4);
  });

  it("undoing an import frees the other side of a transfer linked after it", () => {
    const first = sync(chk, [out()]);
    L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [inn()] }] });
    L.execute({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
    expect(live().filter((t) => t.transfer_state === "linked")).toHaveLength(2);
    L.execute({ type: "undoBatch", batchId: first.batchId });
    expect(live(chk)).toHaveLength(0);
    expect(live(sav)[0]).toMatchObject({ transfer_peer_id: null, transfer_state: "awaiting", transfer_account: null });
    // Importing the checking side again pairs it with the savings side as before.
    sync(chk, [out()]);
    expect(live().filter((t) => t.transfer_state === "linked")).toHaveLength(2);
  });

  it("undoing a sync that brought both sides frees the side the user edited", () => {
    sync(chk, [out()]);
    L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [inn()] }] });
    L.execute({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
    // The pattern is confirmed, so one sync with both sides links them itself.
    const b = L.importBatch({ source: SRC, accounts: [{ accountId: chk, transactions: [{ ...out(), date: "2026-11-02" }] }, { accountId: sav, transactions: [inn("2026-11-04")] }] });
    const edited = live(sav).find((t) => t.date === "2026-11-04")!;
    expect(edited.transfer_state).toBe("linked");
    L.execute({ type: "setMemo", id: edited.id, version: edited.version, memo: "keep me" });
    L.execute({ type: "undoBatch", batchId: b.batchId });
    expect(live(chk).filter((t) => t.date === "2026-11-02")).toHaveLength(0);
    expect(live(sav).find((t) => t.id === edited.id)).toMatchObject({ transfer_peer_id: null, transfer_state: "awaiting" });
  });

  it("accepting a duplicate moves the dropped row's transfer link to the kept row", () => {
    sync(chk, [out()]);
    L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [inn()] }] });
    L.execute({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
    const drop = live(chk)[0];
    const savSide = live(sav)[0];
    sync(chk, [tx({ externalId: "k", date: "2026-09-01", amount: -50000, description: "TRANSFER ENTERED EARLIER" })]);
    const keep = live(chk).find((t) => t.id !== drop.id)!;
    L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, status, created_at) VALUES ('dup1', 'duplicate', ?, ?, 0.8, 'open', '2026-10-06')").run(drop.id, keep.id);
    L.execute({ type: "acceptSuggestion", suggestionId: "dup1" });
    expect(live(chk).map((t) => t.id)).toEqual([keep.id]);
    expect(live(chk)[0]).toMatchObject({ transfer_peer_id: savSide.id, transfer_state: "linked" });
    expect(live(sav)[0]).toMatchObject({ transfer_peer_id: keep.id, transfer_state: "linked" });
  });

  it("migration 6 repairs links left pointing at a removed row", () => {
    sync(chk, [out()]);
    L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [inn()] }] });
    L.execute({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
    // What an undo did before the fix: the checking side removed, its link left in place on both rows.
    L.db.exec(`UPDATE transactions SET deleted = 1 WHERE account_id = '${chk}'`);
    L.db.exec(MIGRATIONS.find((m) => m.version === 6)!.sql);
    expect(live(sav)[0]).toMatchObject({ transfer_peer_id: null, transfer_state: "awaiting" });
  });

  it("does not pair unrelated equal and opposite amounts", () => {
    sync(chk, [tx({ externalId: "r", date: "2026-10-02", amount: 2500, description: "PINE MARKET REFUND" })]);
    L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [tx({ externalId: "x", date: "2026-10-02", amount: -2500, description: "BOOKHOUSE #22" })] }] });
    expect(L.reviewQueue().suggestions).toHaveLength(0);
  });
});

describe("a file and the bank's changing copy of one purchase", () => {
  const file = () => L.importBatch({ source: "file:csv:a", accounts: [{ accountId: chk, transactions: [{ externalId: null, date: "2026-10-05", amount: -4520, description: "PINE MARKET", pending: false }] }] });
  const bank = (extra: { amount?: number; pending?: boolean }) => sync(chk, [tx({ externalId: "b", date: "2026-10-05", amount: -4520, description: "PINE MARKET", ...extra })]);

  it("asks about a duplicate when the bank corrects its amount to the file's", () => {
    file();
    bank({ amount: -4510 });
    expect(L.reviewQueue().suggestions).toHaveLength(0);
    bank({});
    expect(L.reviewQueue().suggestions).toMatchObject([{ kind: "duplicate" }]);
  });

  it("is posted when the bank posts a pending row under another id that only the file's record recognizes", () => {
    file();
    bank({ pending: true });
    sync(chk, [tx({ externalId: "c", date: "2026-10-05", amount: -4520, description: "PINE MARKET" })]);
    expect(live(chk)).toMatchObject([{ pending: false, cleared: "cleared" }]);
  });
});

describe("card payments", () => {
  it("a payment arriving on a card pairs with the account that paid it, named or not", () => {
    const card = (L.execute({ type: "createAccount", name: "Harbor Rewards Card", accountType: "credit" }).result as any).id;
    sync(chk, [tx({ externalId: "p", date: "2026-12-07", amount: -431209, description: "Harbor Card Payment ***********" })]);
    L.importBatch({ source: SRC, accounts: [{ accountId: card, transactions: [tx({ externalId: "q", date: "2026-12-07", amount: 431209, description: "Payment SAN FRANCISCO CA" })] }] });
    const [s] = L.reviewQueue().suggestions;
    expect(s.reasons).toEqual(expect.arrayContaining(["reads like a transfer", "names the other account (Harbor)"]));
    expect(s.score).toBeGreaterThanOrEqual(0.85);
  });

  it("a refund that mentions payments stays a refund", () => {
    const card = (L.execute({ type: "createAccount", name: "Market Visa", accountType: "credit" }).result as any).id;
    L.importBatch({ source: SRC, accounts: [{ accountId: card, transactions: [tx({ externalId: "r", date: "2026-12-07", amount: 1289, description: "AMAZON MKTPLACE PMTS" }), tx({ externalId: "s", date: "2026-12-07", amount: -1500, description: "PAYMENT OFFICE SUPPLY" })] }] });
    expect(live(card).map((t) => t.transfer_like)).toEqual([false, false]);
  });

  it("a card named after a store doesn't pair a refund with a purchase", () => {
    const card = (L.execute({ type: "createAccount", name: "Amazon Visa", accountType: "credit" }).result as any).id;
    sync(chk, [tx({ externalId: "r", date: "2026-12-05", amount: 2599, description: "AMAZON.COM REFUND" })]);
    L.importBatch({ source: SRC, accounts: [{ accountId: card, transactions: [tx({ externalId: "b", date: "2026-12-06", amount: -2599, description: "AMZN MKTP US*2K4LP09R2" })] }] });
    expect(L.reviewQueue().suggestions).toHaveLength(0);
  });

  it("a card payment whose description the bank changes is checked again", () => {
    const card = (L.execute({ type: "createAccount", name: "Harbor Rewards Card", accountType: "credit" }).result as any).id;
    L.importBatch({ source: SRC, accounts: [{ accountId: card, transactions: [tx({ externalId: "q", date: "2026-12-07", amount: 431209, description: "PENDING CREDIT", pending: true })] }] });
    expect(live(card)[0].transfer_like).toBe(false);
    L.importBatch({ source: SRC, accounts: [{ accountId: card, transactions: [tx({ externalId: "q", date: "2026-12-07", amount: 431209, description: "Payment SAN FRANCISCO CA" })] }] });
    expect(live(card)[0].transfer_like).toBe(true);
  });

  it("migration 9 marks card payments already imported so the next import pairs them", () => {
    const card = (L.execute({ type: "createAccount", name: "Harbor Rewards Card", accountType: "credit" }).result as any).id;
    L.importBatch({ source: SRC, accounts: [{ accountId: card, transactions: [tx({ externalId: "q", date: "2026-12-07", amount: 431209, description: "Payment SAN FRANCISCO CA" }), tx({ externalId: "z", date: "2026-12-07", amount: 999, description: "PAYMENTS PLUS REFUND" })] }] });
    L.db.prepare("UPDATE transactions SET transfer_like = 0, transfer_state = 'none' WHERE account_id = ?").run(card);
    // One the user unlinked earlier stays as they left it.
    const unlinked = (L.importBatch({ source: SRC, accounts: [{ accountId: card, transactions: [tx({ externalId: "u", date: "2026-11-07", amount: 12000, description: "PAYMENT THANK YOU" })] }] }), live(card).find((t) => t.amount === 12000)!);
    L.db.prepare("UPDATE transactions SET transfer_like = 0, transfer_state = 'none' WHERE account_id = ?").run(card);
    L.appendEvent("transfer.unlinked", "transactions", unlinked.id);
    L.db.exec(MIGRATIONS.find((m) => m.version === 9)!.sql);
    expect(live(card).map((t) => [t.amount, t.transfer_state])).toEqual(expect.arrayContaining([[431209, "awaiting"], [999, "none"], [12000, "none"]]));
    sync(chk, [tx({ externalId: "p", date: "2026-12-08", amount: -431209, description: "Harbor Card Payment ***********" })]);
    expect(L.reviewQueue().suggestions).toHaveLength(1);
  });
});

describe("transaction lists", () => {
  it("To review and Uncategorized follow approvals and categories, per account too", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -500, description: "COFFEE" }), tx({ externalId: "b", date: "2026-10-02", amount: -700, description: "LUNCH" })]);
    const [lunch, coffee] = live(chk);
    expect(L.transactionCounts()).toEqual({ review: 2, uncategorized: 2 });
    L.execute({ type: "approve", id: coffee.id, version: coffee.version });
    expect(L.listTransactions({ show: "review" }).map((t) => t.id)).toEqual([lunch.id]);
    L.execute({ type: "categorize", id: lunch.id, version: lunch.version, categoryId: cat("Groceries") });
    expect(L.listTransactions({ show: "uncategorized" }).map((t) => t.id)).toEqual([coffee.id]);
    expect(L.transactionCounts(sav)).toEqual({ review: 0, uncategorized: 0 });
    // An approved row the bank later changed is back in review.
    L.db.prepare("UPDATE transactions SET changed_by_bank = 1 WHERE id = ?").run(coffee.id);
    expect(L.transactionCounts().review).toBe(2);
  });

  it("Transfers lists linked pairs and rows still waiting for their other side", () => {
    sync(chk, [tx({ externalId: "o", date: "2026-10-02", amount: -50000, description: "ONLINE TRANSFER TO SAV ...4321" }), tx({ externalId: "z", date: "2026-10-04", amount: -2000, description: "ONLINE TRANSFER TO SAV ...4321" }), tx({ externalId: "c", date: "2026-10-05", amount: -450, description: "BEAN CO" })]);
    L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [tx({ externalId: "i", date: "2026-10-03", amount: 50000, description: "ONLINE TRANSFER FROM CHK ...1234" })] }] });
    L.execute({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
    expect(L.listTransactions({ show: "transfers" }).map((t) => t.amount).sort((a, b) => a - b)).toEqual([-50000, -2000, 50000]);
    expect(L.listTransactions({ show: "transfers", accountId: sav })).toHaveLength(1);
  });

  it("Uncategorized leaves out splits, transfers and starting balances", () => {
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -1000, description: "BIG BOX STORE" }), tx({ externalId: "o", date: "2026-10-02", amount: -50000, description: "ONLINE TRANSFER TO SAV ...4321" })]);
    L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [tx({ externalId: "i", date: "2026-10-03", amount: 50000, description: "ONLINE TRANSFER FROM CHK ...1234" })] }] });
    L.execute({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
    const store = live(chk).find((t) => t.amount === -1000)!;
    L.execute({ type: "split", id: store.id, version: store.version, splits: [{ categoryId: cat("Groceries"), amount: -600 }, { categoryId: cat("Household"), amount: -400 }] });
    L.execute({ type: "addTransaction", accountId: sav, date: "2026-09-01", amount: 10000, payee: "Starting balance" });
    L.db.prepare("UPDATE transactions SET is_starting_balance = 1 WHERE account_id = ? AND amount = 10000").run(sav);
    expect(L.listTransactions({ show: "uncategorized" })).toHaveLength(0);
  });

  it("To review holds both sides of an open suggestion and every row flagged for a decision", () => {
    sync(chk, [tx({ externalId: "o", date: "2026-10-02", amount: -50000, description: "ONLINE TRANSFER TO SAV ...4321" })]);
    L.importBatch({ source: SRC, accounts: [{ accountId: sav, transactions: [tx({ externalId: "i", date: "2026-10-03", amount: 50000, description: "ONLINE TRANSFER FROM CHK ...1234" })] }] });
    for (const t of live()) L.execute({ type: "approve", id: t.id, version: t.version });
    expect(L.reviewQueue().suggestions).toHaveLength(1);
    expect(L.transactionCounts().review).toBe(2);
    L.execute({ type: "rejectSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
    expect(L.transactionCounts().review).toBe(0);
    for (const flag of ["split_mismatch", "reconciled_changed", "pending_disappeared"]) {
      L.db.prepare("UPDATE transactions SET needs_review = ? WHERE account_id = ?").run(flag, chk);
      expect(L.listTransactions({ show: "review" }).map((t) => t.account_id)).toEqual([chk]);
    }
  });
});

describe("event log", () => {
  it("lets a client catch up from a sequence number", () => {
    const start = L.latestSeq();
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -500, description: "COFFEE" })]);
    const ch = L.changesSince(start);
    expect(ch.events.map((e) => e.type)).toContain("transaction.imported");
    expect(ch.latest).toBeGreaterThan(start);
    expect(L.changesSince(ch.latest).events).toHaveLength(0);
  });

  it("notifies live listeners after commit, not for dry runs", () => {
    const seen: number[] = [];
    L.onCommit((s) => seen.push(s));
    L.importBatch({ source: SRC, accounts: [{ accountId: chk, transactions: [tx({ externalId: "a", date: "2026-10-01", amount: -500, description: "COFFEE" })] }], dryRun: true });
    expect(seen).toHaveLength(0);
    expect(live(chk)).toHaveLength(0);
    sync(chk, [tx({ externalId: "a", date: "2026-10-01", amount: -500, description: "COFFEE" })]);
    expect(seen.length).toBeGreaterThan(0);
  });
});

describe("a bank that gives rows it already sent a new id", () => {
  const window = { start: "2026-09-20", end: "2026-10-20" };
  type Sent = [id: string, date: string, amount: number, description: string, pending?: boolean];
  const feed = (...sent: Sent[]) =>
    sync(chk, sent.map(([externalId, date, amount, description, pending = false]) => tx({ externalId, date, amount, description, pending })), window);
  const CAFE = (id: string): Sent => [id, "2026-10-02", -650, "CORNER CAFE 0042"];
  const MARKET = (id: string): Sent => [id, "2026-10-03", -4210, "GROVE MARKET 118"];
  const total = () => live(chk).reduce((s, t) => s + t.amount, 0);
  const rows = () => live(chk).map((t) => [t.id, t.payee, t.category, t.approved, t.version]).sort();
  const questions = () => q.all(L.db, "SELECT * FROM match_suggestions WHERE kind = 'duplicate' AND status = 'open'");
  const nothing = { created: 0, duplicateSuggestions: 0, updatedByBank: 0, pendingRemoved: 0 };

  it("keeps each row as it was, asks nothing, and takes the old ids back if they return", () => {
    feed(CAFE("a1"), MARKET("a2"));
    const cafe = live(chk).find((t) => t.amount === -650)!;
    L.execute({ type: "setPayee", id: cafe.id, version: cafe.version, payee: "Morning Stop" });
    L.execute({ type: "categorize", id: cafe.id, version: L.getTransaction(cafe.id)!.version, categoryId: cat("Dining Out") });
    L.execute({ type: "approve", id: cafe.id, version: L.getTransaction(cafe.id)!.version });
    const before = rows();
    const sum = total();
    for (const ids of [["b1", "b2"], ["b1", "b2"], ["a1", "a2"]]) {
      expect(feed(CAFE(ids[0]!), MARKET(ids[1]!))).toMatchObject({ ...nothing, unchanged: 2 });
      expect(rows()).toEqual(before);
      expect(total()).toBe(sum);
      expect(questions()).toHaveLength(0);
    }
  });

  it("keeps two equal purchases on a day as two rows, whether one or both get new ids", () => {
    feed(CAFE("a1"), CAFE("a2"));
    expect(feed(CAFE("b1"), CAFE("b2"))).toMatchObject(nothing);
    expect(feed(CAFE("b1"), CAFE("c2"))).toMatchObject(nothing);
    expect(live(chk)).toHaveLength(2);
  });

  it("adds a third equal purchase without a question when both old ids are still sent", () => {
    feed(CAFE("a1"), CAFE("a2"));
    expect(feed(CAFE("a1"), CAFE("a2"), CAFE("a3"))).toMatchObject({ created: 1, duplicateSuggestions: 0 });
    expect(live(chk)).toHaveLength(3);
  });

  it("asks about a pending row the person worked on when it comes under a new id", () => {
    feed(["p1", "2026-10-04", -1800, "TAVERN 9", true]);
    const row = live(chk)[0]!;
    L.execute({ type: "categorize", id: row.id, version: row.version, categoryId: cat("Dining Out") });
    expect(feed(["p2", "2026-10-04", -1800, "TAVERN 9", true])).toMatchObject({ created: 1, pendingFlagged: 1 });
    feed(["p3", "2026-10-05", -2100, "TAVERN 9"]);
    expect(L.getTransaction(row.id)).toMatchObject({ category: "Dining Out", amount: -1800, needs_review: "pending_disappeared" });
    expect(live(chk).map((t) => t.amount).sort()).toEqual([-1800, -2100]);
  });

  it.each([["the same day", "2026-10-05"], ["a day apart", "2026-10-06"]])("keeps both of two identical charges that are left out of answers while pending and post %s", (_, second) => {
    const balance = (cents: number) => ({ balance: cents, balanceDate: "2026-10-08" });
    const send = (cents: number, ...sent: Sent[]) => {
      const transactions = sent.map(([externalId, date, amount, description, pending = false]) => tx({ externalId, date, amount, description, pending }));
      L.importBatch({ source: SRC, accounts: [{ accountId: chk, transactions, window, ...balance(cents) }] });
    };
    const old: Sent = ["o", "2026-09-25", -900, "GROVE MARKET 118"];
    const pending = (id: string): Sent => [id, "2026-10-04", -1800, "TAVERN 9", true];
    const a: Sent = ["a", "2026-10-05", -1800, "TAVERN 9"];
    send(100000, old, pending("a"));
    send(100000, old, pending("b"));
    send(98200, old, a);
    send(96400, old, a, ["b", second, -1800, "TAVERN 9"]);
    expect(live(chk).filter((t) => t.amount === -1800)).toHaveLength(2);
    expect(L.listAccounts().find((x) => x.id === chk)).toMatchObject({ balance: 96400, bank_balance: 96400 });
  });

  it("keeps both of two identical charges of one day when the first is listed as pending between the second's answers", () => {
    const send = (cents: number, ...sent: Sent[]) => {
      const transactions = sent.map(([externalId, date, amount, description, pending = false]) => tx({ externalId, date, amount, description, pending }));
      L.importBatch({ source: SRC, accounts: [{ accountId: chk, transactions, window, balance: cents, balanceDate: "2026-10-08" }] });
    };
    const posted: Sent = ["b", "2026-10-05", -500, "CORNER CAFE"];
    send(99500, posted);
    send(99500, ["a", "2026-10-05", -500, "CORNER CAFE", true]);
    send(99500, posted);
    send(99000, ["a", "2026-10-05", -500, "CORNER CAFE"], posted);
    expect(live(chk).filter((t) => t.amount === -500)).toHaveLength(2);
    expect(L.listAccounts().find((x) => x.id === chk)).toMatchObject({ balance: 99000, bank_balance: 99000 });
  });

  it("recognizes a row that posted under its pending id when the id changes afterwards", () => {
    feed(["p1", "2026-10-04", -1800, "TAVERN 9", true]);
    feed(["p1", "2026-10-05", -2100, "TAVERN 9"]);
    expect(feed(["p2", "2026-10-05", -2100, "TAVERN 9"])).toMatchObject(nothing);
    expect(live(chk)).toHaveLength(1);
  });

  it("adds a third of two identical charges, when all three arrive under new ids", () => {
    feed(CAFE("a1"), CAFE("a2"));
    expect(feed(CAFE("b1"), CAFE("b2"), CAFE("b3"))).toMatchObject({ created: 1 });
    expect(live(chk)).toHaveLength(3);
  });

  it("leaves a row to the id the bank still sends, when another's new id sorts first", () => {
    feed(CAFE("a1"), CAFE("a2"));
    const first = q.get(L.db, "SELECT transaction_id AS id FROM imported_records WHERE external_id = 'a1'")!.id as string;
    L.execute({ type: "setMemo", id: first, version: L.getTransaction(first)!.version, memo: "mine" });
    expect(feed(CAFE("0new"), CAFE("a1"))).toMatchObject(nothing);
    expect(q.all(L.db, "SELECT external_id FROM imported_records WHERE transaction_id = ?", first)).toEqual([{ external_id: "a1" }]);
  });

  it.each([["b1", "b2"], ["b2", "b1"]])("keeps every edit with its own description, with new ids %s and %s", (one, two) => {
    const sent = (a: string, b: string) => feed([a, "2026-10-02", -5000, "CHECK 1001"], [b, "2026-10-02", -5000, "CHECK 1002"]);
    sent("a1", "a2");
    const check = (n: string) => live(chk).find((t) => t.bank_description === `CHECK ${n}`)!;
    const first = check("1001").id;
    L.execute({ type: "setMemo", id: first, version: L.getTransaction(first)!.version, memo: "piano" });
    L.execute({ type: "approve", id: first, version: L.getTransaction(first)!.version });
    sync(sav, [tx({ externalId: "s1", date: "2026-10-02", amount: 5000, description: "DEPOSIT" })], window);
    L.execute({ type: "linkTransfer", id: check("1002").id, otherId: live(sav)[0]!.id });
    const rows = () => live(chk).map((t) => [t.id, t.bank_description, t.memo, t.approved, t.transfer_peer_id]).sort();
    const before = rows();
    expect(sent(one, two)).toMatchObject(nothing);
    expect(rows()).toEqual(before);
  });

  it("asks about a row whose description is only alike, and leaves both", () => {
    feed(["a1", "2026-10-02", -5000, "CHECK 1001"]);
    expect(feed(["b1", "2026-10-02", -5000, "CHECK 1002"])).toMatchObject({ created: 1, duplicateSuggestions: 1 });
    expect(live(chk)).toHaveLength(2);
  });

  /** A row the person said two rows were: it holds the record the bank replaced and the one it sends now. */
  function oneFromTwo() {
    feed(["a1", "2026-10-05", -650, "CORNER CAFE 0042"]);
    feed(["b1", "2026-10-06", -650, "CORNER CAFE 0042"]);
    L.execute({ type: "acceptSuggestion", suggestionId: questions()[0]!.id });
    expect(live(chk)).toHaveLength(1);
  }

  it("doesn't let a second purchase disappear into a record that another replaced", () => {
    oneFromTwo();
    expect(feed(["b1", "2026-10-06", -650, "CORNER CAFE 0042"], ["c1", "2026-10-05", -650, "CORNER CAFE 0042"])).toMatchObject({ created: 1 });
    expect(live(chk)).toHaveLength(2);
  });

  it("keeps one row when the id that replaced another changes again", () => {
    oneFromTwo();
    expect(feed(["c1", "2026-10-06", -650, "CORNER CAFE 0042"])).toMatchObject(nothing);
    expect(live(chk)).toHaveLength(1);
  });

  it("adds an extra pending row while a lingering pending copy has a new id, until the bank drops the copy", () => {
    const posted: Sent = ["b1", "2026-10-05", -1800, "TAVERN 9"];
    const copy = (id: string): Sent => [id, "2026-10-04", -1800, "TAVERN 9", true];
    feed(copy("p1"));
    feed(posted);
    // The feed lags and lists the pending copy again, then under a new id: it may be a second purchase.
    feed(posted, copy("p1"));
    expect(feed(posted, copy("p2"))).toMatchObject({ created: 1 });
    expect(live(chk)).toHaveLength(2);
    expect(feed(posted)).toMatchObject({ pendingRemoved: 1 });
    expect(live(chk)).toHaveLength(1);
    expect(total()).toBe(-1800);
  });

  it("keeps a second equal purchase that arrives as pending just as the first one's pending copy drops out", () => {
    const first: Sent = ["a1", "2026-10-05", -1800, "TAVERN 9"];
    const pending = (id: string): Sent => [id, "2026-10-04", -1800, "TAVERN 9", true];
    feed(pending("p1"));
    feed(first);
    feed(first, pending("p1"));
    feed(first, pending("p2"));
    feed(first, ["p2", "2026-10-04", -1800, "TAVERN 9"]);
    expect(live(chk)).toHaveLength(2);
    expect(total()).toBe(-3600);
  });

  it("keeps a second equal purchase pending beside the sync that posted the first", () => {
    feed(["p1", "2026-10-04", -1800, "TAVERN 9", true]);
    feed(["b1", "2026-10-04", -1800, "TAVERN 9"], ["p2", "2026-10-04", -1800, "TAVERN 9", true]);
    expect(live(chk)).toHaveLength(2);
  });

  it("doesn't ask again about a pair the person has answered", () => {
    feed(["a1", "2026-10-02", -650, "CORNER CAFE 0042"]);
    feed(["b1", "2026-10-03", -650, "CORNER CAFE 0042"]);
    L.execute({ type: "rejectSuggestion", suggestionId: questions()[0]!.id });
    // The bank corrects the amount and then takes the correction back, so the row is looked at again.
    feed(["b1", "2026-10-03", -700, "CORNER CAFE 0042"]);
    expect(feed(["b1", "2026-10-03", -650, "CORNER CAFE 0042"])).toMatchObject({ duplicateSuggestions: 0 });
    expect(questions()).toHaveLength(0);
  });

  it("asks when a copy that came back as pending under a new id posts beside the row the bank no longer lists", () => {
    feed(["a1", "2026-10-05", -650, "CORNER CAFE 0042"]);
    feed(["p2", "2026-10-04", -650, "CORNER CAFE 0042", true]);
    const copy = live(chk).find((t) => t.pending)!;
    L.execute({ type: "categorize", id: copy.id, version: copy.version, categoryId: cat("Dining Out") });
    feed(["b2", "2026-10-04", -650, "CORNER CAFE 0042"]);
    expect(live(chk)).toHaveLength(2);
    // Merging keeps the second of the two: the one the person worked on.
    expect(questions()).toMatchObject([{ other_transaction_id: copy.id }]);
  });
});
