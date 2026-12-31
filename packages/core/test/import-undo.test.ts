import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type ImportTx } from "../src/index.ts";

const BANK = -50000;
let L: Ledger;
let card: string;
let checking: string;

type R = [id: string, date: string, amount: number, description: string];
const GROCER: R = ["g", "2026-12-01", -4200, "GROCER"];
const CAFE: R = ["c", "2026-12-05", -700, "CAFE"];
const PAYMENT: R = ["p", "2026-12-03", 9000, "PAYMENT THANK YOU"];
const PINE: R = ["m", "2026-11-20", -1500, "PINE MARKET"];

const rows = (source: string, list: R[]): ImportTx[] => list.map(([id, date, amount, description]) => ({ externalId: source.includes("csv") ? null : `${source}${id}`, date, amount, description, pending: false }));
/** Import into the card; `test:bank` also says what the balance is. */
const imp = (source: string, list: R[], accountId = card) =>
  L.importBatch({
    source,
    accounts: [{ accountId, transactions: rows(source, list), ...(source === "test:bank" && accountId === card ? { window: { start: "2026-11-27", end: "2026-12-15" }, balance: BANK, balanceDate: "2026-12-15" } : {}) }],
  }).batchId;
const sync = (...list: R[]) => imp("test:bank", list.length ? list : [CAFE]);
const file = (...list: R[]) => imp("file:ofx:a", list.length ? list : [GROCER]);
const undo = (batchId: string) => L.execute({ type: "undoBatch", batchId }).result as { kept: number };
const posted = () => (L.listAccounts() as any[]).find((a) => a.id === card).posted_balance as number;
const rest = () => L.listTransactions({ accountId: card }).filter((t) => !t.is_starting_balance);
const grocers = () => rest().filter((t) => t.bank_description === "GROCER");

function setup() {
  L = new Ledger(openDb(":memory:"));
  card = (L.execute({ type: "createAccount", name: "Harbor Card", accountType: "credit" }).result as any).id;
  checking = (L.execute({ type: "createAccount", name: "Everyday", accountType: "checking" }).result as any).id;
}
beforeEach(setup);

