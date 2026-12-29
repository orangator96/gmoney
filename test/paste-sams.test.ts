// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { readSamsPage, SAMS_PROBLEMS, samsCsv, type SamsCopy } from "../apps/web/src/orders/samsPage.ts";

// Sam's Club copies (docs/specs/2026-12-23-sams-club). Everything here is made up.

const SITE = "https://www.samsclub.com";
const a = (name: string, href = `${SITE}/ip/x/1000001`) => `<a href="${href}">${name}</a>`;
const block = (...lines: string[]) => lines.map((l) => `<div>${l}</div>`).join("");

const menus = block(a("Purchase history", `${SITE}/en/orders`), "Hi, PAT!", "$0.00");
const item = (name: string, ...lines: string[]) => block(a(name), ...lines);
const DELIVERY = [
  item("Scent Beads, 10 oz.", "$14.54/ea", "Qty 1", "$3.00 from promo code", "<span>Discount price $11.54</span><span>$1154</span>", "Was $14.54", "<s>$14.54</s>", "Add to Cart"),
  item("Paper Towel 2- Ply, 15 rolls", "2.0¢/sft", "Qty 2", "$2000", "Add to Cart"),
  item("Grapes, 3 lbs.", "$2.32/lb", "Qty 1", "$697"),
];
const TOTALS = ["Subtotal", "$41.51", "Promotion", "-$3.00", "Tax $2.00", "Tax ", "$2.00", "Driver tip$5.00", "Total$45.51"];
/** 11.54 + 20.00 + 6.97 = 38.51 = 41.51 - 3.00; 41.51 - 3.00 + 2.00 + 5.00 = 45.51 = 10.00 + 35.51. */
const page = ({ items = DELIVERY, totals = TOTALS, paid = ["Sam's Cash", "$10.00", "Ending in 1234", "$35.51", "Your payment method has a temporary hold for $35.51. An updated charge will appear."], number = "Order 1000-0000-0000-001", how = "Delivery from club" } = {}) =>
  `<main>${menus}${block("Nov 14, 2026", "|", number, "Print receipt", how, `${items.length} items`)}${items.join("")}${block("Start a return", "Reorder all", "Delivery address", "Pat Example 1 Made Up Road", "Payment method", ...paid, ...totals, number)}</main>`;

const RECEIPT = `Nov 15, 2026
Order 100000000000001
Delivery from club items(3)
Scent Beads, 10
oz.
$3.00 from promo code
Qty 1 $11.54
$14.54
Paper Towel 2- Ply, 15 rolls Qty 2 $20.00
Grapes, 3 lbs. Qty 1 $6.97
Subtotal $41.51
Promotion -$3.00
Tax $2.00
Total $40.51
Driver tip $5.00
Sam's Cash $10.00
Ending in 1234 $35.51
Credit cards aren't charged until your order ships.`;

const read = (html: string, plain = "") => readSamsPage(html, plain) as SamsCopy;
const problem = (html: string, plain = "") => (readSamsPage(html, plain) as { problem?: string } | null)?.problem;

