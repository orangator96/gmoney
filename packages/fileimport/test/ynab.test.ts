import { describe, expect, it } from "vitest";
import { gunzipSync } from "node:zlib";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Ledger, openDb, q } from "@gmoney/core";
import { FileImports, makeDebugBundle, parseYnab, scrubFile } from "../src/index.ts";
import { money, ynabDecimal } from "../src/ynab.ts";

// Made-up registers in the shape the spec assumes.
const HEADER = ["Account", "Flag", "Date", "Payee", "Category Group/Category", "Category Group", "Category", "Memo", "Outflow", "Inflow", "Cleared"];
type Line = [account: string, date: string, payee: string, group: string, category: string, memo: string, out: string, into: string, cleared?: string];
const quoted = (cells: string[]) => cells.map((c) => `"${c}"`).join(",");
const register = (lines: Line[]) =>
  [quoted(HEADER), ...lines.map(([a, date, payee, group, category, memo, out, into, cleared = "Cleared"]) => quoted([a, "", date, payee, group ? `${group}: ${category}` : "", group, category, memo, out, into, cleared]))].join("\r\n");

const CHK = "Everyday Checking";
const SAV = "Rainy Day Savings";
const file = () =>
  register([
    [CHK, "08/01/2024", "Starting Balance", "Inflow", "Ready to Assign", "", "$0.00", "$1,000.00", "Reconciled"],
    [CHK, "08/14/2024", "Corner Bakery", "Everyday", "Dining Out", "", "$6.40", "$0.00"],
    [CHK, "08/15/2024", "Big Box Store", "Everyday", "Groceries", "Split (1/2) snacks", "$30.00", "$0.00"],
    [CHK, "08/15/2024", "Big Box Store", "Pets", "Food", "Split (2/2) ", "$12.00", "$0.00"],
    [CHK, "08/16/2024", `Transfer : ${SAV}`, "", "", "", "$50.00", "$0.00"],
    [SAV, "08/16/2024", `Transfer : ${CHK}`, "", "", "", "$0.00", "$50.00"],
  ]);

const ledger = () => new Ledger(openDb(":memory:"));
const stage = (files: FileImports, text: string) => files.stage(new TextEncoder().encode(text), "My Plan - Register.csv");
const total = (L: Ledger, name: string) => q.get(L.db, "SELECT COALESCE(SUM(t.amount), 0) AS s FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE a.name = ? AND t.deleted = 0", name)!.s;

