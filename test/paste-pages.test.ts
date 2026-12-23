// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { parseRetailFile } from "../packages/fileimport/src/retail.ts";
import { pasteCsv, readAmazonPage, type AmazonPage } from "../apps/web/src/orders/amazonPage.ts";

// The pages a browser copies, made up from scratch, and the rows they become for the server
// (docs/specs/2026-12-23-paste-store-orders).

const a = (href: string, text = "") => `<a href="https://www.amazon.com${href}">${text}</a>`;
const item = (id: string, name: string) => `<div>${a(`/dp/${id}`, `<img alt="">`)}<div>${a(`/dp/${id}`, name)}</div>${a(`/dp/${id}`, "Buy it again")}</div>`;
const header = (order: string, date: string, total: string | null) =>
  `<div><div><span>Order placed</span><span>${date}</span></div>${total === null ? "" : `<div><span>Total</span><span>${total}</span></div>`}<div><span>Ship to</span><span>Sam Sample, 1 Nowhere Road</span></div><div><span>Order # ${order}</span>${a(`/gp/css/summary/print.html?orderID=${order}`, "View invoice")}</div></div>`;
const delivery = (status: string, items: string, shipment?: string) => `<div><h4>${status}</h4>${items}${shipment ? a(`/progress-tracker?shipmentId=${shipment}`, "Track package") : ""}</div>`;

const ordersHtml = [
  header("111-0000001-0000001", "December 9, 2026", "$29.41"),
  delivery("Delivered December 11", item("B000000001", "Cat litter") + item("B000000002", "Sticky notes"), "Ab1"),
  delivery("Cancelled", item("B000000003", "Paper clips")),
  header("111-0000002-0000002", "December 8, 2026", "$0.00"),
  delivery("Arriving Friday", item("B000000004", "Gel pen")),
  header("111-0000003-0000003", "December 7, 2026", null),
  delivery("Cancelled", item("B000000005", "Kettle")),
  header("111-9999999-9999999", "December 6, 2026", "$12.00"),
  `<div>${a("/fopo/details?x=1", "and 4 more items")}</div>`,
].join("");

const invoice = (items: string, lines: [string, string][]) =>
  `<h1>Order Summary</h1><div>Order placed December 9, 2026</div><div>Order #111-0000001-0000001</div><div>Sam Sample<br>1 Nowhere Road</div>${items}<table>${lines.map(([l, v]) => `<tr><td>${l}</td><td>${v}</td></tr>`).join("")}</table><div>Visa ending in 0000</div>`;
const bought = (id: string, name: string, price: string) => `<div>${a(`/dp/${id}`, name)}<div>Sold by: Example Shop</div><div>${price}</div></div>`;
const SUMMARY: [string, string][] = [
  ["Item(s) Subtotal:", "$30.00"], ["Shipping &amp; Handling:", "$4.00"], ["Free Shipping:", "-$4.00"], ["Total before tax:", "$30.00"],
  ["Estimated tax to be collected:", "$2.10"], ["Gift Card Amount:", "-$5.00"], ["Grand Total:", "$27.10"],
];
const two = bought("B000000001", "Cat litter", "$20.00") + bought("B000000002", "Sticky notes", "$10.00");

const payments = [
  "Transactions",
  "Dec 12, 2026·AMZN Mktp US", "Visa••••0000", "Order #111-0000001-0000001", "-$29.41", "Charged",
  "Dec 13, 2026·", "Amazon Gift Card", "Order #111-0000001-0000001", "+$3.00", "Refunded",
  "Dec 13, 2026·AMZN", "Visa••••0000", "Order #111-0000004-0000004", "-$1.00", "Pending",
  "Dec 14, 2026·Whole Foods", "Visa••••0000", "Order #ABC-12345", "-$8.00", "Charged",
].join("\n");

const read = (html: string, text = "") => readAmazonPage(html, text) as AmazonPage;
const parsed = (...pages: AmazonPage[]) => parseRetailFile(new TextEncoder().encode(pasteCsv(pages)), { timeZone: "UTC" })!;