describe("undoing a bank or file import", () => {
  it.each([
    ["a changed amount", ["g", "2026-12-01", -4500, "GROCER"] as R, BANK - 300],
    ["a changed date", ["g", "2026-12-02", -4200, "GROCER"] as R, BANK],
  ])("keeps one row when it is imported again and then corrected: %s", (_, corrected, total) => {
    const f = file();
    sync();
    undo(f);
    file();
    file(corrected);
    expect(grocers()).toHaveLength(1);
    expect(posted()).toBe(total);
  });

  it.each(["file first", "bank first"])("leaves no row behind when both imports that report it are undone, %s", (order) => {
    const f = file();
    const s = sync(GROCER);
    for (const b of order === "file first" ? [f, s] : [s, f]) undo(b);
    expect(rest()).toHaveLength(0);
    expect(posted()).toBe(0);
    sync(GROCER);
    expect(grocers()).toHaveLength(1);
    file();
    expect(grocers()).toHaveLength(1);
    expect(posted()).toBe(BANK);
  });

  it("gives a row split off the undone one its place in the starting balance", () => {
    const f = file();
    const s = sync(GROCER, CAFE);
    const record = L.transactionDetail(grocers()[0].id)!.records.find((r) => r.source === "test:bank")!;
    L.execute({ type: "unmatch", recordId: record.id });
    undo(f);
    expect(grocers()).toHaveLength(1);
    expect(posted()).toBe(BANK);
    file();
    expect(posted()).toBe(BANK);
    void s;
  });

  it("keeps the row a person separated from a match when the import that made it had been undone", () => {
    const f = file();
    const g = grocers()[0];
    L.execute({ type: "setMemo", id: g.id, version: g.version, memo: "kept" });
    undo(f);
    sync(GROCER);
    const record = L.transactionDetail(g.id)!.records.find((r) => r.source === "file:ofx:a")!;
    L.execute({ type: "unmatch", recordId: record.id });
    undo(file());
    expect(grocers()).toHaveLength(2);
  });

  it("keeps an edited row, and importing again doesn't add a second", () => {
    const f = file();
    sync();
    const g = grocers()[0];
    L.execute({ type: "setMemo", id: g.id, version: g.version, memo: "kept" });
    expect(undo(f).kept).toBe(1);
    expect(posted()).toBe(BANK);
    file();
    expect(grocers()).toHaveLength(1);
    expect(posted()).toBe(BANK);
  });

  it("counts a row that was undone before the bank's first balance as new money when it returns", () => {
    undo(file());
    sync();
    expect(posted()).toBe(BANK);
    file();
    expect(posted()).toBe(BANK - 4200);
  });

  it("takes a corrected amount after another source brought the row back and was undone", () => {
    const f = file();
    sync();
    undo(f);
    const other = imp("file:csv:b", [GROCER]);
    expect(posted()).toBe(BANK);
    undo(other);
    file(["g", "2026-12-01", -4500, "GROCER"]);
    expect(grocers()).toHaveLength(1);
    expect(posted()).toBe(BANK - 300);
  });

  it("unlocks a hand-typed row whose match was undone", () => {
    L.execute({ type: "addTransaction", accountId: card, date: "2026-12-01", amount: -4200, payee: "Grocer" });
    undo(file());
    const t = rest()[0];
    expect(t.hand_entered).toBe(true);
    L.execute({ type: "editManualTransaction", id: t.id, version: t.version, amount: -4300 });
    L.execute({ type: "deleteManualTransaction", id: t.id, version: rest()[0].version });
    expect(rest()).toHaveLength(0);
  });

  it("refuses to undo a merge once the merged row's import is undone", () => {
    sync(GROCER);
    const f = imp("file:csv:b", [["x", "2026-11-25", -4200, "GROCER STORE 12"]]);
    const copy = rest().find((t) => t.date === "2026-11-25")!;
    const first = grocers()[0];
    L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, created_at) VALUES ('d1', 'duplicate', ?, ?, 0.8, '2026-12-12')").run(copy.id, first.id);
    const merge = L.execute({ type: "acceptSuggestion", suggestionId: "d1" });
    undo(f);
    expect(() => L.execute({ type: "undoAction", actionId: merge.actionId })).toThrow(/changed/i);
    expect(rest()).toHaveLength(1);
  });

  const recordOf = (source: string) => L.transactionDetail(grocers()[0].id)!.records.find((r) => r.source === source)!.id;

  it("refuses to undo a split once that would strand the charge", () => {
    file();
    const s = sync(GROCER, CAFE);
    const split = L.execute({ type: "unmatch", recordId: recordOf("file:ofx:a") });
    undo(s);
    expect(() => L.execute({ type: "undoAction", actionId: split.actionId })).toThrow(/changed/i);
    expect(grocers()).toHaveLength(1);
  });

  it("can't split off a record whose import was undone", () => {
    const f = file();
    sync(GROCER, CAFE);
    const record = recordOf("file:ofx:a");
    undo(f);
    expect(() => L.execute({ type: "unmatch", recordId: record })).toThrow(/not found/i);
    expect(grocers()).toHaveLength(1);
  });

  it("refuses to undo a merge that would hand back a copy with no import behind it", () => {
    file();
    const s = sync(GROCER, CAFE);
    L.execute({ type: "unmatch", recordId: recordOf("file:ofx:a") });
    const fromFile = grocers().find((t) => L.transactionDetail(t.id)!.records.some((r) => r.source === "file:ofx:a"))!;
    const fromBank = grocers().find((t) => t.id !== fromFile.id)!;
    L.db.prepare("INSERT INTO match_suggestions (id, kind, transaction_id, other_transaction_id, score, created_at) VALUES ('d1', 'duplicate', ?, ?, 0.8, '2026-12-12')").run(fromFile.id, fromBank.id);
    const merge = L.execute({ type: "acceptSuggestion", suggestionId: "d1" });
    undo(s);
    expect(() => L.execute({ type: "undoAction", actionId: merge.actionId })).toThrow(/changed/i);
    expect(grocers()).toHaveLength(1);
  });

  it("leaves another source's correction alone when the same file is imported again", () => {
    const v = imp("file:csv:b", [GROCER]);
    sync(["g", "2026-12-02", -4200, "GROCER"], CAFE);
    sync(["g", "2026-12-02", -4500, "GROCER"], CAFE);
    undo(v);
    const total = posted();
    imp("file:csv:b", [GROCER]);
    expect(grocers().map((t) => [t.date, t.amount])).toEqual([["2026-12-02", -4500]]);
    expect(posted()).toBe(total);
  });

  it("applies a file's own correction to the row another source kept", () => {
    const f = file();
    sync(GROCER, CAFE);
    undo(f);
    file(["g", "2026-12-01", -4500, "GROCER"]);
    expect(grocers().map((t) => t.amount)).toEqual([-4500]);
    expect(posted()).toBe(BANK - 300);
  });

  it.each(["ids", "no ids"])("keeps a row a later import of the file reports, once the edit that kept it is undone (%s)", (kind) => {
    const source = kind === "ids" ? "file:ofx:a" : "file:csv:b";
    const a = imp(source, [GROCER]);
    const g = grocers()[0];
    const memo = L.execute({ type: "setMemo", id: g.id, version: g.version, memo: "kept" });
    undo(a);
    imp(source, [GROCER]);
    L.execute({ type: "undoAction", actionId: memo.actionId });
    undo(sync(GROCER, CAFE));
    expect(grocers()).toHaveLength(1);
  });

  it("doesn't let a file's pending copy take back a row another source posted", () => {
    const pending = (amount: number) => L.importBatch({ source: "file:ofx:a", accounts: [{ accountId: card, transactions: [{ externalId: "g", date: "2026-12-01", amount, description: "GROCER", pending: true }] }] }).batchId;
    const a = pending(-4200);
    sync(GROCER, CAFE);
    sync(["g", "2026-12-01", -4500, "GROCER"], CAFE);
    undo(a);
    pending(-4300);
    expect(grocers().map((t) => [t.pending, t.amount])).toEqual([[false, -4500]]);
  });

  it("still learns that a description covers two payees from a row brought back", () => {
    const D = "PINE STAND 12";
    const one = () => file(["1", "2026-12-01", -1100, D]);
    const at = (amount: number) => rest().find((t) => t.amount === amount)!;
    const name = (amount: number, payee: string) => L.execute({ type: "setPayee", id: at(amount).id, version: at(amount).version, payee });
    const first = one();
    sync(["2", "2026-12-03", -2200, D], ["3", "2026-12-05", -3300, D]);
    const category = L.db.prepare("SELECT id FROM categories WHERE role IS NULL AND parent_id IS NOT NULL LIMIT 1").get() as { id: string };
    const old = at(-3300).payee!;
    L.execute({ type: "categorize", id: at(-3300).id, version: at(-3300).version, categoryId: category.id });
    L.execute({ type: "approve", id: at(-3300).id, version: at(-3300).version });
    undo(first);
    name(-2200, "Pine Orchard");
    one();
    name(-1100, old);
    expect(L.db.prepare("SELECT 1 FROM payee_aliases WHERE split_at IS NOT NULL").get()).toBeTruthy();
  });

  it.each([
    ["a payee", "00012345 SPRINGFIELD IL", "Corner Market", "00012345 SPRINGFIELD IL"],
    ["an ATM withdrawal", "WITHDRAWAL 0042 MAIN ST ATM", "ATM Withdrawal", "MAIN ST 0042"],
  ])("doesn't name a row from a bank record that was undone: %s", (_, description, payee, again) => {
    const bank = L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: [{ externalId: "p", date: "2026-12-01", amount: -1500, description, pending: false, raw: { payee } }] }] }).batchId;
    undo(bank);
    imp("file:csv:b", [["p", "2026-12-01", -1500, again]]);
    L.refreshWaiting();
    expect(rest().map((t) => t.payee)).not.toContain(payee);
  });

  it("says a row brought back was downloaded, with the payee it has now", () => {
    const f = file();
    undo(f);
    file();
    const history = L.transactionDetail(grocers()[0].id)!.history;
    expect(history.filter((e) => e.kind === "downloaded")).toHaveLength(2);
    expect(L.db.prepare("SELECT json_extract(data, '$.payee_id') AS p FROM events WHERE type = 'transaction.reimported'").get()).toEqual({ p: grocers()[0].payee_id });
  });

  it("holds through random mixes of import, undo, import again and split", () => {
    let seed = 1;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const all = [GROCER, CAFE, PAYMENT, PINE];
    const bad: string[] = [];
    for (let n = 0; n < 250 && !bad.length; n++) {
      setup();
      seed = n * 7919 + 13;
      for (let i = 0; i < 5; i++) rnd();
      imp("test:chk", [["k", "2026-12-03", -9000, "PAYMENT TO HARBOR CARD"]], checking);
      const live: { id: string; source: string; list: R[] }[] = [];
      const log: string[] = [];
      let split = false;
      const shape = () => JSON.stringify(rest().map((t) => `${t.date} ${t.amount} ${t.bank_description}`).sort());
      const has = (sql: string) => !!L.db.prepare(sql).get();
      const fail = (what: string) => bad.push(`${what} after ${log.join("; ")}`);
      const check = () => {
        if (has("SELECT 1 FROM transactions t WHERE deleted = 0 AND manual = 0 AND is_starting_balance = 0 AND NOT EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = t.id AND gone = 0)")) fail("row without record");
        if (has("SELECT 1 FROM imported_records r JOIN transactions t ON t.id = r.transaction_id WHERE r.gone = 0 AND t.deleted = 1")) fail("record on hidden row");
        if (has("SELECT 1 FROM transactions t JOIN transactions p ON p.id = t.transfer_peer_id WHERE t.deleted = 0 AND (p.deleted = 1 OR p.transfer_peer_id IS NOT t.id)")) fail("half link");
        if (has("SELECT 1 FROM transactions t WHERE deleted = 0 AND transfer_state = 'suggested' AND NOT EXISTS (SELECT 1 FROM match_suggestions s WHERE status = 'open' AND kind = 'transfer' AND t.id IN (transaction_id, other_transaction_id))")) fail("half suggestion");
        if (split) return;
        for (const b of all) {
          const found = rest().filter((t) => t.bank_description === b[3]).length;
          const want = live.some((l) => l.list.includes(b)) ? 1 : 0;
          if (found !== want) fail(`${found} of ${b[3]}, not ${want}`);
        }
      };
      const undoOne = () => {
        const [u] = live.splice(Math.floor(rnd() * live.length), 1);
        log.push(`undo ${u.source}`);
        undo(u.id);
        return u;
      };
      for (let i = 0; i < 7; i++) {
        const r = rnd();
        if (r < 0.55 || !live.length) {
          const source = ["test:bank", "file:ofx:a", "file:csv:b"][Math.floor(rnd() * 3)];
          const list = source === "test:bank" ? all.slice(0, 3) : all.filter(() => rnd() < 0.7);
          if (live.some((l) => l.source === source)) continue;
          log.push(`${source} ${list.map((x) => x[0]).join("")}`);
          live.push({ id: imp(source, list), source, list });
        } else if (r < 0.65) {
          const rec = L.db.prepare("SELECT r.id FROM imported_records r WHERE gone = 0 AND (SELECT COUNT(*) FROM imported_records x WHERE x.transaction_id = r.transaction_id AND x.gone = 0) > 1").get() as { id: string } | undefined;
          if (!rec) continue;
          split = true;
          log.push("split");
          L.execute({ type: "unmatch", recordId: rec.id });
        } else {
          const before = [posted(), shape()];
          const u = undoOne();
          check();
          if (rnd() < 0.6) {
            log.push(`again ${u.source}`);
            live.push({ ...u, id: imp(u.source, u.list) });
            if (!split && (posted() !== before[0] || shape() !== before[1])) fail("undo and again differ");
          }
        }
        check();
      }
      while (live.length) {
        undoOne();
        check();
      }
      if (posted() !== 0) fail(`total ${posted()} with everything undone`);
    }
    expect(bad).toEqual([]);
  }, 60_000);
});

