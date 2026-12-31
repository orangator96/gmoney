import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, Ledger, openDb, q } from "@gmoney/core";
import { FileImports } from "../src/index.ts";

let L: Ledger;
let F: FileImports;
const bytes = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", name)));
const text = (s: string) => new TextEncoder().encode(s);
const live = (accountId: string) => L.listTransactions({ accountId }).filter((t) => !t.is_starting_balance);

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  F = new FileImports(L);
});

describe("first file, then no questions", () => {
  it("an OFX file for a new account: asks once, then the next file imports straight away", () => {
    const p = F.preview(F.stage(bytes("bank-sgml-102.ofx"), "export.ofx"));
    expect(p.format).toBe("ofx");
    expect(p.ready).toBe(false);
    expect(p.statements[0].accountId).toBeNull();
    expect(p.statements[0].suggestedName).toBe("Riverbend Savings Bank Checking ••6789");
    expect(p.statements[0].sample[0]).toMatchObject({ date: "2026-03-09", amount: -685 });

    const out = F.commit(p.token, { statements: [{ accountId: "new", newName: "Riverbend Checking", newType: "checking" }] });
    const acct = out.results[0].accountId;
    expect(out.results[0].summary.created).toBe(5);
    expect(L.getAccount(acct)).toMatchObject({ name: "Riverbend Checking", last4: "6789", bank_balance: 318462 });
    // starting balance makes the ledger agree with the file's balance
    expect(L.listAccounts().find((a) => a.id === acct)!.balance).toBe(318462);

    // The same bank's next download overlaps the first: no questions, nothing doubled.
    const again = F.preview(F.stage(bytes("two-accounts-repeated-ids.ofx"), "export2.ofx"));
    expect(again.statements[0]).toMatchObject({ accountId: acct, review: { needed: false } });
    expect(again.statements[1].accountId).toBeNull(); // the savings account is new
    const same = F.preview(F.stage(bytes("bank-sgml-102.ofx"), "export.ofx"));
    expect(same.ready).toBe(true);
    expect(same.statements[0].counts).toEqual({ new: 0, alreadyHave: 5, possibleDuplicates: 0 });
    const r = F.commit(same.token);
    expect(r.results[0].summary.created).toBe(0);
    expect(live(acct)).toHaveLength(5);
  });

  it("a CSV: first file shows the mapping, the next file with the same columns doesn't", () => {
    const p = F.preview(F.stage(bytes("checking-signed-posting-date.csv"), "Activity.csv"));
    expect(p.csv?.mappingSource).toBe("detected");
    expect(p.statements[0].review.reasons.join(" ")).toMatch(/First file with these columns/);
    const out = F.commit(p.token, { mapping: p.csv!.mapping, statements: [{ accountId: "new", newName: "Checking" }] });
    const acct = out.results[0].accountId;
    expect(live(acct)).toHaveLength(5);

    const next = "Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nDEBIT,03/18/2026,\"PINE MARKET #0451\",-30.00,DEBIT_CARD,2843.33,\nDEBIT,03/11/2026,\"TRADER JOE'S #552  SPRINGFIELD OR\",-64.12,DEBIT_CARD,2873.33,\n";
    const p2 = F.preview(F.stage(text(next), "Activity (1).csv"));
    expect(p2.csv?.mappingSource).toBe("saved");
    expect(p2.ready).toBe(true);
    expect(p2.statements[0]).toMatchObject({ accountId: acct, counts: { new: 1, alreadyHave: 1 } });
    F.commit(p2.token);
    expect(live(acct)).toHaveLength(6);
  });

  it("leaves out declined charges when the layout was remembered from a file that had none", () => {
    const head = "Date,Amount,Status,Merchant\n";
    const p = F.preview(F.stage(text(head + "2026-03-01,-12.50,Posted,CORNER GROCER\n"), "card.csv"));
    expect(p.csv!.mapping.status).toBeUndefined();
    const acct = F.commit(p.token, { mapping: p.csv!.mapping, statements: [{ accountId: "new", newName: "Card" }] }).results[0].accountId;

    const next = head + "2026-03-01,-12.50,Posted,CORNER GROCER\n2026-03-02,-40.00,Declined,CORNER GROCER\n2026-03-03,-8.00,Posted,RIVERSIDE COFFEE\n";
    const p2 = F.preview(F.stage(text(next), "card (1).csv"));
    expect(p2.csv!.mappingSource).toBe("saved");
    expect(p2.statements[0].skipped).toEqual([{ reason: "declined charges", count: 1 }]);
    F.commit(p2.token);
    expect(live(acct).map((t) => t.amount).sort((a, b) => a - b)).toEqual([-1250, -800]);
  });

  it("names a new account from the file name when the file itself doesn't say", () => {
    const head = "Date,Description,Amount\n2026-03-01,STORE,-10.00\n2026-03-02,PAYMENT THANK YOU,50.00\n";
    expect(F.preview(F.stage(text(head), "Chase_Activity_20261211.csv")).statements[0]).toMatchObject({ suggestedName: "Chase Checking", suggestedType: "checking" });
    expect(F.preview(F.stage(text(head), "Summit Visa transactions.csv")).statements[0]).toMatchObject({ suggestedName: "Summit Visa", suggestedType: "credit" });
  });

  it("asks again when the bank changes its columns", () => {
    const p = F.preview(F.stage(bytes("card-positive-charges.csv"), "card.csv"));
    F.commit(p.token, { mapping: p.csv!.mapping, statements: [{ accountId: "new", newName: "Card", newType: "credit" }] });
    const changed = "Date,Merchant,Amount,Category\n2026-03-12,HOME DEPOT 3312,20.00,Home\n2026-03-13,PAYMENT THANK YOU,-50.00,\n";
    const p2 = F.preview(F.stage(text(changed), "card.csv"));
    expect(p2.csv?.mappingSource).toBe("detected");
    expect(p2.ready).toBe(false);
  });

  it("a file listing several accounts goes to each, remembered by name", () => {
    const p = F.preview(F.stage(bytes("aggregator-multi-account.csv"), "transactions.csv"));
    expect(p.statements).toHaveLength(2);
    const out = F.commit(p.token, {
      mapping: p.csv!.mapping,
      categories: { mode: "ignore" },
      statements: [
        { accountId: "new", newName: "Everyday Checking" },
        { accountId: "new", newName: "Rewards Visa", newType: "credit" },
      ],
    });
    expect(out.results.map((r) => r.summary.created)).toEqual([3, 2]);
    const again = F.preview(F.stage(bytes("aggregator-multi-account.csv"), "transactions.csv"));
    expect(again.ready).toBe(true);
    expect(again.statements.map((s) => s.counts?.new)).toEqual([0, 0]);
  });

  it("a skipped statement isn't imported and doesn't block the rest", () => {
    const p = F.preview(F.stage(bytes("two-accounts-repeated-ids.ofx"), "x.ofx"), { statements: [{ accountId: "new", newName: "Chk" }, { skip: true }] });
    expect(p.ready).toBe(true);
    const out = F.commit(p.token, { statements: [{ accountId: "new", newName: "Chk" }, { skip: true }] });
    expect(out.results).toHaveLength(1);
  });
});