describe("the Orders page", () => {
  it("gives numbers, dates, what the card paid and item names, per delivery", () => {
    const file = parsed(read(ordersHtml));
    expect(file.orders.map((o) => [o.orderRef, o.date, o.cardTotal, o.cancelled, o.items.map((i) => i.name)])).toEqual([
      ["111-0000001-0000001", "2026-12-09", 2941, false, ["Cat litter", "Sticky notes"]],
      ["111-0000002-0000002", "2026-12-08", 0, false, ["Gel pen"]],
      ["111-0000003-0000003", "2026-12-07", null, true, ["Kettle"]],
    ]);
    expect(file.orders[0].items[0]).toMatchObject({ productRef: "B000000001", shipmentRef: "Ab1", amount: null });
    expect([file.wholeFoods, file.skipped]).toEqual([1, []]);
  });

  it("never sends a name, an address or card digits", () => {
    const sent = pasteCsv([read(ordersHtml), read(invoice(two, SUMMARY)), read("", payments)]);
    expect(sent).not.toMatch(/Sample|Nowhere|0000\b(?!-)|Visa|AMZN/);
  });

  it("asks for the page itself when only its text was copied, and says when it can't read it", () => {
    expect(readAmazonPage("", "Order placed\nDecember 9, 2026\nOrder # 111-0000001-0000001")).toEqual({ problem: "plain" });
    const moved = `<div>Order placed</div><div>Order # 111-0000001-0000001</div>${a("/dp/B000000001", "Cat litter")}`;
    expect(readAmazonPage(moved, "")).toEqual({ problem: "unreadable" });
    expect(read(moved + ordersHtml.replaceAll("0000001-0000001", "0000008-0000008")).skipped[0]).toEqual({ order: "111-0000001-0000001", reason: "Couldn't read the order's date" });
    const renamed = "Transactions\nDecember the 12th\nVisa\nOrder #111-0000001-0000001\n-$1.00\nCharged";
    expect(readAmazonPage("", renamed)).toEqual({ problem: "unreadable" });
  });

  it("leaves other pastes alone", () => {
    expect(readAmazonPage("<table><tr><td>Date</td><td>Amount</td></tr></table>", "Date\tAmount\n12/01/2026\t$4.00")).toBeNull();
    expect(readAmazonPage("", "hello")).toBeNull();
  });
});

describe("one order's own page", () => {
  it("takes the prices when the page adds up, and counts the gift card part", () => {
    const page = read(invoice(two, SUMMARY));
    expect(page.pricesOff).toBe(false);
    expect(parsed(page).orders[0]).toMatchObject({ orderRef: "111-0000001-0000001", total: 3210, giftCard: 500, tax: 210, shipping: 0, items: [{ amount: 2000 }, { amount: 1000 }] });
  });

  it("works out a quantity for a single item, with the summary above the items", () => {
    const html = invoice("", [["Item(s) Subtotal:", "$30.00"], ["Grand Total:", "$30.00"]]) + bought("B000000001", "Cat litter", "$10.00") + `<h2>Customers who bought this also bought</h2>${bought("B000000009", "Scoop", "$3.00")}`;
    expect(read(html).orders[0].items).toEqual([{ product: "B000000001", name: "Cat litter", quantity: 3, price: 3000, shipment: "" }]);
  });

  it("leaves prices out when they don't add up, and counts an unknown discount", () => {
    const short = read(invoice(bought("B000000001", "Cat litter", "$20.00") + bought("B000000002", "Sticky notes", "$9.00"), SUMMARY));
    expect([short.pricesOff, short.orders[0].total, short.orders[0].items.map((i) => i.price)]).toEqual([true, 3210, [null, null]]);
    const discounted = read(invoice(two, [["Item(s) Subtotal:", "$30.00"], ["Some New Saving:", "-$1.00"], ["Grand Total:", "$29.00"]]));
    expect([discounted.pricesOff, discounted.orders[0].total]).toEqual([false, 2900]);
    const broken = read(invoice(two, [["Item(s) Subtotal:", "$30.00"], ["Grand Total:", "$99.00"]]));
    expect(broken.orders[0]).toMatchObject({ total: null, cardTotal: 9900 });
  });
});