describe("undoing a file that had a pending purchase posted", () => {
  const BOUGHT = "2026-12-12";
  const POSTED = "2026-12-14";
  // The bank's balance counts the purchase once it has posted.
  const feed = (id: string, date: string, pending: boolean, source = "test:bank") =>
    L.importBatch({
      source,
      accounts: [{ accountId: card, transactions: [{ externalId: id, date, amount: -4200, description: "GROCER", pending }], window: { start: "2026-11-27", end: "2026-12-15" }, balance: pending ? BANK : BANK - 4200, balanceDate: "2026-12-15" }],
    });
  const load = () => imp("file:ofx:a", [["g", POSTED, -4200, "GROCER"]]);

  it("leaves the row posted, with the bank's posted date, when the bank has reported it posted too", () => {
    feed("pend", BOUGHT, true);
    const f = load();
    feed("post", POSTED, false);
    undo(f);
    expect(grocers()).toMatchObject([{ pending: false, cleared: "cleared", date: POSTED }]);
    expect(posted()).toBe(BANK - 4200);
    feed("post", POSTED, false);
    expect(grocers()).toMatchObject([{ pending: false, cleared: "cleared", date: POSTED }]);
    expect(posted()).toBe(BANK - 4200);
  });

  it("puts the row back to pending when the bank has only reported it pending", () => {
    feed("pend", BOUGHT, true);
    undo(load());
    expect(grocers()).toMatchObject([{ pending: true, cleared: "uncleared", date: BOUGHT }]);
    expect(posted()).toBe(BANK);
  });

  it("leaves the row as it was when a sync that posted it again is undone at once", () => {
    load();
    feed("pend", "2026-12-13", true);
    const before = grocers();
    expect(before).toMatchObject([{ pending: true, date: "2026-12-13" }]);
    undo(feed("post", POSTED, false).batchId);
    expect(grocers()).toMatchObject([{ pending: true, date: "2026-12-13", cleared: before[0].cleared }]);
  });

  const EARLY = "2026-12-09";

  it("posts the row when a second connection of the bank brings its posted copy again, after both its imports were undone", () => {
    // Far enough before the posting that only the record itself, not the dates, ties the two together.
    feed("pend", EARLY, true);
    const first = feed("pend", POSTED, false);
    // The bank connected again: the same purchase, already posted, under another source.
    const second = feed("pend", POSTED, false, "test:bank2");
    undo(second.batchId);
    undo(first.batchId);
    expect(grocers()).toMatchObject([{ pending: true, date: EARLY }]);
    feed("pend", POSTED, false, "test:bank2");
    expect(grocers()).toMatchObject([{ pending: false, cleared: "cleared", date: POSTED }]);
    expect(posted()).toBe(BANK - 4200);
  });
});

