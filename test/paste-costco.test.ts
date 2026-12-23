// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { parseRetailFile } from "../packages/fileimport/src/retail.ts";
import { COSTCO_PROBLEMS, costcoCsv, readCostcoPage, type CostcoCopy, type CostcoProblem } from "../apps/web/src/orders/costcoPage.ts";

// A receipt's copied text and a Costco.com order's page, made up from scratch, and the rows they become for the server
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
const product = (id: string, name: string, price: string, quantity: number, total: string) =>
  `<div>${link(`/thing.product.${id}.html`, name)}<div>Item ${id}</div><div>${price}</div><div>Quantity ${quantity}</div><div>Total</div><div>${total}</div><div>${link(`/thing.product.${id}.html`, name)}</div><div>Item ${id}</div></div>`;
const summary = (lines: [string, string][]) => lines.map(([l, v]) => `<div>${l}</div><div>${v}</div>`).join("");
const LINES: [string, string][] = [["Subtotal", "$50.00"], ["Shipping", "$5.00"], ["Tax", "$3.00"], ["Total", "$58.00"]];
const page = (lines = LINES, more = "") =>
  `<nav>${link("/sofa.product.1.html", "Deals")}<div>Sam Sample</div></nav><h1>Order Details</h1><div>Order Number 1234567890</div><div>Order Placed December 18, 2026</div><div>Sam Sample<br>1 Nowhere Road<br>555-0100<br>sam@example.com</div>${product("111", "Desk lamp with a shade", "$20.00", 2, "$40.00")}${product("222", "Box of pens", "$10.00", 1, "$10.00")}${summary(lines)}${more}<div>VISA ending in 4321</div>`;

describe("a Costco.com order", () => {
  it("gives its number, date, items once each and the whole total", () => {
    const copy = readCostcoPage(page(), "") as CostcoCopy;
    expect(copy).toMatchObject({ order: "1234567890", date: "2026-12-18", subtotal: 5000, shipping: 500, tax: 300, total: 5800, cardTotal: 5800 });
    expect(copy.items.map((i) => [i.product, i.name, i.quantity, i.price])).toEqual([
      ["111", "Desk lamp with a shade", 2, 4000],
      ["222", "Box of pens", 1, 1000],
    ]);
    const file = parsed(copy);
    expect(file.skipped).toEqual([]);
    const sent = costcoCsv(copy);
    for (const secret of ["Sam Sample", "Nowhere", "555-0100", "example.com", "4321", "Deals"]) expect(sent).not.toContain(secret);
  });

  it("is refused without totals, when it doesn't add up, or when paid another way", () => {
    expect(readCostcoPage(page([]), "")).toEqual({ problem: COSTCO_PROBLEMS.noTotal });
    expect(readCostcoPage(page([["Subtotal", "$50.00"], ["Total", "$58.00"]]), "")).toEqual({ problem: COSTCO_PROBLEMS.order });
    expect(readCostcoPage(page(LINES, "<div>Shop Card</div><div>$5.00</div>"), "")).toEqual({ problem: COSTCO_PROBLEMS.payment });
  });

  it("refuses every other way of paying, with an amount or without", () => {
    for (const more of [
      "<div>Costco Shop Card ending in 9999</div><div>Amount</div><div>$5.00</div><div>Visa ending 4321</div><div>$53.00</div>",
      "<div>Payment Method</div><div>Costco Shop Card</div>",
      "<div>PayPal</div><div>$58.00</div>",
      "<div>2% Reward</div><div>$5.00</div>",
      "<div>Visa ending 4321</div><div>$38.00</div>",
      "<div>Visa</div><div>ending in 4321</div><div>Exp 01/28</div><div>$38.00</div>",
      "<div>Shop Cards</div><div>-$5.00</div>",
      "<div>Visa ending in 4321</div><div>Total charged</div><div>$38.00</div>",
      "<div>Visa ending in 4321</div><div>Total charged: $38.00</div>",
      "<div>Visa ending in 4321</div><div>Saved card</div><div>$38.00</div>",
      "<div>Visa</div><div>Freedom ending 4321</div><div>$38.00</div>",
      "<div>Shop Cards</div><div>Total applied</div><div>-$20.00</div><div>Visa ending in 4321</div>",
      "<div>Shop Cards</div><div>ending in 9999</div><div>-$20.00</div><div>Visa ending in 4321</div>",
    ])
      expect(readCostcoPage(page(LINES, more), ""), more).toEqual({ problem: COSTCO_PROBLEMS.payment });
    // A menu's link and a card shown with the whole total say nothing.
    expect(readCostcoPage(page(LINES, `${link("/shop-cards.html", "Gift Cards")}<div>Visa ending 4321</div><div>$58.00</div>`), "")).toHaveProperty("total", 5800);
  });

  it("takes only the day a label says the order was placed", () => {
    const arriving = page().replace("<div>Order Placed December 18, 2026</div>", "<div>Arriving January 5, 2027</div><div>Order Placed December 18, 2026</div>");
    expect(readCostcoPage(arriving, "")).toHaveProperty("date", "2026-12-18");
    // The label may stand above the order's number, name the weekday, or be worded another way.
    const above = page().replace("<div>Order Number 1234567890</div><div>Order Placed December 18, 2026</div>", "<div>Ordered on Fri, December 18, 2026</div><div>Order Number 1234567890</div><div>Arriving January 5, 2027</div>");
    expect(readCostcoPage(above, "")).toHaveProperty("date", "2026-12-18");
    for (const unlabelled of ["December 18, 2026", "Arriving January 3, 2027 - January 5, 2027", "Get it by 1/5/2027"])
      expect(readCostcoPage(page().replace("Order Placed December 18, 2026", unlabelled), ""), unlabelled).toEqual({ problem: COSTCO_PROBLEMS.unreadable });
  });

  it("isn't misled by other days worded like an order's", () => {
    for (const other of ["Pick up your order on January 5, 2027", "Expect your order on January 5, 2027", "Reorder on January 5, 2027", "Return Order Date 1/5/2027"])
      expect(readCostcoPage(page().replace("<div>Order Placed", `<div>${other}</div><div>Order Placed`), ""), other).toHaveProperty("date", "2026-12-18");
    const two = page().replace("<div>Order Placed", "<div>Order Date 1/5/2027</div><div>Order Placed");
    expect(readCostcoPage(two, "")).toEqual({ problem: COSTCO_PROBLEMS.unreadable });
  });

  it("reads a card named above the items or the totals", () => {
    const card = "<div>Visa ending in 4321</div>";
    expect(readCostcoPage(page().replace("<div>Subtotal</div>", `${card}<div>Subtotal</div>`), "")).toHaveProperty("total", 5800);
    expect(readCostcoPage(page().replace("Order Placed December 18, 2026</div>", `Order Placed December 18, 2026</div>${card}`), "")).toHaveProperty("total", 5800);
    expect(readCostcoPage(page(LINES, `${card}<div>Free delivery over $75.00</div>`), "")).toHaveProperty("total", 5800);
  });

  it("asks for the page itself when only its text was copied", () => {
    expect(readCostcoPage("", "Costco\nOrder Number 1234567890\nDesk lamp\nItem 111\nQuantity 2")).toEqual({ problem: COSTCO_PROBLEMS.plain });
  });
});
