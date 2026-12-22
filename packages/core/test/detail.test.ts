import { beforeEach, describe, expect, it } from "vitest";
import { CommandError, ConflictError, Ledger, openDb, type HistoryEntry, type ImportTx } from "../src/index.ts";

const SRC = "test:bank";
let L: Ledger;
let chk: string;

const tx = (p: Partial<ImportTx> & { externalId: string | null; amount: number; description: string; date: string }): ImportTx => ({ pending: false, ...p });
const sync = (rows: ImportTx[], opts: { source?: string; label?: string; window?: { start: string; end: string } } = {}) =>
  L.importBatch({ source: opts.source ?? SRC, label: opts.label, accounts: [{ accountId: chk, transactions: rows, window: opts.window }] });
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const row = (amount: number) => L.listTransactions({ accountId: chk, includeDeleted: true }).find((t) => t.amount === amount)!;
const detail = (id: string) => L.transactionDetail(id)!;
const kinds = (h: HistoryEntry[]) => h.map((e) => e.kind);
const cmd = (c: any, id: string, extra: object = {}) => L.execute({ ...c, id, version: L.getTransaction(id)!.version, ...extra });

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  chk = (L.execute({ type: "createAccount", name: "Checking", last4: "1234" }).result as any).id;
});

describe("transaction detail history", () => {
  it("tells a pending row that posted, was renamed, categorized and approved", () => {
    sync([tx({ externalId: "p1", date: "2026-11-01", amount: -1250, description: "LUNA TAQUERIA", pending: true })]);
    sync([tx({ externalId: "p1", date: "2026-11-01", amount: -1250, description: "LUNA TAQUERIA PORTLAND OR" })]);
    const id = row(-1250).id;
    cmd({ type: "setPayee", payee: "Luna Tacos" }, id);
    cmd({ type: "categorize", categoryId: cat("Dining Out") }, id);
    cmd({ type: "approve" }, id);
    const h = detail(id).history;
    expect(kinds(h)).toEqual(["downloaded", "payee_named", "posted", "payee_set", "categorized", "approved"]);
    expect(h[0]).toMatchObject({ kind: "downloaded", pending: true, description: "LUNA TAQUERIA", amount: -1250, sourceLabel: "test:bank", by: "gmoney" });
    expect(h[1]).toMatchObject({ payee: "Luna Taqueria", how: "name" });
    expect(h[2]).toMatchObject({ kind: "posted", description: "LUNA TAQUERIA PORTLAND OR" });
    expect(h.map((e) => e.by)).toEqual(["gmoney", "gmoney", "gmoney", "you", "you", "you"]);
    expect(h[4]).toMatchObject({ category: "Everyday › Dining Out" });
    expect(h.map((e) => e.seq)).toEqual([...h.map((e) => e.seq)].sort((a, b) => a - b));
  });

  it("shows commands run by a signed-in user (actor user:<id>) as you", () => {
    sync([tx({ externalId: "u1", date: "2026-11-01", amount: -700, description: "CORNER CAFE" })]);
    const id = row(-700).id;
    L.execute({ type: "approve", id, version: L.getTransaction(id)!.version }, "user:3f2a");
    L.execute({ type: "categorize", id, version: L.getTransaction(id)!.version, categoryId: cat("Dining Out") }, "user:3f2a");
    const h = detail(id).history;
    expect(h.slice(-2).map((e) => e.by)).toEqual(["you", "you"]);
    expect(h.slice(-2).map((e) => e.userId)).toEqual(["3f2a", "3f2a"]);
    expect(h[0]).toMatchObject({ userId: null });
  });

  it("says which rule named the payee and set the category, and when the category came from history", () => {
    L.execute({ type: "createRule", pattern: "BLUE BOTTLE", categoryId: cat("Coffee"), payee: "Blue Bottle Coffee" });
    sync([tx({ externalId: "a", date: "2026-11-01", amount: -500, description: "SQ *BLUE BOTTLE #1 OAKLAND CA" })]);
    const h = detail(row(-500).id).history;
    expect(h[1]).toMatchObject({ kind: "payee_named", payee: "Blue Bottle Coffee", how: "rule", rulePattern: "BLUE BOTTLE" });
    expect(h[2]).toMatchObject({ kind: "category_guessed", category: "Everyday › Coffee", how: "rule", rulePattern: "BLUE BOTTLE" });

    // History: two approved rows in one category, then a third arrives.
    sync([tx({ externalId: "g1", date: "2026-11-02", amount: -3100, description: "GREEN GROCER" }), tx({ externalId: "g2", date: "2026-11-03", amount: -3200, description: "GREEN GROCER" })]);
    for (const a of [-3100, -3200]) {
      cmd({ type: "categorize", categoryId: cat("Groceries") }, row(a).id);
      cmd({ type: "approve" }, row(a).id);
    }
    sync([tx({ externalId: "g3", date: "2026-11-04", amount: -3300, description: "GREEN GROCER" })]);
    const g = detail(row(-3300).id).history;
    expect(g[2]).toMatchObject({ kind: "category_guessed", category: "Everyday › Groceries", how: "history" });
    expect((g[2] as any).rulePattern).toBeUndefined();
  });

  it("says a category was guessed by Glen from similar approved rows, with the count", () => {
    for (let i = 0; i < 12; i++) {
      sync([tx({ externalId: `c${i}`, date: "2026-10-01", amount: -400 - i, description: `BEAN THERE COFFEE ${i}` })]);
      cmd({ type: "categorize", categoryId: cat("Coffee") }, row(-400 - i).id);
      cmd({ type: "approve" }, row(-400 - i).id);
    }
    for (let i = 0; i < 20; i++) {
      sync([tx({ externalId: `g${i}`, date: "2026-10-02", amount: -5000 - i, description: `GREEN GROCER ${i}` })]);
      cmd({ type: "categorize", categoryId: cat("Groceries") }, row(-5000 - i).id);
      cmd({ type: "approve" }, row(-5000 - i).id);
    }
    sync([tx({ externalId: "n1", date: "2026-11-04", amount: -450, description: "SQ *HILLTOP COFFEE 0412" })]);
    const g = detail(row(-450).id).history.find((e) => e.kind === "category_guessed") as any;
    expect(g).toMatchObject({ category: "Everyday › Coffee", how: "similar", similarCount: 12 });
  });

  it("says who started a file import, while the rows stay the bank's", () => {
    L.importBatch({ source: "file:ofx:x", label: "x.ofx", startedBy: "user:3f2a", accounts: [{ accountId: chk, transactions: [tx({ externalId: "f1", date: "2026-11-01", amount: -900, description: "CAFE" })] }] });
    expect(detail(row(-900).id).history[0]).toMatchObject({ kind: "downloaded", startedBy: "user:3f2a", by: "gmoney", userId: null });
  });

  it("adds a matched entry and a second record when a file import matches the row", () => {
    sync([tx({ externalId: "s1", date: "2026-11-05", amount: -4200, description: "CORNER MARKET" })]);
    sync([tx({ externalId: null, date: "2026-11-05", amount: -4200, description: "CORNER MARKET" })], { source: `file:ofx:${chk}`, label: "summit-dec.qfx" });
    const d = detail(row(-4200).id);
    expect(d.records).toHaveLength(2);
    expect(d.records[1].sourceLabel).toBe("OFX file summit-dec.qfx");
    expect(d.records[0].source).toBe(SRC);
    const m = d.history.find((e) => e.kind === "matched")!;
    expect(m).toMatchObject({ kind: "matched", sourceLabel: "OFX file summit-dec.qfx" });
    expect(["fingerprint", "auto"]).toContain((m as any).how);
  });

  it("shows a pending row replaced by its posted row as one posted entry", () => {
    const win = { start: "2026-11-01", end: "2026-11-10" };
    sync([tx({ externalId: "h1", date: "2026-11-03", amount: -8000, description: "ACME HOTEL RESERVATION", pending: true })], { window: win });
    const s = sync([tx({ externalId: "h2", date: "2026-11-04", amount: -5000, description: "ACME HOTEL" })], { window: win });
    expect(s.autoMatched).toBe(1);
    const live = L.listTransactions({ accountId: chk });
    expect(live).toHaveLength(1);
    const d = detail(live[0].id);
    expect(d.records.map((r) => r.matchKind)).toEqual(["new", "pending-replaced"]);
    expect(kinds(d.history)).toContain("posted");
    expect(kinds(d.history)).not.toContain("merged");
    expect(kinds(d.history).filter((k) => k === "posted")).toHaveLength(1);
    // The merged-away row points at the one that kept its place.
    const gone = L.listTransactions({ accountId: chk, includeDeleted: true }).find((t) => t.deleted)!;
    expect(detail(gone.id).mergedInto).toBe(live[0].id);
  });

  it("rebuilds the first values of an older import from recorded data, and not when its batch was undone", () => {
    const s = sync([tx({ externalId: "o1", date: "2026-11-06", amount: -900, description: "OLD STYLE CAFE" })]);
    const id = row(-900).id;
    // Make the event look like an older one: no new keys.
    const old = L.db.prepare("SELECT seq, data FROM events WHERE type = 'transaction.imported' AND entity_id = ?").get(id) as any;
    const data = JSON.parse(old.data);
    const older = { accountId: data.accountId, amount: data.amount, date: data.date, undo: data.undo };
    L.db.prepare("UPDATE events SET data = ? WHERE seq = ?").run(JSON.stringify(older), old.seq);
    cmd({ type: "setPayee", payee: "Old Cafe" }, id);
    cmd({ type: "categorize", categoryId: cat("Coffee") }, id);
    const h = detail(id).history;
    expect(h[0]).toMatchObject({ kind: "downloaded", description: "OLD STYLE CAFE", pending: false, amount: -900 });
    expect(h[1]).toMatchObject({ kind: "payee_named", payee: "Old Style Cafe" });
    expect((h[1] as any).how).toBeUndefined();
    expect(kinds(h).filter((k) => k === "category_guessed")).toHaveLength(0);

    // Undone batch: the rebuild is skipped. Use a row nobody touched.
    sync([tx({ externalId: "o2", date: "2026-11-07", amount: -700, description: "UNDONE DINER" })]);
    const batch = L.listBatches(1)[0].id;
    const id2 = row(-700).id;
    const e2 = L.db.prepare("SELECT seq, data FROM events WHERE type = 'transaction.imported' AND entity_id = ?").get(id2) as any;
    const d2 = JSON.parse(e2.data);
    L.db.prepare("UPDATE events SET data = ? WHERE seq = ?").run(JSON.stringify({ accountId: d2.accountId, amount: d2.amount, date: d2.date, undo: d2.undo }), e2.seq);
    L.execute({ type: "undoBatch", batchId: batch });
    const h2 = detail(id2).history;
    expect(kinds(h2)).toEqual(["downloaded", "import_undone"]);
    expect(Object.keys(h2[0]).sort()).toEqual(["at", "by", "kind", "seq", "sourceLabel", "userId", "via"]);
    expect(s.created).toBe(1);
  });

  it("gives a manual row only added_by_you and no records, and a starting balance its adjustments", () => {
    const m = L.execute({ type: "addTransaction", accountId: chk, date: "2026-11-08", amount: -1500, payee: "Farmers Stand" }).result as any;
    const d = detail(m.id);
    expect(kinds(d.history)).toEqual(["added_by_you"]);
    expect(d.records).toEqual([]);
    expect(d.history[0].by).toBe("you");

    const acct = (L.execute({ type: "createAccount", name: "Card" }).result as any).id;
    L.importBatch({
      source: SRC,
      accounts: [{ accountId: acct, transactions: [tx({ externalId: "n1", date: "2026-11-10", amount: -1000, description: "NEWER" })], window: { start: "2026-11-09", end: "2026-11-12" }, balance: -5000, balanceDate: "2026-11-12" }],
    });
    L.importBatch({ source: SRC, accounts: [{ accountId: acct, transactions: [tx({ externalId: "n0", date: "2026-11-01", amount: -300, description: "OLDER ONE" })] }] });
    const sb = L.listTransactions({ accountId: acct }).find((t) => t.is_starting_balance)!;
    const h = detail(sb.id).history;
    expect(kinds(h)).toEqual(["starting_balance", "starting_balance_adjusted"]);
    expect(h[1]).toMatchObject({ delta: -300, date: "2026-11-01" });
  });

  it("leaves out events that aren't part of the story", () => {
    sync([tx({ externalId: "k1", date: "2026-11-09", amount: -600, description: "QUIET SHOP" })]);
    const id = row(-600).id;
    for (const type of ["transfer.suggested", "transfer.awaiting", "suggestion.created", "split.added", "record.updated", "something.unknown"]) {
      L.db.prepare("INSERT INTO events (ts, type, entity, entity_id, actor) VALUES ('2026-11-09T00:00:00Z', ?, 'transactions', ?, 'sync')").run(type, id);
    }
    expect(kinds(detail(id).history)).toEqual(["downloaded", "payee_named"]);
  });

  it("is undefined for an unknown id and never carries stored credentials", () => {
    expect(L.transactionDetail("nope")).toBeUndefined();
    const ds = L.createDataSource("simplefin", "Bank", "SECRET-ACCESS-URL");
    sync([tx({ externalId: "z", date: "2026-11-09", amount: -100, description: "X SHOP" })], { source: `simplefin:${ds}` });
    expect(JSON.stringify(detail(row(-100).id))).not.toContain("SECRET-ACCESS-URL");
    expect(detail(row(-100).id).records[0].sourceLabel).toBe("SimpleFIN · Bank");
  });
});