describe("a transfer question about a pending row that a sync leaves out", () => {
  const OUT = "ONLINE TRANSFER TO SAVINGS";
  const IN = "ONLINE TRANSFER FROM CHECKING";
  let savings: string;
  let dining: string;
  beforeEach(() => {
    savings = (L.execute({ type: "createAccount", name: "Rainy Day", accountType: "savings" }).result as any).id;
    dining = (L.execute({ type: "createCategory", name: "Dining", parentId: null }).result as any).id;
  });
  const t = (externalId: string, date: string, amount: number, description: string, pending = false): ImportTx => ({ externalId, date, amount, description, pending });
  const feed = (accountId: string, ...transactions: ImportTx[]) =>
    L.importBatch({ source: "test:bank", accounts: [{ accountId, transactions, window: { start: "2026-02-01", end: "2026-03-31" } }] }).batchId;
  const OTHER = t("c", "2026-03-04", -50000, OUT);
  const PENDING = t("a", "2026-03-02", -50000, OUT, true);
  const sync = () => feed(checking, OTHER, PENDING);
  const open = () => q.all(L.db, "SELECT transaction_id, other_transaction_id FROM match_suggestions WHERE status = 'open' AND kind = 'transfer'");
  const idOf = (externalId: string) => q.get(L.db, "SELECT transaction_id AS id FROM imported_records WHERE external_id = ?", externalId)!.id as string;
  const read = (externalId: string) => q.get(L.db, "SELECT deleted, pending, transfer_state, category_id, category_source, approved FROM transactions WHERE id = ?", idOf(externalId))!;
  const stuck = () =>
    q.all(L.db, "SELECT id FROM transactions t WHERE deleted = 0 AND transfer_state = 'suggested' AND NOT EXISTS (SELECT 1 FROM match_suggestions s WHERE s.status = 'open' AND s.kind = 'transfer' AND t.id IN (s.transaction_id, s.other_transaction_id))");

  function asked() {
    sync();
    feed(savings, t("b", "2026-03-02", 50000, IN));
    expect(open()).toHaveLength(1);
    expect(read("a").transfer_state).toBe("suggested");
  }

  it("doesn't leave the row stuck as suggested when the feed reports it again", () => {
    asked();
    feed(checking, OTHER);
    feed(checking, OTHER, { ...PENDING, date: "2026-03-03", pending: false });
    expect(read("a")).toMatchObject({ deleted: 0 });
    expect(stuck()).toEqual([]);
  });

  it("doesn't leave the row stuck as suggested when that sync is undone at once", () => {
    asked();
    undo(feed(checking, OTHER));
    expect(read("a")).toMatchObject({ deleted: 0, pending: 1 });
    expect(stuck()).toEqual([]);
    feed(checking, OTHER, { ...PENDING, date: "2026-03-03", pending: false });
    expect(stuck()).toEqual([]);
  });

  it("frees a side that an older import left asked about, when the question can't be asked again", () => {
    asked();
    // The other side is asked about with the next row instead, so the old question can't come back.
    const s = feed(checking, OTHER);
    // As imports ran before: the row that went away stayed marked, with no event saying otherwise.
    q.run(L.db, "DELETE FROM events WHERE type = 'transfer.state_reset' AND entity_id = ?", idOf("a"));
    q.run(L.db, "UPDATE transactions SET transfer_state = 'suggested' WHERE id = ?", idOf("a"));
    undo(s);
    expect(read("a")).toMatchObject({ deleted: 0 });
    expect(stuck()).toEqual([]);
  });

  it.each(["a guessed", "a picked"])("puts everything back when the other side was approved with %s category", (how) => {
    if (how === "a guessed") L.execute({ type: "createRule", pattern: "ACME", categoryId: dining });
    feed(savings, t("b", "2026-03-02", 5000, "ACME PAYROLL"));
    feed(checking, { ...PENDING, amount: -5000 });
    expect(open()).toHaveLength(1);
    const b = q.get(L.db, "SELECT id, version FROM transactions WHERE id = ?", idOf("b"))!;
    if (how === "a guessed") L.execute({ type: "approve", id: b.id as string, version: b.version as number });
    else {
      L.execute({ type: "categorize", id: b.id as string, version: b.version as number, categoryId: dining });
      L.execute({ type: "approve", id: b.id as string, version: b.version as number + 1 });
    }
    expect(read("b")).toMatchObject({ approved: 1, category_id: dining, transfer_state: "suggested" });
    const before = [read("a"), read("b"), open()];
    undo(feed(checking));
    expect([read("a"), read("b"), open()]).toEqual(before);
  });
});

