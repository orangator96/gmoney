import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { Ledger, descriptionKey, openDb, q, type ImportTx, type Row } from "@gmoney/core";
import { household } from "@gmoney/corpus";
import { replay } from "@gmoney/eval";
import { BundleError, FileImports, isGenericWord, makeDebugBundle } from "../src/index.ts";

let L: Ledger;
let B: Ledger;

const open = (bytes: Buffer) => {
  const path = join(mkdtempSync(join(tmpdir(), "bundle-test-")), "b.db");
  writeFileSync(path, gunzipSync(bytes));
  return new Ledger(openDb(path));
};
const tables = (l: Ledger) => q.all(l.db, "SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name as string);
const dump = (l: Ledger) =>
  tables(l)
    .flatMap((t) => q.all(l.db, `SELECT * FROM "${t}"`).map((r) => Object.values(r).join(" | ")))
    .join("\n");
// Every number stored in the ledger, including those inside JSON cells (event data, undo rows), as absolute values.
// Amount checks look here rather than in dump(): timestamps and random ids are text that can hold any four digits.
const numbers = (l: Ledger) => {
  const out = new Set<number>();
  const walk = (v: unknown): void => {
    if (typeof v === "number" || typeof v === "bigint") out.add(Math.abs(Number(v)));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
    else if (typeof v === "string" && /^[[{]/.test(v)) {
      try {
        walk(JSON.parse(v));
      } catch {}
    }
  };
  for (const t of tables(l)) q.all(l.db, `SELECT * FROM "${t}"`).forEach((r) => Object.values(r).forEach(walk));
  return out;
};
const byId = (l: Ledger, sql: string) => new Map(q.all(l.db, sql).map((r) => [r.id as string, r]));

beforeAll(async () => {
  // A realistic ledger: months of synced bank data with transfers the user confirmed, plus a file import,
  // a memo, a split, a rule and a stored (encrypted) SimpleFIN link.
  L = (await replay(household(7), { tailDays: 7, oracleUser: true })).ledger;
  const files = new FileImports(L);
  const p = files.preview(files.stage(new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", "bank-sgml-102.ofx"))), "export.ofx"));
  files.commit(p.token, { statements: [{ accountId: "new", newName: "Riverbend Checking", newType: "checking" }] });
  const tx = L.listTransactions({}).find((t) => t.amount < -5000 && !t.transfer_peer_id)!;
  L.execute({ type: "setMemo", id: tx.id, version: tx.version, memo: "Birthday present for Margaret" });
  const t2 = L.listTransactions({}).find((t) => t.id === tx.id)!;
  const cats = L.listCategories();
  const third = Math.trunc(t2.amount / 3);
  L.execute({ type: "split", id: t2.id, version: t2.version, splits: [{ categoryId: cats[0].id, amount: third }, { categoryId: cats[1].id, amount: t2.amount - third, memo: "Margaret's share" }] });
  L.execute({ type: "createRule", pattern: "Margaret Coffee", payee: "Margaret's Coffee" });
  const card = L.listAccounts().find((a) => a.type === "credit") ?? L.listAccounts()[0];
  L.execute({ type: "updateAccount", id: card.id, version: card.version, notes: "Shared with Margaret", creditLimit: 1_234_567, openedOn: "2019-04-02", interestRate: 24990, paymentDueDay: 17 });

  // An assistant's suggestions: a split with a memo and a reason, written by a client that named itself.
  const sug = L.listTransactions({}).find((t) => !t.approved && !t.category_id && t.amount < -3000 && !t.transfer_peer_id && !t.transfer_like);
  if (sug) {
    const half = Math.trunc(sug.amount / 2);
    L.execute({
      type: "proposeSuggestions",
      origin: { kind: "mcp", name: "Margaret's Helper", model: "private-model-1" },
      items: [{ kind: "split", transactionId: sug.id, parts: [{ categoryId: cats[0].id, amount: half, memo: "Margaret's birthday" }, { categoryId: cats[1].id, amount: sug.amount - half }], reason: "Margaret asked" }],
    });
  }

  // Look-alike payees: one question merged (payee gone, history keeps its name), one kept separate, one left open.
  const acct0 = L.listAccounts()[0];
  const row = (id: string, description: string): ImportTx => ({ externalId: id, date: "2026-12-01", amount: -1234, description, pending: false });
  L.importBatch({ source: "test:lookalike", accounts: [{ accountId: acct0.id, transactions: [row("la1", "MARGARETS DINER"), row("la2", "ZEPHYR BAKERY"), row("la3", "OAKWOOD HARDWARE")] }] });
  L.importBatch({ source: "test:lookalike", accounts: [{ accountId: acct0.id, transactions: [row("la4", "MARGARETS DINER STORE 12"), row("la5", "ZEPHYR BAKERY STORE 4"), row("la6", "OAKWOOD HARDWARES")] }] });
  const asks = L.listProposals({}).filter((p) => p.kind === "payee_merge");
  if (asks[0]) L.execute({ type: "acceptProposal", id: asks[0].id, version: asks[0].version });
  if (asks[1]) L.execute({ type: "dismissProposals", ids: [asks[1].id] });

  B = open(makeDebugBundle(L, { seed: "test" }).bytes);
}, 120_000);

describe("debug bundle", () => {
  it("builds with look-alike payee questions, a merge and a payee version", () => {
    expect(q.all(B.db, "SELECT 1 FROM proposals WHERE kind = 'payee_merge'").length).toBeGreaterThan(0);
    expect(q.all(B.db, "SELECT version FROM payees LIMIT 1")).toHaveLength(1);
    expect(q.all(B.db, "SELECT 1 FROM events WHERE type = 'payee.merged'").length).toBeGreaterThan(0);
    expect(dump(B)).not.toContain("MARGARETS DINER");
  });

  it("scrubs what an assistant wrote in a proposal and keeps its shape", () => {
    const orig = q.all(L.db, "SELECT * FROM proposals WHERE origin_kind = 'mcp'");
    const out = q.all(B.db, "SELECT * FROM proposals WHERE origin_kind = 'mcp'");
    expect(orig.length).toBeGreaterThan(0);
    expect(out).toHaveLength(orig.length);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/Margaret/);
    expect(text).not.toContain("private-model-1");
    expect(out[0]).toMatchObject({ kind: orig[0].kind, status: "open", origin_kind: "mcp", dedupe_key: null });
  });

  it("scrubs a proposal's event data too: names gone, split amounts scaled", () => {
    const sel = "SELECT data FROM events WHERE type = 'proposal.created'";
    const orig = q.all(L.db, sel).map((r) => r.data as string);
    const out = q.all(B.db, sel).map((r) => r.data as string);
    expect(orig.length).toBeGreaterThan(0);
    expect(orig.join()).toMatch(/Margaret/);
    for (const d of out) {
      expect(d).not.toMatch(/Margaret/);
      expect(d).not.toContain("private-model-1");
    }
    const amounts = (rows: string[]) => rows.flatMap((d) => [...d.matchAll(/\\?"amount\\?":\s*(-?\d+)/g)].map((m) => Number(m[1])));
    const a0 = amounts(orig);
    expect(a0.length).toBeGreaterThan(0);
    expect(amounts(out)).not.toEqual(a0);
  });

  it("keeps how a payee was named in event data and scrubs the description beside it", () => {
    const sel = "SELECT seq, data FROM events WHERE type = 'transaction.imported' ORDER BY seq";
    const orig = q.all(L.db, sel).map((r) => JSON.parse(r.data as string));
    const bundled = q.all(B.db, sel).map((r) => JSON.parse(r.data as string));
    expect(bundled).toHaveLength(orig.length);
    const withNew = orig.filter((d) => d.payee_by);
    expect(withNew.length).toBeGreaterThan(10);
    expect(bundled.map((d) => d.payee_by)).toEqual(orig.map((d) => d.payee_by));
    expect(bundled.filter((d, i) => d.description !== orig[i].description).length).toBeGreaterThan(withNew.length / 2);
  });

  it("has every table and row of the original", () => {
    expect(tables(B).sort()).toEqual(tables(L).sort());
    for (const t of tables(L)) expect([t, q.get(B.db, `SELECT COUNT(*) AS n FROM "${t}"`)!.n]).toEqual([t, q.get(L.db, `SELECT COUNT(*) AS n FROM "${t}"`)!.n]);
  });

  it("keeps the links: transfers, matches, review decisions and splits", () => {
    const pairs = q.all(B.db, "SELECT a.amount + b.amount AS s FROM transactions a JOIN transactions b ON b.id = a.transfer_peer_id");
    expect(pairs.length).toBeGreaterThan(10);
    expect(pairs.every((r) => r.s === 0)).toBe(true);
    const orig = byId(L, "SELECT id, transfer_peer_id, payee_id, category_id, needs_review, approved FROM transactions");
    for (const r of q.all(B.db, "SELECT id, transfer_peer_id, payee_id, category_id, needs_review, approved FROM transactions")) expect(r).toEqual(orig.get(r.id));
    expect(q.all(B.db, "SELECT id, transaction_id, match_kind FROM imported_records ORDER BY id")).toEqual(q.all(L.db, "SELECT id, transaction_id, match_kind FROM imported_records ORDER BY id"));
    expect(q.all(B.db, "SELECT id, status, kind FROM match_suggestions ORDER BY id")).toEqual(q.all(L.db, "SELECT id, status, kind FROM match_suggestions ORDER BY id"));
    const off = q.all(B.db, "SELECT t.amount - SUM(s.amount) AS d FROM transactions t JOIN splits s ON s.transaction_id = t.id GROUP BY t.id");
    expect(off.length).toBe(1);
    expect(off[0].d).toBe(0);
    expect(B.reviewQueue().suggestions.length).toBe(L.reviewQueue().suggestions.length);
  });

  it("keeps learned payee names and transfer patterns pointing at the same descriptions", () => {
    const hits = (l: Ledger) => {
      const keys = new Set(q.all(l.db, "SELECT bank_description AS d FROM transactions").map((r) => descriptionKey(r.d ?? "")));
      const aliases = q.all(l.db, "SELECT key FROM payee_aliases").filter((r) => keys.has(r.key)).length;
      const patterns = q.all(l.db, "SELECT payee_key FROM transfer_patterns").filter((r) => keys.has(r.payee_key)).length;
      return { aliases, patterns };
    };
    const before = hits(L);
    expect(before.aliases + before.patterns).toBeGreaterThan(5);
    expect(hits(B)).toEqual(before);
  });

  it("scales every amount by one factor and moves every date by whole weeks", () => {
    const orig = byId(L, "SELECT id, amount, date FROM transactions");
    const rows = q.all(B.db, "SELECT id, amount, date FROM transactions WHERE amount != 0");
    const ratios = rows.filter((r) => Math.abs(orig.get(r.id)!.amount) > 10000).map((r) => r.amount / orig.get(r.id)!.amount);
    const f = ratios[0];
    expect(Math.abs(f - 1)).toBeGreaterThan(0.1);
    expect(ratios.every((x) => Math.abs(x - f) < 0.001)).toBe(true);
    const shifts = new Set(rows.map((r) => (Date.parse(r.date) - Date.parse(orig.get(r.id)!.date)) / 86400000));
    expect(shifts.size).toBe(1);
    const [days] = shifts;
    expect(days < 0 && days % 7 === 0).toBe(true);
  });

  it("leaves no real words, ids or credentials behind", () => {
    // Bank names are kept on purpose (category names are replaced).
    const keepWords = new Set(
      [...q.all(L.db, "SELECT institution AS i FROM source_accounts UNION SELECT institution FROM import_profiles").map((r) => String(r.i ?? ""))]
        .flatMap((s) => s.split(/[^A-Za-z]+/))
        .map((w) => w.toUpperCase()),
    );
    const personal = new Set<string>();
    const add = (s: unknown) => String(s ?? "").match(/[A-Za-z]{4,}/g)?.forEach((w) => !isGenericWord(w) && !keepWords.has(w.toUpperCase()) && personal.add(w.toUpperCase()));
    q.all(L.db, "SELECT bank_description, memo FROM transactions").forEach((r) => (add(r.bank_description), add(r.memo)));
    q.all(L.db, "SELECT description FROM imported_records").forEach((r) => add(r.description));
    q.all(L.db, "SELECT name FROM payees").forEach((r) => add(r.name));
    q.all(L.db, "SELECT name FROM accounts").forEach((r) => add(r.name));
    q.all(L.db, "SELECT external_name FROM source_accounts").forEach((r) => add(r.external_name));
    expect(personal.size).toBeGreaterThan(20);
    const words = new Set(dump(B).toUpperCase().match(/[A-Z]{4,}/g));
    expect([...personal].filter((w) => words.has(w))).toEqual([]);

    const text = dump(B);
    const ids = q.all(L.db, "SELECT external_id AS v FROM imported_records WHERE external_id IS NOT NULL UNION SELECT external_account_id FROM source_accounts UNION SELECT fingerprint FROM imported_records");
    expect(ids.length).toBeGreaterThan(20);
    expect(ids.filter((r) => String(r.v).length >= 6 && text.includes(String(r.v)))).toEqual([]);
    expect(q.all(B.db, "SELECT credentials FROM data_sources").every((r) => r.credentials === null)).toBe(true);
    expect(text).not.toContain("Margaret");
  });

  it("scrubs the raw bank rows inside imported_records too", () => {
    const orig = byId(L, "SELECT id, raw, description FROM imported_records WHERE raw IS NOT NULL");
    let checked = 0;
    for (const r of q.all(B.db, "SELECT id, raw FROM imported_records WHERE raw IS NOT NULL")) {
      const o = orig.get(r.id)!;
      expect(r.raw).not.toBe(o.raw);
      const raw = JSON.parse(r.raw);
      const before = JSON.parse(o.raw).posted;
      if (typeof raw.posted === "string" && /^\d{8}/.test(raw.posted)) {
        // OFX dates stay OFX dates, moved by whole weeks
        const day = (x: string) => Date.parse(`${x.slice(0, 4)}-${x.slice(4, 6)}-${x.slice(6, 8)}`) / 86400000;
        expect((day(before) - day(raw.posted)) % 7).toBe(0);
        expect(raw.posted.slice(8)).toBe(before.slice(8));
        checked++;
      } else if (raw.posted && before) {
        expect((JSON.parse(o.raw).posted - raw.posted) % (7 * 86400)).toBe(0);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("can be opened and worked on like any gmoney database", () => {
    const tx = B.listTransactions({}).find((t) => !t.approved)!;
    B.execute({ type: "approve", id: tx.id, version: tx.version });
    expect(B.listTransactions({}).find((t) => t.id === tx.id)!.approved).toBeTruthy();
  });

  it("keeps amounts exactly when asked", () => {
    const K = open(makeDebugBundle(L, { seed: "test", keepAmounts: true }).bytes);
    expect(q.all(K.db, "SELECT id, amount FROM transactions ORDER BY id")).toEqual(q.all(L.db, "SELECT id, amount FROM transactions ORDER BY id"));
  });

  it("refuses a column it has no rule for, so a new field can't leak", () => {
    const X = new Ledger(openDb(":memory:"));
    X.db.exec("ALTER TABLE accounts ADD COLUMN nickname TEXT");
    expect(() => makeDebugBundle(X)).toThrow(BundleError);
    expect(() => makeDebugBundle(X)).toThrow(/accounts\.nickname/);
  });

  it("never trips over a payee whose original name matches another's new one", () => {
    // Names made only of generic words and digits keep their shape, so with 200 of them some new names land on another
    // payee's original name. That must not matter, whatever the random seed.
    const P = new Ledger(openDb(":memory:"));
    const acct = P.execute({ type: "createAccount", name: "Checking", accountType: "checking" }) as any;
    const accountId = acct.id ?? P.listAccounts()[0].id;
    for (let n = 1000; n < 1200; n++) P.execute({ type: "addTransaction", accountId, date: "2026-12-01", amount: -100, payee: `Check ${n}` });
    for (let seed = 0; seed < 5; seed++) {
      const b = open(makeDebugBundle(P, { seed: `collide-${seed}` }).bytes);
      const names = q.all(b.db, "SELECT name FROM payees").map((r) => r.name);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it("builds from a ledger with hand-entered rows that were cleared, edited and deleted", () => {
    const M = new Ledger(openDb(":memory:"));
    const acct = (M.execute({ type: "createAccount", name: "Hand", accountType: "cash", startingBalance: 123456, startingDate: "2026-12-01" }).result as any).id;
    const add = (amount: number) => (M.execute({ type: "addTransaction", accountId: acct, date: "2026-12-03", amount, payee: "Kiosk" }).result as any);
    const t = add(-4321);
    const c = M.execute({ type: "setCleared", id: t.id, version: t.version, cleared: "cleared" }).result as any;
    const e = M.execute({ type: "editManualTransaction", id: t.id, version: c.version, date: "2026-12-04", amount: -9876 }).result as any;
    const d = add(-555);
    M.execute({ type: "deleteManualTransaction", id: d.id, version: d.version });
    const b = open(makeDebugBundle(M, { seed: "manual" }).bytes);
    const types = q.all(b.db, "SELECT DISTINCT type FROM events").map((r) => r.type);
    expect(types).toEqual(expect.arrayContaining(["transaction.cleared_set", "transaction.manual_edited", "transaction.manual_deleted"]));
    expect(e.amount).toBe(-9876);
    expect([9876, 4321, 555, 123456].filter((n) => numbers(M).has(n))).toEqual([9876, 4321, 555, 123456]);
    expect([9876, 4321, 555, 123456].filter((n) => numbers(b).has(n))).toEqual([]);
  });

  it("scrubs a deleted account's rows kept in its undo data, raw bank rows included", () => {
    const M = new Ledger(openDb(":memory:"));
    const a = M.execute({ type: "createAccount", name: "Margaret's Visa", accountType: "credit", startingBalance: -123456, startingDate: "2026-12-01" }).result as any;
    M.importBatch({ source: "test:bank", accounts: [{ accountId: a.id, transactions: [{ externalId: "x1", date: "2026-12-03", amount: -9876, description: "MARGARET BAKERY", pending: false, raw: { amount: "-98.76", memo: "Margaret" } }] }] });
    M.execute({ type: "deleteAccount", id: a.id, version: M.getAccount(a.id)!.version as number, confirm: "Margaret's Visa" });
    const b = open(makeDebugBundle(M, { seed: "deleted" }).bytes);
    expect(q.all(b.db, "SELECT DISTINCT type FROM events").map((r) => r.type)).toEqual(expect.arrayContaining(["account.deleted", "transaction.deleted_with_account", "record.deleted_with_account"]));
    expect([9876, 123456].filter((n) => numbers(M).has(n))).toEqual([9876, 123456]);
    expect([9876, 123456].filter((n) => numbers(b).has(n))).toEqual([]);
    expect(q.all(b.db, "SELECT data FROM events").some((r) => /margaret|98\.76/i.test(String(r.data)))).toBe(false);
  });

  it("builds when rows hold a similar-rows guess, keeping its count", () => {
    const M = new Ledger(openDb(":memory:"));
    const acct = (M.execute({ type: "createAccount", name: "Chk", startingBalance: 0, startingDate: "2026-01-01" }).result as any).id;
    const coffee = M.listCategories().find((c) => c.name === "Coffee")!.id;
    const imp = (id: string, description: string, amount: number) => M.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [{ externalId: id, date: "2026-02-01", amount, description, pending: false }] }] });
    for (let i = 0; i < 31; i++) {
      imp(`k${i}`, `BEAN THERE COFFEE ${i}`, -450 - i);
      const t = M.listTransactions({ accountId: acct, limit: 100 }).find((r) => r.amount === -450 - i)!;
      const c = M.execute({ type: "categorize", id: t.id, version: t.version, categoryId: coffee }, "user").result as any;
      M.execute({ type: "approve", id: t.id, version: c.version }, "user");
    }
    imp("new", "HILLTOP COFFEE 9", -475);
    const t = M.listTransactions({ accountId: acct, limit: 100 }).find((r) => r.amount === -475)!;
    expect(t.category_source).toBe("similar");
    const b = open(makeDebugBundle(M, { seed: "similar" }).bytes);
    const ev = q.get(b.db, "SELECT data FROM events WHERE type = 'transaction.imported' AND data LIKE '%similar_count%'");
    expect(JSON.parse(ev!.data).similar_count).toBeGreaterThanOrEqual(3);
  });

  it("keeps action ids and the structure of undo data, so an opened bundle can still undo", () => {
    const M = new Ledger(openDb(":memory:"));
    const acct = (M.execute({ type: "createAccount", name: "Hand", accountType: "cash" }).result as any).id;
    const added = M.execute({ type: "addTransaction", accountId: acct, date: "2026-12-03", amount: -4321, payee: "Kiosk" });
    const t = added.result as any;
    const cat = M.listCategories()[2].id;
    const c = M.execute({ type: "categorize", id: t.id, version: t.version, categoryId: cat });
    const b = open(makeDebugBundle(M, { seed: "undo" }).bytes);
    const ev = q.get(b.db, "SELECT action_id, data FROM events WHERE type = 'transaction.categorized'")!;
    expect(ev.action_id).toBe(c.actionId);
    expect(JSON.parse(ev.data).undo).toMatchObject({ op: "update", table: "transactions", before: { category_id: null, category_source: null } });
    const ins = JSON.parse(q.get(b.db, "SELECT data FROM events WHERE type = 'transaction.added'")!.data);
    expect(ins.undo).toMatchObject({ op: "insert", table: "transactions" });
    expect(ins.undo.row.amount).not.toBe(-4321);
    const u = b.execute({ type: "undoAction", actionId: c.actionId });
    expect((u.result as any).undone).toBe(1);
    expect(b.getTransaction(t.id)).toMatchObject({ category_id: null });
  });

  it("scrubs account details: notes replaced, the credit limit scaled with every amount, dates moved", () => {
    const orig = q.get(L.db, "SELECT id, credit_limit, opened_on FROM accounts WHERE credit_limit IS NOT NULL")!;
    const got = q.get(B.db, "SELECT credit_limit, opened_on, notes, interest_rate, payment_due_day FROM accounts WHERE id = ?", orig.id)!;
    expect(got.credit_limit).not.toBe(orig.credit_limit);
    expect(got.opened_on).not.toBe(orig.opened_on);
    expect(got.notes).not.toContain("Shared");
    expect(got).toMatchObject({ interest_rate: 24990, payment_due_day: 17 });
    const ev = q.get(B.db, "SELECT data FROM events WHERE type = 'account.updated' AND entity_id = ? ORDER BY seq DESC LIMIT 1", orig.id)!;
    expect(String(ev.data)).not.toContain("1234567");
  });

  it("replaces category names, keeps the tree and finds Ready to Assign by role", () => {
    const orig = q.all(L.db, "SELECT id, parent_id, name, role FROM categories ORDER BY id");
    const got = q.all(B.db, "SELECT id, parent_id, name, role FROM categories ORDER BY id");
    expect(got.map((r) => [r.id, r.parent_id, r.role])).toEqual(orig.map((r) => [r.id, r.parent_id, r.role]));
    expect(got.some((r, i) => r.name !== orig[i].name)).toBe(true);
    expect(got.find((r) => r.role === "ready_to_assign")).toBeTruthy();
    const card = B.execute({ type: "createAccount", name: "Another", accountType: "checking", startingBalance: 5000, startingDate: "2026-12-01" }).result as any;
    expect(B.listTransactions({ accountId: card.id })[0].category_id).toBe(got.find((r) => r.role === "ready_to_assign")!.id);
  });

  it("names the file by day and gives a checksum, never the factor or shift", () => {
    const b = makeDebugBundle(L, { now: new Date("2026-12-11T12:00:00Z") });
    expect(b.fileName).toBe("gmoney-debug-2026-12-11.db.gz");
    expect(b.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(b.report.join(" ")).not.toMatch(/\d\.\d\d|\d+ weeks/);
  });
});

void ({} as Row);

describe("debug bundle with a source's own categories", () => {
  it("bundles the new columns and tables, and the scrubbed source category still joins records to the map", () => {
    const own = new Ledger(openDb(":memory:"));
    const files = new FileImports(own);
    const p = files.preview(files.stage(new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", "aggregator-multi-account.csv"))), "transactions.csv"));
    const groceries = own.listCategories().find((c) => c.name === "Groceries")!.id;
    files.commit(p.token, {
      mapping: p.csv!.mapping,
      categories: { mode: "map", map: [{ sourceCategory: "Groceries", categoryId: groceries }, { sourceCategory: "Utilities", categoryId: null }] },
      statements: [{ accountId: "new", newName: "Everyday Checking" }, { accountId: "new", newName: "Rewards Visa", newType: "credit" }],
    }, { actor: "user:3f2a" });
    const out = open(makeDebugBundle(own, { seed: "cat" }).bytes);
    expect(JSON.parse(q.get(out.db, "SELECT data FROM events WHERE type = 'batch.started'")!.data).started_by).toBe("user:3f2a");
    const rec = q.all(out.db, "SELECT source_category, category_key FROM imported_records WHERE source_category IS NOT NULL");
    expect(rec).toHaveLength(5);
    const maps = q.all(out.db, "SELECT * FROM import_category_maps");
    expect(maps.length).toBeGreaterThanOrEqual(2);
    // Every map row still finds the records that carry its (scrubbed) text, under the same key.
    for (const m of maps) expect(rec.some((r) => r.source_category === m.source_category && r.category_key === m.key)).toBe(true);
    const setting = q.get(out.db, "SELECT * FROM import_category_settings")!;
    expect(setting).toMatchObject({ mode: "map", key: rec[0].category_key });
    expect(setting.label).not.toBe("Empower");
  });
});

describe("a learned bank payee in a bundle", () => {
  it("keeps its key's prefix and scrubs the name", () => {
    const l = new Ledger(openDb(":memory:"));
    const payee = l.ensurePayee("Zanzibar Quokka");
    q.run(l.db, "INSERT INTO payee_aliases (key, payee_id) VALUES ('bank:ZANZIBAR QUOKKA', ?)", payee);
    const key = q.get(open(makeDebugBundle(l, { seed: "s" }).bytes).db, "SELECT key FROM payee_aliases")!.key as string;
    expect(key).toMatch(/^bank:/);
    expect(key).not.toContain("ZANZIBAR");
  });
});
