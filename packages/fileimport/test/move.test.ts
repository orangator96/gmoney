import { gunzipSync } from "node:zlib";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, openDbRaw, q } from "@gmoney/core";
import { FileImports, makeDebugBundle } from "../src/index.ts";

let L: Ledger;
let F: FileImports;
let wrong: string;
let right: string;
const text = (s: string) => new TextEncoder().encode(s);
const live = (accountId: string) => L.listTransactions({ accountId }).filter((t) => !t.is_starting_balance);
const account = (name: string) => (L.execute({ type: "createAccount", name }).result as { id: string }).id;
const CSV = 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nDEBIT,03/18/2026,"PINE MARKET #0451",-30.00,DEBIT_CARD,,\nDEBIT,03/11/2026,"CORNER CAFE",-6.50,DEBIT_CARD,,\n';
const csv = () => F.preview(F.stage(text(CSV), "Activity.csv"));
/** The file into the wrong account, then all of it moved to the right one. */
const importAndMove = () => {
  const p = csv();
  F.commit(p.token, { mapping: p.csv!.mapping, statements: [{ accountId: wrong }] });
  return L.execute({ type: "moveTransactions", rows: live(wrong).map((t) => ({ id: t.id, version: t.version as number })), accountId: right });
};
const amounts = (accountId: string) => live(accountId).map((t) => t.amount).sort();

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  F = new FileImports(L);
  wrong = account("Everyday Checking");
  right = account("Riverstone CU Visa");
});

describe("a remembered file after a move", () => {
  it("asks which account again, with the remembered one filled in, until an import settles it", () => {
    importAndMove();
    const again = csv();
    expect(again.ready).toBe(false);
    expect(again.statements[0]).toMatchObject({ accountId: wrong, review: { needed: true } });
    expect(again.statements[0]!.review.reasons).toContain("You moved rows from this account to Riverstone CU Visa");
    // Into the right account: the rows are already there.
    const into = F.preview(again.token, { statements: [{ accountId: right }] });
    expect(into.statements[0].counts).toMatchObject({ new: 0, alreadyHave: 2 });
    // Into the old one anyway: they show as new, and the next file asks nothing.
    const old = F.preview(again.token, { statements: [{ accountId: wrong }] });
    expect(old.statements[0].counts).toMatchObject({ new: 2 });
    F.commit(old.token, { statements: [{ accountId: wrong }] });
    expect(csv().ready).toBe(true);
  });

  it("asks nothing once the move is undone", () => {
    const { actionId } = importAndMove();
    L.execute({ type: "undoAction", actionId });
    expect(csv().ready).toBe(true);
    expect(amounts(wrong)).toEqual([-3000, -650]);
  });

  it('"apply again" leaves moved rows alone, in the old account and the new one', () => {
    importAndMove();
    const old = F.listProfiles()[0]!;
    expect(F.updateProfile(old.id, old.version, { invert: true }, true).reapplied?.updatedByBank ?? 0).toBe(0);
    // A profile for the right account, then corrected.
    const p = csv();
    F.commit(p.token, { statements: [{ accountId: right, invert: false }] });
    expect(amounts(right)).toEqual([-3000, -650]);
    const theirs = F.listProfiles().find((x) => x.account_id === right)!;
    F.updateProfile(theirs.id, theirs.version, { invert: !theirs.invert }, true);
    expect(amounts(right)).toEqual([-3000, -650]);
  });
});

describe("the same OFX file again after a move", () => {
  it("adds nothing to the new account", () => {
    // The same download without its balance, so no starting balance counts the rows.
    const ofx = readFileSync(join(import.meta.dirname, "fixtures", "bank-sgml-102.ofx"), "utf8").replace(/<LEDGERBAL>[\s\S]*?<\/LEDGERBAL>\s*/, "").replace(/<AVAILBAL>[\s\S]*?<\/AVAILBAL>\s*/, "");
    const stage = () => F.preview(F.stage(text(ofx), "export.ofx"));
    F.commit(stage().token, { statements: [{ accountId: wrong }] });
    const rows = live(wrong).map((t) => ({ id: t.id, version: t.version as number }));
    L.execute({ type: "moveTransactions", rows, accountId: right });
    expect(stage().ready).toBe(false);
    const out = F.commit(stage().token, { statements: [{ accountId: right }] });
    expect(out.results[0]!.summary.created).toBe(0);
    expect(live(right)).toHaveLength(rows.length);
  });
});

it("keeps a move readable in a debug bundle", () => {
  importAndMove();
  const path = join(mkdtempSync(join(tmpdir(), "move-")), "b.db");
  writeFileSync(path, gunzipSync(makeDebugBundle(L, { seed: "s" }).bytes));
  const db = openDbRaw(path);
  const data = (type: string) => JSON.parse(q.get(db, "SELECT data FROM events WHERE type = ? LIMIT 1", type)!.data as string);
  expect(data("transaction.moved")).toMatchObject({ from: wrong, to: right });
  expect(data("record.moved").after).toMatchObject({ account_id: right, source: `file:csv:${right}` });
  db.close();
});