describe("what a later import has said again", () => {
  const GROCER_POSTED = { externalId: "post", amount: -4800, description: "GROCER", pending: false };
  const feed = (externalId: string, date: string, amount: number, pending: boolean, balance = BANK) =>
    L.importBatch({
      source: "test:bank",
      accounts: [{ accountId: card, transactions: [{ externalId, date, amount, description: "GROCER", pending }], window: { start: "2026-11-27", end: "2026-12-15" }, balance, balanceDate: "2026-12-15" }],
    });
  const loadOn = (source: string, date: string, amount: number, description = "GROCER") => L.importBatch({ source, accounts: [{ accountId: card, transactions: [{ externalId: source.includes("csv") ? null : "F", date, amount, description, pending: false }] }] }).batchId;
  const row = () => q.get(L.db, "SELECT date, amount, pending, approved, changed_by_bank, needs_review FROM transactions WHERE deleted = 0 AND is_starting_balance = 0")!;

  it.each(["whole", "split"])("keeps a tip and its mark when a file has said it too and the sync is undone, %s", (how) => {
    feed("pend", "2026-12-10", -4000, true);
    const t = grocers()[0];
    if (how === "whole") L.execute({ type: "approve", id: t.id, version: t.version });
    else {
      const id = (name: string) => (L.execute({ type: "createCategory", name, parentId: null }).result as any).id;
      L.execute({ type: "split", id: t.id, version: t.version, splits: [{ categoryId: id("Food"), amount: -3000 }, { categoryId: id("Home"), amount: -1000 }] });
    }
    const s = L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: [{ ...GROCER_POSTED, date: "2026-12-12" }], window: { start: "2026-11-27", end: "2026-12-15" } }] }).batchId;
    loadOn("file:ofx:a", "2026-12-12", -4800);
    const before = row();
    expect(before).toMatchObject({ pending: 0, amount: -4800 });
    if (how === "whole") expect(before.changed_by_bank).toBe(1);
    else expect(before.needs_review).toBe("split_mismatch");
    undo(s);
    expect(row()).toEqual(before);
  });

  it("doesn't take a purchase day from a file that joined later", () => {
    feed("pend", "2026-12-10", -4200, true);
    const f = loadOn("file:ofx:a", "2026-12-13", -4200);
    feed("post", "2026-12-14", -4200, false);
    loadOn("file:csv:a", "2026-12-10", -4200);
    expect(rest()).toHaveLength(1);
    undo(f);
    expect(row()).toMatchObject({ pending: 0, date: "2026-12-14" });
  });

  const pend = () => feed("pend", "2026-12-10", -4200, true);
  const csv = () => loadOn("file:csv:a", "2026-12-12", -4200);
  const post = () => feed("post", "2026-12-12", -4200, false, BANK - 4200);
  // The bank's balance counts the purchase once it has posted.
  const oneRowAtTheBanks = () => {
    expect(rest()).toHaveLength(1);
    expect(row()).toMatchObject({ pending: 0, date: "2026-12-12" });
    expect(posted()).toBe(BANK - 4200);
  };

  it.each(["first file first", "second file first"])("goes back to pending when both files that posted it are undone, %s", (order) => {
    pend();
    const before = row();
    const files = [loadOn("file:ofx:a", "2026-12-12", -4200), csv()];
    for (const f of order === "first file first" ? files : files.reverse()) undo(f);
    expect(row()).toEqual(before);
    post();
    oneRowAtTheBanks();
  });

  it("stays posted until the last of three files that say so is undone", () => {
    pend();
    const before = row();
    const files = [loadOn("file:ofx:a", "2026-12-12", -4200), csv(), loadOn("file:ofx:b", "2026-12-12", -4200)];
    for (const f of files.slice(0, 2)) {
      undo(f);
      expect(row()).toMatchObject({ pending: 0, date: "2026-12-12" });
    }
    undo(files[2]);
    expect(row()).toEqual(before);
  });

  // The same file loaded again with another text changes the record the first load owns.
  const withTextAgain = () => [csv(), loadOn("file:ofx:a", "2026-12-12", -4200), loadOn("file:ofx:a", "2026-12-12", -4200, "GROCER MAIN ST")];

  it("hands a change to a file that has its own record of it, not to one that reread another's", () => {
    pend();
    const [c, first] = withTextAgain();
    undo(c);
    undo(first);
    post();
    oneRowAtTheBanks();
  });

  it("doesn't hand a change to a file that has been undone", () => {
    feed("post", "2026-12-12", -4200, false);
    loadOn("file:ofx:a", "2026-12-12", -4200);
    feed("post", "2026-12-12", -4300, false);
    const back = feed("post", "2026-12-12", -4200, false).batchId;
    // Only this reload has touched the file's record since, and it is undone first.
    const again = loadOn("file:ofx:a", "2026-12-12", -4200, "GROCER MAIN ST");
    undo(again);
    undo(back);
    expect(rest()).toHaveLength(1);
    expect(row()).toMatchObject({ amount: -4300 });
  });

  it("stays posted when the syncs that posted and then corrected it are undone, and a later one said it again", () => {
    // The bank keeps one id from pending through posted, so every sync writes the same record.
    const again = (amount: number) => feed("pend", "2026-12-12", amount, false).batchId;
    pend();
    const first = again(-4200);
    const corrected = again(-4500);
    undo(first);
    again(-4500);
    undo(corrected);
    expect(rest()).toHaveLength(1);
    expect(row()).toMatchObject({ pending: 0, date: "2026-12-12", amount: -4500 });
  });

  it.each([[-4200, -4500], [-4500, -4200]])("stays posted when a file and then the sync that corrected it are undone, and an earlier sync said it too: %i, then %i", (said, corrected) => {
    // The sync's record holds the correction until it is put back: what the earlier sync said is in its own event.
    const again = (amount: number) => feed("pend", "2026-12-12", amount, false).batchId;
    pend();
    const f = loadOn("file:ofx:a", "2026-12-12", said);
    again(said);
    const s = again(corrected);
    undo(f);
    undo(s);
    expect(rest()).toHaveLength(1);
    expect(row()).toMatchObject({ pending: 0, date: "2026-12-12", amount: said });
  });

  it("stays posted when the bank posts it under a new id, then the old one posts too, a file repeats the first and both first syncs are undone", () => {
    const first = pend().batchId;
    const s = feed("post", "2026-12-12", -4200, false).batchId;
    feed("pend", "2026-12-12", -4500, false);
    loadOn("file:ofx:a", "2026-12-12", -4200);
    undo(first);
    undo(s);
    expect(rest()).toHaveLength(1);
    expect(row()).toMatchObject({ pending: 0, date: "2026-12-12", amount: -4500 });
  });

  it("takes changes back newest first, those handed on to a file among them", () => {
    loadOn("file:ofx:a", "2026-12-12", -4300);
    const lower = loadOn("file:ofx:a", "2026-12-12", -4200);
    const back = loadOn("file:ofx:a", "2026-12-12", -4300);
    undo(lower);
    undo(back);
    expect(rest()).toHaveLength(1);
    expect(row()).toMatchObject({ amount: -4300 });
  });

  it("takes a corrected amount back once the files that said it are both undone", () => {
    loadOn("file:ofx:a", "2026-12-12", -4200);
    const before = row();
    const corrected = loadOn("file:ofx:a", "2026-12-12", -4300);
    const again = loadOn("file:csv:a", "2026-12-12", -4300);
    undo(corrected);
    expect(row()).toMatchObject({ amount: -4300 });
    undo(again);
    expect(row()).toMatchObject({ date: before.date, amount: -4200 });
    expect(rest()).toHaveLength(1);
  });

  it("puts a transfer's side back to pending when both files that posted it are undone", () => {
    const savings = (L.execute({ type: "createAccount", name: "Rainy Day", accountType: "savings" }).result as any).id;
    const chk = (externalId: string, date: string, pending: boolean) =>
      L.importBatch({ source: "test:bank", accounts: [{ accountId: checking, transactions: [{ externalId, date, amount: -50000, description: "ONLINE TRANSFER TO SAVINGS", pending }], window: { start: "2026-11-27", end: "2026-12-15" } }] });
    chk("pend", "2026-12-10", true);
    imp("test:bank", [["b", "2026-12-12", 50000, "ONLINE TRANSFER FROM CHECKING"]], savings);
    const files = ["file:ofx:a", "file:csv:a"].map((source) => imp(source, [["F", "2026-12-12", -50000, "ONLINE TRANSFER TO SAVINGS"]], checking));
    const s = q.get(L.db, "SELECT id FROM match_suggestions WHERE status = 'open' AND kind = 'transfer'");
    if (s) L.execute({ type: "acceptSuggestion", suggestionId: s.id as string });
    for (const f of files) undo(f);
    const side = () => L.listTransactions({ accountId: checking }).filter((t) => !t.is_starting_balance);
    expect(side()).toMatchObject([{ pending: true, date: "2026-12-10" }]);
    chk("post", "2026-12-12", false);
    expect(side()).toMatchObject([{ pending: false, date: "2026-12-12" }]);
    expect(L.listTransactions({ accountId: savings }).filter((t) => !t.is_starting_balance)).toHaveLength(1);
  });

  it("doesn't count a person's merge, taken back, as the bank saying it again", () => {
    loadOn("file:csv:a", "2026-12-17", -4200);
    pend();
    // The bank posts it under the id it was pending with.
    const s = feed("pend", "2026-12-12", -4200, false, BANK - 4200).batchId;
    const question = q.get(L.db, "SELECT id FROM match_suggestions WHERE status = 'open' AND kind = 'duplicate'")!;
    const merge = L.execute({ type: "acceptSuggestion", suggestionId: question.id as string });
    L.execute({ type: "undoAction", actionId: merge.actionId! });
    undo(s);
    expect(rest().map((t) => [t.pending, t.date]).sort()).toEqual([[false, "2026-12-17"], [true, "2026-12-10"]]);
  });

  it("doesn't take a change handed to another import for a person's when a history is undone", () => {
    const groceries = () => L.listCategories().find((c) => c.name === "Groceries")!.id;
    pend();
    const s = post().batchId;
    csv();
    const history = L.importHistory({
      origin: "ynab",
      leftovers: "leave",
      accounts: [{ accountId: card, rows: [{ date: "2026-12-12", amount: -4200, payee: "Grocer", memo: null, cleared: "cleared", category: { text: "Food", id: groceries() }, raw: { account: "Harbor Card", lines: [] } }] }],
    }).batchId;
    expect(rest()).toMatchObject([{ category_id: groceries() }]);
    undo(s);
    undo(history);
    expect(rest()).toMatchObject([{ category_id: null }]);
  });

  it("undoes a sync that changed a row whose account was deleted since", () => {
    feed("pend", "2026-12-10", -4000, true);
    const s = feed("post", "2026-12-12", -4000, false).batchId;
    const account = (L.listAccounts() as any[]).find((a) => a.id === card);
    L.execute({ type: "deleteAccount", id: card, version: account.version, confirm: account.name });
    undo(s);
    expect(rest()).toHaveLength(0);
  });
});

