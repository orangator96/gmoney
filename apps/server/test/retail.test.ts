import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, Secrets, openDb, q } from "@gmoney/core";
import { createApi } from "../src/app.ts";

let L: Ledger;
let api: ReturnType<typeof createApi>["api"];
let card: string;

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "../../../packages/fileimport/test/fixtures/retail", name));
const upload = (name: string, body: Uint8Array | string, extra = "") => api.request(`/retail/import?name=${name}&tz=America/Chicago${extra}`, { method: "POST", body: body as BodyInit });
const command = (cmd: unknown) => api.request("/commands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cmd) });
const bank = (amount: number, date = "2026-03-04") => {
  L.importBatch({ source: "test", accounts: [{ accountId: card, transactions: [{ externalId: `${date}|${amount}`, date, amount, description: "AMAZON MKTPL*AB12CD34", pending: false }] }] });
  return q.get(L.db, "SELECT id FROM transactions WHERE amount = ? AND date = ?", amount, date)!.id as string;
};

const ORDERS = `order id,order url,items,to,date,total,shipping,shipping_refund,gift,tax,refund,payments
112-1,,Lamp;,Sam Sample,2026-03-02,30.00,0,,,0,,
112-2,,Pen;,Sam Sample,2026-03-05,,0,,,0,,
`;
const ITEMS = `order id,order url,order date,quantity,description,item url,unit price,total price,subscribe & save,ASIN
112-1,,2026-03-02,1,Desk lamp,,20.00,20.00,0,B000000001
112-1,,2026-03-02,1,Ruler,,10.00,10.00,0,B000000002
`;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  api = createApi(L, Secrets.fromEnvOrFile(join(mkdtempSync(join(tmpdir(), "gmoney-retail-")), "secret.key")) as any, { refreshWaiting: false }).api;
  card = (L.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as any).id;
});

/** Both of the extension's files, committed. */
async function importBoth() {
  const first = (await (await upload("orders.csv", ORDERS)).json()) as any;
  const both = (await (await upload("items.csv", ITEMS, `&add=${first.token}`)).json()) as any;
  const done = (await (await api.request(`/retail/import/${both.token}/commit`, { method: "POST" })).json()) as any;
  return { both, done };
}

describe("order import", () => {
  it("previews two files together, writing nothing, then imports them and matches the charge", async () => {
    bank(-3000);
    const { both, done } = await importBoth();
    expect(both).toMatchObject({ fileNames: ["orders.csv", "items.csv"], added: 1, updated: 0, unchanged: 0, cancelled: 1, from: "2026-03-02", to: "2026-03-05" });
    expect(both.newest).toEqual([{ date: "2026-03-02", items: ["Desk lamp", "Ruler"], total: 3000 }]);
    expect(done).toMatchObject({ added: 1, cancelled: 1, toReview: 1 });
    expect(done.batchId).toBeTruthy();
    expect(L.listBatches()[0]).toMatchObject({ source: "retail:amazon", summary: { orders: { added: 1 } } });
    // The same files again: nothing to write.
    expect((await importBoth()).done).toMatchObject({ batchId: null, added: 0, updated: 0 });
  });

  it("says when a file isn't an order file, and when it can't be read", async () => {
    const bankFile = await upload("bank.csv", "Date,Amount,Description\n2026-03-01,-1.00,Shop\n");
    expect(bankFile.status).toBe(400);
    expect(((await bankFile.json()) as any).code).toBe("not_orders");
    const huge = await upload("orders.csv", `${ORDERS.split("\n")[0]}\n112-9,,"${"x".repeat(30_000)}",,2026-03-02,1.00,0,,,0,,\n`);
    expect(huge.status).toBe(400);
    expect(((await huge.json()) as any).error).toContain("far larger");
    const gone = await api.request("/retail/import/nope/commit", { method: "POST" });
    expect(gone.status).toBe(404);
  });

  it("reads the zip's and the extension's fixtures", async () => {
    for (const name of ["extension-orders.csv", "extension-items.csv", "zip-order-history.csv"]) {
      const r = await upload(name, fixture(name));
      expect(r.status).toBe(200);
      expect(((await r.json()) as any).added).toBeGreaterThan(0);
    }
  });
});