describe("an order's page", () => {
  it("reads items, the tip as an item, totals and how it was paid", () => {
    const copy = read(page());
    expect(copy).toMatchObject({ date: "2026-11-14", order: "100000000000001", tc: "", total: 4551, cardTotal: 3551, giftCard: 1000, tax: 200, shipping: null, payments: [] });
    expect(copy.items).toEqual([
      { name: "Scent Beads, 10 oz.", quantity: 1, price: 1154, shared: true },
      { name: "Paper Towel 2-Ply, 15 rolls", quantity: 2, price: 2000, shared: true },
      { name: "Grapes, 3 lbs.", quantity: 1, price: 697, shared: true },
      { name: "Driver tip", quantity: 1, price: 500, shared: false },
    ]);
  });

  it("reads a purchase in the club, with something sold by weight", () => {
    const link = `${SITE}/en/orders/6000000000000000001?storePurchase=true`;
    const items = [block(a("Chicken, priced per pound", link), "$3.17/lb", "lb 2.00 lb", "$634"), block(a("Sweater", link), "$21.44", "Qty 1", "$2144")];
    const html = `<main>${block("Nov 9, 2026", "|", "TC 6000 0000 0000 0000 001", "Print receipt", "Scan &amp; Go", "2 items")}${items.join("")}${block("Store location", "Example Club", "Payment method", "*1234", "$29.41", "Subtotal", "$27.78", "Sales tax $1.63", "Sales tax ", "$1.63", "Total$29.41", "TC 6000 0000 0000 0000 001")}</main>`;
    const copy = read(html);
    expect(copy).toMatchObject({ date: "2026-11-09", order: "", tc: "6000000000000000001", total: 2941, cardTotal: 2941, giftCard: 0, tax: 163 });
    expect(copy.items.map((i) => [i.name, i.quantity, i.price])).toEqual([["Chicken, priced per pound", 1, 634], ["Sweater", 1, 2144]]);
  });

  it("reads a purchase in the club whose item names aren't links", () => {
    const lines = [
      "Nov 9, 2026", "|", "TC 6000 0000 0000 0000 001", "Print receipt", "Scan & Go", "3 items",
      "Picked up", "1 Made Up Road",
      "Orange Juice, 2 pk.", "$6.10", "Qty 1", "$610", "Write a review",
      "Rollback", "Chicken, priced per pound", "$3.17/lb", "lb 2.00 lb", "$634",
      "Sweater", "$12.50", "Qty 2", "$2500",
      "Store location", "Example Club", "Payment method", "*1234", "$39.50",
      "Subtotal", "$37.44", "Sales tax $2.06", "Sales tax ", "$2.06", "Total$39.50", "TC 6000 0000 0000 0000 001",
    ];
    const site = a("Join Sam's Club", `${SITE}/join`);
    const html = `<main>${block(...lines.map((l) => l.replace("&", "&amp;")))}${site}</main>`;
    const copy = read(html);
    expect(copy).toMatchObject({ date: "2026-11-09", tc: "6000000000000000001", total: 3950, cardTotal: 3950, tax: 206 });
    expect(copy.items.map((i) => [i.name, i.quantity, i.price])).toEqual([["Orange Juice, 2 pk.", 1, 610], ["Chicken, priced per pound", 1, 634], ["Sweater", 2, 2500]]);
    expect(samsCsv(copy)).not.toMatch(/Made Up|Example Club|Picked|1234/);
    // HTML whose lines don't come apart: the plain text's do.
    const oneLine = `<div>${lines.join(" ").replace("&", "&amp;")}</div>${site}`;
    expect(problem(oneLine)).toBeDefined();
    expect(read(oneLine, lines.join("\r\n")).items).toEqual(copy.items);
  });

  it("gives each of several cards a payment, and counts an unknown way of paying toward neither", () => {
    const two = read(page({ paid: ["Ending in 1234", "$20.00", "Ending in 5678", "$15.51", "EBT", "$10.00"] }));
    expect(two).toMatchObject({ cardTotal: 3551, giftCard: 0, payments: [-2000, -1551] });
  });

  it("shares a delivery fee and an unknown line with the items", () => {
    const copy = read(page({ totals: ["Subtotal", "$41.51", "Promotion", "-$3.00", "Delivery fee", "$4.00", "Bag credit", "-$1.00", "Total$41.51"], paid: ["Ending in 1234", "$41.51"] }));
    expect(copy).toMatchObject({ total: 4151, shipping: 400, tax: 0 });
    expect(copy.items.map((i) => i.name)).not.toContain("Driver tip");
  });

  it("is refused when a sum is off by a cent", () => {
    const off = [
      page({ totals: TOTALS.map((l) => (l === "$41.51" ? "$41.52" : l)) }),
      page({ totals: TOTALS.map((l) => (l === "Total$45.51" ? "Total$45.52" : l)) }),
      page({ paid: ["Ending in 1234", "$45.52"] }),
    ];
    for (const html of off) expect(problem(html)).toBe(SAMS_PROBLEMS.sums);
  });

  it("asks for what's missing", () => {
    expect(problem(page({ items: [] }))).toBe(SAMS_PROBLEMS.closed);
    expect(problem("", "Nov 14, 2026\n|\nOrder 1000-0000-0000-001\nPrint receipt\nDelivery from club\n3 items")).toBe(SAMS_PROBLEMS.plain);
    expect(problem(`<div>${a("x", `${SITE}/orders`)}<div>Purchase history</div><div>Nov 14, 2026 $40.51</div></div>`)).toBe(SAMS_PROBLEMS.history);
    expect(problem(page({ items: [item("Nothing priced", "Qty 1", "$1.00")] }))).toBe(SAMS_PROBLEMS.unreadable);
  });

  it("says when a copy has no total, or is of the receipt drawn as a picture", () => {
    const items = page().split("<div>Start a return</div>")[0];
    expect(problem(`${items}</main>`)).toBe(SAMS_PROBLEMS.noTotal);
    expect(problem(`${items}<div>Start a return</div></main>`)).toBe(SAMS_PROBLEMS.noTotal);
    const menusOnly = `<div>DownloadPrint Receipt</div><div>Membership</div>${a("Join Sam's Club", `${SITE}/join`)}${a("Track Orders", `${SITE}/orders`)}`;
    expect(problem(menusOnly, "DownloadPrint Receipt\nMembership\nJoin Sam's Club")).toBe(SAMS_PROBLEMS.drawn);
    // An order's page selected from below its number, and a bank's table with the same words, aren't that view.
    expect(problem(page().replace(/Order 1000-0000-0000-001/g, ""))).not.toBe(SAMS_PROBLEMS.drawn);
    expect(readSamsPage("", "Date\tDescription\n12/01/2026\tPrint receipt Sam's Cash")).toBeNull();
  });

  it("leaves alone what isn't Sam's", () => {
    expect(readSamsPage("", "Order # 111-0000001-0000001\nSubtotal $4.00")).toBeNull();
    expect(readSamsPage("", "Date\tAmount\n12/01/2026\t$4.00")).toBeNull();
  });
});

