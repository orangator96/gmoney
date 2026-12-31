// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { parseRetailFile } from "../packages/fileimport/src/retail.ts";
import { COSTCO_PROBLEMS, costcoCsv, readCostcoPage, type CostcoCopy, type CostcoProblem } from "../apps/web/src/orders/costcoPage.ts";

// A receipt's copied text, made up from scratch, and the rows they become for the server
// (docs/specs/2026-12-23-costco-receipts).

interface Receipt {
  items?: string[];
  subtotal?: string;
  tax?: string;
  total?: string;
  paid?: string[];
  extra?: string[];
}
const ITEMS = ["E 1000001 OLIVE OIL 15.99 N", "2 @ 4.99", "E 1000002 SPARKLING WATER 9.98 N", "300001 / 1000001 3.00-", "1000003 LAUNDRY SOAP 20.00 Y", "300002 / /SOAP 4.00-"];
const receipt = ({ items = ITEMS, subtotal = "38.97", tax = "1.28", total = "40.25", paid = ["Cobrand VISA 40.25"], extra = [] }: Receipt = {}) =>
  [
    "MADE UP WAREHOUSE #0000", "1 Nowhere Road", "Member 999999999999", "99999999999999999999999",
    ...items, ...extra,
    `SUBTOTAL ${subtotal}`, `TAX ${tax}`, `**** Total ${total}`,
    "XXXXXXXXXXXX4321", "APPROVED - PURCHASE", "AMOUNT: $40.25", "12/20/2026 13:05 1 22 333 444",
    ...paid,
    "Change 0.00", "A TAX 8.0% 1.28", "TOTAL TAX 1.28",
    "Thank you!", "12/20/2026 13:05", "Whse:1 Trm:22 Trn:333 OP:444",
  ].join("\n");

const read = (text: string) => readCostcoPage("", text) as CostcoCopy;
const problem = (text: string) => (readCostcoPage("", text) as CostcoProblem).problem;
const parsed = (copy: CostcoCopy) => parseRetailFile(new TextEncoder().encode(costcoCsv(copy)), { timeZone: "UTC" })!;

