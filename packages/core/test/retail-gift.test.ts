import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDbRaw } from "../src/db.ts";
import { findOrderTransactions, importRetailOrders, Ledger, listRetailOrders, openDb, q, type RetailOrder } from "../src/index.ts";
import { migrate } from "../src/migrate.ts";
import { MIGRATIONS } from "../src/migrations.ts";

const order = (over: Partial<RetailOrder> = {}): RetailOrder => ({
  orderRef: "112-1", date: "2026-03-02", total: 3000, tax: 0, shipping: 0, giftCard: null, refunded: 0, digital: false, cancelled: false,
  items: [{ name: "Lamp", quantity: 1, amount: 2000, total: null }, { name: "Ruler", quantity: 1, amount: 1000, total: null }], raw: [{ "order id": "112-1" }], ...over,
});

function setup() {
  const l = new Ledger(openDb(":memory:"));
  const { id: account } = l.execute({ type: "createAccount", name: "Card", accountType: "credit" }).result as { id: string };
  let n = 0;
  const bank = (amount: number, description = "AMAZON MKTPL") => {
    const externalId = String(++n);
    l.importBatch({ source: "test", accounts: [{ accountId: account, transactions: [{ externalId, date: "2026-03-04", amount, description, pending: false }] }] });
    return q.get(l.db, "SELECT transaction_id AS id FROM imported_records WHERE external_id = ?", externalId)!.id as string;
  };
  const load = (over: Partial<RetailOrder> = {}) => importRetailOrders(l, { retailer: "amazon", orders: [order(over)], refunds: [] });
  const listed = () => listRetailOrders(l.db)[0];
  const gift = (amount: number | null, version = listed().version) => l.execute({ type: "setOrderGiftCard", orderId: listed().id, amount, version });
  return { l, bank, load, listed, gift };
}

const charges = (l: Ledger) => q.all(l.db, "SELECT state, amount, transaction_id FROM retail_charges WHERE state != 'dismissed' ORDER BY rowid");