describe("the list of payments", () => {
  it("reads each payment and refund, and counts what it skips", () => {
    const file = parsed(read("", payments));
    expect(file.entries).toEqual([
      { orderRef: "111-0000001-0000001", date: "2026-12-12", amount: -2941, paidWith: "card" },
      { orderRef: "111-0000001-0000001", date: "2026-12-13", amount: 300, paidWith: "gift_card" },
    ]);
    expect([file.wholeFoods, file.skipped.map((s) => s.reason)]).toEqual([1, ["A payment that hasn't gone through yet (order 111-0000004-0000004)"]]);
  });

  it("counts an entry as often as the page that shows it most, however pages overlap", () => {
    const once = read("", payments);
    const twice = read("", `${payments}\nDec 12, 2026·AMZN\nVisa••••0000\nOrder #111-0000001-0000001\n-$29.41\nCharged`);
    expect(parsed(once, twice, once).entries.filter((e) => e.amount === -2941)).toHaveLength(2);
    expect(parsed(once, once).entries).toHaveLength(2);
  });
});

describe("buttons, suggestions and lines that look like headings", () => {
  const again = (id: string) => a(`/dp/${id}`, "Buy it again");
  const lines: [string, string][] = [["Item(s) Subtotal:", "$30.00"], ["Grand Total:", "$30.00"]];
  const rows = bought("B000000001", "Cat litter", "$10.00") + again("B000000001") + `<div><span>Buy it again</span></div>` + bought("B000000002", "Sticky notes", "$20.00") + again("B000000002");

  it("keeps every item of a page with a Buy it again button under each, above or below the summary", () => {
    for (const html of [invoice("", lines) + rows, invoice(rows, lines)]) {
      const page = read(html);
      expect([page.pricesOff, page.orders[0].items.map((i) => [i.name, i.quantity, i.price])]).toEqual([false, [["Cat litter", 1, 1000], ["Sticky notes", 1, 2000]]]);
    }
  });

  it("works out no quantity when another price stands among the items", () => {
    const page = read(invoice(bought("B000000001", "Cat litter", "$10.00") + "<div>Sticky notes</div><div>$20.00</div>", lines));
    expect([page.pricesOff, page.orders[0].items.map((i) => i.quantity)]).toEqual([true, [1]]);
  });

  it("leaves suggested products off the last order", () => {
    for (const heading of ["Buy it again", "Recommended for you"]) {
      const page = read(`${header("111-0000001-0000001", "December 9, 2026", "$5.00")}${delivery("Delivered", item("B000000001", "Cat litter"))}<h2>${heading}</h2>${item("B000000009", "Scoop")}`);
      expect(page.orders[0].items.map((i) => i.name)).toEqual(["Cat litter"]);
    }
  });

  it("keeps a cancelled delivery out, and a delivery whole", () => {
    const html = [
      header("111-0000001-0000001", "December 9, 2026", "$5.00"),
      delivery("Delivered", item("B000000001", "Cat litter") + "<div>Return or replace items: through January 9</div>" + item("B000000002", "Replacement filter"), "Ab1"),
      delivery("Cancelled", "<div>Refund issued</div>" + item("B000000003", "Replacement lid")),
    ].join("");
    expect(read(html).orders[0].items.map((i) => [i.name, i.shipment])).toEqual([["Cat litter", "Ab1"], ["Replacement filter", "Ab1"]]);
  });

  it("takes what paid from its own line", () => {
    const text = "Transactions\nDec 12, 2026·AMZN\nVisa••••0000\nOrder #111-0000001-0000001\n-$1.00\nCharged\nNext Page\nGift Cards";
    expect(read("", text).entries.map((e) => e.paidWith)).toEqual(["card"]);
  });
});

