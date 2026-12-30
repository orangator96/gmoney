// A large file has to import in roughly linear time. Timing it would be flaky, so this counts the reads that grew with
// the file, and checks that the reads by fingerprint and by transaction go through their own index.
import { expect, it, vi } from "vitest";
import { Ledger, openDb, q, type ImportTx } from "../src/index.ts";

it("an import doesn't read more of the ledger for each row than the row needs", () => {
  const L = new Ledger(openDb(":memory:"));
  const accountId = (L.execute({ type: "createAccount", name: "Checking", accountType: "checking" }).result as { id: string }).id;
  const shops = ["CORNER CAFE", "GROVE MARKET", "METRO TRANSIT"];
  const rows: ImportTx[] = Array.from({ length: 300 }, (_, i) => ({ externalId: null, date: `2026-01-${String(1 + (i % 28)).padStart(2, "0")}`, amount: -(100 + i), description: shops[i % shops.length], pending: false }));

  const get = vi.spyOn(q, "get");
  const all = vi.spyOn(q, "all");
  L.importBatch({ source: "file:csv:a", accounts: [{ accountId, transactions: rows, balance: 500_000 }] });
  const read = [...get.mock.calls, ...all.mock.calls].map((c) => c[1]);
  vi.restoreAllMocks();

  const times = (part: string) => read.filter((sql) => sql.includes(part)).length;
  // Once per payee, not once per row.
  expect(times("SELECT t.payee_id, t.category_id FROM")).toBeLessThanOrEqual(shops.length);
  // Whether there's a starting balance to adjust: asked once, then when one is made.
  expect(times("is_starting_balance = 1")).toBeLessThanOrEqual(3);
  // Payee names are held for the batch.
  expect(times("FROM payees WHERE name")).toBeLessThanOrEqual(1); // the starting balance's own payee

  // Left to itself SQLite reads every record of the source here.
  const lookups = [...new Set(read.filter((sql) => sql.startsWith("SELECT") && sql.includes("FROM imported_records") && /(fingerprint|transaction_id) = \?/.test(sql)))];
  expect(lookups.length).toBeGreaterThan(1);
  for (const sql of lookups) {
    const plan = L.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => String((r as { detail: string }).detail)).join("; ");
    expect(plan, sql).toMatch(/idx_records_(fp \(account_id=\? AND fingerprint=\?\)|tx \(transaction_id=\?\))/);
  }
});

it("bringing the waiting rows up to date reads a payee's history once, not once per row", () => {
  const L = new Ledger(openDb(":memory:"));
  const accountId = (L.execute({ type: "createAccount", name: "Checking", accountType: "checking" }).result as { id: string }).id;
  const shops = ["CORNER CAFE", "GROVE MARKET", "METRO TRANSIT"];
  const rows: ImportTx[] = Array.from({ length: 90 }, (_, i) => ({ externalId: null, date: `2026-01-${String(1 + (i % 28)).padStart(2, "0")}`, amount: -(100 + i), description: shops[i % shops.length], pending: false }));
  L.importBatch({ source: "file:csv:a", accounts: [{ accountId, transactions: rows, balance: 500_000 }] });

  const all = vi.spyOn(q, "all");
  L.refreshWaiting();
  const history = all.mock.calls.filter((c) => c[1].includes("t.payee_id, t.category_id, t.account_id, t.amount"));
  vi.restoreAllMocks();
  expect(history.length).toBeGreaterThan(0);
  expect(history.length).toBeLessThanOrEqual(shops.length);
});