describe("a receipt", () => {
  it("gives its items after discounts, with quantities and what the card paid", () => {
    const copy = read(receipt());
    expect(copy).toMatchObject({ date: "2026-12-20", whse: "1", trm: "22", trn: "333", subtotal: 3897, tax: 128, total: 4025, cardTotal: 4025, giftCard: 0, payments: [] });
    expect(copy.items.map((i) => [i.product, i.name, i.quantity, i.price, i.taxed])).toEqual([
      ["1000001", "OLIVE OIL", 1, 1299, false],
      ["1000002", "SPARKLING WATER", 2, 998, false],
      ["1000003", "LAUNDRY SOAP", 1, 1600, true],
    ]);
    const file = parsed(copy);
    expect(file.skipped).toEqual([]);
    expect(file.orders).toHaveLength(1);
  });

  it("sends nothing about the member, the warehouse or the card", () => {
    const sent = costcoCsv(read(receipt()));
    for (const secret of ["999999999999", "4321", "Nowhere", "APPROVED", "VISA"]) expect(sent).not.toContain(secret);
  });

  it("reads one whose tabs and columns are spaced out", () => {
    expect(read(receipt().replace(/ /g, "\t ")).total).toBe(4025);
  });

  it("counts a shop card apart from the card, and keeps each of several cards as a payment", () => {
    expect(read(receipt({ paid: ["Shop Card 10.25", "Cobrand VISA 30.00"] }))).toMatchObject({ cardTotal: 3000, giftCard: 1025, payments: [] });
    const two = read(receipt({ paid: ["DEBIT 10.00", "Cobrand VISA 30.25"] }));
    expect(two).toMatchObject({ cardTotal: 4025, payments: [-1000, -3025] });
    expect(parsed(two).skipped).toEqual([]);
    expect(read(receipt({ paid: ["CASH 40.25"] }))).toMatchObject({ cardTotal: 0, giftCard: 0 });
  });

  it("is refused when anything doesn't add up", () => {
    for (const bad of [
      { subtotal: "38.96" },
      { total: "40.26" },
      { paid: ["Cobrand VISA 40.00"] },
      // A discount larger than its item
      { items: [...ITEMS, "300003 / 1000002 11.00-"], subtotal: "27.97", total: "29.25", paid: ["VISA 29.25"] },
      { extra: ["MYSTERY CHARGE 1.00"] },
      // A discount that names no item, and one whose word fits two
      { items: [...ITEMS, "300003 / 9999999 1.00-"], subtotal: "37.97" },
      { items: [...ITEMS, "1000004 DISH SOAP 2.00 Y", "300003 / /SOAP 1.00-"], subtotal: "39.97", total: "41.25", paid: ["VISA 41.25"] },
      // Tax with nothing taxed
      { items: ITEMS.map((l) => l.replace(/ Y$/, " N")) },
    ] as Receipt[])
      expect(problem(receipt(bad)), JSON.stringify(bad)).toBe(COSTCO_PROBLEMS.receipt);
  });

  it("merges one item's lines before taking its discount off", () => {
    const copy = read(receipt({ items: ["1000001 SOAP 4.00 N", "1000001 SOAP 4.00 N", "300001 / 1000001 6.00-", "1000002 SPONGE 1.00 Y"], subtotal: "3.00", tax: "0.10", total: "3.10", paid: ["VISA 3.10"] }));
    expect(copy.items.map((i) => [i.product, i.quantity, i.price])).toEqual([["1000001", 2, 200], ["1000002", 1, 100]]);
  });

  it("takes change off cash, and counts neither cash nor store credit as the card", () => {
    const text = receipt({ paid: ["CASH 50.00"] }).replace("Change 0.00", "Change 9.75");
    expect(read(text)).toMatchObject({ total: 4025, cardTotal: 0 });
    expect(read(receipt({ paid: ["STORE CREDIT 4.00", "VISA 36.25"] }))).toMatchObject({ cardTotal: 3625, payments: [] });
  });

  it("takes the receipt's own date, and refuses one that shows two", () => {
    expect(read(`Showing 06/20/2026 - 12/20/2026\n${receipt()}`).date).toBe("2026-12-20");
    expect(problem(receipt().replace("Whse:1", "12/19/2026 Whse:1"))).toBe(COSTCO_PROBLEMS.receipt);
  });

  it("reads a date that the copy glues to its time", () => {
    // The website's own receipt: the time follows the year with no space, and the register line stands below the footer
    const glued = receipt()
      .replace("12/20/2026 13:05 1 22 333 444", "12/20/202613:051234567890\nCobrand VISA\t40.25\nChange\t0\n12/20/202613:05 1234567890")
      .replace("12/20/2026 13:05\nWhse:1 Trm:22 Trn:333 OP:444", "Whse: 1\nTrm: 22\nTrn: 333\nOPT: 4\nItems Sold: 4\nP7 12/20/2026 01:05")
      .replace("Cobrand VISA 40.25\nChange 0.00\n", "");
    expect(read(glued)).toMatchObject({ date: "2026-12-20", total: 4025, cardTotal: 4025 });
    // Still refused when the glued dates disagree, or the digits run on into something that isn't a time
    expect(problem(glued.replace("12/20/202613:051", "12/21/202613:051"))).toBe(COSTCO_PROBLEMS.receipt);
    expect(problem(glued.replace(/12\/20\/202613:05/g, "12/20/20261305"))).toBe(COSTCO_PROBLEMS.receipt);
  });

  it("is refused when a second receipt is in the same copy", () => {
    expect(problem(`${receipt()}\n${receipt().replace("Trn:333", "Trn:334")}`)).toBe(COSTCO_PROBLEMS.receipt);
  });

  it("is refused with a total that isn't above zero", () => {
    expect(problem(receipt({ total: "40.25-" }))).toBe(COSTCO_PROBLEMS.zero);
    expect(problem(receipt({ total: "0.00" }))).toBe(COSTCO_PROBLEMS.zero);
  });

  it("is not seen in other text", () => {
    expect(readCostcoPage("", "Date\tAmount\n12/20/2026\t40.25")).toBeNull();
    expect(readCostcoPage("", "SUBTOTAL 10.00\nTotal 10.00")).toBeNull();
  });
});

