import { describe, expect, it } from "vitest";
import { CommandError, Ledger, openDb, q, type Command } from "../src/index.ts";

const ledger = () => new Ledger(openDb(":memory:"));

describe("unknown commands", () => {
  it("are refused rather than reported as done", () => {
    const L = ledger();
    const typo = { type: "aprove", id: "x", version: 1 } as unknown as Command;
    expect(() => L.execute(typo)).toThrow(CommandError);
    expect(() => L.execute(typo)).toThrow(/Unknown command: aprove/);
  });
});

/** Their command writes `version` itself (one check on the setting covers its mappings), so updateRow leaves it alone. */
const OWN_VERSION = ["import_category_maps", "import_category_settings"];

describe("row versions", () => {
  it("updateRow raises the version of every table that has one", () => {
    const L = ledger();
    const tables = q
      .all(L.db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'schema_migrations'")
      .map((t) => t.name as string)
      .filter((t) => q.all(L.db, `PRAGMA table_info(${t})`).some((c) => c.name === "version"));
    expect(tables).toContain("import_profiles");

    L.db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;");
    const missed: string[] = [];
    for (const table of tables.filter((t) => !OWN_VERSION.includes(t))) {
      const cols = q.all(L.db, `PRAGMA table_info(${table})`);
      const row: Record<string, string | number> = {};
      for (const c of cols) if (c.name === "id" || (c.notnull && c.dflt_value === null)) row[c.name as string] = /INT/i.test(c.type as string) ? 1 : "x";
      const pk = cols.find((c) => c.pk)!.name as string;
      row[pk] = "x";
      L.db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
      L.transaction(() => L.updateRow(table, "x", { [pk]: "x" }, "test.updated", { pk }));
      if (q.get(L.db, `SELECT version FROM ${table} WHERE ${pk} = 'x'`)!.version !== 2) missed.push(table);
    }
    expect(missed).toEqual([]);
  });
});
