import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, type ImportTx } from "../src/index.ts";

let L: Ledger;
let chk: string;
let card: string;
const account = (name: string, type: string) => (L.execute({ type: "createAccount", name, accountType: type } as any).result as any).id as string;
const tx = (externalId: string, date: string, amount: number, description: string): ImportTx => ({ externalId, date, amount, description, pending: false });
const sync = (accountId: string, rows: ImportTx[], source = "test:bank") => L.importBatch({ source, accounts: [{ accountId, transactions: rows }] });
const one = (accountId: string, description: string) => L.listTransactions({ accountId }).find((t) => t.bank_description === description)!;
const cardPayment = () => one(card, "PAYMENT THANK YOU");
const uncategorized = () => L.transactionCounts().uncategorized;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  chk = account("Riverbend Checking", "checking");
  card = account("Harbor Card", "credit");
});

describe("before history", () => {
  const payCard = () => sync(card, [tx("c1", "2026-09-01", 50000, "PAYMENT THANK YOU")]);
  const laterChecking = (date = "2026-10-01") => sync(chk, [tx("k1", date, -1200, "CORNER CAFE")]);

  it("is marked when every account it could pair with starts too late", () => {
    payCard();
    // No bank account has any history yet: it waits.
    expect(cardPayment().transfer_state).toBe("awaiting");
    expect(L.reviewCounts().awaitingTransfers).toBe(1);
    laterChecking();
    expect(cardPayment().transfer_state).toBe("before_history");
    expect(L.reviewCounts().awaitingTransfers).toBe(0);
    expect(uncategorized()).toBe(1); // only the café
    expect(L.listTransactions({ show: "transfers" }).map((t) => t.id)).toEqual([cardPayment().id]);
    expect(L.summary({}).totals.inflow).toBe(0);
  });

  it("is not marked while the earliest row is still within the pairing window", () => {
    payCard();
    laterChecking("2026-09-08"); // 7 days later: could still be the other side's neighbour
    expect(cardPayment().transfer_state).toBe("awaiting");
  });

  it("ignores starting balances, and accounts the row couldn't pair with", () => {
    payCard();
    const other = account("Other Card", "credit");
    sync(other, [tx("o1", "2026-11-01", -100, "BOOKSHOP")]);
    L.importBatch({ source: "test:bank", accounts: [{ accountId: chk, transactions: [], balance: 100000, balanceDate: "2026-12-01" }] });
    expect(cardPayment().transfer_state).toBe("awaiting");
  });

  it("goes by the cards for a payment leaving a bank account", () => {
    const sav = account("Riverstone Savings", "savings");
    sync(sav, [tx("s1", "2026-01-01", 100, "INTEREST")]);
    sync(chk, [tx("k0", "2026-09-01", -50000, "HARBOR CARD AUTOPAY")]);
    sync(card, [tx("c2", "2026-10-15", -900, "BOOKSHOP")]);
    expect(one(chk, "HARBOR CARD AUTOPAY").transfer_state).toBe("before_history");
  });

  it("still pairs when older history arrives, and is marked again when that import is undone", () => {
    payCard();
    laterChecking();
    const older = sync(chk, [tx("k2", "2026-09-01", -50000, "HARBOR CARD AUTOPAY")], "file:csv");
    expect(cardPayment().transfer_state === "suggested" || cardPayment().transfer_peer_id).toBeTruthy();
    L.execute({ type: "undoBatch", batchId: older.batchId });
    expect(cardPayment().transfer_peer_id).toBeNull();
    expect(cardPayment().transfer_state).toBe("before_history");
  });

  it("is recomputed when an account is deleted or changes type", () => {
    payCard();
    laterChecking();
    const a = L.listAccounts().find((x) => x.id === chk)!;
    L.execute({ type: "updateAccount", id: chk, version: a.version, accountType: "investment" } as any);
    expect(cardPayment().transfer_state).toBe("awaiting");
  });

  it("leaves money sent to a person waiting, so totals leave it out until the user says what it was", () => {
    sync(chk, [tx("v1", "2026-09-01", -5000, "VENMO TRANSFER"), tx("z1", "2026-09-02", -2000, "ZELLE TRANSFER TO SAM")]);
    sync(card, [tx("c9", "2026-10-15", -900, "BOOKSHOP")]);
    expect(L.listTransactions({ accountId: chk }).map((t) => t.transfer_state)).toEqual(["awaiting", "awaiting"]);
    expect(L.summary({}).totals.outflow).toBe(900);
    expect(L.summary({}, { includeTransfers: true }).totals.outflow).toBe(7900);
  });

  it("comes back when the only account it could pair with is deleted", () => {
    payCard();
    laterChecking();
    const a = L.listAccounts().find((x) => x.id === chk)!;
    L.execute({ type: "deleteAccount", id: chk, version: a.version, confirm: a.name } as any);
    expect(cardPayment().transfer_state).toBe("awaiting");
  });

  it("splitting a row marked by hand counts it as spending", () => {
    sync(chk, [tx("x1", "2026-09-01", -5000, "ONLINE TRANSFER")]);
    let t = one(chk, "ONLINE TRANSFER");
    L.execute({ type: "setTransferWait", id: t.id, version: t.version, until: "history" });
    t = one(chk, "ONLINE TRANSFER");
    const [a, b] = L.listCategories().filter((c) => c.role == null);
    L.execute({ type: "split", id: t.id, version: t.version, splits: [{ categoryId: a.id, amount: -2000 }, { categoryId: b.id, amount: -3000 }] });
    expect(one(chk, "ONLINE TRANSFER").transfer_state).toBe("declined");
    expect(L.summary({}).totals.outflow).toBe(5000);
  });

  it("a rule doesn't put a category on a row marked by hand", () => {
    sync(chk, [tx("x1", "2026-09-01", -5000, "ONLINE TRANSFER")]);
    const t = one(chk, "ONLINE TRANSFER");
    L.execute({ type: "setTransferWait", id: t.id, version: t.version, until: "history" });
    L.execute({ type: "createRule", pattern: "ONLINE TRANSFER", categoryId: L.listCategories()[0].id } as any);
    expect(one(chk, "ONLINE TRANSFER")).toMatchObject({ transfer_state: "before_history", category_id: null });
  });

  it("an approval given before 'not in gmoney yet' doesn't answer the wait", () => {
    sync(card, [tx("c1", "2026-09-01", 50000, "PAYMENT THANK YOU")]);
    L.execute({ type: "createRule", pattern: "PAYMENT THANK YOU", categoryId: L.listCategories()[0].id } as any);
    L.execute({ type: "approve", id: cardPayment().id, version: cardPayment().version });
    L.execute({ type: "setTransferWait", id: cardPayment().id, version: cardPayment().version, until: "account" });
    sync(chk, [tx("k1", "2026-09-01", -50000, "WITHDRAWAL")]);
    L.execute({ type: "rejectSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
    expect(cardPayment().transfer_state).toBe("expected");
  });

  it("a rule that reached a marked row while a pair was suggested is taken off again", () => {
    sync(card, [tx("c1", "2026-09-01", 50000, "PAYMENT THANK YOU")]);
    const rule = (pattern: string) => L.execute({ type: "createRule", pattern, categoryId: L.listCategories()[0].id } as any);
    const t = cardPayment();
    L.execute({ type: "setTransferWait", id: t.id, version: t.version, until: "history" });
    sync(chk, [tx("k1", "2026-09-01", -50000, "WITHDRAWAL")]);
    rule("PAYMENT THANK YOU");
    L.execute({ type: "rejectSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
    expect(cardPayment()).toMatchObject({ transfer_state: "before_history", category_id: null });
  });

  it.each(["categorize", "split"])("an answer replaced by %s doesn't come back", (how) => {
    sync(card, [tx("c1", "2026-09-01", 50000, "PAYMENT THANK YOU")]);
    let t = cardPayment();
    L.execute({ type: "setTransferWait", id: t.id, version: t.version, until: "history" });
    t = cardPayment();
    const [a, b] = L.listCategories();
    if (how === "split") L.execute({ type: "split", id: t.id, version: t.version, splits: [{ categoryId: a.id, amount: 20000 }, { categoryId: b.id, amount: 30000 }] });
    else L.execute({ type: "categorize", id: t.id, version: t.version, categoryId: a.id });
    t = cardPayment();
    const other = account("Riverstone Savings", "savings");
    L.execute({ type: "markTransfer", id: t.id, version: t.version, accountId: other });
    L.execute({ type: "deleteAccount", id: other, version: L.listAccounts().find((x) => x.id === other)!.version, confirm: "Riverstone Savings" });
    expect(cardPayment().transfer_state).toBe("expected");
  });

  it("choosing a category takes it out of the transfers", () => {
    payCard();
    laterChecking();
    const t = cardPayment();
    L.execute({ type: "categorize", id: t.id, version: t.version, categoryId: L.listCategories()[0].id });
    expect(cardPayment().transfer_state).toBe("declined");
  });
});

describe("what the user says about a waiting row", () => {
  it("'the other account isn't in gmoney yet' wins over the automatic mark, and undoes", () => {
    sync(card, [tx("c1", "2026-09-01", 50000, "PAYMENT THANK YOU")]);
    sync(chk, [tx("k1", "2026-10-01", -1200, "CORNER CAFE")]);
    const t = cardPayment();
    L.execute({ type: "setTransferWait", id: t.id, version: t.version, until: "account" }, "user:a", "act1");
    expect(cardPayment().transfer_state).toBe("expected");
    expect(L.reviewCounts().awaitingTransfers).toBe(1);
    expect(L.transactionDetail(t.id)!.history.at(-1)).toMatchObject({ kind: "transfer_expected" });
    L.execute({ type: "undoAction", actionId: "act1" }, "user:a");
    expect(cardPayment().transfer_state).toBe("before_history");
  });

  it("'older than that account's history' stays, and still pairs", () => {
    sync(card, [tx("c1", "2026-09-01", 50000, "PAYMENT THANK YOU")]);
    const t = cardPayment();
    expect(() => L.execute({ type: "setTransferWait", id: t.id, version: t.version - 1, until: "history" })).toThrow();
    L.execute({ type: "setTransferWait", id: t.id, version: t.version, until: "history" });
    expect(cardPayment().transfer_state).toBe("before_history");
    sync(chk, [tx("k1", "2026-09-01", -50000, "HARBOR CARD AUTOPAY")]);
    expect(cardPayment().transfer_state === "suggested" || cardPayment().transfer_peer_id).toBeTruthy();
  });

  describe.each([
    ["account", "expected"],
    ["history", "before_history"],
  ] as const)("said '%s'", (until, state) => {
    const said = () => {
      sync(card, [tx("c1", "2026-09-01", 50000, "PAYMENT THANK YOU")]);
      const t = cardPayment();
      L.execute({ type: "setTransferWait", id: t.id, version: t.version, until });
    };
    const pairUp = () => sync(chk, [tx("k1", "2026-09-01", -50000, "WITHDRAWAL")], "file:csv");

    it("is kept when a suggested pair is turned down", () => {
      said();
      pairUp();
      expect(cardPayment().transfer_state).toBe("suggested");
      L.execute({ type: "rejectSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
      expect(cardPayment().transfer_state).toBe(state);
    });

    it("gives way to a category chosen while the pair was suggested", () => {
      said();
      pairUp();
      const t = cardPayment();
      L.execute({ type: "categorize", id: t.id, version: t.version, categoryId: L.listCategories()[0].id });
      L.execute({ type: "rejectSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
      expect(cardPayment().transfer_state).toBe("declined");
    });

    it("never takes off a category the user approved", () => {
      said();
      pairUp();
      const category = L.listCategories()[0].id;
      L.execute({ type: "createRule", pattern: "PAYMENT THANK YOU", categoryId: category } as any);
      L.execute({ type: "approve", id: cardPayment().id, version: cardPayment().version });
      L.execute({ type: "rejectSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
      // Marked before history, the guess can only have arrived with the pair; waiting for an account, it proves nothing.
      expect(cardPayment()).toMatchObject({ transfer_state: until === "history" ? "declined" : "expected", category_id: category, approved: true });
    });

    it("is kept when the import that suggested a pair is undone", () => {
      said();
      L.execute({ type: "undoBatch", batchId: pairUp().batchId });
      expect(cardPayment().transfer_state).toBe(state);
    });

    it("is kept when the account on the other end is deleted", () => {
      said();
      pairUp();
      L.execute({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
      const a = L.listAccounts().find((x) => x.id === chk)!;
      L.execute({ type: "deleteAccount", id: chk, version: a.version, confirm: a.name } as any);
      expect(cardPayment().transfer_state).toBe(state);
    });

    it("is dropped once the user unlinks the pair", () => {
      said();
      pairUp();
      L.execute({ type: "acceptSuggestion", suggestionId: L.reviewQueue().suggestions[0].id });
      L.execute({ type: "unlinkTransfer", id: cardPayment().id });
      expect(cardPayment().transfer_state).toBe("none");
    });
  });

  it("'not a transfer' covers rows of the payee in any waiting state", () => {
    sync(chk, [tx("v1", "2026-11-01", -2000, "VENMO TRANSFER 1001"), tx("v2", "2026-11-08", -3500, "VENMO TRANSFER 1002")]);
    const [a, b] = L.listTransactions({ accountId: chk });
    L.execute({ type: "setTransferWait", id: b.id, version: b.version, until: "account" });
    L.execute({ type: "notTransfer", id: a.id, version: a.version });
    expect(L.listTransactions({ accountId: chk }).map((t) => t.transfer_state)).toEqual(["declined", "declined"]);
  });
});

describe("finding the other side", () => {
  let sav: string;
  let brok: string;
  beforeEach(() => {
    sav = account("Northwind Savings", "savings");
    brok = account("Northwind Brokerage", "investment");
    sync(chk, [tx("k1", "2026-12-03", -100000, "EXTERNAL TRANSFER TO HARBOR")]);
    sync(sav, [tx("s1", "2026-12-20", 100000, "ACH DEPOSIT RIVERBEND CU")]);
    sync(brok, [tx("b1", "2026-12-16", 98500, "INCOMING WIRE")]);
  });
  const row = () => one(chk, "EXTERNAL TRANSFER TO HARBOR");

  it("lists equal amounts first, then near ones with the difference", () => {
    expect(L.transferCandidates(row().id, { days: 7, within: 2500 })).toEqual([]);
    const found = L.transferCandidates(row().id, { days: 30, within: 2500 });
    expect(found.map((c) => [c.account, c.difference])).toEqual([["Northwind Savings", 0], ["Northwind Brokerage", -1500]]);
    expect(found[0].reasons).toEqual(["17 days later", "mentions Riverbend"]);
    expect(found[1].reasons).toContain("tracking-only account");
    expect(L.transferCandidates(row().id, { days: 30, within: 2500, accountId: brok }).map((c) => c.account)).toEqual(["Northwind Brokerage"]);
  });

  it("links only equal amounts, with the versions shown, and remembers the pair", () => {
    const [same, near] = L.transferCandidates(row().id, { days: 30, within: 2500 });
    const t = row();
    expect(() => L.execute({ type: "linkTransfer", id: t.id, version: t.version, otherId: near.id, otherVersion: near.version })).toThrow(/equal and opposite/);
    expect(() => L.execute({ type: "linkTransfer", id: t.id, version: t.version, otherId: same.id, otherVersion: same.version - 1 })).toThrow(/changed/i);
    L.execute({ type: "linkTransfer", id: t.id, version: t.version, otherId: same.id, otherVersion: same.version }, "user:a", "link");
    expect(row().transfer_peer_id).toBe(same.id);
    sync(chk, [tx("k2", "2027-01-03", -5000, "EXTERNAL TRANSFER TO HARBOR")]);
    sync(sav, [tx("s2", "2027-01-05", 5000, "DEPOSIT")]);
    expect(L.listTransactions({ accountId: chk }).find((x) => x.amount === -5000)!.transfer_account).toBe("Northwind Savings");
  });

  it("linking frees the row an open question pointed at", () => {
    sync(sav, [tx("s9", "2026-12-04", 100000, "TRANSFER FROM CHK")]);
    const asked = one(sav, "TRANSFER FROM CHK");
    expect(asked.transfer_state).toBe("suggested");
    const other = one(sav, "ACH DEPOSIT RIVERBEND CU");
    const t = row();
    L.execute({ type: "linkTransfer", id: t.id, version: t.version, otherId: other.id, otherVersion: other.version });
    expect(one(sav, "TRANSFER FROM CHK").transfer_state).toBe("awaiting");
    expect(L.reviewQueue().suggestions).toEqual([]);
  });

  it("won't link a starting balance or an unresolved reconciled row", () => {
    const other = one(sav, "ACH DEPOSIT RIVERBEND CU");
    const t = row();
    L.db.prepare("UPDATE transactions SET needs_review = 'reconciled_changed' WHERE id = ?").run(other.id);
    expect(() => L.execute({ type: "linkTransfer", id: t.id, otherId: other.id })).toThrow(/bank change/);
    L.db.prepare("UPDATE transactions SET needs_review = NULL, is_starting_balance = 1 WHERE id = ?").run(other.id);
    expect(() => L.execute({ type: "linkTransfer", id: t.id, otherId: other.id })).toThrow(/starting balance/);
  });

  it("linking drops a split, and Undo restores it", () => {
    const t = row();
    const same = L.transferCandidates(t.id, { days: 30, within: 0 })[0];
    const cats = L.listCategories();
    const other = L.listTransactions({ accountId: sav })[0];
    L.execute({ type: "split", id: other.id, version: other.version, splits: [{ categoryId: cats[0].id, amount: 40000 }, { categoryId: cats[1].id, amount: 60000 }] });
    const split = L.listTransactions({ accountId: sav })[0];
    L.execute({ type: "linkTransfer", id: t.id, version: t.version, otherId: same.id, otherVersion: split.version }, "user:a", "link");
    expect(L.listTransactions({ accountId: sav })[0].splits).toEqual([]);
    L.execute({ type: "undoAction", actionId: "link" }, "user:a");
    expect(L.listTransactions({ accountId: sav })[0].splits).toHaveLength(2);
    expect(row().transfer_peer_id).toBeNull();
  });
});
