import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type ImportTx } from "../src/index.ts";

let L: Ledger;
let acct: string;

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (L.execute({ type: "createAccount", name: "Card" } as any, "user").result as any).id;
});

type File = { source: string; layout?: string; ids?: boolean };
const OFX: File = { source: "file:ofx:x", ids: true };
const A: File = { source: "file:csv:x", layout: "a", ids: true };
const B: File = { source: "file:csv:x", layout: "b" };
let n = 0;
const imp = (file: File, ...descriptions: string[]) => {
  const transactions: ImportTx[] = descriptions.map((description) => ({
    externalId: file.ids ? `${file.layout ?? "o"}${description}${++n}` : null,
    date: "2026-03-05",
    amount: -1200,
    description,
    pending: false,
    ...(file.layout ? { raw: { layout: file.layout } } : {}),
  }));
  return L.importBatch({ source: file.source, accounts: [{ accountId: acct, transactions }] });
};
const live = () => L.listTransactions({ accountId: acct }).filter((t) => !t.is_starting_balance);
const questions = () => q.all(L.db, "SELECT transaction_id AS a, other_transaction_id AS b FROM match_suggestions WHERE status = 'open' AND kind = 'duplicate'");

const BANK = "LNTRN NDL 0042 RIVERTON WY";
const LONG = "LNTRN NDL 0042 RIVERTON WY 5550100 RESTAURANT DINE IN REF 88121";
const NAME = "Lantern Noodle House";

describe("files of one account in different layouts", () => {
  it.each([true, false])("asks about a copy worded unlike (layout b last: %s)", (bLast) => {
    imp(OFX, BANK);
    for (const [file, text] of bLast ? ([[A, LONG], [B, NAME]] as const) : ([[B, NAME], [A, LONG]] as const)) imp(file, text);
    expect(live()).toHaveLength(2);
    expect(questions()).toHaveLength(1);
  });

  it.each([
    [true, true],
    [false, false],
  ])("asks whether or not the rows have ids (a: %s, b: %s)", (a, b) => {
    imp(OFX, BANK);
    imp({ ...A, ids: a }, LONG);
    imp({ ...B, ids: b }, NAME);
    expect(live()).toHaveLength(2);
    expect(questions()).toHaveLength(1);
  });

  it("joins layouts worded alike, and importing either again does nothing", () => {
    imp(A, `${NAME} RIVERTON WY`);
    imp(B, NAME);
    expect(live()).toHaveLength(1);
    for (const summary of [imp({ ...A, ids: false }, `${NAME} RIVERTON WY`), imp(B, NAME)]) expect(summary.created).toBe(0);
    expect(questions()).toHaveLength(0);
  });

  it("asks two questions about four different rows, and none for a third", () => {
    imp(OFX, "AAAA SHOP", "BBBB SHOP");
    imp(B, "Cccc", "Dddd", "Eeee");
    expect(live()).toHaveLength(5);
    const asked = questions();
    expect(asked).toHaveLength(2);
    expect(new Set(asked.flatMap((s) => [s.a, s.b])).size).toBe(4);
  });

  it("asks nothing about a transaction a later row of the file matched", () => {
    imp(OFX, BANK);
    imp(B, "AAAA UNLIKE", BANK);
    expect(live()).toHaveLength(2);
    expect(questions()).toHaveLength(0);
  });

  it("keeps two identical purchases in each of three files as two rows", () => {
    imp(OFX, NAME, NAME);
    imp(A, `${NAME} RIVERTON WY`, `${NAME} RIVERTON WY`);
    imp(B, NAME, NAME);
    expect(live()).toHaveLength(2);
    expect(questions()).toHaveLength(0);
  });

  it("asks, and does not merge, when only the town is in common", () => {
    imp(OFX, "SUNNY BAKERY RIVERTON");
    imp(B, "ACME HARDWARE RIVERTON");
    expect(live()).toHaveLength(2);
    expect(questions()).toHaveLength(1);
  });

  it("asks about the live row, and leaves a deleted one deleted, when only the town is in common", () => {
    imp(OFX, "SUNNY BAKERY RIVERTON", "ACME HARDWARE RIVERTON");
    const acme = live().find((t) => t.bank_description === "ACME HARDWARE RIVERTON")!;
    L.execute({ type: "deleteTransactions", rows: [{ id: acme.id, version: acme.version }] }, "user");
    imp(B, "Sun Bkry RIVERTON");
    expect(live().map((t) => t.bank_description).sort()).toEqual(["SUNNY BAKERY RIVERTON", "Sun Bkry RIVERTON"].sort());
    expect(questions()).toHaveLength(1);
  });

  it("puts a transaction in one question only, whichever way it is asked", () => {
    imp(OFX, NAME);
    const on = (date: string, description: string): ImportTx => ({ externalId: null, date, amount: -1200, description, pending: false, raw: { layout: "b" } });
    L.importBatch({ source: B.source, accounts: [{ accountId: acct, transactions: [on("2026-03-05", "ACME HARDWARE"), on("2026-03-10", NAME)] }] });
    const ids = questions().flatMap((s) => [s.a, s.b]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(questions()).toHaveLength(1);
  });

  it("still asks about a new copy while an earlier import's question is unanswered", () => {
    imp(OFX, BANK);
    imp(B, NAME);
    imp({ source: "file:csv:x", layout: "c" }, "Dining purchase");
    expect(live()).toHaveLength(3);
    expect(questions()).toHaveLength(2);
  });

  it("asks again about a row one file has restated twice", () => {
    // Each file spans the same days, so a row it no longer has is looked for.
    const row = (date: string, amount: number, description: string): ImportTx => ({ externalId: null, date, amount, description, pending: false, raw: { layout: "b" } });
    const on = (date: string, amount: number) =>
      L.importBatch({ source: B.source, accounts: [{ accountId: acct, transactions: [row("2026-03-01", -100, "FIRST STOP"), row(date, amount, NAME), row("2026-03-09", -200, "LAST STOP")] }] });
    on("2026-03-05", -1000);
    on("2026-03-05", -1200);
    on("2026-03-06", -1200);
    expect(questions()).toHaveLength(2);
  });
});