describe("category changes in history", () => {
  it("shows paths, the move line after a merge, and the name of a deleted category", () => {
    sync([tx({ externalId: "m1", date: "2026-11-01", amount: -777, description: "BEAN HOUSE" })]);
    const id = row(-777).id;
    const coffee = L.listCategories().find((c) => c.name === "Coffee")! as any;
    cmd({ type: "categorize", categoryId: coffee.id }, id);
    const dining = cat("Dining Out");
    const del = L.execute({ type: "deleteCategory", id: coffee.id, version: coffee.version, mergeInto: dining });
    const h = detail(id).history;
    expect(h.find((e) => e.kind === "categorized")).toMatchObject({ category: "Everyday › Coffee" });
    expect(h.find((e) => e.kind === "category_moved")).toMatchObject({ from: "Everyday › Coffee", to: "Everyday › Dining Out" });
    L.execute({ type: "undoAction", actionId: del.actionId });
    expect(detail(id).history.some((e) => e.kind === "undone")).toBe(true);
  });
});

describe("setMemo", () => {
  it("trims, stores null for empty, refuses long memos, and ignores an unchanged value", () => {
    sync([tx({ externalId: "m1", date: "2026-11-09", amount: -100, description: "MEMO SHOP" })]);
    const id = row(-100).id;
    expect((cmd({ type: "setMemo", memo: "  for the party  " }, id).result as any).memo).toBe("for the party");
    const v = L.getTransaction(id)!.version;
    const seq = L.latestSeq();
    cmd({ type: "setMemo", memo: "for the party " }, id);
    expect(L.getTransaction(id)!.version).toBe(v);
    expect(L.latestSeq()).toBe(seq);
    expect((cmd({ type: "setMemo", memo: "   " }, id).result as any).memo).toBeNull();
    expect(() => cmd({ type: "setMemo", memo: 5 as any }, id)).toThrow(CommandError);
    expect(() => cmd({ type: "setMemo", memo: "x".repeat(501) }, id)).toThrow(CommandError);
    expect(() => cmd({ type: "setMemo", memo: "x".repeat(500) }, id)).not.toThrow();
    expect(() => L.execute({ type: "setMemo", id, version: 1, memo: "stale" })).toThrow(ConflictError);
    // A stale version is a conflict even when the value is unchanged.
    expect(() => L.execute({ type: "setMemo", id, version: 1, memo: "x".repeat(500) })).toThrow(ConflictError);
    expect(kinds(detail(id).history)).toContain("memo_set");
  });

  it("says when you undid or redid a change, in one line per action", () => {
    sync([tx({ externalId: "u1", date: "2026-11-01", amount: -1900, description: "UNDO SHOP" })]);
    const id = row(-1900).id;
    L.execute({ type: "categorize", id, version: L.getTransaction(id)!.version, categoryId: cat("Dining Out") }, "user", "one-motion");
    L.execute({ type: "approve", id, version: L.getTransaction(id)!.version }, "user", "one-motion");
    const u = L.execute({ type: "undoAction", actionId: "one-motion" });
    let h = detail(id).history;
    expect(kinds(h)).toEqual(["downloaded", "payee_named", "categorized", "approved", "undone"]);
    expect(h[4]).toMatchObject({ kind: "undone", by: "you", items: [{ kind: "categorized", category: "Everyday › Dining Out" }, { kind: "approved" }] });
    L.execute({ type: "undoAction", actionId: u.actionId });
    h = detail(id).history;
    expect(kinds(h).slice(4)).toEqual(["undone", "redone"]);
    expect(h[5]).toMatchObject({ kind: "redone", items: [{ kind: "categorized", category: "Everyday › Dining Out" }, { kind: "approved" }] });
  });

  it("reports mergedInto only for a row that is gone", () => {
    sync([tx({ externalId: "m1", date: "2026-11-01", amount: -2100, description: "MERGE ME" })]);
    const id = row(-2100).id;
    L.db.prepare("INSERT INTO events (ts, type, entity, entity_id, actor, data) VALUES ('2026-11-02', 'transaction.merged', 'transactions', ?, 'user', '{\"into\":\"other\"}')").run(id);
    expect(detail(id).mergedInto).toBeNull();
    L.db.prepare("UPDATE transactions SET deleted = 1 WHERE id = ?").run(id);
    expect(detail(id).mergedInto).toBe("other");
  });
});

describe("history via an API token", () => {
  it("entries carry the token id of the actor, and null for people and gmoney", () => {
    const id = (L.execute({ type: "addTransaction", accountId: chk, date: "2026-12-05", amount: -700, payee: "Cafe" }, "user:u1/token:tok9").result as any).id;
    L.execute({ type: "setPayee", id, version: L.getTransaction(id)!.version, payee: "Cafe Two" }, "user:u1");
    const h = detail(id).history;
    expect(h.length).toBeGreaterThan(1);
    expect(h.find((e) => e.kind === "added_by_you")!.via).toBe("tok9");
    expect(h.find((e) => e.kind === "payee_set")!.via).toBeNull();
    expect(h.every((e) => e.by === "you")).toBe(true);
  });
});