describe("matching an account", () => {
  it("suggests an existing account with the same last 4 digits, and checks once", () => {
    const id = (L.execute({ type: "createAccount", name: "My Savings", accountType: "savings", last4: "4821" }).result as any).id;
    const p = F.preview(F.stage(bytes("savings-xml-211.qfx"), "s.qfx"));
    expect(p.statements[0]).toMatchObject({ accountId: id, accountReason: "Ends in 4821" });
    expect(p.ready).toBe(false);
    F.commit(p.token, { statements: [{ accountId: id }] });
    expect(F.preview(F.stage(bytes("savings-xml-211.qfx"), "s.qfx")).ready).toBe(true);
  });

  it("two accounts with the same CSV layout: the rows already in one of them decide", () => {
    const a = (L.execute({ type: "createAccount", name: "Checking A" }).result as any).id;
    const b = (L.execute({ type: "createAccount", name: "Checking B" }).result as any).id;
    const head = "Date,Description,Amount\n";
    const fileA = head + "2026-03-01,RENT,-1500.00\n2026-03-02,GROCER,-50.00\n2026-03-05,PAYROLL,2000.00\n";
    const fileB = head + "2026-03-01,GYM,-40.00\n2026-03-03,PAYROLL,900.00\n2026-03-04,GAS,-30.00\n";
    let p = F.preview(F.stage(text(fileA), "a.csv"));
    F.commit(p.token, { mapping: p.csv!.mapping, statements: [{ accountId: a }] });
    p = F.preview(F.stage(text(fileB), "b.csv"));
    F.commit(p.token, { mapping: p.csv!.mapping, statements: [{ accountId: b }] });
    const later = F.preview(F.stage(text(head + "2026-03-03,PAYROLL,900.00\n2026-03-04,GAS,-30.00\n2026-03-09,GAS,-25.00\n"), "b2.csv"));
    expect(later.statements[0]).toMatchObject({ accountId: b, accountReason: "Most of these rows are already in this account" });
  });
});

