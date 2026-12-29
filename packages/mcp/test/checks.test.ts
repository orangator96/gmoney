import { describe, expect, it } from "vitest";
import { Ledger, openDb, type Command } from "@gmoney/core";
import { callTool, type ToolContext } from "../src/index.ts";

const setup = () => {
  const L = new Ledger(openDb(":memory:"));
  const ds = L.createDataSource("simplefin", "Northwind", "https://user:SECRET@bridge.example/simplefin");
  const checking = L.ensureSourceAccount(ds, { id: "ACT-EXT-1", name: "Checking 123456789", institution: "Northwind Bank" });
  const rows = [
    { externalId: "TX-EXT-1", date: "2026-12-02", amount: -4200, description: "HARDWARE BARN 987654321", pending: false },
    { externalId: "TX-EXT-2", date: "2026-12-02", amount: -100, description: "COFFEE", pending: false },
  ];
  L.importBatch({ source: `simplefin:${ds}`, accounts: [{ accountId: checking, transactions: rows, window: { start: "2026-12-01", end: "2026-12-05" }, balance: -4300, balanceDate: "2026-12-05" }] });
  L.importBatch({ source: "file:csv:x", label: "export-555555555.csv", accounts: [{ accountId: checking, transactions: [{ externalId: "f1", date: "2026-12-03", amount: -4200, description: "CARD PURCHASE 000111222", pending: false }] }] });
  const manual = (L.execute({ type: "createAccount", name: "Cash Jar", startingBalance: 5000, startingDate: "2026-11-01" } as Command).result as { id: string }).id;
  const ctx: ToolContext = { ledger: L, scope: "read", households: { list: () => [], current: () => "home" } };
  const call = (name: string, args: Record<string, unknown>) => callTool(name, args, ctx) as { ok: boolean; value: any; error: string };
  return { L, checking, manual, ctx, call };
};

describe("checking tools", () => {
  it("check_account gives the difference and its causes, and masks long numbers", () => {
    const { checking, call } = setup();
    const r = call("check_account", { accountId: checking });
    expect(r.value).toMatchObject({ canCheck: true, agrees: false, difference: -4200, differenceText: "-$42.00" });
    expect(r.value.likelyCauses[0]).toMatchObject({ kind: "twice" });
    expect(JSON.stringify(r.value)).not.toMatch(/987654321|000111222|TX-EXT|SECRET/);
  });

  it("check_account sends an account with no bank balance to check_statement", () => {
    const { manual, call } = setup();
    expect(call("check_account", { accountId: manual }).value).toMatchObject({ canCheck: false, note: expect.stringContaining("check_statement") });
    expect(call("check_account", { accountId: "nope" })).toMatchObject({ ok: false });
  });

  it("check_account says an investment account can't be checked", () => {
    const { L, call } = setup();
    const id = (L.execute({ type: "createAccount", name: "Brokerage", accountType: "investment", startingBalance: 100, startingDate: "2026-11-01" } as Command).result as { id: string }).id;
    expect(call("check_account", { accountId: id }).value).toMatchObject({ canCheck: false, note: expect.stringContaining("market") });
  });

  it("find_duplicates puts the total and cursor first, and takes a page size", () => {
    const { checking, call } = setup();
    const r = call("find_duplicates", { accountId: checking, limit: 1 });
    expect(Object.keys(r.value)).toEqual(["total", "next", "pairs"]);
  });

  it("find_duplicates gives 10 pairs by default, and never more than 10 to gmoney's own features", () => {
    const { L, manual, ctx } = setup();
    for (let i = 0; i < 51; i++) for (const payee of ["x", "y"]) L.execute({ type: "addTransaction", accountId: manual, date: "2026-12-10", amount: -100 - i, payee } as Command);
    const pairs = (limit: number | undefined, caller?: ToolContext["caller"]) => (callTool("find_duplicates", { accountId: manual, limit }, { ...ctx, caller }) as { value: any }).value.pairs.length;
    expect(pairs(undefined)).toBe(10);
    expect(pairs(50)).toBe(50);
    expect(pairs(50, { kind: "feature", feature: "ask" })).toBe(10);
  });

  it("check_statement says whether the rows add up", () => {
    const { manual, call } = setup();
    expect(call("check_statement", { accountId: manual, date: "2026-12-31", balance: 5000 }).value).toMatchObject({ status: "adds_up", difference: 0 });
    expect(call("check_statement", { accountId: manual, date: "2026-12-31", balance: 4000 }).value).toMatchObject({ status: "off", difference: 1000 });
  });

  it("find_duplicates shows both rows and what brought them, without ids of records", () => {
    const { checking, call } = setup();
    const r = call("find_duplicates", { accountId: checking });
    expect(r.value.total).toBe(1);
    const [a, b] = r.value.pairs[0].rows;
    expect(r.value.pairs[0].sameImport).toBe(false);
    expect([a.broughtBy[0].from, b.broughtBy[0].from]).toEqual(["SimpleFIN · Checking ••••", "CSV file export-••••.csv"]);
    expect([a.otherSide, b.otherSide]).toEqual([null, null]);
    expect(JSON.stringify(r.value)).not.toMatch(/987654321|000111222|555555555|123456789|TX-EXT|ACT-EXT|SECRET/);
  });
});