describe("reading a YNAB register", () => {
  it("reads accounts, the opening balance, splits and transfers", () => {
    const f = parseYnab(file())!;
    expect(f.accounts.map((a) => [a.name, a.rows.length, a.balance])).toEqual([[CHK, 3, 90160], [SAV, 1, 5000]]);
    expect(f.accounts[0].startingBalance).toEqual({ date: "2024-08-01", amount: 100000 });
    expect(f.accounts[0].rows[1]).toMatchObject({
      amount: -4200,
      payee: "Big Box Store",
      splits: [
        { amount: -3000, memo: "snacks", category: "Everyday: Groceries" },
        { amount: -1200, memo: null, category: "Pets: Food" },
      ],
    });
    expect(f.accounts[0].rows[2]).toMatchObject({ transferAccount: SAV, category: null });
    expect(f.dateFormat).toBe("MDY");
    expect(f.categories.map((c) => [c.text, c.count])).toEqual([["Everyday: Dining Out", 1], ["Everyday: Groceries", 1], ["Pets: Food", 1]]);
  });

  it("reads a tab-separated file with decimal commas, columns in any order", () => {
    const tsv = ["Payee\tAccount\tDate\tOutflow\tInflow\tCategory Group/Category", "Kiosk\tGirokonto\t25.03.2024\t1.234,56€\t0,00€\t"].join("\n");
    const f = parseYnab(tsv)!;
    expect(f.accounts[0].rows[0]).toMatchObject({ date: "2024-03-25", amount: -123456, payee: "Kiosk", cleared: "uncleared" });
  });

  it("asks about the date order only when both fit", () => {
    const at = (date: string): Line => [CHK, date, "Kiosk", "", "", "", "$1.00", "$0.00"];
    expect(parseYnab(register([at("03/04/2024"), at("04/03/2024")]))!.dateOptions).toEqual(["MDY", "DMY"]);
    expect(parseYnab(register([at("03/04/2024"), at("04/03/2024")]), "DMY")!.dateFormat).toBe("DMY");
    expect(parseYnab(register([at("03/04/2024"), at("03/25/2024")]))!.dateOptions).toEqual(["MDY"]);
  });

  it("keeps a broken split's lines apart, and says what it left out", () => {
    const f = parseYnab(
      register([
        [CHK, "08/15/2024", "Big Box Store", "Pets", "Food", "Split (1/3) ", "$30.00", "$0.00"],
        [CHK, "08/15/2024", "Big Box Store", "Pets", "Food", "Split (2/3) ", "$12.00", "$0.00"],
        [CHK, "nonsense", "Kiosk", "", "", "", "$1.00", "$0.00"],
        [CHK, "08/25/2024", "Kiosk", "", "", "", "$0.00", "$0.00"],
      ]),
    )!;
    expect(f.accounts[0].rows.map((r) => r.amount)).toEqual([-3000, -1200]);
    expect(f.notes.join(" ")).toMatch(/2 lines of splits.*1 line without.*1 transaction of zero/);
  });

  it("leaves other files alone, and names the wrong file of the export", () => {
    expect(parseYnab("Date,Description,Amount\n2024-01-02,Kiosk,-1.00")).toBeNull();
    expect(() => parseYnab('"Month","Category Group/Category","Category Group","Category","Assigned","Activity","Available"\n')).toThrow(/YNAB's plan/);
    expect(() => parseYnab("PK\u0003\u0004rest")).toThrow(/no YNAB .Register. file/);
  });
});

describe("importing a YNAB register", () => {
  it("previews, then makes the accounts and categories and brings the history in", () => {
    const L = ledger();
    const files = new FileImports(L);
    const token = stage(files, file());
    const p = files.preview(token);
    expect(p).toMatchObject({ format: "ynab", ready: false, statements: [] });
    expect(p.ynab!.accounts).toMatchObject([
      { name: CHK, accountId: null, type: "checking", onBudget: true, older: 3, matched: 0, leftovers: 0 },
      { name: SAV, accountId: null, type: "savings", older: 1 },
    ]);
    expect(p.ynab!.categories.find((c) => c.text === "Pets: Food")!.create).toEqual({ parent: "Pets", name: "Food", hidden: false });

    const r = files.commit(token);
    expect(r).toMatchObject({ results: [], history: { added: 4, matched: 0, leftOut: 0, unpairedTransfers: 0 } });
    expect(total(L, CHK)).toBe(90160);
    expect(total(L, SAV)).toBe(5000);
    expect(q.all(L.db, "SELECT 1 FROM transactions WHERE transfer_peer_id IS NOT NULL")).toHaveLength(2);
    expect(q.all(L.db, "SELECT 1 FROM splits")).toHaveLength(2);

    // The same file again has nothing new, and finds its accounts and categories.
    const again = files.preview(stage(files, file()));
    expect(again.ready).toBe(true);
    expect(again.ynab!.accounts.every((a) => a.accountId)).toBe(true);
    expect(again.ynab!.categories.every((c) => c.categoryId && !c.create)).toBe(true);
    const accounts = L.listAccounts().length;
    expect(files.commit(again.token).history).toMatchObject({ added: 0 });
    expect(L.listAccounts()).toHaveLength(accounts);
  });

  it("doesn't pair a category with an income one by name alone", () => {
    const L = ledger();
    const rta = L.listCategories().find((c) => c.role === "ready_to_assign")!;
    L.execute({ type: "createCategory", name: "Food", parentId: rta.id });
    const files = new FileImports(L);
    expect(files.preview(stage(files, file())).ynab!.categories.find((c) => c.text === "Pets: Food")!.create).toEqual({ parent: "Pets", name: "Food", hidden: false });
  });

  it("puts nothing inside income when Ready to Assign has a group's name", () => {
    const L = ledger();
    const rta = () => L.listCategories().find((c) => c.role === "ready_to_assign")!;
    L.execute({ type: "moveCategory", id: rta().id, version: rta().version, parentId: null, index: 0 });
    L.execute({ type: "renameCategory", id: rta().id, version: rta().version, name: "Pets" });
    const files = new FileImports(L);
    files.commit(stage(files, file()));
    expect(L.listCategories().find((c) => c.name === "Food")).toMatchObject({ income: false, depth: 1 });
  });

  it.each(["Everyday", "Hidden Categories"])("leaves unmatched a %s category whose name an income one holds at the top", (group) => {
    const L = ledger();
    const rta = () => L.listCategories().find((c) => c.role === "ready_to_assign")!;
    L.execute({ type: "moveCategory", id: rta().id, version: rta().version, parentId: null, index: 0 });
    L.execute({ type: "renameCategory", id: rta().id, version: rta().version, name: "Earned" });
    const files = new FileImports(L);
    const spent = stage(files, register([[CHK, "08/14/2024", "Corner Bakery", group === "Everyday" ? "Earned" : group, "Earned", "", "$6.40", "$0.00"]]));
    expect(files.preview(spent).ynab!.categories[0]).toMatchObject({ categoryId: null, create: null });
    files.commit(spent);
    expect(q.get(L.db, "SELECT COUNT(*) AS n FROM transactions WHERE category_id = ?", rta().id)!.n).toBe(0);
  });

  it("undoes as one batch", () => {
    const L = ledger();
    const files = new FileImports(L);
    const r = files.commit(stage(files, file()));
    L.execute({ type: "undoBatch", batchId: r.history!.batchId });
    expect(q.all(L.db, "SELECT 1 FROM transactions WHERE deleted = 0")).toHaveLength(0);
  });

  it("takes the user's account, type, skip and category answers", () => {
    const L = ledger();
    const mine = (L.execute({ type: "createAccount", name: "Northwind", accountType: "checking" }).result as { id: string }).id;
    const files = new FileImports(L);
    const groceries = L.listCategories().find((c) => c.name === "Groceries")!.id;
    const choices = { ynab: { accounts: { [CHK]: { accountId: mine }, [SAV]: { skip: true } }, categories: { "Everyday: Groceries": groceries, "Pets: Food": null } } };
    const token = stage(files, file());
    expect(files.preview(token, choices).ynab!.accounts).toMatchObject([{ accountId: mine, skip: false }, { skip: true, older: 0 }]);
    expect(files.commit(token, choices).history).toMatchObject({ added: 3, unpairedTransfers: 1 });
    expect(L.listAccounts().map((a) => a.name)).toEqual(["Northwind"]);
    expect(L.listCategories().some((c) => c.name === "Food")).toBe(false);
    expect(q.all(L.db, "SELECT category_id FROM splits ORDER BY amount").map((s) => s.category_id)).toEqual([groceries, null]);
  });

  it("finds the account holding the same amounts, and refuses two names going to one", () => {
    const L = ledger();
    const mine = (L.execute({ type: "createAccount", name: "Northwind", accountType: "checking" }).result as { id: string }).id;
    const days = Array.from({ length: 12 }, (_, i) => i + 1);
    L.importBatch({
      source: "test:bank",
      accounts: [{ accountId: mine, transactions: days.map((d) => ({ externalId: `b${d}`, date: `2024-09-${String(d + 10)}`, amount: -100 * d, description: "CARD PURCHASE", pending: false })) }],
    });
    const lines = days.map((d): Line => [CHK, `09/${d + 11}/2024`, "Kiosk", "", "", "", `$${d}.00`, "$0.00"]);
    const files = new FileImports(L);
    const token = stage(files, register([...lines, [SAV, "09/15/2024", "Interest", "", "", "", "$0.00", "$1.00"]]));
    expect(files.preview(token).ynab!.accounts[0]).toMatchObject({ accountId: mine, matched: 12, older: 0 });
    expect(() => files.preview(token, { ynab: { accounts: { [CHK]: { accountId: mine }, [SAV]: { accountId: mine } } } })).toThrow(/both go into Northwind/);
  });

  it("makes hidden and closed ones as such", () => {
    const L = ledger();
    const files = new FileImports(L);
    const text = register([
      ["Old Checking", "01/05/2019", "Kiosk", "Hidden Categories", "Wedding", "", "$5.00", "$0.00"],
      ["Old Checking", "01/06/2019", "Refund", "", "", "", "$0.00", "$5.00"],
      [CHK, "08/14/2024", "Corner Bakery", "", "", "", "$6.40", "$0.00"],
    ]);
    files.commit(stage(files, text));
    expect(q.get(L.db, "SELECT closed FROM accounts WHERE name = 'Old Checking'")!.closed).toBe(1);
    expect(L.listCategories().find((c) => c.name === "Wedding")).toMatchObject({ hidden: true, parent_id: null });
    // Found again though closed.
    expect(files.preview(stage(files, text)).ynab!.accounts[0]).toMatchObject({ closed: true, older: 0 });
  });
});

describe("what a review found", () => {
  // The empty side carries the sign too, as YNAB writes it.
  const eur = (out: string) => ["Account\tDate\tPayee\tCategory Group/Category\tOutflow\tInflow", `Girokonto\t25.03.2024\tKiosk\t\t${out}\t${out.replace(/[\d., ]*\d/, "0,00")}`].join("\n");

  it.each([["6,40€", -640], ["6,40 €", -640], ["1 234,56kr", -123456], ["1 234,56 zł", -123456], ["6,40 kr.", -640], ["1.000 Ft", -100000]])("reads %s by its decimal comma", (out, cents) => {
    expect(parseYnab(eur(out))!.accounts[0].rows[0].amount).toBe(cents);
  });

  it.each([["1.250 KD", "0.000 KD", -125], ["KD12.500", "KD0.000", -1250], ["1,250 TND", "0,000 TND", -125], ["1 234,567", "0,000", -123457]])("reads three decimals as decimals: %s", (out, zero, cents) => {
    const text = ["Account\tDate\tPayee\tCategory Group/Category\tOutflow\tInflow", `Girokonto\t25.03.2024\tKiosk\t\t${out}\t${zero}`].join("\n");
    expect(parseYnab(text)!.accounts[0].rows[0].amount).toBe(cents);
  });

  it("never guesses at a slash, and takes a symbol's dot off with the symbol", () => {
    for (const cell of ["$12,500/75", "12,500/75$"]) expect(money(cell, ynabDecimal([cell, "0/00"]))).toBeNull();
    expect(money("kr.500", ynabDecimal(["kr.500", "kr.0"]))).toBe(50000);
    expect(money("0,50 د.ك.", ynabDecimal(["0,50 د.ك.", "0,00 د.ك."]))).toBe(50);
  });

  it("scrubs such amounts so they still read", () => {
    const out = scrubFile(new TextEncoder().encode(eur("1 234,56kr")), "Register.tsv", { seed: "s" }).text;
    const cents = -parseYnab(out)!.accounts[0].rows[0].amount;
    expect(cents).toBeGreaterThan(50000);
    expect(cents).toBeLessThan(200000);
  });

  it("hides only a category it made itself", () => {
    const L = ledger();
    const files = new FileImports(L);
    files.commit(
      stage(files, register([
        [CHK, "08/14/2024", "Kiosk", "Hidden Categories", "Trips", "", "$5.00", "$0.00"],
        [CHK, "08/15/2024", "Kiosk", "Hidden Categories", "Groceries", "", "$6.00", "$0.00"],
        [CHK, "08/16/2024", "Kiosk", "Trips", "Flights", "", "$7.00", "$0.00"],
      ])),
    );
    expect(L.listCategories().filter((c) => c.name === "Trips" || c.name === "Groceries").map((c) => c.visible)).toEqual([true, true]);
  });

  it("asks before making an account that only has an opening balance, and leaves a skipped account's categories alone", () => {
    const L = ledger();
    const files = new FileImports(L);
    files.commit(stage(files, file()));
    const more = `${file()}\r\n${register([[`Cash Tin`, "08/01/2024", "Starting Balance", "Inflow", "Ready to Assign", "", "$0.00", "$20.00"]]).split("\r\n")[1]}`;
    expect(files.preview(stage(files, more)).ready).toBe(false);

    const fresh = ledger();
    const other = new FileImports(fresh);
    const choices = { ynab: { accounts: { [CHK]: { skip: true } } } };
    other.commit(stage(other, file()), choices);
    expect(fresh.listCategories().some((c) => c.name === "Food")).toBe(false);
  });
});

describe("scrubbing a register", () => {
  it("keeps what the reader goes by, and one name for an account everywhere", () => {
    const out = scrubFile(new TextEncoder().encode(file()), "Register.csv", { seed: "s" }).text;
    for (const gone of ["Corner", "Bakery", "snacks", "Rainy", "Everyday Checking", "08/14/2024", "$6.40", "$1,000.00", "Dining"]) expect(out).not.toContain(gone);
    const f = parseYnab(out)!;
    const before = parseYnab(file())!;
    expect(f.accounts.map((a) => a.rows.length)).toEqual(before.accounts.map((a) => a.rows.length));
    expect(f.accounts[0].startingBalance).toBeDefined();
    expect(f.accounts[0].rows[1].splits).toHaveLength(2);
    expect(f.accounts[0].rows[2].transferAccount).toBe(f.accounts[1].name);
    expect(f.notes).toEqual([]);
  });

  it("keeps a flag's color and nothing else written there", () => {
    const flagged = (flag: string) => file().replace(`"${CHK}","","08/14/2024"`, `"${CHK}","${flag}","08/14/2024"`);
    const out = (flag: string) => scrubFile(new TextEncoder().encode(flagged(flag)), "Register.csv", { seed: "s" }).text;
    expect(out("Purple")).toContain("Purple");
    expect(out("Reimburse Jordan")).not.toContain("Jordan");
  });

  it("scrubs the lines kept on records in a debug bundle", () => {
    const L = ledger();
    const files = new FileImports(L);
    files.commit(stage(files, file()));
    const path = join(mkdtempSync(join(tmpdir(), "gmoney-ynab-")), "b.db");
    writeFileSync(path, gunzipSync(makeDebugBundle(L, { seed: "s" }).bytes));
    const db = new DatabaseSync(path);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    const dump = tables.map((t) => JSON.stringify(db.prepare(`SELECT * FROM "${t.name}"`).all())).join("");
    for (const gone of ["Corner", "Bakery", "snacks", "Rainy", "08/14/2024", "$6.40", "$1,000.00", "Dining"]) expect(dump).not.toContain(gone);
    expect(db.prepare("SELECT 1 FROM imported_records WHERE source LIKE 'history:%' AND fingerprint NOT LIKE 'ynab:%'").all()).toEqual([]);
    db.close();
  });
});