describe("a CSV that doesn't name its account", () => {
  const head = "Date,Description,Amount\n";
  it("asks before importing rows that aren't in the remembered account", () => {
    const chk = (L.execute({ type: "createAccount", name: "Checking" }).result as any).id;
    let p = F.preview(F.stage(text(head + "2026-03-01,RENT,-1500.00\n2026-03-05,PAYROLL,2000.00\n"), "chk.csv"));
    F.commit(p.token, { mapping: p.csv!.mapping, statements: [{ accountId: chk }] });
    // The same bank's card export: same columns, none of these rows in checking.
    const card = F.preview(F.stage(text(head + "2026-03-02,GROCER,-50.00\n2026-03-04,GAS,-30.00\n"), "card.csv"));
    expect(card.ready).toBe(false);
    expect(card.statements[0]).toMatchObject({ accountId: chk, accountReason: "This file doesn't say which account it's from" });
    // A later checking file that overlaps the first goes straight in.
    p = F.preview(F.stage(text(head + "2026-03-05,PAYROLL,2000.00\n2026-03-09,GAS,-25.00\n"), "chk2.csv"));
    expect(p.ready).toBe(true);
  });
});

describe("overlaps and quirks", () => {
  let acct: string;
  const ofx = (rows: [string, string, string, string][]) =>
    `OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><BANKID>1<ACCTID>55551234<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST>` +
    rows.map(([id, d, a, n]) => `<STMTTRN><TRNTYPE>OTHER<DTPOSTED>${d}<TRNAMT>${a}<FITID>${id}<NAME>${n}</STMTTRN>`).join("") +
    `</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  const importOfx = (s: string, choices?: any) => {
    const p = F.preview(F.stage(text(s), "f.ofx"));
    return F.commit(p.token, choices ?? (p.ready ? undefined : { statements: [{ accountId: acct }] }));
  };

  beforeEach(() => {
    acct = (L.execute({ type: "createAccount", name: "Checking" }).result as any).id;
  });

  it("a bank that issues new transaction ids on every download doesn't double anything", () => {
    importOfx(ofx([["a1", "20260301", "-10.00", "COFFEE"], ["a2", "20260302", "-20.00", "LUNCH"]]));
    const r = importOfx(ofx([["b1", "20260301", "-10.00", "COFFEE"], ["b2", "20260302", "-20.00", "LUNCH"], ["b3", "20260303", "-5.00", "BAGEL"]]));
    expect(r.results[0].summary.created).toBe(1);
    expect(live(acct)).toHaveLength(3);
  });

  it("two identical rows on one day stay two", () => {
    importOfx(ofx([["x1", "20260301", "-3.50", "COFFEE"], ["x2", "20260301", "-3.50", "COFFEE"]]));
    const r = importOfx(ofx([["x1", "20260301", "-3.50", "COFFEE"], ["x2", "20260301", "-3.50", "COFFEE"]]));
    expect(r.results[0].summary.created).toBe(0);
    expect(live(acct)).toHaveLength(2);
  });

  it("an account that also syncs through a bank connection gets each row once", () => {
    L.importBatch({ source: "simplefin:test", accounts: [{ accountId: acct, transactions: [{ externalId: "sf1", date: "2026-03-01", amount: -1000, description: "COFFEE SHOP 123", pending: false }] }] });
    const r = importOfx(ofx([["a1", "20260301", "-10.00", "COFFEE SHOP 123"], ["a2", "20260302", "-20.00", "LUNCH"]]));
    expect(r.results[0].summary).toMatchObject({ created: 1, autoMatched: 1 });
    expect(live(acct)).toHaveLength(2);
  });

  it("CSV and OFX files for the same account don't double each other", () => {
    importOfx(ofx([["a1", "20260301", "-10.00", "COFFEE"], ["a2", "20260302", "-20.00", "LUNCH"]]));
    const p = F.preview(F.stage(text("Date,Description,Amount\n2026-03-02,LUNCH,-20.00\n2026-03-04,DINNER,-30.00\n"), "x.csv"), { statements: [{ accountId: acct }] });
    expect(p.statements[0].counts).toMatchObject({ new: 1, alreadyHave: 1 });
  });

  it("undoing an import keeps what was learned about the file", () => {
    const r = importOfx(ofx([["a1", "20260301", "-10.00", "COFFEE"]]));
    L.execute({ type: "undoBatch", batchId: r.results[0].summary.batchId });
    expect(live(acct)).toHaveLength(0);
    expect(F.listProfiles()).toHaveLength(1);
  });
});

describe("changing a saved mapping later", () => {
  it("re-reads past rows: bank facts change, the user's category stays", () => {
    // Day and month swapped on the first import (the file only had days of 12 or less).
    const file = "Date,Description,Amount\n03/04/2026,CORNER MARKET,-12.40\n05/06/2026,CORNER MARKET,-8.15\n07/08/2026,PAYROLL DEPOSIT,1500.00\n";
    const p = F.preview(F.stage(text(file), "x.csv"));
    expect(p.csv!.mapping.date.format).toBe("MDY");
    const out = F.commit(p.token, { mapping: p.csv!.mapping, statements: [{ accountId: "new", newName: "Checking" }] });
    const acct = out.results[0].accountId;
    const t = live(acct).find((x) => x.bank_description === "PAYROLL DEPOSIT")!;
    const income = L.listCategories().find((c) => c.name !== "Ready to Assign")!.id;
    L.execute({ type: "categorize", id: t.id, version: t.version, categoryId: income });

    const profile = F.listProfiles()[0];
    const fixed = { ...profile.mapping!, date: { ...profile.mapping!.date, format: "DMY" as const } };
    const r = F.updateProfile(profile.id, profile.version, { mapping: fixed }, true);
    expect(r.reapplied!.updatedByBank).toBe(3);
    const after = live(acct);
    expect(after.map((x) => x.date).sort()).toEqual(["2026-04-03", "2026-06-05", "2026-08-07"]);
    expect(after.find((x) => x.id === t.id)!.category_id).toBe(income);

    // The same file again matches the re-read rows instead of adding them twice.
    const again = F.preview(F.stage(text(file), "x.csv"));
    expect(again.statements[0].counts).toMatchObject({ new: 0 });
  });

  it("re-reading rows under a mapping saved before source categories existed fills in their category", () => {
    const p = F.preview(F.stage(bytes("aggregator-multi-account.csv"), "transactions.csv"));
    F.commit(p.token, {
      mapping: p.csv!.mapping,
      categories: { mode: "ignore" },
      statements: [{ accountId: "new", newName: "Everyday Checking" }, { accountId: "new", newName: "Rewards Visa", newType: "credit" }],
    });
    // As an older install would have it: no category in the saved mapping, none on the records.
    for (const pr of q.all(L.db, "SELECT id, mapping FROM import_profiles")) {
      const m = JSON.parse(pr.mapping);
      delete m.category;
      L.db.prepare("UPDATE import_profiles SET mapping = ? WHERE id = ?").run(JSON.stringify(m), pr.id);
    }
    L.db.prepare("UPDATE imported_records SET source_category = NULL, category_key = NULL").run();
    const profile = F.listProfiles().find((x) => x.account_name === "Everyday Checking")!;
    F.updateProfile(profile.id, profile.version, {}, true);
    const cats = q.all(L.db, "SELECT source_category FROM imported_records WHERE account_id = ? ORDER BY date", profile.account_id).map((r) => r.source_category);
    expect(cats).toEqual(["Paychecks", "Utilities", "Groceries"]);
  });

  it("flipping signs re-reads past rows", () => {
    const p = F.preview(F.stage(text("Date,Description,Amount\n2026-03-01,STORE,10.00\n2026-03-02,SHOP,20.00\n"), "x.csv"));
    const out = F.commit(p.token, { mapping: p.csv!.mapping, statements: [{ accountId: "new", newName: "Card", newType: "credit" }] });
    const before = live(out.results[0].accountId).map((x) => x.amount).sort();
    const profile = F.listProfiles()[0];
    F.updateProfile(profile.id, profile.version, { invert: true }, true);
    expect(live(out.results[0].accountId).map((x) => -x.amount).sort()).toEqual(before);
  });

  it("logs the account and category pairings an import makes as the importer's", () => {
    const groceries = L.listCategories().find((c) => c.name === "Groceries")!.id;
    const load = (category: string, actor: string, accountId: string) => {
      const p = F.preview(F.stage(text(`Date,Description,Amount,Category\n2026-02-01,CORNER CAFE ${category},-4.00,${category}\n`), "who.csv"));
      return F.commit(p.token, { mapping: p.csv!.mapping, categories: { mode: "map", map: [{ sourceCategory: "Food", categoryId: groceries }] }, statements: [{ accountId, newName: "Everyday" }] }, { actor });
    };
    const made = () => q.all(L.db, "SELECT type, actor FROM events WHERE type LIKE 'account.%' OR type LIKE 'import_categor%' ORDER BY seq").map((e) => `${e.type} ${e.actor}`);
    const account = load("Food", "user:b", "new").results[0]!.accountId;
    const first = made();
    expect(first.length).toBeGreaterThan(1);
    expect(first.filter((e) => !e.endsWith(" user:b"))).toEqual([]);
    // A later import only adds pairings to the setting that exists.
    load("Groceries", "user:c", account);
    const added = made().slice(first.length);
    expect(added.length).toBeGreaterThan(0);
    expect(added.filter((e) => !e.endsWith(" user:c"))).toEqual([]);
  });

  it("records who imported and who re-applied", () => {
    const started = () => q.all(L.db, "SELECT data, actor FROM events WHERE type = 'batch.started' ORDER BY seq").map((e) => [JSON.parse(e.data).started_by, e.actor]);
    const p = F.preview(F.stage(text("Date,Description,Amount\n2026-02-01,CORNER CAFE,-4.00\n"), "who.csv"));
    F.commit(p.token, { mapping: p.csv!.mapping, statements: [{ accountId: "new", newName: "Everyday" }] }, { actor: "user:b" });
    const profile = F.listProfiles()[0]!;
    F.updateProfile(profile.id, profile.version, { invert: true }, true, "user:c");
    expect(started().map(([by]) => by)).toEqual(["user:b", "user:c"]);
    // The re-apply's changes are the person's; a file import's stay the bank's.
    expect(q.all(L.db, "SELECT DISTINCT actor FROM events WHERE type = 'transaction.bank_updated'").map((e) => e.actor)).toEqual(["user:c"]);
  });

  it("refuses a save made from a stale copy, as from a second tab", () => {
    const p = F.preview(F.stage(bytes("savings-xml-211.qfx"), "s.qfx"));
    F.commit(p.token, { statements: [{ accountId: "new", newName: "Savings" }] });
    const loaded = F.listProfiles()[0];
    F.updateProfile(loaded.id, loaded.version, { downloadUrl: "https://bank.example/first" });
    expect(() => F.updateProfile(loaded.id, loaded.version, { downloadUrl: "https://bank.example/second" })).toThrow(ConflictError);
    expect(F.listProfiles()[0]).toMatchObject({ download_url: "https://bank.example/first", version: loaded.version + 1 });
  });

  it("an import that touches the profile also makes an open copy of it stale", () => {
    const p = F.preview(F.stage(bytes("savings-xml-211.qfx"), "s.qfx"));
    F.commit(p.token, { statements: [{ accountId: "new", newName: "Savings" }] });
    const loaded = F.listProfiles()[0];
    F.commit(F.preview(F.stage(bytes("savings-xml-211.qfx"), "s.qfx")).token);
    expect(() => F.updateProfile(loaded.id, loaded.version, { invert: true })).toThrow(ConflictError);
  });

  it("keeps a download page for the reminder, and only web addresses", () => {
    const p = F.preview(F.stage(bytes("savings-xml-211.qfx"), "s.qfx"));
    F.commit(p.token, { statements: [{ accountId: "new", newName: "Savings" }] });
    const profile = F.listProfiles()[0];
    expect(() => F.updateProfile(profile.id, profile.version, { downloadUrl: "javascript:alert(1)" })).toThrow(/web address/);
    F.updateProfile(profile.id, profile.version, { downloadUrl: "https://bank.example/download" });
    expect(F.reminders()[0]).toMatchObject({ download_url: "https://bank.example/download", last_through: "2026-02-28", synced: 0 });
  });

  it("marks a file account that a bank connection also syncs", () => {
    const p = F.preview(F.stage(bytes("savings-xml-211.qfx"), "s.qfx"));
    const out = F.commit(p.token, { statements: [{ accountId: "new", newName: "Savings" }] });
    const accountId = out.results[0].accountId;
    const src = L.createDataSource("simplefin", "Bridge", null);
    L.db.prepare("INSERT INTO source_accounts (data_source_id, external_account_id, account_id) VALUES (?, 'ext-1', ?)").run(src, accountId);
    expect(F.reminders()[0]).toMatchObject({ account_id: accountId, synced: 1 });
    expect(L.listAccounts()[0]).toMatchObject({ id: accountId, synced: 1, has_files: 1 });
  });
});

describe("categories from the file (an Empower-shaped export)", () => {
  const rows = () => L.listTransactions().filter((t) => !t.is_starting_balance);
  const first = () => F.preview(F.stage(bytes("aggregator-multi-account.csv"), "transactions.csv"));
  const accounts = [{ accountId: "new", newName: "Everyday Checking" }, { accountId: "new", newName: "Rewards Visa", newType: "credit" }];

  it("an Empower export is named Empower and asks the same question", () => {
    const p = F.preview(F.stage(bytes("empower-transactions.csv"), "2020-01-01 thru 2026-01-31 transactions.csv"));
    expect(p.statements.length).toBeGreaterThan(10);
    expect(p.categories).toMatchObject({ mode: null, label: "Empower" });
  });

  it("asks once whether to use them, prefilled by name; a map answer makes unapproved guesses", () => {
    const p = first();
    expect(p.ready).toBe(false);
    expect(p.categories).toMatchObject({ mode: null, label: "Empower", version: null, reason: "This file has its own categories. Use them as guesses, or ignore them?" });
    const groceries = L.listCategories().find((c) => c.name === "Groceries")!.id;
    expect(p.categories!.items.find((i) => i.text === "Groceries")).toMatchObject({ categoryId: groceries, count: 1, decided: false });
    expect(p.categories!.items.find((i) => i.text === "Credit Card Payments")!.categoryId).toBeNull();

    const answer = { categories: { mode: "map" as const }, mapping: p.csv!.mapping, statements: accounts };
    expect(F.preview(p.token, answer).ready).toBe(true);
    const out = F.commit(p.token, answer);
    expect(out.results[0].summary.notes.join(" ")).toMatch(/categor(y has|ies have) no match yet/);
    const trader = rows().find((t) => t.bank_description!.startsWith("TRADER"))!;
    expect(trader).toMatchObject({ category_id: groceries, category_source: "imported", approved: false, category_hint: { label: "Empower", text: "Groceries" } });
    // Paychecks into checking stay Ready to Assign (the inflow rule comes first); an unmatched name has no guess.
    expect(rows().find((t) => t.bank_description!.startsWith("ACME"))!.category_source).toBe("inflow");
    expect(rows().find((t) => t.bank_description!.startsWith("PAYMENT"))!.category_id).toBeNull();
    expect(q.all(L.db, "SELECT source_category, category_key FROM imported_records WHERE source_category = 'Groceries'")).toHaveLength(1);
  });

  it("a second export of the same file asks nothing and creates nothing", () => {
    const p = first();
    F.commit(p.token, { categories: { mode: "map" }, mapping: p.csv!.mapping, statements: accounts });
    const again = first();
    expect(again.ready).toBe(true);
    expect(again.categories).toMatchObject({ mode: "map", version: 1 });
    const out = F.commit(again.token);
    expect(out.results.map((r) => [r.summary.created, r.summary.unchanged])).toEqual([[0, 3], [0, 2]]);
    expect(rows()).toHaveLength(5);
  });

  it("an account a bank connection also feeds gets each row once", () => {
    const chk = (L.execute({ type: "createAccount", name: "Everyday Checking" }).result as any).id;
    L.importBatch({
      source: "simplefin:test",
      accounts: [
        {
          accountId: chk,
          transactions: [
            { externalId: "s1", date: "2026-03-11", amount: -6412, description: "TRADER JOE'S #552 SPRINGFIELD OR", pending: false },
            { externalId: "s2", date: "2026-03-09", amount: -11840, description: "ELECTRIC CO AUTOPAY", pending: false },
          ],
        },
      ],
    });
    const p = first();
    const answer = { categories: { mode: "map" as const }, mapping: p.csv!.mapping, statements: [{ accountId: chk }, { accountId: "new", newName: "Rewards Visa", newType: "credit" }] };
    F.commit(p.token, answer);
    const mine = L.listTransactions({ accountId: chk }).filter((t) => !t.is_starting_balance);
    // Two rows came from SimpleFIN and matched; only the payroll row is new.
    expect(mine).toHaveLength(3);
    expect(mine.find((t) => t.bank_description!.startsWith("TRADER"))!.records).toHaveLength(2);
  });

  it("ignore keeps no guesses, and a later Settings change can still map them", () => {
    const p = first();
    F.commit(p.token, { categories: { mode: "ignore" }, mapping: p.csv!.mapping, statements: accounts });
    expect(rows().some((t) => t.category_source === "imported")).toBe(false);
    expect(first().ready).toBe(true);
    const s = L.listImportCategories()[0];
    expect(s).toMatchObject({ label: "Empower", mode: "ignore" });
    const groceries = L.listCategories().find((c) => c.name === "Groceries")!.id;
    const out = L.execute({ type: "setImportCategories", key: s.key, version: s.version, mode: "map", map: [{ sourceCategory: "Groceries", categoryId: groceries }] });
    expect((out.result as any).reguessed).toBe(1);
    expect(rows().find((t) => t.bank_description!.startsWith("TRADER"))!.category_source).toBe("imported");
  });
});

describe("what kind of account each one in an aggregator export is", () => {
  const empower = () => F.preview(F.stage(bytes("empower-transactions.csv"), "2020-01-01 thru 2026-01-31 transactions.csv"));
  const byName = (p: ReturnType<typeof empower>) => Object.fromEntries(p.statements.map((st) => [st.account.name, st]));

  it("a new account gets its type from its name, or from its rows when the name says nothing", () => {
    const st = byName(empower());
    expect(st["Orchard Mastercard - Ending in 1111"]).toMatchObject({ suggestedType: "credit", typeNote: 'Looks like a credit card ("Mastercard" in its name).' });
    expect(st["Bluefin Visa"].suggestedType).toBe("credit");
    expect(st["Acme 401k"].suggestedType).toBe("investment");
    expect(st["Checking"].suggestedType).toBe("checking");
    // No telling word: a loan's rows are loan payments; trades and investment income are an investment account.
    expect(st["2019 Other Wagon"]).toMatchObject({ suggestedType: "loan", typeNote: "Looks like a loan (its rows are loan payments)." });
    expect(st["Lantern XYZ"].suggestedType).toBe("investment");
    expect(st["Cedar Holdings"].suggestedType).toBe("investment");
    // "Cash Card" is a debit card at some companies and a credit card at others; two purchases settle nothing.
    expect(st["Summit Cash Card - 2222"]).toMatchObject({ suggestedType: "checking", typeNote: null });
  });

  it("a card with no telling name is known by its payments", () => {
    const st = byName(F.preview(F.stage(bytes("aggregator-multi-account.csv"), "transactions.csv")));
    expect(st["Rewards Visa ...9876"].suggestedType).toBe("credit");
    expect(st["Everyday Checking"].suggestedType).toBe("checking");
    const csv = ["Date,Account,Description,Category,Amount", "2026-03-01,Sapphire Rewards,COFFEE,Restaurants,-4.50", "2026-03-02,Sapphire Rewards,GROCER,Groceries,-60.00", "2026-03-03,Sapphire Rewards,PAYMENT THANK YOU,Credit Card Payments,64.50", "2026-03-04,Main,PAYROLL,Paychecks,2000.00", "2026-03-05,Main,SAPPHIRE PAYMENT,Credit Card Payments,-64.50"].join("\n");
    const p = byName(F.preview(F.stage(text(csv), "export.csv")));
    expect(p["Sapphire Rewards"]).toMatchObject({ suggestedType: "credit", typeNote: "Looks like a credit card (money in is card payments)." });
    expect(p["Main"].suggestedType).toBe("checking");
  });

  it("the new account is created with that type, and the next export goes to the same accounts with no questions", () => {
    const p = empower();
    const statements = p.statements.map((st) => ({ accountId: "new" as const, newName: st.suggestedName, newType: st.suggestedType }));
    const out = F.commit(p.token, { categories: { mode: "ignore" }, mapping: p.csv!.mapping, statements });
    const card = out.results.find((r) => r.accountName === "Orchard Mastercard - Ending in 1111")!;
    expect(L.getAccount(card.accountId)).toMatchObject({ type: "credit", last4: "1111", on_budget: 1 });
    expect(L.getAccount(out.results.find((r) => r.accountName === "Acme 401k")!.accountId)).toMatchObject({ type: "investment", on_budget: 0 });

    const again = empower();
    expect(again.ready).toBe(true);
    for (const st of again.statements) {
      expect(st.accountId).toBe(out.results.find((r) => r.accountName === st.account.name)!.accountId);
      expect(st).toMatchObject({ accountReason: "Same account as the last file like this", typeNote: null, review: { needed: false } });
    }
    expect(F.commit(again.token).results.every((r) => r.summary.created === 0)).toBe(true);
  });

  it("an account already in gmoney with the wrong type gets a note, never a question", () => {
    L.execute({ type: "createAccount", name: "Bluefin Visa", accountType: "checking" });
    const st = byName(empower())["Bluefin Visa"];
    expect(st).toMatchObject({ accountReason: "Same name", typeNote: 'This looks like a credit card ("Visa" in its name), but Bluefin Visa is set up as a checking account. You can change that in its Account details.' });
    expect(st.review.reasons.join(" ")).not.toMatch(/credit card/);
  });
});

describe("one account's history in two CSV layouts", () => {
  it("counts the copy worded unlike as a possible duplicate, and asks about it", () => {
    const first = F.preview(F.stage(text("Date,Transaction ID,Description,Amount\n2026-03-05,R1001,LNTRN NDL 0042 RIVERTON WY,-12.00\n"), "card.csv"));
    const acct = F.commit(first.token, { mapping: first.csv!.mapping, statements: [{ accountId: "new", newName: "Card" }] }).results[0].accountId;
    const other = F.preview(F.stage(text("Posted Date,Payee,Amount,Note\n2026-03-05,Lantern Noodle House,-12.00,dinner\n"), "export.csv"));
    const choices = { mapping: other.csv!.mapping, statements: [{ accountId: acct }] };
    const again = F.preview(other.token, choices);
    expect(again.statements[0].counts).toMatchObject({ possibleDuplicates: 1 });
    F.commit(other.token, choices);
    expect(live(acct)).toHaveLength(2);
    expect(q.all(L.db, "SELECT 1 FROM match_suggestions WHERE status = 'open' AND kind = 'duplicate'")).toHaveLength(1);
  });
});
