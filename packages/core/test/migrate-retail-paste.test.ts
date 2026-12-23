import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS } from "../src/migrations.ts";
import { migrate } from "../src/migrate.ts";
import { openDbRaw } from "../src/db.ts";

describe("migration 24 (pasted store pages)", () => {
  it("lets a price be unknown, keeping items, their order and what charges point at", () => {
    const path = join(mkdtempSync(join(tmpdir(), "gmoney-retail-")), "ledger.db");
    const db = openDbRaw(path);
    migrate(db, MIGRATIONS.filter((m) => m.version <= 23), { env: {}, channel: "release", path });
    db.exec(`
INSERT INTO retail_orders (id, retailer, order_ref, date, total, created_at, updated_at) VALUES ('o', 'amazon', '111-1', '2026-03-02', 300, '', '');
INSERT INTO retail_items (rowid, id, order_id, name, amount) VALUES (7, 'b', 'o', 'Second', 200), (3, 'a', 'o', 'First', 100);
INSERT INTO retail_charges (id, retailer, order_id, date, amount, kind, created_at, updated_at) VALUES ('c', 'amazon', 'o', '2026-03-03', -300, 'inferred', '', '');
INSERT INTO retail_charge_items (id, charge_id, item_id) VALUES ('l', 'c', 'a');`);
    migrate(db, MIGRATIONS, { env: {}, channel: "release", path });
    expect(db.prepare("SELECT rowid AS n, id, amount FROM retail_items ORDER BY rowid").all()).toEqual([{ n: 3, id: "a", amount: 100 }, { n: 7, id: "b", amount: 200 }]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.exec("UPDATE retail_items SET amount = NULL WHERE id = 'b'");
    expect(() => db.exec("INSERT INTO retail_charge_items (id, charge_id, item_id) VALUES ('m', 'c', 'gone')")).toThrow();
    db.close();
  });
});