describe("undoing around a sync that brought new ids for the same rows", () => {
  const send = (ids: string) =>
    L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: rows("test:bank", [GROCER, CAFE]).map((r) => ({ ...r, externalId: ids + r.externalId })), window: { start: "2026-11-27", end: "2026-12-15" }, balance: BANK, balanceDate: "2026-12-15" }] }).batchId;
  const state = () => [posted(), rest().map((t) => `${t.date} ${t.amount}`).sort()];

  /** What is there after undoing one of two syncs, and after one more sync with either set of ids. */
  function play(second: string, undone: 0 | 1) {
    setup();
    const batches = [send("a"), send(second)];
    undo(batches[undone]!);
    const after = state();
    send(second);
    const again = state();
    send("a");
    return [after, again, state()];
  }

  it.each([["the sync that brought them", 1], ["the first sync", 0]] as const)("leaves what it would have left without the change: %s", (_, undone) => {
    expect(play("b", undone)).toEqual(play("a", undone));
    expect(rest()).toHaveLength(2);
  });
});

describe("ids a bank changed, around an undone import", () => {
  const send = (...ids: string[]) =>
    L.importBatch({ source: "test:bank", accounts: [{ accountId: card, transactions: ids.map((externalId) => ({ externalId, date: "2026-12-05", amount: -650, description: "CORNER CAFE 0042", pending: false })), window: { start: "2026-11-27", end: "2026-12-15" } }] }).batchId;
  const ids = () => q.all(L.db, "SELECT external_id FROM imported_records WHERE gone = 0 ORDER BY 1").map((r) => r.external_id);

  it("counts an undone id as known when the bank sends it again", () => {
    undo(send("a1"));
    send("b1");
    expect(() => send("a1")).not.toThrow();
    expect(rest()).toHaveLength(1);
  });

  it("leaves the new id when the sync that brought it is undone, though both ids are in use by then", () => {
    send("a1");
    const renaming = send("b1");
    send("a1", "b1");
    expect(() => undo(renaming)).not.toThrow();
    expect(ids()).toEqual(["a1", "b1"]);
  });

  it("lets an edit be undone on a row whose import was undone and whose id changed since", () => {
    const first = send("a1");
    const row = rest()[0]!;
    const edit = L.execute({ type: "setMemo", id: row.id, version: row.version, memo: "mine" });
    undo(first);
    send("b1");
    expect(() => L.execute({ type: "undoAction", actionId: edit.actionId })).not.toThrow();
    expect(rest()).toMatchObject([{ id: row.id }]);
  });

  it("doesn't give the new id to a record of an undone import", () => {
    const first = send("a1");
    L.importBatch({ source: "file:csv:a", accounts: [{ accountId: card, transactions: [{ externalId: null, date: "2026-12-05", amount: -650, description: "CORNER CAFE 0042", pending: false }] }] });
    undo(first);
    send("b1");
    expect(q.all(L.db, "SELECT external_id, gone FROM imported_records WHERE external_id IS NOT NULL ORDER BY 1")).toEqual([{ external_id: "a1", gone: 1 }, { external_id: "b1", gone: 0 }]);
    expect(rest()).toHaveLength(1);
  });
});