describe("the second look", () => {
  const lines: [string, string][] = [["Item(s) Subtotal:", "$30.00"], ["Grand Total:", "$30.00"]];
  const litter = bought("B000000001", "Cat litter", "$10.00");

  it("works out no quantity when the other price comes first", () => {
    for (const other of ["<div>Sticky notes</div><div>$20.00</div>", bought("B000000002", "View your item", "$20.00")]) {
      for (const html of [invoice(other + litter, lines), invoice("", lines) + other + litter]) {
        const page = read(html);
        expect([page.pricesOff, page.orders[0].items.map((i) => i.quantity)]).toEqual([true, [1]]);
      }
    }
  });

  it("keeps a product whose name has the word review", () => {
    const page = read(invoice(bought("B000000002", "Exam review workbook", "$20.00") + litter, lines));
    expect(page.orders[0].items.map((i) => i.name)).toEqual(["Exam review workbook", "Cat litter"]);
  });

  it("keeps refunded and replaced deliveries apart from a cancelled one", () => {
    const refunded = delivery("Refund issued", item("B000000001", "Cat litter"), "Ab1");
    const cancelled = delivery("Cancelled", item("B000000002", "Paper clips"));
    const sent = delivery("Delivered", item("B000000003", "Gel pen"), "Cd2");
    const of = (...parts: string[]) => read(header("111-0000001-0000001", "December 9, 2026", "$5.00") + parts.join("")).orders[0].items.map((i) => [i.name, i.shipment]);
    const both = [["Cat litter", "Ab1"], ["Gel pen", "Cd2"]];
    expect(of(sent, cancelled, refunded).sort()).toEqual(both);
    expect(of(refunded, cancelled, sent)).toEqual(both);
    expect(of(refunded, cancelled)).toEqual([["Cat litter", "Ab1"]]);
    expect(of(refunded, sent)).toEqual(both);
    expect(of(refunded.replace(/h4/g, "div"), cancelled)).toEqual([["Cat litter", "Ab1"]]);
  });

  it("starts a refunded delivery without a heading element after a tracked one", () => {
    const plain = (status: string, items: string, shipment: string) => delivery(status, items, shipment).replace(/h4/g, "div");
    const html = header("111-0000001-0000001", "December 9, 2026", "$5.00") + plain("Delivered", item("B000000001", "Cat litter"), "Cd2") + plain("Refund issued", item("B000000002", "Gel pen"), "Ab1");
    expect(read(html).orders[0].items.map((i) => i.shipment)).toEqual(["Cd2", "Ab1"]);
  });

  it("still works out a quantity when the order's total stands above the item", () => {
    const page = read(invoice("<div>Order Total: $30.00</div>" + litter, lines));
    expect(page.orders[0].items.map((i) => [i.quantity, i.price])).toEqual([[3, 3000]]);
  });

  it("stops at a suggestions heading that is a link", () => {
    const html = header("111-0000001-0000001", "December 9, 2026", "$5.00") + delivery("Delivered", item("B000000001", "Cat litter")) + `<h2>${a("/gp/yourstore", "Recommended for you")}</h2>${item("B000000009", "Scoop")}`;
    expect(read(html).orders[0].items.map((i) => i.name)).toEqual(["Cat litter"]);
  });

  it("leaves a bank's table that has order numbers to the table reader", () => {
    const card = ["Date\tDescription\tAmount\tStatus", "Date", "Dec 12, 2026", "Description", "Corner Grocer", "Order #111-0000001-0000001", "Amount", "-$4.00", "Status", "Pending", "Date", "Dec 11, 2026", "Description", "Corner Grocer", "Order #111-0000002-0000002", "Amount", "-$5.00", "Status", "Posted"].join("\n");
    expect(readAmazonPage("", card)).toBeNull();
  });
});
