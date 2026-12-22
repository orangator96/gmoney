import { describe, expect, it } from "vitest";
import { chooseRows, csvFromClipboard, rowsFromLabelledText, rowsFromText, rowsToCsv } from "../src/pasteTable.ts";

describe("pasted tables", () => {
  it("reads tab-separated rows and quotes cells for the importer", () => {
    const text = "Date\tDescription\tAmount\n12/01/2026\tDividend, Example Money Fund\t$4.12\n12/03/2026\tTransfer \"in\"\t$500.00\n";
    const csv = csvFromClipboard("", text)!;
    expect(csv).toBe('Date,Description,Amount\n12/01/2026,"Dividend, Example Money Fund",$4.12\n12/03/2026,"Transfer ""in""",$500.00\n');
  });

  it("takes column headings laid out one per line above the rows, and drops the page around the table", () => {
    const text = [
      "Activity containing 3 records",
      "DATE ",
      "ACTIVITY",
      "SYM",
      "AMOUNT",
      "04/02/2026\tDividend\tXMMF\t$31.40",
      "03/14/2026\tCash Movement\t\t-$1,500.00",
      "02/16/2026\tInterest\t7700123\t$0.02",
      "Help",
      "Privacy",
    ].join("\n");
    expect(rowsFromText(text)).toEqual([
      ["DATE", "ACTIVITY", "SYM", "AMOUNT"],
      ["04/02/2026", "Dividend", "XMMF", "$31.40"],
      ["03/14/2026", "Cash Movement", "", "-$1,500.00"],
      ["02/16/2026", "Interest", "7700123", "$0.02"],
    ]);
  });

  it("puts headings found above the rows in front of an HTML table that has none", () => {
    const html = [["04/02/2026", "Dividend", "$31.40"], ["03/14/2026", "Cash Movement", "-$1,500.00"]];
    const text = rowsFromText("DATE\nACTIVITY\nAMOUNT\n04/02/2026\tDividend\t$31.40\n03/14/2026\tCash Movement\t-$1,500.00")!;
    expect(chooseRows(html, text)).toEqual([["DATE", "ACTIVITY", "AMOUNT"], ...html]);
    // An HTML table with its own header row keeps it, and wins over the text.
    const withHeader = [["Date", "Description", "Amount"], ["12/01/2026", "Coffee, Example Cafe", "-$4.50"]];
    expect(chooseRows(withHeader, [["Date Description Amount", "x", "y"]])).toBe(withHeader);
    expect(chooseRows(null, text)).toBe(text);
  });

  it("reads a list laid out as cards, with each value under its label (a card site's activity page)", () => {
    const T = "\t";
    const text = [
      "Pending",
      `Type${T}Date${T}Description${T}Status${T}Amount${T}`,
      "Type", "Purchase", `DateMar 19, 2026${T}Description`, "EXAMPLE WAREHOUSE.COM 004411 PORTLAND OR", "",
      "Status", "Pending", "Amount", "$64.20", "",
      "Type", "Autopay", `DateApr 7, 2026${T}Description`, "Automatic Payment", "",
      "Status", "Scheduled", "Amount", "$150.00", "",
      "Completed",
      `Type${T}Date${T}Description${T}Status${T}Amount${T}`,
      "Type", "Purchase", `DateMar 5, 2026${T}Description`, "EXAMPLE WAREHOUSE.COM 004411 PORTLAND OR", "",
      "BIRD SEED, TRASH BAGS , NOTEBOOKS, WAREHOUSE PURCHASE(S)", "",
      "Status", "Completed", "Amount", "$48.60", "",
      "Type", "Payment", `DateMar 7, 2026${T}Description`, "AUTOMATIC PAYMENT - THANK YOU", "",
      "Status", "Completed", "Amount", "-$200.00", "",
      "Type", "Refund", `DateJan 27, 2026${T}Description`, "EXAMPLE WAREHOUSE 007702 SALEM OR", "",
      "Status", "Completed", "Amount", "-$9.99", "",
      "We've loaded all available transactions.", "",
      "To view older transactions, please visitStatements", "",
      "© 2026 Example Bank", "", "Accessibility",
    ].join("\n");
    const rows = [
      ["Type", "Date", "Description", "Status", "Amount", "Memo"],
      ["Purchase", "Mar 19, 2026", "EXAMPLE WAREHOUSE.COM 004411 PORTLAND OR", "Pending", "$64.20", ""],
      ["Autopay", "Apr 7, 2026", "Automatic Payment", "Scheduled", "$150.00", ""],
      ["Purchase", "Mar 5, 2026", "EXAMPLE WAREHOUSE.COM 004411 PORTLAND OR", "Completed", "$48.60", "BIRD SEED, TRASH BAGS , NOTEBOOKS, WAREHOUSE PURCHASE(S)"],
      ["Payment", "Mar 7, 2026", "AUTOMATIC PAYMENT - THANK YOU", "Completed", "-$200.00", ""],
      ["Refund", "Jan 27, 2026", "EXAMPLE WAREHOUSE 007702 SALEM OR", "Completed", "-$9.99", ""],
    ];
    expect(rowsFromLabelledText(text)).toEqual(rows);
    // The cards win over whatever table the copied HTML held.
    expect(csvFromClipboard("<table><tr><td>TypePurchaseDateMar 19, 2026</td><td>x</td></tr><tr><td>a</td><td>b</td></tr></table>", text, () => { throw new Error("the HTML is not read"); })).toBe(rowsToCsv(rows));
  });

  it("leaves an ordinary table, and all-caps values that start with a heading, alone", () => {
    expect(rowsFromLabelledText("Date\tDescription\tAmount\n12/01/2026\tCoffee\t$4.50\n12/02/2026\tTea\t$3.00")).toBeNull();
    const caps = ["Date\tDescription\tAmount", "Date", "Dec 1, 2026", "Description", "DATEMART 12", "Amount", "$4.50", "Date", "Dec 2, 2026", "Description", "AMOUNTS PLUS", "Amount", "$3.00"].join("\n");
    expect(rowsFromLabelledText(caps)).toEqual([["Date", "Description", "Amount"], ["Dec 1, 2026", "DATEMART 12", "$4.50"], ["Dec 2, 2026", "AMOUNTS PLUS", "$3.00"]]);
  });

  it("ignores text that isn't a table", () => {
    expect(csvFromClipboard("", "just a sentence")).toBeNull();
    expect(rowsFromText("one\ttwo\nthree\nfour\nfive")).toBeNull();
  });

  it("collapses whitespace inside cells", () => {
    expect(rowsToCsv([["a\u00a0b", "c"]])).toBe("a\u00a0b,c\n");
    expect(rowsFromText("a\u00a0 b\tc\nd\te")).toEqual([["a b", "c"], ["d", "e"]]);
  });
});