describe("orders and a transaction's order", () => {
  it("lists orders by status, and gives the detail its order", async () => {
    const tx = bank(-3000);
    await importBoth();
    const open = (await (await api.request("/retail/orders?status=open")).json()) as any[];
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ orderRef: "112-1", total: 3000, status: "open", reason: null, charges: [{ transactionId: tx, state: "suggested", amount: -3000 }] });
    expect(((await (await api.request("/retail/orders?status=cancelled")).json()) as any[]).map((o) => o.orderRef)).toEqual(["112-2"]);
    expect((await api.request("/retail/orders?status=nope")).status).toBe(400);

    const d = (await (await api.request(`/transactions/${tx}/detail`)).json()) as any;
    expect(d.order).toMatchObject({ state: "suggested", orders: [{ orderRef: "112-1", otherCharges: [] }] });
    expect(d.order.orders[0].url).toContain("112-1");
    expect(d.order.orders[0].items.map((i: any) => [i.name, i.amount])).toEqual([["Desk lamp", 2000], ["Ruler", 1000]]);
    expect(d.transaction.store_order).toEqual({ suggested: true, items: ["Desk lamp", "Ruler"] });
  });

  it("takes an order off a transaction, for good, and Undo puts it back", async () => {
    const tx = bank(-3000);
    await importBoth();
    const { order } = L.transactionDetail(tx)!;
    const stale = await command({ type: "dismissOrderMatch", chargeId: order!.chargeId, version: order!.version + 1 });
    expect(stale.status).toBe(409);
    const out = (await (await command({ type: "dismissOrderMatch", chargeId: order!.chargeId, version: order!.version })).json()) as any;
    expect(L.transactionDetail(tx)!.order).toBeNull();
    expect((await command({ type: "undoAction", actionId: out.actionId })).status).toBe(200);
    expect(L.transactionDetail(tx)!.order).toMatchObject({ state: "suggested" });
  });
});

describe("an order offered for an approved charge", () => {
  it("lists it, gives the detail its possible order, and attaches it over HTTP", async () => {
    const tx = bank(-3000);
    q.run(L.db, "UPDATE transactions SET approved = 1 WHERE id = ?", tx);
    await importBoth();
    const [open] = (await (await api.request("/retail/orders?status=open")).json()) as any[];
    expect(open).toMatchObject({ charges: [], closest: [{ transactionId: tx, amount: -3000, approved: true, account: "Card", accountLast4: null }] });
    const d = (await (await api.request(`/transactions/${tx}/detail`)).json()) as any;
    expect(d).toMatchObject({ order: null, possibleOrder: { state: "candidate" }, transaction: { possible_order: true, store_order: null } });
    const { chargeId, version } = d.possibleOrder;
    expect((await command({ type: "attachOrder", chargeId, version: version + 1 })).status).toBe(409);
    expect((await command({ type: "attachOrder", chargeId, version })).status).toBe(200);
    expect(L.transactionDetail(tx)).toMatchObject({ order: { state: "accepted" }, possibleOrder: null });
  });
});

describe("matching an order by hand over HTTP", () => {
  it("offers the rows it could be and attaches the picked one", async () => {
    await importBoth();
    const tx = bank(-3300);
    const [order] = (await (await api.request("/retail/orders?status=open")).json()) as any[];
    const found = (await (await api.request(`/retail/orders/${order.id}/transactions?q=amazon`)).json()) as any[];
    expect(found).toMatchObject([{ transactionId: tx, amount: -3300, account: "Card" }]);
    expect((await api.request("/retail/orders/nope/transactions")).status).toBe(404);
    expect((await command({ type: "matchOrder", orderId: order.id, transactionId: tx, version: found[0].version + 1 })).status).toBe(409);
    expect((await command({ type: "matchOrder", orderId: order.id, transactionId: tx, version: found[0].version })).status).toBe(200);
    expect(L.transactionDetail(tx)!.order).toMatchObject({ state: "suggested" });
  });
});

describe("what an upload is held to", () => {
  const header = ORDERS.split("\n")[0];
  const refused = async (name: string, body: string, status = 400) => {
    const r = await upload(name, body);
    expect(r.status).toBe(status);
    return ((await r.json()) as any).error as string;
  };

  it("refuses a file over 100 MB, an order CSV over 30 MB, and one order with too many rows or refunds", async () => {
    const big = await api.request("/retail/import?name=x.zip", { method: "POST", body: new Uint8Array(100 * 1024 * 1024 + 1) });
    expect(big.status).toBe(413);
    expect(await refused("orders.csv", `${header}\n${"x".repeat(31 * 1024 * 1024)}`)).toContain("far larger");
    expect(await refused("orders.csv", `${header}\n${ORDERS.split("\n")[1]}\n`.concat(`${ORDERS.split("\n")[1]}\n`.repeat(1_000)))).toContain("far larger");
    const refunds = `order id,refund amount,refund date\n${"112-1,1.00,2026-03-09\n".repeat(101)}`;
    expect(await refused("refunds.csv", refunds)).toContain("far larger");
  });

  it("takes an order listed twice as one", async () => {
    const body = `${ORDERS}${ORDERS.split("\n")[1]}\n`;
    expect(((await (await upload("orders.csv", body)).json()) as any).added).toBe(1);
  });

  it("takes six files in an upload, and keeps the last five uploads", async () => {
    const file = (i: number) => `${header}\n113-${i},,Lamp;,Sam Sample,2026-03-02,30.00,0,,,0,,\n`;
    const start = async (i: number) => ((await (await upload("o.csv", file(i))).json()) as any).token as string;
    const token = await start(0);
    for (let i = 1; i < 6; i++) expect((await upload("o.csv", file(i), `&add=${token}`)).status).toBe(200);
    expect((await upload("o.csv", file(6), `&add=${token}`)).status).toBe(400);
    for (let i = 7; i < 12; i++) await start(i);
    expect((await api.request(`/retail/import/${token}/commit`, { method: "POST" })).status).toBe(404);
  });
});
