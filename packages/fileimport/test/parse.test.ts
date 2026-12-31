import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyCsvMapping, csvRowToTx, decodeText, detectCsv, outflowSign, parseAmount, parseCsvRows, parseDateAs, parseOfx, parseOfxTree } from "../src/index.ts";

const fixture = (name: string) => decodeText(new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", name))));
const csv = (name: string) => {
  const d = detectCsv(fixture(name), name);
  return { d, parsed: applyCsvMapping(d.rows, d.mapping, d.last4, d.fingerprint) };
};
const brief = (t: { date: string; amount: number; description: string }) => `${t.date} ${t.amount} ${t.description}`;

describe("amounts and dates", () => {
  it.each([
    ["$1,234.56", ".", 123456],
    ["(12.34)", ".", -1234],
    ["12.34-", ".", -1234],
    ["-0.5", ".", -50],
    ["1.234,56", ",", 123456],
    ["-12,34", ",", -1234],
    ["12.34 DR", ".", -1234],
    ["12.34 CR", ".", 1234],
    ["USD 5.00", ".", 500],
    ["€ 3,5", ",", 350],
    ["10.005", ".", 1001],
    ["", ".", null],
    ["n/a", ".", null],
  ] as const)("%s → %s", (text, dec, cents) => expect(parseAmount(text, dec)).toBe(cents));

  it("reads each date format and rejects impossible dates", () => {
    expect(parseDateAs("03/04/2026", "MDY")).toBe("2026-03-04");
    expect(parseDateAs("03/04/2026", "DMY")).toBe("2026-04-03");
    expect(parseDateAs("3/4/26", "MDY")).toBe("2026-03-04");
    expect(parseDateAs("2026-03-04T10:22:00", "YMD")).toBe("2026-03-04");
    expect(parseDateAs("20260304", "YMD")).toBe("2026-03-04");
    expect(parseDateAs("Mar 4, 2026", "MON_D_Y")).toBe("2026-03-04");
    expect(parseDateAs("04-Mar-2026", "D_MON_Y")).toBe("2026-03-04");
    expect(parseDateAs("02/30/2026", "MDY")).toBeNull();
    expect(parseDateAs("03/11/2026 10:22 AM", "MDY")).toBe("2026-03-11");
  });

  it("decides which sign is money out", () => {
    expect(outflowSign([-500, 4000, -1200, -800], ["RENT", "PAYROLL", "GROCER", "GAS"]).outflow).toBe("negative");
    expect(outflowSign([5999, -50000, 21247, -10000], ["BLUE APRON", "AUTOPAY PAYMENT", "HOME DEPOT", "MOBILE PAYMENT"]).outflow).toBe("positive");
    expect(outflowSign([100, 200], ["A", "B"]).unsure).toBeTruthy();
  });
});

describe("OFX", () => {
  it("reads OFX 1.02 SGML in Windows-1252, with empty leaves, generic names and zero rows", () => {
    const f = parseOfx(fixture("bank-sgml-102.ofx"));
    expect(f.statements).toHaveLength(1);
    const s = f.statements[0];
    expect(s.account).toMatchObject({ institution: "Riverbend Savings Bank", type: "checking", last4: "6789" });
    expect(s.account.key).not.toContain("123456789");
    expect(s.transactions.map(brief)).toEqual([
      "2026-03-02 -4217 PINE MARKET #0451 SPRINGFIELD OR",
      "2026-03-03 -685 POS PURCHASE CAFÉ LUNA 0042",
      "2026-03-05 215000 ACME CORP PAYROLL",
      "2026-03-06 -12000 Check 1042",
      "2026-03-09 -685 POS PURCHASE CAFÉ LUNA 0042",
    ]);
    expect(s.transactions[0].externalId).toBe("202603020001");
    expect(s.balance).toBe(318462);
    expect(s.balanceDate).toBe("2026-03-11");
    expect(s.range).toEqual({ start: "2026-03-01", end: "2026-03-11" });
    expect(s.skipped).toEqual([{ reason: "zero amounts", count: 1 }]);
  });

  it("reads OFX 2 XML with entities and masked account numbers", () => {
    const s = parseOfx(fixture("savings-xml-211.qfx")).statements[0];
    expect(s.account).toMatchObject({ institution: "Harbor & Pine Credit Union", type: "savings", last4: "4821" });
    expect(s.transactions.map(brief)).toEqual(["2026-02-03 50000 TRANSFER FROM SHARE DRAFT 1234", "2026-02-28 321 DIVIDEND EARNED"]);
  });

  it("reads credit card statements", () => {
    const s = parseOfx(fixture("card-sgml.qfx")).statements[0];
    expect(s.account).toMatchObject({ type: "credit", last4: "9876", institution: "Summit Card Services" });
    expect(s.transactions.map((t) => t.amount)).toEqual([-5840, -2399, 41255]);
    expect(s.balance).toBe(-102218);
  });

  it("takes the direction from the row type when a bank writes every amount as positive", () => {
    const f = parseOfx(fixture("all-positive-types.qbo"));
    expect(f.statements[0].transactions.map((t) => t.amount)).toEqual([-1999, 80000, -1200]);
    expect(f.notes.join(" ")).toMatch(/positive/);
  });

  it("imports a brokerage account's cash rows and leaves trades out", () => {
    const s = parseOfx(fixture("brokerage-cash.ofx")).statements[0];
    expect(s.account.type).toBe("investment");
    expect(s.transactions.map(brief)).toEqual(["2026-03-02 100000 ELECTRONIC FUNDS TRANSFER RCVD"]);
    expect(s.skipped[0]).toMatchObject({ count: 2 });
    expect(s.balance).toBeUndefined();
  });

  it("splits a file with two accounts, and stops trusting ids that repeat", () => {
    const f = parseOfx(fixture("two-accounts-repeated-ids.ofx"));
    expect(f.statements.map((s) => [s.account.type, s.account.last4])).toEqual([
      ["checking", "6789"],
      ["savings", "5555"],
    ]);
    expect(f.statements[0].transactions[0].externalId).toBe("T1");
    expect(f.statements[1].transactions.every((t) => t.externalId === null)).toBe(true);
    // the same checking account gets the same key as in the other file
    expect(f.statements[0].account.key).toBe(parseOfx(fixture("bank-sgml-102.ofx")).statements[0].account.key);
  });

  it("gives back siblings swallowed by an empty SGML leaf", () => {
    const tree = parseOfxTree("<OFX><A><MEMO>\n<NAME>x\n<B>y\n</A></OFX>");
    const a = tree.children[0].children[0];
    expect(a.children.map((c) => c.name)).toEqual(["MEMO", "NAME", "B"]);
  });

  it("explains files that aren't OFX statements", () => {
    expect(() => parseOfx("hello")).toThrow(/OFX/);
  });
});

describe("CSV detection", () => {
  it("checking export with signed amounts, posting date and a running balance", () => {
    const { d, parsed } = csv("checking-signed-posting-date.csv");
    expect(d.mapping.headers[d.mapping.date.column]).toBe("Posting Date");
    expect(d.mapping.amount).toMatchObject({ mode: "signed", outflow: "negative" });
    expect(d.mapping.headers[d.mapping.description[0]]).toBe("Description");
    expect(d.review.needed).toBe(false);
    const s = parsed.statements[0];
    expect(s.transactions.map(brief)).toContain("2026-03-06 215000 ACME CORP PAYROLL PPD ID: 9876543210");
    expect(s.balance).toBe(287333);
    expect(s.balanceDate).toBe("2026-03-11");
  });

  it("card export: post date over transaction date, payments and returns positive", () => {
    const { d, parsed } = csv("card-transaction-and-post-date.csv");
    expect(d.mapping.headers[d.mapping.date.column]).toBe("Post Date");
    expect(d.mapping.amount).toMatchObject({ mode: "signed", outflow: "negative" });
    expect(parsed.statements[0].transactions.map((t) => t.amount)).toEqual([-2399, 41255, -3718, 1200, -5840]);
  });

  it("card export with charges as positive numbers", () => {
    const { d, parsed } = csv("card-positive-charges.csv");
    expect(d.mapping.amount).toMatchObject({ mode: "signed", outflow: "positive" });
    expect(d.review.needed).toBe(false);
    expect(parsed.statements[0].transactions.find((t) => t.description.startsWith("HOME DEPOT"))!.amount).toBe(-21247);
    expect(parsed.statements[0].transactions.find((t) => t.description.startsWith("AUTOPAY"))!.amount).toBe(50000);
  });

  it("separate debit and credit columns", () => {
    const { d, parsed } = csv("debit-credit-columns.csv");
    expect(d.mapping.amount.mode).toBe("split");
    expect(parsed.statements[0].transactions.map((t) => t.amount)).toEqual([-8821, 30000, -3510]);
  });

  it("lines above the header, last 4 digits from them, a generic description with the memo added", () => {
    const { d, parsed } = csv("preamble-credit-union.csv");
    expect(d.mapping.headerRow).toBe(3);
    expect(d.last4).toBe("4821");
    expect(d.mapping.amount.mode).toBe("split");
    const s = parsed.statements[0];
    expect(s.account.last4).toBe("4821");
    expect(s.transactions.map(brief)).toEqual([
      "2026-02-26 -1437 Withdrawal POS #604112 WALGREENS #7311 SPRINGFIELD OR",
      "2026-02-15 190000 Deposit ACH ACME PAYROLL",
      "2026-02-03 -50000 Withdrawal Transfer To Share Savings",
    ]);
    expect(s.balance).toBe(228563);
  });

  it("no header row", () => {
    const { d, parsed } = csv("no-header.csv");
    expect(d.mapping.headerRow).toBe(-1);
    expect(parsed.statements[0].transactions.map(brief)).toEqual([
      "2026-03-11 -6412 TRADER JOES #552 SPRINGFIELD OR",
      "2026-03-09 -11840 ELECTRIC CO AUTOPAY",
      "2026-03-06 215000 ACME CORP PAYROLL DIRECT DEP",
    ]);
  });

  it("semicolons, day-month-year, decimal commas and a direction column in Dutch", () => {
    const { d, parsed } = csv("semicolon-decimal-comma.csv");
    expect(d.mapping.delimiter).toBe(";");
    expect(d.mapping.date.format).toBe("DMY");
    expect(d.mapping.decimal).toBe(",");
    expect(d.mapping.amount.mode).toBe("typed");
    expect(parsed.statements[0].transactions.map(brief)).toEqual(["2026-03-21 -4217 Albert Heijn 1403", "2026-03-25 295000 Salaris Maart", "2026-03-28 -101250 Gemeente Utrecht"]);
  });

  it("amounts that are all positive with a Debit/Credit column", () => {
    const { d, parsed } = csv("typed-dr-cr.csv");
    expect(d.mapping.amount.mode).toBe("typed");
    expect(parsed.statements[0].transactions.map((t) => t.amount)).toEqual([-5410, 4000, -6133]);
  });

  it("an Empower-shaped export: accounts, categories, an unescaped quote and a model-year loan", () => {
    const { d, parsed } = csv("empower-transactions.csv");
    const h = (i: number | null | undefined) => (i == null ? null : d.mapping.headers[i]);
    expect([h(d.mapping.date.column), h(d.mapping.account), d.mapping.description.map(h), h(d.mapping.category), h(d.mapping.amount.mode === "signed" ? d.mapping.amount.column : null)]).toEqual(["Date", "Account", ["Description"], "Category", "Amount"]);
    expect(d.review.needed).toBe(false);
    const byName = new Map(parsed.statements.map((s) => [s.account.name, s]));
    // Card digits from "- Ending in 1111" and "- 2222"; a model year that starts a loan's name is not card digits.
    expect(byName.get("Orchard Mastercard - Ending in 1111")!.account.last4).toBe("1111");
    expect(byName.get("Summit Cash Card - 2222")!.account.last4).toBe("2222");
    expect(byName.get("2019 Example Wagon")!.account.last4).toBeUndefined();
    // The row with an unescaped inch mark keeps its whole description and its amount.
    const card = byName.get("Orchard Mastercard - Ending in 1111")!;
    expect(card.skipped).toEqual([]);
    const mended = card.transactions.find((t) => t.description.startsWith("Marketplace Purchase"))!;
    expect(mended).toMatchObject({ date: "2025-03-12", amount: -3675, category: { text: "General Merchandise" } });
    expect(mended.description).toContain("Fresh Pack");
    // Two identical rows on one day both stay; a zero amount is left out.
    expect(byName.get("Bluefin Visa")!.transactions.filter((t) => t.amount === 2250)).toHaveLength(2);
    expect(byName.get("Harbor Partners - Individual")!.skipped).toEqual([{ reason: "zero amounts", count: 1 }]);
    // Investment rows come in as cash rows: the export has no share quantity to tell a trade apart.
    expect(parsed.statements.flatMap((s) => s.transactions).filter((t) => t.category?.text === "Securities Trades")).toHaveLength(2);
    expect(parsed.statements.reduce((n, s) => n + s.transactions.length, 0)).toBe(24);
  });

  it("an extra unlabeled column some bank adds stays ignored, not joined into the description", () => {
    const d = detectCsv("Date,Description,Amount\n2026-03-01,STORE,-10.00,REF1\n2026-03-02,SHOP,-20.00,REF2\n2026-03-03,CAFE,-4.00,REF3\n", "x.csv");
    const p = applyCsvMapping(d.rows, d.mapping, d.last4, d.fingerprint);
    expect(p.statements[0].transactions.map(brief)).toEqual(["2026-03-01 -1000 STORE", "2026-03-02 -2000 SHOP", "2026-03-03 -400 CAFE"]);
  });

  it("a trailing delimiter on every row isn't mistaken for a split description", () => {
    const d = detectCsv("Date,Description,Amount,\n2026-03-01,STORE,-10.00,\n2026-03-02,SHOP,-20.00,\n2026-03-03,CAFE,-4.00,\n", "x.csv");
    const p = applyCsvMapping(d.rows, d.mapping, d.last4, d.fingerprint);
    expect(p.statements[0].transactions.map(brief)).toEqual(["2026-03-01 -1000 STORE", "2026-03-02 -2000 SHOP", "2026-03-03 -400 CAFE"]);
  });

  it("an aggregator export with several accounts, using the original bank description", () => {
    const { d, parsed } = csv("aggregator-multi-account.csv");
    expect(d.mapping.headers[d.mapping.description[0]]).toBe("Original Description");
    expect(parsed.statements.map((s) => [s.account.name, s.account.last4, s.transactions.length])).toEqual([
      ["Everyday Checking", undefined, 3],
      ["Rewards Visa ...9876", "9876", 2],
    ]);
  });

  it("reads the source's own Category column by its header; Tags and files without one give none", () => {
    const { d, parsed } = csv("aggregator-multi-account.csv");
    expect(d.mapping.headers[d.mapping.category!]).toBe("Category");
    expect(d.explain).toContain("Category: Category");
    const rows = parsed.statements.flatMap((s) => s.transactions);
    expect(rows.map((t) => t.category?.text)).toEqual(["Groceries", "Utilities", "Paychecks", "Entertainment", "Credit Card Payments"]);
    expect(rows.every((t) => t.category!.key === `csv:${d.fingerprint}`)).toBe(true);
    // A mapping with the column turned off reads no categories.
    const off = applyCsvMapping(d.rows, { ...d.mapping, category: null }, d.last4, d.fingerprint);
    expect(off.statements.flatMap((s) => s.transactions).every((t) => !t.category)).toBe(true);
    const plain = csv("checking-signed-posting-date.csv");
    expect(plain.d.mapping.category).toBeUndefined();
  });

  it("a brokerage's activity: trades (rows with a quantity) left out, dividends and transfers in", () => {
    const { d, parsed } = csv("brokerage-activity-quantity.csv");
    expect(d.mapping.headers[d.mapping.quantity!]).toBe("QTY");
    expect(d.mapping.description.map((i) => d.mapping.headers[i])).toEqual(["ACTIVITY", "DESCRIPTION"]);
    expect(d.mapping.amount).toMatchObject({ mode: "signed", column: 8, outflow: "negative" });
    const s = parsed.statements[0];
    expect(s.transactions.map(brief)).toEqual([
      "2026-04-02 3140 Dividend EXAMPLE TREASURY MONEY FUND",
      "2026-03-14 -150000 Cash Movement Journal to Example Bank",
      "2026-03-02 2860 Dividend EXAMPLE TREASURY MONEY FUND",
      "2026-02-16 2 Interest EXAMPLE DEPOSIT SWEEP",
      "2026-02-12 7500 Cash Movement Journal from Example Bank",
      "2026-02-12 7500 Cash Movement Journal from Example Bank",
      "2026-02-05 1000 Cash Movement ACCOUNT BONUS",
      "2026-02-03 300000 Cash Movement Journal from Example Bank",
    ]);
    // What's left adds up to the change in the account's value: money in and out, plus the dividends.
    expect(s.transactions.reduce((n, t) => n + t.amount, 0)).toBe(300000 + 15000 + 1000 + 2 + 2860 + 3140 - 150000);
    expect(s.skipped).toEqual([
      { reason: "trades inside the account (cash for shares; holdings aren't imported yet)", count: 5 },
      { reason: "zero amounts", count: 2 },
    ]);
    expect(s.account.type).toBe("investment");
    // Reading stored rows again with the mapping (re-apply) leaves trades out the same way.
    expect(csvRowToTx(d.rows[0], d.mapping)).toBeNull();
    expect(csvRowToTx(d.rows[1], d.mapping)).toMatchObject({ amount: 3140 });
  });

  it("asks when every day is 12 or less", () => {
    const { d } = csv("ambiguous-dates.csv");
    expect(d.dateOptions).toEqual(expect.arrayContaining(["MDY", "DMY"]));
    expect(d.mapping.date.format).toBe("MDY");
    expect(d.review.needed).toBe(true);
    expect(d.review.reasons.join(" ")).toMatch(/March 4 or April 3/);
  });

  it("skips pending rows", () => {
    const { parsed } = csv("pending-status.csv");
    expect(parsed.statements[0].transactions.map(brief)).toEqual(["2026-03-10 -1345 CHIPOTLE 1734", "2026-03-09 6000 VENMO CASHOUT"]);
    expect(parsed.statements[0].skipped[0]).toMatchObject({ count: 1 });
  });

  it("skips scheduled payments along with pending rows, and reads a card list pasted from a site", () => {
    const { d, parsed } = csv("card-list-pasted.csv");
    expect(d.mapping).toMatchObject({ date: { column: 1, format: "MON_D_Y" }, amount: { mode: "signed", column: 4, outflow: "positive" }, description: [2], memo: 5, status: 3 });
    expect(parsed.statements[0].transactions.map(brief)).toEqual([
      "2026-03-16 -1240 EXAMPLE WAREHOUSE 007702 SALEM OR",
      "2026-03-07 20000 AUTOMATIC PAYMENT - THANK YOU",
      "2026-03-06 -3150 EXAMPLE WAREHOUSE 007702 SALEM OR",
      "2026-01-27 999 EXAMPLE WAREHOUSE 007702 SALEM OR",
      "2026-01-12 -2730 CORNER FUEL #5521 EUGENE OR",
    ]);
    expect(parsed.statements[0].skipped[0]).toMatchObject({ count: 2 });
  });

  it("leaves out declined charges, also in a file with nothing pending", () => {
    const text = ["Date,Amount,Status,Merchant", "2026-03-01,12.50,Posted,Corner Grocer", "2026-03-02,40.00,Declined,Corner Grocer", "2026-03-03,8.00,Posted,Riverside Coffee"].join("\n");
    const d = detectCsv(text);
    expect(d.mapping.status).toBe(2);
    const parsed = applyCsvMapping(parseCsvRows(text, d.mapping.delimiter).slice(1), d.mapping);
    expect(parsed.statements[0].transactions.map((t) => Math.abs(t.amount))).toEqual([1250, 800]);
    expect(parsed.statements[0].skipped).toEqual([{ reason: "declined charges", count: 1 }]);
  });

  it("gives the same layout the same fingerprint, and a different one another", () => {
    const a = detectCsv(fixture("checking-signed-posting-date.csv")).fingerprint;
    const b = detectCsv(fixture("checking-signed-posting-date.csv").split("\r\n").slice(0, 3).join("\n")).fingerprint;
    expect(a).toBe(b);
    expect(detectCsv(fixture("card-transaction-and-post-date.csv")).fingerprint).not.toBe(a);
  });

  it("explains files it can't read", () => {
    expect(() => detectCsv("just some words\nand more words\n")).toThrow();
  });
});

describe("parseCsvRows", () => {
  it("reads quotes the same wherever they fall in a cell", () => {
    expect(parseCsvRows('a, "b ""c"", d" ,e"f\n"" "g",h', ",")).toEqual([["a", 'b "c", d', 'e"f'], ["g", "h"]]);
  });
});

describe("rows that don't look like the rest", () => {
  const read = (text: string) => {
    const d = detectCsv(text);
    return { d, s: applyCsvMapping(d.rows, d.mapping, d.last4, d.fingerprint).statements[0]! };
  };
  const skipped = (s: { skipped: { count: number }[] }) => s.skipped.reduce((n, x) => n + x.count, 0);

  it("reads a purchase at a shop whose name starts with Total", () => {
    const { s } = read("Merchant,Date,Amount\nCorner Cafe,01/14/2026,-5.50\nTotal Wine Cellar,01/15/2026,-45.10\nGrove Market,01/16/2026,-42.10\nAcme Payroll deposit,01/17/2026,2500.00\nAcme Payroll deposit,01/30/2026,2500.00\nMetro,01/18/2026,-2.75\n");
    expect(s.transactions.map((t) => t.description)).toContain("Total Wine Cellar");
    expect(s.transactions).toHaveLength(6);
  });

  it("reads a row that leaves its empty trailing cells out", () => {
    const { s } = read("Date,Description,Amount,Category,Tags,Notes\n01/14/2026,Corner Cafe,-5.50,Food,a,b\n01/15/2026,Wine Shop,-45.10,Food\n01/16/2026,Grove Market,-42.10\n01/17/2026,Acme Payroll deposit,2500.00,Pay,a,b\n01/30/2026,Acme Payroll deposit,2500.00,Pay,a,b\n01/18/2026,Metro,-2.75,Bus,a,b\n");
    expect(s.transactions.map((t) => t.amount)).toEqual([-550, -4510, -4210, 250000, 250000, -275]);
  });

  it("finds the columns when most rows are short", () => {
    const { s } = read("Date,Description,Amount,Category,Tags,Notes\n01/14/2026,Corner Cafe,-5.50\n01/15/2026,Wine Shop,-45.10\n01/16/2026,Grove Market,-42.10\n01/17/2026,Acme Payroll deposit,2500.00,Pay,a,b\n01/30/2026,Acme Payroll deposit,2500.00\n01/18/2026,Metro,-2.75\n");
    expect(s.transactions).toHaveLength(6);
    expect(s.transactions[3]).toMatchObject({ amount: 250000, description: "Acme Payroll deposit" });
  });

  it("counts a short dated row it can't read instead of losing it, and leaves total and balance lines out", () => {
    const { s } = read(
      "Date,Description,Amount,Category,Tags,Notes\n01/14/2026,Corner Cafe,-5.50,Food,a,b\n01/15/2026,Wine Shop,-45.10,Food,a,b\n01/16/2026,Grove Market,-42.10,Food,a,b\n01/17/2026,Acme Payroll deposit,2500.00,Pay,a,b\n01/30/2026,Acme Payroll deposit,2500.00,Pay,a,b\n01/31/2026,Metro,-2.75,Bus,a,b\n02/01/2026,Metro,-2.75,Bus,a,b\n02/02/2026,Metro,-2.75,Bus,a,b\n" +
        "Statement printed,01/31/2026\nTotal,,4904.55\nTotal,01/31/2026,4904.55\nTotals:,01/31/2026,4904.55\nEnding balance as of 01/31/2026,01/31/2026,4904.55\n",
    );
    expect(s.transactions).toHaveLength(8);
    expect(skipped(s)).toBe(1);
  });

  const six = "Date,Description,Amount,Category,Tags,Notes\n01/14/2026,Corner Cafe,-5.50,Food,a,b\n01/15/2026,Wine Shop,-45.10,Food,a,b\n01/16/2026,Grove Market,-42.10,Food,a,b\n01/17/2026,Acme Payroll deposit,2500.00,Pay,a,b\n01/30/2026,Acme Payroll deposit,2500.00,Pay,a,b\n01/18/2026,Metro,-2.75,Bus,a,b\n";

  it.each([
    "01/31/2026,Ending balance,5904.55",
    "01/31/2026,Closing Balance,5904.55",
    "01/31/2026,Total debits,904.55",
    "01/31/2026,SUBTOTAL:,904.55",
    "01/31/2026,Total,904.55",
    "Closing balance,01/31/2026,5904.55,,,",
    "Beginning balance,,5904.55,,,",
    "Subtotal,01/31/2026,904.55,,,",
    "Total for January,01/31/2026,904.55,,,",
    "01/31/2026,Balance,904.55",
    "01/31/2026,Account balance: $5904.55,904.55",
    "01/31/2026,Ledger Balance,904.55",
    "01/31/2026,Starting balance as of 01/31/2026,904.55",
    "01/31/2026,Balance forward,904.55",
    "01/31/2026,Balance Forward: 5904.55,904.55",
    "01/31/2026,Closing balance 5904.55,904.55",
    "01/31/2026,Ending balance on 01/31/2026,904.55",
    "01/31/2026,Available balance for January,904.55",
    "01/31/2026,\"Ending balance Jan 31, 2026\",904.55",
    "01/31/2026,Grand total,904.55",
    "01/31/2026,Sub-total,904.55",
    "01/31/2026,Sub total:,904.55",
    "01/31/2026,Total debit,904.55",
    "01/31/2026,Total credit,904.55",
    "01/31/2026,Total withdrawal,904.55",
    "01/31/2026,Total deposit,904.55",
    "01/31/2026,Total payment,904.55",
    "01/31/2026,Total purchase,904.55",
    "01/31/2026,Total charge,904.55",
    "01/31/2026,Total fee,904.55",
    "01/31/2026,Total transaction,904.55",
    "Balance forward,,5904.55,,,",
    "Grand total,01/31/2026,904.55,,,",
    "01/31/2026,Balance:,904.55",
    "01/31/2026,Balance: -$5904.55,904.55",
    "01/31/2026,Balance as of 01/31/2026,904.55",
    "01/31/2026,Balance as at 01/31/2026,904.55",
    "01/31/2026,Balance (as of 01/31/2026),904.55",
    "01/31/2026,Ending balance (as of 01/31/2026),904.55",
    "01/31/2026,Closing balance as at 01/31/2026,904.55",
    "01/31/2026,Ending balance.,904.55",
    "01/31/2026,Closing balance*,904.55",
    "01/31/2026,Ending balance Sept 30,904.55",
  ])("leaves the summary line %s out", (line) => {
    const { s } = read(`${six}${line}\n`);
    expect(s.transactions).toHaveLength(6);
    expect(skipped(s)).toBe(0);
  });

  it("reads a very long cell that starts like a balance quickly", () => {
    const start = performance.now();
    const { s } = read(`${six}01/19/2026,"balance${" ".repeat(200_000)}x",-80.00\n`);
    expect(performance.now() - start).toBeLessThan(2000);
    expect(s.transactions).toHaveLength(7);
  });

  it("leaves a balance line out when the description comes first", () => {
    const { s } = read("Description,Date,Amount\nClosing balance,01/31/2026,5904.55\nCorner Cafe,01/14/2026,-5.50\nWine Shop,01/15/2026,-45.10\nGrove Market,01/16/2026,-42.10\nMetro,01/18/2026,-2.75\nAcme Payroll deposit,01/17/2026,2500.00\n");
    expect(s.transactions).toHaveLength(5);
  });

  it("keeps a shop whose name starts with Total, and counts its row when the amount can't be read", () => {
    const { s } = read("Merchant,Date,Amount\nCorner Cafe,01/14/2026,-5.50\nTotal Garden,01/15/2026,on hold\nTotal Garden,01/15/2026,-45.10\nGrove Market,01/16/2026,-42.10\nMetro,01/18/2026,-2.75\nAcme Payroll deposit,01/17/2026,2500.00\nAcme Payroll deposit,01/30/2026,2500.00\n");
    expect(s.transactions).toHaveLength(6);
    expect(skipped(s)).toBe(1);
  });

  it.each(["New Balance", "Balance Yoga", "Total Garden", "Total Wine", "Statement Balance Autopay", "Balance 360", "Balance 24 Fitness", "Balance On Demand", "Balance For Life Yoga", "Balance: Pilates Studio"])("reads a row for %s, short or with the description first", (name) => {
    expect(read(`${six}01/19/2026,${name},-80.00\n`).s.transactions.map((t) => t.description)).toContain(name);
    const { s } = read(`Description,Date,Amount\n${name},01/19/2026,-80.00\nCorner Cafe,01/14/2026,-5.50\nWine Shop,01/15/2026,-45.10\nGrove Market,01/16/2026,-42.10\nMetro,01/18/2026,-2.75\nAcme Payroll deposit,01/17/2026,2500.00\n`);
    expect(s.transactions.map((t) => t.description)).toContain(name);
    expect(s.transactions).toHaveLength(6);
  });

  it("does not make an account out of a footer in a file with several", () => {
    const d = detectCsv("Date,Description,Amount,Account\n01/14/2026,Corner Cafe,-5.50,Checking\n01/15/2026,Wine Shop,-45.10,Checking\n01/16/2026,Grove Market,-42.10,Card\n01/18/2026,Metro,-2.75,Card\nExported,2026-01-31\n01/19/2026,Metro,on hold,Card\n" + "01/20/2026,Metro,-2.75,Card\n".repeat(6));
    const { statements } = applyCsvMapping(d.rows, d.mapping);
    expect(statements.map((x) => x.account.name)).toEqual(["Checking", "Card"]);
    expect(statements.map(skipped)).toEqual([1, 1]);
  });

  it("takes a quote that is never closed as an ordinary character", () => {
    const { s } = read('Date,Description,Amount,Notes\n01/14/2026,Corner Cafe,-5.50,a\n01/15/2026,"Wine Shop,-45.10,a\n01/16/2026,Grove Market,-42.10,a\n01/17/2026,Acme Payroll deposit,2500.00,a\n01/30/2026,Acme Payroll deposit,2500.00,""\n01/18/2026,Metro,-2.75,a\n');
    expect(s.transactions.length + skipped(s)).toBe(6);
    expect(s.transactions.map((t) => t.amount)).toContain(-4510);
  });

  it("does not let a stray quote swallow the rows up to a later quoted cell", () => {
    const text = '01/15/2026,"Wine Shop,-45.10\n01/16/2026,Grove Market,-42.10\n01/17/2026,"Acme, Inc",2500.00\n';
    expect(parseCsvRows(text, ",")).toEqual([["01/15/2026", '"Wine Shop', "-45.10"], ["01/16/2026", "Grove Market", "-42.10"], ["01/17/2026", "Acme, Inc", "2500.00"]]);
    const { s } = read(`Date,Description,Amount\n${text}`);
    expect(s.transactions.map((t) => t.amount)).toEqual([-4510, -4210, 250000]);
  });

  it("ends a quoted cell that holds line breaks at a separator or line end, spaces allowed", () => {
    expect(parseCsvRows('"say ""hi""\r\nthere"  ,b\r\nc,"one\ntwo" \r\nd,"x\ny"', ",")).toEqual([['say "hi"\r\nthere', "b"], ["c", "one\ntwo"], ["d", "x\ny"]]);
    expect(parseCsvRows('"one\ntwo"\tb\n', "\t")).toEqual([["one\ntwo", "b"]]);
  });

  it("reads loose quotes inside a one-line cell as before", () => {
    expect(parseCsvRows('"Joe\'s "Best" Pizza",-5.00\n"Smith, "Bob"",-5.00\n', ",")).toEqual([['Joe\'s Best" Pizza"', "-5.00"], ['Smith, Bob""', "-5.00"]]);
  });

  it("keeps a quoted cell that holds line breaks together", () => {
    expect(parseCsvRows('a,"one\ntwo",c\nd,"",f\n', ",")).toEqual([["a", "one\ntwo", "c"], ["d", "", "f"]]);
    expect(parseCsvRows('a,"open,c\nd,"",f\n', ",")).toEqual([["a", '"open', "c"], ["d", "", "f"]]);
  });
});

describe("an OFX balance written with a decimal comma", () => {
  const balance = (amount: string) =>
    parseOfx(`<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>EUR<BANKACCTFROM><BANKID>1<ACCTID>1234567<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260114<TRNAMT>-12,34<FITID>a<NAME>CAFE</STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>${amount}<DTASOF>20260115</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`).statements[0]!.balance;

  it.each([["-12,34", -1234], ["1234,56", 123456], ["1,234.56", 123456]])("reads %s as %i cents", (text, cents) => {
    expect(balance(text)).toBe(cents);
  });
});

describe("a file with a description and a longer one beside it", () => {
  it("reads the description, not the extended details", () => {
    const text = [
      "Date,Description,Amount,Extended Details",
      "03/02/2026,CORNER MARKET RIVERTON WY,12.50,\"48213 store@example.com CORNER MARKET RIVERTON WY Description : GROCERY STORES Price : 1.35\"",
      "03/03/2026,LANTERN NOODLE HOUSE,31.00,\"99120 555-010-0000 LANTERN NOODLE HOUSE RIVERTON WY Description : FAST FOOD Price : 0.00\"",
      "03/04/2026,FUEL STOP,40.00,\"77310 FUEL STOP RIVERTON WY Description : SERVICE STATIONS Price : 3.10\"",
    ].join("\n");
    const d = detectCsv(text, "card.csv");
    expect(d.mapping.description).toEqual([1]);
  });

  it("does so when the descriptions are short and repeat", () => {
    const rows = Array.from({ length: 24 }, (_, i) => {
      const shop = ["DELI", "GAS CO", "CAFE", "BOOKS"][i % 4];
      return `03/${String(i + 1).padStart(2, "0")}/2026,${shop},${10 + i}.00,"${70000 + i} 555-010-0000 ${shop} RIVERTON WY Description : STORES Price : ${i}.25"`;
    });
    const d = detectCsv(["Date,Description,Amount,Extended Details", ...rows].join("\n"), "card.csv");
    expect(d.mapping.description).toEqual([1]);
  });
});