const link = (path: string, text: string) => `<a href="https://www.costco.com${path}">${text}</a>`;
const lines = (...all: string[]) => all.map((l) => `<div>${l}</div>`).join("");
// The layout the spec records, with made-up values.
const product = (id: string, name: string, price: string, quantity: number, total: string) =>
  lines(link(`/thing.product.${id}.html`, name), `Item ${id}`, price, `Quantity ${quantity}`, "Total", total, name, id, link("/returns", "Return or Replace Item"), `Item ${id}`);
const CARD = ["Visa", "Ending in", "1111"];
const TOTALS = ["Subtotal", "$50.00", "Shipping", "$5.00", "Tax", "$3.00", "Total", "$58.00"];
const ORDERED = product("111", "Desk lamp with a shade", "$20.00", 2, "$40.00") + product("222", "Box of pens", "$10.00", 1, "$10.00");
const PROGRESS = [
  "Want to buy all of your items again?", "Buy Items Again", "Your shipment has been delivered. Thank you for shopping Costco.com", "Delivered on 12/22/2026",
  "1 of 3 Order Placed December 18 completed", "2 of 3 Shipped December 19 completed", "3 of 3 Delivered December 22 completed",
  "Order Placed", "December 18", "Shipped", "December 19", "Delivered", "December 22", "Tracking", "#1Z0000000000000000",
];
const page = ({ head = ["Order Number 1234567890", "|", "Order Date 12/18/2026"], payment = CARD, totals = TOTALS, items = ORDERED, progress = PROGRESS }: { head?: string[]; payment?: string[]; totals?: string[]; items?: string; progress?: string[] } = {}) =>
  `<nav>${link("/sofa.product.1.html", "Deals")}${lines("Sam Sample")}</nav>` +
  lines("Order Details", ...head, link("/print", "Print Invoice"), "Shipping Address", "Sam Sample", "1 Nowhere Road", "Contact Information", "555-0100", "sam@example.com", "Billing Address", "1 Nowhere Road") +
  (totals.length ? lines("Payment Method", ...payment, "Membership Number", "999999999999", ...totals) : "") +
  lines(...progress) +
  items;
const problemOf = (html: string) => (readCostcoPage(html, "") as CostcoProblem).problem;