describe("what a gift card paid, as the user says it", () => {
  it("paid in full: nothing is looked for, a guess is let go, and one undo brings it back", () => {
    const s = setup();
    s.load({ giftCard: 0 });
    const row = s.bank(-3000);
    expect(charges(s.l)).toEqual([{ state: "suggested", amount: -3000, transaction_id: row }]);
    const { actionId } = s.gift(3000);
    expect(charges(s.l)).toEqual([]);
    expect(s.l.listProposals().filter((p) => p.transactionId === row)).toEqual([]);
    expect(s.listed()).toMatchObject({ status: "matched", paidByGiftCard: true, giftCard: 3000, cardPart: 0 });
    expect(() => s.l.execute({ type: "matchOrder", orderId: s.listed().id, transactionId: row, version: s.l.getTransaction(row)!.version })).toThrow("gift card");
    s.l.execute({ type: "undoAction", actionId });
    expect(charges(s.l)).toEqual([{ state: "suggested", amount: -3000, transaction_id: row }]);
    expect(s.listed()).toMatchObject({ paidByGiftCard: false, giftCardByUser: null });
  });

  it("paid in part: the smaller charge is matched and offered", () => {
    const s = setup();
    s.load();
    const row = s.bank(-2200);
    s.gift(800);
    expect(charges(s.l)).toEqual([{ state: "suggested", amount: -2200, transaction_id: row }]);
    expect(findOrderTransactions(s.l.db, s.listed().id)[0]?.transactionId).toBe(row);
    expect(s.listed()).toMatchObject({ cardPart: 2200, paidByGiftCard: false, status: "open" });
    s.gift(null);
    expect(charges(s.l)).toEqual([]);
  });

  it("stands over later imports, zero over the file's figure too, and never leaves the card less than nothing", () => {
    const s = setup();
    s.load({ giftCard: 500 });
    s.gift(0);
    s.load({ giftCard: 500, raw: [{ "order id": "112-1", again: "1" }] });
    expect(s.listed()).toMatchObject({ giftCard: 0, cardPart: 3000 });
    s.gift(null);
    expect(s.listed()).toMatchObject({ giftCard: 500, cardPart: 2500 });
    s.gift(3000);
    s.load({ total: 2000, giftCard: 500 });
    expect(s.listed()).toMatchObject({ total: 2000, giftCard: 3000, cardPart: 0, paidByGiftCard: true });
  });

  it("takes only zero to the total, a current version, and an order with no charge attached", () => {
    const s = setup();
    s.load();
    for (const bad of [-1, 3001, 10.5]) expect(() => s.gift(bad)).toThrow("Enter an amount");
    expect(() => s.gift(100, 99)).toThrow("changed");
    const row = s.bank(-3000, "CORNER SHOP");
    s.l.execute({ type: "matchOrder", orderId: s.listed().id, transactionId: row, version: s.l.getTransaction(row)!.version });
    expect(() => s.gift(100)).toThrow("Not this order");
  });

  it("on a pasted order with no total, leaves the store's card figure alone, and takes any amount when that is nothing", () => {
    const s = setup();
    s.load({ total: null, cardTotal: 2500 });
    const row = s.bank(-2500);
    expect(() => s.gift(500)).toThrow("total isn't known");
    expect(s.listed()).toMatchObject({ canSayGiftCard: false, cardPart: 2500 });
    expect(charges(s.l)).toEqual([{ state: "suggested", amount: -2500, transaction_id: row }]);
    const none = setup();
    none.load({ total: null, cardTotal: 0 });
    none.gift(3000);
    expect(none.listed()).toMatchObject({ canSayGiftCard: true, paidByGiftCard: true, status: "matched" });
  });

  it("stands over the store's listed card payments, keeping its refunds", () => {
    const s = setup();
    const entry = (amount: number, paidWith: "card" | "gift_card") => ({ orderRef: "112-1", date: "2026-03-03", amount, paidWith });
    s.load({ giftCard: 0 });
    importRetailOrders(s.l, { retailer: "amazon", orders: [], refunds: [], entries: [entry(-3000, "card"), entry(1000, "gift_card")] });
    s.bank(-3000);
    const small = s.bank(-2200);
    s.gift(3000);
    expect(charges(s.l)).toEqual([]);
    s.gift(800);
    expect(charges(s.l)).toEqual([{ state: "suggested", amount: -2200, transaction_id: small }]);
  });

  it("undone after a sync, leaves the guesses as the order then stands", () => {
    const s = setup();
    s.load({ giftCard: 0 });
    const full = s.gift(3000);
    const row = s.bank(-3000);
    expect(charges(s.l)).toEqual([]);
    s.l.execute({ type: "undoAction", actionId: full.actionId });
    expect(charges(s.l)).toEqual([{ state: "suggested", amount: -3000, transaction_id: row }]);
    const part = s.gift(800);
    const small = s.bank(-2200);
    expect(charges(s.l)).toEqual([{ state: "suggested", amount: -2200, transaction_id: small }]);
    s.l.execute({ type: "undoAction", actionId: part.actionId });
    expect(charges(s.l)).toEqual([{ state: "suggested", amount: -3000, transaction_id: row }]);
  });

  it("isn't put back by an undo or redo under a charge attached since", () => {
    const s = setup();
    s.load();
    const row = s.bank(-3000, "CORNER SHOP");
    const set = s.gift(3000);
    const undone = s.l.execute({ type: "undoAction", actionId: set.actionId });
    s.l.execute({ type: "matchOrder", orderId: s.listed().id, transactionId: row, version: s.l.getTransaction(row)!.version });
    expect(() => s.l.execute({ type: "undoAction", actionId: undone.actionId })).toThrow("Not this order");
    expect(s.listed()).toMatchObject({ giftCardByUser: null, paidByGiftCard: false });
  });

  it("keeps a listed payment that is only part of the card's part, with a new figure or the same one", () => {
    for (const said of [800, 0]) {
      const s = setup();
      s.load({ giftCard: 0 });
      importRetailOrders(s.l, { retailer: "amazon", orders: [], refunds: [], entries: [{ orderRef: "112-1", date: "2026-03-03", amount: -1400, paidWith: "card" }] });
      const row = s.bank(-1400);
      s.gift(said);
      expect(charges(s.l)).toEqual([{ state: "suggested", amount: -1400, transaction_id: row }]);
    }
  });

  it("isn't left over a charge an undo or redo brings back", () => {
    const s = setup();
    s.load();
    const row = s.bank(-3000, "CORNER SHOP");
    const hand = s.l.execute({ type: "matchOrder", orderId: s.listed().id, transactionId: row, version: s.l.getTransaction(row)!.version });
    const off = s.l.execute({ type: "undoAction", actionId: hand.actionId });
    s.gift(3000);
    expect(() => s.l.execute({ type: "undoAction", actionId: off.actionId })).toThrow("gift card paid all");
    expect(charges(s.l)).toEqual([]);
  });

  it("doesn't count an order as paid once a later copy shows the card paid some of it", () => {
    const s = setup();
    s.load({ total: null, cardTotal: 0 });
    s.gift(3000);
    s.load({ total: null, cardTotal: 2500, raw: [{ "order id": "112-1", again: "1" }] });
    expect(s.listed()).toMatchObject({ paidByGiftCard: false, canSayGiftCard: true });
    s.gift(null);
    expect(s.listed().giftCardByUser).toBeNull();
  });

  it("is added by a migration to a database that already has orders", () => {
    const path = join(mkdtempSync(join(tmpdir(), "gmoney-gift-")), "ledger.db");
    const db = openDbRaw(path);
    migrate(db, MIGRATIONS.filter((m) => m.version <= 30), { env: {}, channel: "release", path });
    db.exec("INSERT INTO retail_orders (id, retailer, order_ref, date, total, gift_card, created_at, updated_at) VALUES ('o', 'amazon', '111-1', '2026-03-02', 300, 100, '', '')");
    migrate(db, MIGRATIONS, { env: {}, channel: "release", path });
    expect(db.prepare("SELECT gift_card, gift_card_user FROM retail_orders").all()).toEqual([{ gift_card: 100, gift_card_user: null }]);
    db.close();
  });
});
