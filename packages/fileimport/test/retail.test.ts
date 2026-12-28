import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync, gunzipSync } from "node:zlib";
import { importRetailOrders, Ledger, openDb, openDbRaw, q } from "@gmoney/core";
import { describe, expect, it } from "vitest";
import { FileImports, makeDebugBundle, parseRetailFile, RetailImports } from "../src/index.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", "retail", name)));
const opts = { timeZone: "America/Chicago" };
const read = (name: string) => parseRetailFile(fixture(name), opts)!;
const byRef = (name: string, end: string) => read(name).orders.find((o) => o.orderRef.endsWith(end))!;

/** A zip with each entry deflated, as far as the reader looks. */
function zip(files: Record<string, Uint8Array> | [string, Uint8Array][], { method = 8, flags = 0 } = {}): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const list = Array.isArray(files) ? files : Object.entries(files);
  for (const [path, data] of list) {
    const name = Buffer.from(path);
    const packed = method === 8 ? deflateRawSync(data) : Buffer.from(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(flags, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    central.push(entry, name);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(list.length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe("YNAB's zip", () => {
  const register = new TextEncoder().encode(
    '"Account","Flag","Date","Payee","Category Group/Category","Category Group","Category","Memo","Outflow","Inflow","Cleared"\r\n' +
      '"Everyday Checking","","08/14/2024","Corner Bakery","","","","","$6.40","$0.00","Cleared"\r\n',
  );
  const export_ = zip({
    "My Plan as of 2026-01-02 10-29 - Plan.csv": new TextEncoder().encode('"Month","Category Group/Category"\r\n'),
    "My Plan as of 2026-01-02 10-29 - Register.csv": register,
  });

  it("isn't taken for an order file, and its register is read", () => {
    expect(parseRetailFile(export_, opts)).toBeNull();
    const files = new FileImports(new Ledger(openDb(":memory:")));
    const preview = files.preview(files.stage(export_, "YNAB Export.zip"));
    expect(preview).toMatchObject({ format: "ynab", fileName: "YNAB Export.zip" });
    expect(preview.ynab!.accounts.map((a) => a.name)).toEqual(["Everyday Checking"]);
  });
});

describe("the extension's orders file", () => {
  it("adds the gift card to the total, and reads past a repeated header", () => {
    expect(read("extension-orders.csv").source).toBe("extension-orders");
    expect(byRef("extension-orders.csv", "1")).toMatchObject({ date: "2026-03-02", total: 3811, tax: 213, shipping: 599, giftCard: 0, digital: false });
    expect(byRef("extension-orders.csv", "2")).toMatchObject({ total: 2000, giftCard: 500, refunded: 400 });
    expect(read("extension-orders.csv").orders).toHaveLength(4);
  });
  it("marks digital and cancelled orders, and lists a row it can't read", () => {
    expect(byRef("extension-orders.csv", "3")).toMatchObject({ total: 799, digital: true, cancelled: false });
    expect(byRef("extension-orders.csv", "4")).toMatchObject({ total: null, digital: false, cancelled: true });
    expect(read("extension-orders.csv").skipped).toEqual([{ row: 7, reason: "Couldn't read the order date (order 112-0000005-0000005)" }]);
  });
  it("keeps no recipient", () => expect(JSON.stringify(read("extension-orders.csv").orders)).not.toContain("Sam Sample"));
});

describe("the extension's items file", () => {
  it("groups items by order, with quotes and line breaks in names", () => {
    const file = read("extension-items.csv");
    expect(file.source).toBe("extension-items");
    expect(file.orders.map((o) => o.items.length)).toEqual([2, 1]);
    expect(file.orders[0].items[1]).toEqual({ productRef: "B000000002", name: '12" ruler, steel\nsecond line', quantity: 2, amount: 600, total: null });
    expect(file.orders[1].items[0]).toMatchObject({ amount: 101880 });
    expect(file.orders[0]).toMatchObject({ total: null, giftCard: null });
  });
});

describe("Amazon's Request Your Data files", () => {
  it("adds up each order, takes the day in the user's zone and groups shipments", () => {
    const order = byRef("zip-order-history.csv", "6");
    expect(order).toMatchObject({ date: "2026-04-01", total: 3979, tax: 280, shipping: 299, giftCard: 0, last4: "4321" });
    expect(order.items.map((i) => [i.amount, i.total])).toEqual([[1000, 1080], [2000, 2060], [500, 839]]);
    const [a, b, c] = order.items.map((i) => i.shipmentRef);
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });
  it("leaves a shared gift card amount unknown, and skips cancelled rows and other sites", () => {
    const file = read("zip-order-history.csv");
    expect(file.orders.map((o) => [o.orderRef.slice(-1), o.giftCard])).toEqual([["6", 0], ["7", null], ["8", 900]]);
    expect(file.skipped).toEqual([]);
    expect(JSON.stringify(file)).not.toContain("Made Up Lane");
  });
  it("reads the three files out of the zip and nothing else", () => {
    const file = parseRetailFile(zip({
      "Your Amazon Orders/Order History.csv": fixture("zip-order-history.csv"),
      "Your Returns & Refunds/Refund Details.csv": fixture("zip-refund-details.csv"),
      "Your Amazon Orders/Digital Content Orders.csv": fixture("zip-digital-content-orders.csv"),
      "Cart History/Cart.csv": fixture("extension-items.csv"),
    }), opts)!;
    expect(file.source).toBe("amazon-zip");
    expect(file.orders).toHaveLength(3);
    expect(file.refunds).toEqual([{ orderRef: "112-0000006-0000006", date: "2026-04-20", amount: 1080 }]);
    expect(file.digitalRefs).toEqual(["D01-0000011-0000011"]);
  });
  it("says so when a zip has no order files or is damaged", () => {
    expect(() => parseRetailFile(zip({ "photos/a.csv": new Uint8Array(1) }), opts)).toThrow(/no YNAB .Register. file or Amazon order files/);
    expect(() => parseRetailFile(zip({ "Your Amazon Orders/Order History.csv": new Uint8Array(9) }).subarray(0, 40), opts)).toThrow(/damaged/);
  });
});

const text = (name: string) => new TextDecoder().decode(fixture(name));
const bytes = (s: string) => new TextEncoder().encode(s);
const HISTORY = "Your Amazon Orders/Order History.csv";

describe("what can't be read", () => {
  it("leaves out an order with an unreadable row, and says which", () => {
    const file = parseRetailFile(bytes(text("zip-order-history.csv").replace("20.60", "lots")), opts)!;
    expect(file.orders.map((o) => o.orderRef.slice(-1))).toEqual(["7", "8"]);
    expect(file.skipped).toEqual([{ file: "Order History.csv", row: 3, reason: "Couldn't read the total amount (order 112-0000006-0000006)" }]);
    const items = parseRetailFile(bytes(text("extension-items.csv").replace("$3.00,$6.00", "?,?")), opts)!;
    expect(items.orders.map((o) => o.orderRef.slice(-1))).toEqual(["2"]);
  });
  it("refuses a zip whose columns changed, rather than finding nothing", () => {
    const renamed = bytes(text("zip-order-history.csv").replace("Website", "Site"));
    expect(() => parseRetailFile(zip({ [HISTORY]: renamed }), opts)).toThrow(/Order History.csv.*columns/);
    expect(parseRetailFile(renamed, opts)).toBeNull();
  });
  it("refuses two files of a kind, too much data and an encrypted zip", () => {
    const history = fixture("zip-order-history.csv");
    expect(() => parseRetailFile(zip([[HISTORY, history], [`copy/${HISTORY}`, history]]), opts)).toThrow(/two files/);
    const huge = new Uint8Array(20 * 1024 * 1024);
    expect(() => parseRetailFile(zip({ [HISTORY]: huge, "Your Returns & Refunds/Refund Details.csv": huge }), opts)).toThrow(/damaged or too unusual/);
    expect(() => parseRetailFile(zip({ [HISTORY]: history }, { flags: 1 }), opts)).toThrow(/damaged or too unusual/);
  });
});

it("stops at a file of millions of tiny rows or cells, and lists only so many bad rows", () => {
  const filled = (filler: string) => zip({ [HISTORY]: bytes(text("zip-order-history.csv") + filler) });
  expect(() => parseRetailFile(filled("a,\n".repeat(2_000_000)), opts)).toThrow(/far larger/);
  expect(() => parseRetailFile(filled(",".repeat(4_000_000)), opts)).toThrow(/far larger/);
  expect(parseRetailFile(filled("a,\n".repeat(1_000)), opts)!.skipped.length).toBeLessThanOrEqual(100);
});

it("refuses a zip that lost a column amounts depend on", () => {
  for (const column of ["Payment Method Type", "Original Quantity", "Unit Price Tax", "Shipping Charge", "Ship Date", "Shipment Item Subtotal,"]) {
    const renamed = bytes(text("zip-order-history.csv").replace(column, column.endsWith(",") ? "Other," : "Other"));
    expect(() => parseRetailFile(zip({ [HISTORY]: renamed }), opts), column).toThrow(/columns/);
    expect(parseRetailFile(renamed, opts), column).toBeNull();
  }
});

it("reads an uncompressed zip, and the digital list on its own", () => {
  expect(parseRetailFile(zip({ [HISTORY]: fixture("zip-order-history.csv") }, { method: 0 }), opts)!.orders).toHaveLength(3);
  expect(read("zip-digital-content-orders.csv")).toMatchObject({ orders: [], digitalRefs: ["D01-0000011-0000011"] });
});

it("marks an order on the digital list, and keeps only the columns it reads", () => {
  const listed = bytes("OrderId,Product Name,Order Date\n112-0000006-0000006,Notebook,2026-04-01\n");
  const file = parseRetailFile(zip({ [HISTORY]: fixture("zip-order-history.csv"), "Digital Content Orders.csv": listed }), opts)!;
  expect(file.orders.map((o) => o.digital)).toEqual([true, false, false]);
  expect(Object.keys(byRef("extension-orders.csv", "1").raw[0])).toEqual(["order id", "date", "total", "shipping", "gift", "tax", "refund"]);
});

it("leaves a bank's file alone", () => {
  expect(parseRetailFile(new TextEncoder().encode("Date,Description,Amount\n2026-01-02,Shop,-1.00\n"), opts)).toBeNull();
});

it("leaves nothing from an order in a debug bundle", () => {
  const ledger = new Ledger(openDb(":memory:"));
  const file = read("zip-order-history.csv");
  importRetailOrders(ledger, { retailer: "amazon", orders: file.orders, refunds: [{ orderRef: file.orders[0].orderRef, date: "2026-04-20", amount: 1080 }] });
  importRetailOrders(ledger, { retailer: "amazon", orders: read("extension-orders.csv").orders, refunds: [] });
  const bundle = makeDebugBundle(ledger, { seed: "test", now: new Date("2026-05-01T12:00:00Z") });
  const path = join(mkdtempSync(join(tmpdir(), "bundle-")), "bundle.db");
  writeFileSync(path, gunzipSync(bundle.bytes));
  const db = openDbRaw(path);
  const dump = ["retail_orders", "retail_items", "retail_charges", "events"].map((t) => JSON.stringify(q.all(db, `SELECT * FROM ${t}`))).join();
  // A bank's record that happens to use the same words is still scrubbed.
  const other = new Ledger(openDb(":memory:"));
  other.appendEvent("record.updated", "imported_records", "r", { retailer: "Corner Shop", quantity: "1234.5678" });
  const path2 = join(mkdtempSync(join(tmpdir(), "bundle-")), "bundle.db");
  writeFileSync(path2, gunzipSync(makeDebugBundle(other, { seed: "test" }).bytes));
  const events = JSON.stringify(q.all(openDbRaw(path2), "SELECT data FROM events"));
  for (const secret of ["Corner Shop", "1234.5678"]) expect(events).not.toContain(secret);
  // A store gmoney knows is kept, and nothing else about its order.
  const costco = new Ledger(openDb(":memory:"));
  const item = { productRef: "7000001", name: "Widget Oil", quantity: 1, amount: 1599, total: 1599 };
  importRetailOrders(costco, { retailer: "costco", refunds: [], orders: [{ orderRef: "Wdeadbeef99", date: "2026-03-02", total: 1599, tax: 0, shipping: null, giftCard: 0, refunded: 0, digital: false, cancelled: false, items: [item], raw: [] }] });
  costco.appendEvent("proposal.created", "proposals", "p", { retailer: "costco" });
  const path3 = join(mkdtempSync(join(tmpdir(), "bundle-")), "bundle.db");
  writeFileSync(path3, gunzipSync(makeDebugBundle(costco, { seed: "test" }).bytes));
  const kept = openDbRaw(path3);
  expect(q.all(kept, "SELECT data FROM events WHERE type = 'proposal.created'").map((e) => e.data)).toEqual(['{"retailer":"costco"}']);
  const whole = ["retail_orders", "retail_items", "events"].map((t) => JSON.stringify(q.all(kept, `SELECT * FROM ${t}`))).join();
  for (const secret of ["Wdeadbeef99", "7000001", "Widget"]) expect(whole).not.toContain(secret);
  for (const secret of ["0000006", "0000001", "B000000006", "B000000001", "Notebook", "Eraser", "4321", "38.11"]) expect(dump).not.toContain(secret);
});

describe("the rows of pasted pages", () => {
  const columns = "gmoneypaste,page,order,date,cardtotal,total,giftcard,tax,shipping,cancelled,product,name,quantity,price,shipment,amount,paidwith,reason".split(",");
  const paste = (...rows: Record<string, string>[]) => new TextEncoder().encode([columns.join(","), ...rows.map((r) => columns.map((c) => r[c] ?? "").join(","))].join("\n"));
  const order = (page: string, ref: string, over: Record<string, string> = {}) => ({ gmoneypaste: "order", page, order: ref, date: "2026-03-02", ...over });
  const item = (page: string, ref: string, name: string, over: Record<string, string> = {}) => ({ gmoneypaste: "item", page, order: ref, product: `B0${name.toUpperCase()}`, name, ...over });
  const entry = (ref: string, amount: string, paidwith = "card") => ({ gmoneypaste: "entry", order: ref, date: "2026-03-03", amount, paidwith });

  it("reads orders, unknown prices, payments and what was left out", () => {
    const file = parseRetailFile(
      paste(
        order("1", "111-1", { cardtotal: "30.00" }),
        item("1", "111-1", "Lamp", { shipment: "s1" }),
        order("2", "111-1", { total: "30.00", giftcard: "0.00" }),
        item("2", "111-1", "Lamp", { price: "20.00" }),
        order("1", "D01-2", { cardtotal: "0.00" }),
        entry("111-1", "-30.00"),
        entry("111-1", "5.00", "giftcard"),
        { gmoneypaste: "skipped", order: "999", reason: "wholefoods" },
      ),
      opts,
    )!;
    expect(file.source).toBe("paste");
    expect(file.orders[0]).toMatchObject({ cardTotal: 3000, total: null, items: [{ name: "Lamp", amount: null, shipmentRef: "s1" }] });
    expect(file.orders[1]).toMatchObject({ cardTotal: null, total: 3000, giftCard: 0, items: [{ amount: 2000 }] });
    expect(file.orders[2]).toMatchObject({ digital: true, cardTotal: 0 });
    expect(file.entries).toEqual([
      { orderRef: "111-1", date: "2026-03-03", amount: -3000, paidWith: "card" },
      { orderRef: "111-1", date: "2026-03-03", amount: 500, paidWith: "gift_card" },
    ]);
    expect([file.wholeFoods, file.skipped]).toEqual([1, []]);
  });

  it("leaves out an order with an item it can't read, and a payment on its own", () => {
    const file = parseRetailFile(paste(order("1", "111-1"), item("1", "111-1", "Lamp", { price: "soon" }), order("1", "111-2"), entry("111-2", "0.00")), opts)!;
    expect(file.orders.map((o) => o.orderRef)).toEqual(["111-2"]);
    expect(file.entries).toEqual([]);
    expect(file.skipped).toHaveLength(2);
  });

  it("replaces the preview's earlier paste, adds nothing when pasted again and says what got a price", () => {
    const imports = new RetailImports(new Ledger(openDb(":memory:")));
    const listed = [order("1", "111-1", { cardtotal: "30.00" }), item("1", "111-1", "Lamp")];
    const first = imports.add(paste(...listed, entry("111-1", "-30.00")), "Pasted", opts)!;
    expect(first).toMatchObject({ added: 1, payments: 1, newest: [{ total: 3000, items: ["Lamp"] }] });
    const more = imports.add(paste(...listed, entry("111-1", "-30.00"), entry("111-1", "-30.00")), "Pasted", { ...opts, addTo: first.token })!;
    expect(more).toMatchObject({ fileNames: ["Pasted"], payments: 2 });
    expect(imports.commit(first.token)).toMatchObject({ added: 1, payments: 2, priced: 0 });
    const prices = imports.add(paste(order("1", "111-1", { total: "30.00", giftcard: "0.00" }), item("1", "111-1", "Lamp", { price: "30.00" })), "Pasted", opts)!;
    expect(prices).toMatchObject({ added: 0, updated: 1, priced: 1 });
  });

  it("refuses one order on more pages than any preview has", () => {
    const pages = Array.from({ length: 21 }, (_, i) => order(String(i), "111-1"));
    expect(() => parseRetailFile(paste(...pages), opts)).toThrow(/far larger/);
  });

  it("replaces the earlier paste in a preview that already holds as many files as it takes", () => {
    const imports = new RetailImports(new Ledger(openDb(":memory:")));
    const first = imports.add(paste(order("1", "111-1", { cardtotal: "1.00" })), "Pasted", opts)!;
    const header = read("extension-orders.csv");
    expect(header.source).toBe("extension-orders");
    const file = new TextDecoder().decode(fixture("extension-orders.csv"));
    for (let i = 0; i < 5; i++) imports.add(new TextEncoder().encode(`${file}\n${"\n".repeat(i)}`), `${i}.csv`, { ...opts, addTo: first.token });
    expect(imports.add(paste(order("1", "111-1", { cardtotal: "2.00" })), "Pasted", { ...opts, addTo: first.token })!.fileNames).toHaveLength(6);
  });
});

describe("the rows of a pasted Costco copy", () => {
  const columns = "gmoneypaste,store,page,order,date,whse,trm,trn,subtotal,cardtotal,total,giftcard,tax,shipping,cancelled,product,name,quantity,price,taxed,shipment,amount,paidwith,reason".split(",");
  const paste = (...rows: Record<string, string>[]) => new TextEncoder().encode([columns.join(","), ...rows.map((r) => columns.map((c) => r[c] ?? "").join(","))].join("\n"));
  const receipt = (over: Record<string, string> = {}) => ({ gmoneypaste: "order", store: "costco", page: "1", date: "2026-03-02", whse: "9901", trm: "7", trn: "4242", subtotal: "36.99", cardtotal: "20.00", total: "37.99", giftcard: "17.99", tax: "1.00", ...over });
  const line = (product: string, price: string, over: Record<string, string> = {}) => ({ gmoneypaste: "item", store: "costco", page: "1", product, name: `ITEM ${product}`, quantity: "1", price, ...over });
  const read = (...rows: Record<string, string>[]) => parseRetailFile(paste(...rows), { timeZone: "UTC" })!;

  it("makes a receipt of a hashed number, with the tax to be shared by the taxed items", () => {
    const file = read(receipt(), line("1000001", "15.99"), line("1000002", "21.00", { taxed: "1" }));
    expect(file.retailer).toBe("costco");
    const [o] = file.orders;
    expect(o.orderRef).toMatch(/^W[0-9a-f]{16}$/);
    expect(o).toMatchObject({ date: "2026-03-02", total: 3799, cardTotal: 2000, giftCard: 1799, tax: 100, spread: 100 });
    expect(o.items.map((i) => [i.productRef, i.amount, i.spread])).toEqual([["1000001", 1599, false], ["1000002", 2100, true]]);
    expect(JSON.stringify(o.raw)).not.toMatch(/9901|4242|whse|trn/);
    const again = (over: Record<string, string> = {}) => read(receipt(over), line("1000001", "15.99"), line("1000002", "21.00", { taxed: "1" })).orders[0].orderRef;
    expect(again()).toBe(o.orderRef);
    expect(again({ trn: "4243" })).not.toBe(o.orderRef);
  });

  it("gives each card of several its own payment", () => {
    const card = (amount: string) => ({ gmoneypaste: "entry", store: "costco", page: "1", amount });
    const file = read(receipt({ cardtotal: "30.00", giftcard: "7.99" }), line("1000001", "36.99", { taxed: "1" }), card("-20.00"), card("-10.00"));
    expect(file.entries.map((e) => [e.orderRef === file.orders[0].orderRef, e.date, e.amount, e.paidWith])).toEqual([[true, "2026-03-02", -2000, "card"], [true, "2026-03-02", -1000, "card"]]);
  });

  it("shares all an online order adds to its items", () => {
    const file = read(receipt({ order: "1100000001", whse: "", trm: "", trn: "", subtotal: "90.00", cardtotal: "", total: "97.00", giftcard: "", tax: "5.00", shipping: "2.00" }), line("2000001", "60.00"), line("2000002", "30.00"));
    expect(file.orders[0]).toMatchObject({ orderRef: "1100000001", cardTotal: 9700, giftCard: 0, shipping: 200, spread: 700 });
    expect(file.orders[0].items.every((i) => i.spread)).toBe(true);
  });

  it("leaves out an order with a line it can't read, and refuses two stores in one copy", () => {
    const file = read(receipt(), line("1000001", "oops"), line("1000002", "21.00"));
    expect(file.orders).toEqual([]);
    expect(file.skipped).toHaveLength(1);
    expect(() => read(receipt(), line("1000001", "1.00", { store: "" }))).toThrow(/one store/);
    expect(read(receipt({ trn: "" }), line("1000001", "1.00")).orders).toEqual([]);
  });

  it("imports through an upload, which holds one store", () => {
    const ledger = new Ledger(openDb(":memory:"));
    const uploads = new RetailImports(ledger);
    const copy = paste(receipt({ subtotal: "15.99", total: "16.99", cardtotal: "16.99", giftcard: "" }), line("1000001", "15.99", { taxed: "1" }));
    const preview = uploads.add(copy, "Pasted from Costco.csv", { timeZone: "UTC" })!;
    expect(preview).toMatchObject({ retailer: "costco", added: 1, skipped: [] });
    const amazon = new TextEncoder().encode("gmoneypaste,page,order,date,cardtotal,total,giftcard,tax,shipping,cancelled,product,name,quantity,price,shipment,amount,paidwith,reason\norder,1,111-1,2026-03-02,1.00,,,,,,,,,,,,,");
    expect(() => uploads.add(amazon, "a.csv", { timeZone: "UTC", addTo: preview.token })).toThrow(/one store/);
    expect(uploads.commit(preview.token)).toMatchObject({ retailer: "costco", added: 1, items: 1, skipped: [] });

  });

  const card = (amount: string, page = "1") => ({ gmoneypaste: "entry", store: "costco", page, amount });
  const good = { subtotal: "30.00", total: "30.00", cardtotal: "30.00", giftcard: "", tax: "0.00" };

  it("stores nothing, payments included, of a copy that doesn't add up", () => {
    const wrong: Record<string, string>[][] = [
      [receipt({ ...good, total: "99.00", cardtotal: "99.00" }), line("1", "30.00"), card("-50.00"), card("-49.00")],
      [receipt(good), line("1", "20.00")],
      [receipt({ ...good, total: "31.00", tax: "1.00", cardtotal: "31.00" }), line("1", "30.00")],
      [receipt(good), line("1", "30.00"), card("-20.00"), card("-5.00")],
      [receipt({ ...good, subtotal: "0.00", total: "0.00", cardtotal: "0.00" }), line("1", "0.00")],
      [receipt({ ...good, order: "1100000001" }), line("1", "20.00")],
      [receipt(good), line("1", "40.00"), line("2", "-10.00"), card("-20.00"), card("-10.00")],
      [receipt({ ...good, subtotal: "31.00", tax: "-1.00" }), line("1", "31.00"), card("-20.00"), card("-10.00")],
      [receipt(good), line("1", "30.00"), card("-40.00"), card("10.00")],
      [receipt(good), line("1", "30.00", { quantity: "0" }), card("-30.00")],
      [receipt(good), line("1", "30.00", { quantity: "9".repeat(400) }), card("-30.00")],
      [receipt({ ...good, order: "1100000001", subtotal: "2000000000.00", total: "1.00" }), line("1", "1000000000.00"), line("2", "1000000000.00"), card("-1.00")],
    ];
    for (const rows of wrong) {
      const ledger = new Ledger(openDb(":memory:"));
      const uploads = new RetailImports(ledger);
      const preview = uploads.add(paste(...rows), "p.csv", { timeZone: "UTC" })!;
      expect([preview.added, preview.payments, preview.skipped.length]).toEqual([0, 0, 1]);
      expect(uploads.commit(preview.token).batchId).toBeNull();
      expect(q.all(ledger.db, "SELECT * FROM retail_entries")).toEqual([]);
    }
  });

  it("counts one receipt once, and says what it left out", () => {
    const twice = read(receipt(good), line("1", "30.00"), card("-20.00"), card("-10.00"), receipt({ ...good, page: "2" }), line("1", "30.00", { page: "2" }), card("-20.00", "2"));
    expect([twice.orders.length, twice.entries.length]).toEqual([1, 2]);
    expect(twice.skipped.length).toBeGreaterThan(0);
    expect(read(receipt(good)).skipped).toHaveLength(1);
    const samePage = read(receipt(good), line("1", "30.00"), receipt({ ...good, trn: "9" }));
    expect([samePage.orders.length, samePage.skipped.length]).toEqual([0, 1]);
    expect(read(card("-1.00", "3")).skipped).toHaveLength(1);
    expect(read(receipt({ ...good, order: "12ab" })).skipped).toHaveLength(1);
  });
});

describe("the rows of a pasted Sam's Club copy", () => {
  const columns = "gmoneypaste,store,page,order,date,tc,subtotal,cardtotal,total,giftcard,tax,shipping,cancelled,product,name,quantity,price,taxed,shipment,amount,paidwith,reason".split(",");
  const paste = (...rows: Record<string, string>[]) => new TextEncoder().encode([columns.join(","), ...rows.map((r) => columns.map((c) => r[c] ?? "").join(","))].join("\n"));
  const head = (over: Record<string, string> = {}) => ({ gmoneypaste: "order", store: "sams_club", page: "1", order: "100000000000001", date: "2026-03-10", subtotal: "45.00", cardtotal: "37.00", total: "47.00", giftcard: "10.00", tax: "2.00", ...over });
  const line = (name: string, price: string, taxed = "1") => ({ gmoneypaste: "item", store: "sams_club", page: "1", name, quantity: "1", price, taxed });
  const items = [line("Oil", "10.00"), line("Towel", "30.00"), line("Driver tip", "5.00", "")];
  const read = (...rows: Record<string, string>[]) => parseRetailFile(paste(...rows), { timeZone: "UTC" })!;

  it("shares what the items don't add up to over all but the tip", () => {
    const file = read(head(), ...items);
    expect(file.retailer).toBe("sams_club");
    expect(file.orders[0]).toMatchObject({ orderRef: "100000000000001", total: 4700, cardTotal: 3700, giftCard: 1000, spread: 200 });
    expect(file.orders[0].items.map((i) => [i.productRef, i.amount, i.spread])).toEqual([[undefined, 1000, true], [undefined, 3000, true], [undefined, 500, false]]);
  });

  it("hashes the number of a purchase in the club, and keeps it nowhere", () => {
    const [o] = read(head({ order: "", tc: "6000000000000000001" }), ...items).orders;
    expect(o.orderRef).toMatch(/^T[0-9a-f]{16}$/);
    expect(JSON.stringify(o)).not.toContain("6000000000000000001");
    expect(read(head({ order: "", tc: "" }), ...items).orders).toEqual([]);
  });

  it("takes a negative line shared over the items, and leaves out what couldn't be shared", () => {
    expect(read(head({ total: "44.00", cardtotal: "44.00", giftcard: "" }), ...items).orders[0].spread).toBe(-100);
    expect(read(head({ subtotal: "5.00", total: "7.00", cardtotal: "7.00", giftcard: "" }), line("Driver tip", "5.00", "")).orders).toEqual([]);
  });

  it("imports through an upload", () => {
    const ledger = new Ledger(openDb(":memory:"));
    const uploads = new RetailImports(ledger);
    const preview = uploads.add(paste(head(), ...items), "Pasted from Sam's Club.csv", { timeZone: "UTC" })!;
    expect(preview).toMatchObject({ retailer: "sams_club", added: 1, skipped: [] });
    expect(uploads.commit(preview.token)).toMatchObject({ added: 1, items: 3 });
  });
});