describe("a Costco.com order", () => {
  it("gives its number, date, items once each and the whole total, and nothing personal", () => {
    const copy = readCostcoPage(page(), "") as CostcoCopy;
    expect(copy).toMatchObject({ order: "1234567890", date: "2026-12-18", subtotal: 5000, shipping: 500, tax: 300, total: 5800, cardTotal: 5800 });
    expect(copy.items.map((i) => [i.product, i.name, i.quantity, i.price])).toEqual([
      ["111", "Desk lamp with a shade", 2, 4000],
      ["222", "Box of pens", 1, 1000],
    ]);
    const file = parsed(copy);
    expect(file.skipped).toEqual([]);
    const sent = costcoCsv(copy);
    for (const secret of ["Sam Sample", "Nowhere", "555-0100", "example.com", "1111", "999999999999", "Deals"]) expect(sent).not.toContain(secret);
  });

  it("reads labels and their values on one line or two", () => {
    const other = page({ head: ["Order Number", "1234567890", "Order Date", "12/18/2026"], payment: ["Visa Ending in 1111"], totals: ["Subtotal $50.00", "Shipping $5.00", "Tax $3.00", "Total $58.00"] });
    expect(readCostcoPage(other, "")).toMatchObject({ order: "1234567890", date: "2026-12-18", total: 5800 });
  });

  it("asks for the order's details when the copy has no totals", () => {
    expect(problemOf(page({ totals: [] }))).toBe(COSTCO_PROBLEMS.noTotal);
  });

  it("refuses any payment block but one card", () => {
    for (const payment of [
      ["Shop Card", "Ending in", "9999"],
      [...CARD, "Shop Card", "Ending in", "9999"],
      [...CARD, "Mastercard", "Ending in", "2222"],
      [...CARD, "$38.00"],
      ["PayPal"],
      [],
    ])
      expect(problemOf(page({ payment })), payment.join(" ")).toBe(COSTCO_PROBLEMS.payment);
  });

  it("refuses totals with anything else among them", () => {
    for (const totals of [
      ["Subtotal", "$50.00", "Discount", "-$5.00", "Shipping", "$5.00", "Tax", "$3.00", "Total", "$53.00"],
      ["Subtotal", "$50.00", "Shipping", "$5.00", "Tax", "$3.00", "Shop Card", "-$5.00", "Total", "$53.00"],
      ["Subtotal", "$50.00", "Total", "$58.00"],
    ])
      expect(problemOf(page({ totals })), totals.join(" ")).toBe(COSTCO_PROBLEMS.payment);
  });

  it("is refused when it doesn't add up", () => {
    expect(problemOf(page({ totals: TOTALS.map((l) => (l === "$58.00" ? "$59.00" : l)) }))).toBe(COSTCO_PROBLEMS.order);
    expect(problemOf(page({ items: product("111", "Desk lamp", "$20.00", 2, "$40.00") }))).toBe(COSTCO_PROBLEMS.order);
  });

  it("needs one order number and one order date of its own label", () => {
    for (const head of [
      ["Order Number 1234567890"],
      ["Order Number 1234567890", "Arriving 12/22/2026"],
      ["Order Number 1234567890", "Order Date 12/18/2026", "Order Date 12/19/2026"],
      ["Order Number 1234567890", "Order Date 12/18/2026", "Order Number 2234567890"],
    ])
      expect(problemOf(page({ head })), head.join(" ")).toBe(COSTCO_PROBLEMS.unreadable);
  });

  it("asks for the page itself when only its text was copied", () => {
    expect(readCostcoPage("", "Costco\nOrder Number 1234567890\nDesk lamp\nItem 111\nQuantity 2")).toEqual({ problem: COSTCO_PROBLEMS.plain });
  });

  it("refuses anything but the shipment's progress between the totals and the items", () => {
    for (const line of ["Shop Card", "Shop Card -$5.00", "Paid with Shop Card", "Promo applied"])
      expect(problemOf(page({ progress: [line, ...PROGRESS] })), line).toBe(COSTCO_PROBLEMS.payment);
  });

  it("refuses an item whose own lines weren't understood", () => {
    const odd = lines(link("/thing.product.333.html", "Chair"), "Item 333", "$20.00", "-$5.00", "Quantity 1", "Total", "$15.00");
    expect(problemOf(page({ items: ORDERED + odd }))).toBe(COSTCO_PROBLEMS.unreadable);
  });

  it("never takes another line's date for the order's", () => {
    const head = ["Order Number 1234567890", "Shipping", "soon", "now", "Order Date 12/18/2026"];
    expect(problemOf(page({ head }))).toBe(COSTCO_PROBLEMS.unreadable);
  });

  it("never takes a date or number from another line than the one checked", () => {
    const later = (label: string) => ORDERED + lines(label);
    for (const [head, extra] of [
      [["Order Number 1234567890", "Order Date 12/18/2026 10:15 AM"], "Order Date 12/25/2026"],
      [["Order Number 1234567890", "Order Date December 18, 2026"], "Order Date 12/19/2026"],
      [["Order Number 1234567890", "Order Date", "Print Invoice"], "Order Date 12/25/2026"],
      [["Order Number 1234567890", "Order Date 12/18/2026"], "Order Number: W-55"],
      [["Order Number 1234567890", "Order Date 12/18/2026"], "Order Number 12345"],
    ] as [string[], string][])
      expect(problemOf(page({ head, items: later(extra) })), `${head.join(" ")} / ${extra}`).toBe(COSTCO_PROBLEMS.unreadable);
  });

  it("refuses a Shop Card or money off anywhere in the order, and another country's site", () => {
    const [lamp, pens] = [product("111", "Desk lamp", "$20.00", 2, "$40.00"), product("222", "Box of pens", "$10.00", 1, "$10.00")];
    for (const items of [lamp + lines("Shop Card") + pens, lamp + lines("-$5.00") + pens]) expect(problemOf(page({ items }))).toBe(COSTCO_PROBLEMS.payment);
    for (const host of ["www.costco.ca", "www.costco.com.mx", "www.costco.com.au"])
      expect(problemOf(page().replaceAll("www.costco.com/thing", `${host}/thing`)), host).toBe(COSTCO_PROBLEMS.payment);
    expect(readCostcoPage(page().replaceAll("/thing.product", "/thing-costco.product"), "")).toMatchObject({ total: 5800 });
  });
});