describe("the text of a receipt", () => {
  it("reads the same items as the page, with a wrapped name and a discount", () => {
    const copy = read("", RECEIPT);
    expect(copy).toMatchObject({ date: "2026-11-15", order: "100000000000001", total: 4551, cardTotal: 3551, giftCard: 1000 });
    expect(copy.items).toEqual(read(page()).items);
  });

  it("is refused without the club's name, or with a line it can't read", () => {
    expect(problem("", RECEIPT.replace("from club", "from store").replace("Sam's Cash", "Store Cash"))).toBe(SAMS_PROBLEMS.unnamed);
    expect(problem("", RECEIPT.replace("Grapes, 3 lbs. Qty 1 $6.97", "Grapes lb 1.50 lb $6.97"))).toBe(SAMS_PROBLEMS.unreadable);
    expect(problem("", RECEIPT.replace("Total $40.51", "Total $40.52"))).toBe(SAMS_PROBLEMS.sums);
    expect(problem("", RECEIPT.replace("Order 100000000000001", "TC 6000 0000 0000 0000 001"))).toBe(SAMS_PROBLEMS.unreadable);
  });
});

describe("what is sent", () => {
  it("has no name, address, card digits or link", () => {
    const csv = samsCsv(read(page())) + samsCsv(read("", RECEIPT));
    expect(csv).not.toMatch(/Pat|Made Up|1234|samsclub|Cash/);
    expect(csv).toContain("sams_club");
  });
});
