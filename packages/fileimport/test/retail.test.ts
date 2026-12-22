import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseRetailFile } from "../src/index.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", "retail", name)));
const opts = { timeZone: "America/Chicago" };
const read = (name: string) => parseRetailFile(fixture(name), opts)!;
const byRef = (name: string, end: string) => read(name).orders.find((o) => o.orderRef.endsWith(end))!;

/** A zip with each entry deflated, as far as the reader looks. */
function zip(files: Record<string, Uint8Array>): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [path, data] of Object.entries(files)) {
    const name = Buffer.from(path);
    const packed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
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
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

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
    expect(read("extension-orders.csv").skipped).toEqual([{ line: 7, reason: "Couldn't read the order date" }]);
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
    expect(() => parseRetailFile(zip({ "photos/a.csv": new Uint8Array(1) }), opts)).toThrow(/no Amazon order files/);
    expect(() => parseRetailFile(zip({ "Your Amazon Orders/Order History.csv": new Uint8Array(9) }).subarray(0, 40), opts)).toThrow(/damaged/);
  });
});

it("leaves a bank's file alone", () => {
  expect(parseRetailFile(new TextEncoder().encode("Date,Description,Amount\n2026-01-02,Shop,-1.00\n"), opts)).toBeNull();
});
