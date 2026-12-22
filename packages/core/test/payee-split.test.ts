import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, Ledger, openDb, q, type Command, type ImportTx } from "../src/index.ts";
import { pickPayee, trustedSamples, type Sample } from "../src/payee-split.ts";

// ---------- the chooser, on made-up histories ----------

let seed = 1;
const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const between = (a: number, b: number) => a + rand() * (b - a);
const spread = (a: number, b: number) => Math.exp(between(Math.log(a), Math.log(b)));
const many = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
const sample = (payee: string, day: number, cents: number, word = ""): Sample => ({
  payee,
  day: Math.floor(day),
  cents: Math.round(cents),
  words: new Set(["ACH", ...(word ? [word] : [])]),
});

const HISTORIES: Record<string, () => Sample[]> = {
  "steady pay, uneven repayments": () => [...many(40, (i) => sample("usual", i * 14, 241200 + between(-600, 600))), ...many(14, () => sample("other", between(0, 560), spread(3000, 90000)))],
  "varying pay, uneven repayments": () => [...many(40, (i) => sample("usual", i * 14, between(90000, 150000))), ...many(14, () => sample("other", between(0, 560), spread(3000, 180000)))],
  "same amounts, another sender id": () => [...many(40, (i) => sample("usual", i * 14, between(90000, 150000), "111")), ...many(14, () => sample("other", between(0, 560), between(90000, 150000), "222"))],
  "rent and small bills": () => [...many(18, (i) => sample("usual", i * 30, 150000)), ...many(25, () => sample("other", between(0, 540), between(1000, 20000)))],
  "nothing tells them apart": () => [...many(30, () => sample("usual", between(0, 540), between(2000, 20000))), ...many(15, () => sample("other", between(0, 540), between(2000, 20000)))],
  "checks, a name each": () => many(40, (i) => sample(i < 25 ? "usual" : `check ${i}`, i * 9, between(2000, 90000), `${i}`)),
};

/** Name each row from the ones before it, once two odd rows have been named. The first `oldShare` all carry the usual name. */
function trial(make: () => Sample[], oldShare: number, runs = 50) {
  let found = 0, others = 0, wrong = 0, usual = 0;
  for (let i = 0; i < runs; i++) {
    seed = i * 7919 + 13;
    const history = make().sort((a, b) => a.day - b.day);
    const seen: Sample[] = [];
    let named = 0;
    history.forEach((r, j) => {
      if (j < history.length * oldShare) return void seen.push({ ...r, payee: "usual", old: true });
      if (seen.length > 5 && named >= 2) {
        const pick = pickPayee(trustedSamples(seen, "usual"), r, "usual");
        if (r.payee === "usual") (usual++, (wrong += Number(pick !== "usual")));
        else (others++, (found += Number(pick === r.payee)));
      }
      seen.push(r);
      named += Number(r.payee !== "usual");
    });
  }
  return { found: found / others, wrong: usual ? wrong / usual : 0 };
}

describe("the chooser", () => {
  // The spec's table: others found with all labels right, then with the old half unsorted.
  it.each([
    ["steady pay, uneven repayments", 0.84, 0.74, 0],
    ["varying pay, uneven repayments", 0.64, 0.58, 0],
    ["same amounts, another sender id", 0.96, 0.89, 0],
    ["rent and small bills", 0.99, 0.78, 0],
    ["nothing tells them apart", 0.02, 0.02, 0.05],
    ["checks, a name each", 0, 0, 0],
  ])("%s", (name, right, unsorted, mayMisname) => {
    for (const [share, expected] of [[0, right], [0.5, unsorted]] as const) {
      const r = trial(HISTORIES[name], share);
      expect(Math.abs(r.found - expected)).toBeLessThanOrEqual(0.05);
      expect(r.wrong).toBeLessThanOrEqual(mayMisname);
    }
  });
});

// ---------- in the ledger ----------

const DESC = "CEDAR WORKS ACH DEPOSIT";
const PAY = "Cedar Works";
const EXPENSES = "Cedar Works expenses";
let L: Ledger;
let acct: string;
let n = 0;

const run = (cmd: Command) => L.execute(cmd, "user", `act-${++n}`);
const tx = (date: string, amount: number, description = DESC): ImportTx => ({ externalId: `x${++n}`, date, amount, description, pending: false });
const sync = (...rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: rows }] });
const rows = () => L.listTransactions({ accountId: acct }).filter((t) => t.bank_description === DESC);
const on = (date: string) => rows().find((t) => t.date === date)!;
const payees = () => Object.fromEntries(rows().map((t) => [t.date, t.payee]));
const name = (date: string, payee: string) => run({ type: "setPayee", id: on(date).id, version: on(date).version, payee }).result as { followed: number; split: boolean; alsoUpdated: number };
const approve = (date: string) => run({ type: "approve", id: on(date).id, version: on(date).version });
const alias = () => q.get(L.db, "SELECT p.name, a.split_at FROM payee_aliases a JOIN payees p ON p.id = a.payee_id WHERE a.key = ?", "CEDAR WORKS ACH DEPOSIT");
const snapshot = () => ({
  rows: rows().map((t) => [t.id, t.payee, t.category_id, t.category_source, t.approved]),
  alias: q.all(L.db, "SELECT * FROM payee_aliases"),
});
const PAYDAYS = ["2026-09-04", "2026-09-18", "2026-10-02", "2026-10-16"];

beforeEach(() => {
  n = 0;
  L = new Ledger(openDb(":memory:"));
  acct = (L.execute({ type: "createAccount", name: "Checking" } as Command).result as any).id;
  sync(...PAYDAYS.map((d) => tx(d, 241200)));
  // One rename teaches the description; the other paychecks follow without anyone naming them.
  name("2026-09-04", PAY);
  sync(tx("2026-10-23", 18640));
});

describe("renaming a row", () => {
  it("still follows to the other waiting rows, approved ones aside", () => {
    approve("2026-09-04");
    const r = name("2026-10-23", EXPENSES);
    expect(r).toMatchObject({ followed: 3, split: false });
    expect(payees()).toEqual({ "2026-09-04": PAY, "2026-09-18": EXPENSES, "2026-10-02": EXPENSES, "2026-10-16": EXPENSES, "2026-10-23": EXPENSES });
  });
});

describe("changing a followed row back", () => {
  // Waiting paychecks a person never named: the rename takes them with it.
  beforeEach(() => {
    for (const d of PAYDAYS) approve(d);
    sync(tx("2026-10-30", 241200), tx("2026-11-13", 241200));
    expect(name("2026-10-23", EXPENSES)).toMatchObject({ followed: 2, split: false });
  });

  it("puts the others back and splits the description", () => {
    const r = name("2026-10-30", PAY);
    expect(r).toMatchObject({ followed: 1, split: true });
    expect(on("2026-11-13").payee).toBe(PAY);
    expect(on("2026-10-23").payee).toBe(EXPENSES);
    expect(alias()).toMatchObject({ name: PAY });
    expect(alias()!.split_at).not.toBeNull();
  });

  it("means the same after a typo was fixed on the first row", () => {
    name("2026-10-23", "Cedar Works refunds");
    expect(name("2026-10-30", PAY)).toMatchObject({ split: true });
    expect(on("2026-11-13").payee).toBe(PAY);
  });

  it("does not split when the first row is changed back", () => {
    const r = name("2026-10-23", PAY);
    expect(r).toMatchObject({ followed: 2, split: false });
    expect(alias()!.split_at).toBeNull();
  });

  it("undoes and redoes exactly", () => {
    const before = snapshot();
    const res = run({ type: "setPayee", id: on("2026-10-30").id, version: on("2026-10-30").version, payee: PAY });
    const after = snapshot();
    const undo = run({ type: "undoAction", actionId: res.actionId });
    expect(snapshot()).toEqual(before);
    run({ type: "undoAction", actionId: undo.actionId });
    expect(snapshot()).toEqual(after);
  });

  it("writes nothing on a stale version", () => {
    const before = snapshot();
    expect(() => run({ type: "setPayee", id: on("2026-10-30").id, version: 1, payee: PAY })).toThrow(ConflictError);
    expect(snapshot()).toEqual(before);
  });

  it("says so in the history of a row put back", () => {
    name("2026-10-30", PAY);
    expect(L.transactionDetail(on("2026-11-13").id)!.history.map((h) => h.kind)).toContain("payee_restored");
  });
});

describe("a row that arrived under the new name", () => {
  beforeEach(() => {
    for (const d of PAYDAYS) approve(d);
    expect(name("2026-10-23", EXPENSES)).toMatchObject({ followed: 0, split: false });
    sync(tx("2026-10-30", 241200), tx("2026-11-13", 241200));
    expect(on("2026-10-30").payee).toBe(EXPENSES);
  });

  it("splits when changed back, and the others arrived since follow it", () => {
    expect(name("2026-10-30", PAY)).toMatchObject({ followed: 1, split: true });
    expect(on("2026-11-13").payee).toBe(PAY);
    expect(on("2026-10-23").payee).toBe(EXPENSES);
    expect(alias()).toMatchObject({ name: PAY });
    expect(alias()!.split_at).not.toBeNull();
  });

  it("does not split for a name no other row with the description has", () => {
    expect(name("2026-10-30", "Someone else")).toMatchObject({ split: false });
  });
});

describe("a split description", () => {
  beforeEach(() => {
    for (const d of PAYDAYS) approve(d);
    name("2026-10-23", EXPENSES);
    sync(tx("2026-10-30", 241200));
    name("2026-10-30", PAY);
  });

  it("names new rows by what they look like, and learns nothing from its own names", () => {
    sync(tx("2026-11-05", 7525));
    // Only one odd row so far: not enough to be sure.
    expect(on("2026-11-05").payee).toBe(PAY);
    name("2026-11-05", EXPENSES);
    sync(tx("2026-11-09", 9100), tx("2026-11-13", 241200));
    expect(payees()).toMatchObject({ "2026-11-09": EXPENSES, "2026-11-13": PAY });
    expect(alias()).toMatchObject({ name: PAY });
    expect(L.transactionDetail(on("2026-11-09").id)!.history).toContainEqual(expect.objectContaining({ kind: "payee_named", how: "learned" }));
  });

  it("renames only the row typed into, and waiting rows like it follow unless a person named them", () => {
    sync(tx("2026-11-04", 6000), tx("2026-11-06", 8000));
    name("2026-11-06", "Bonus");
    name("2026-11-04", EXPENSES);
    expect(on("2026-11-06").payee).toBe("Bonus");
    expect(on("2026-10-23").payee).toBe(EXPENSES);
    expect(on("2026-10-30").payee).toBe(PAY);
  });

  it("keeps a hand-named row's payee through a re-guess", () => {
    sync(tx("2026-11-06", 241200));
    name("2026-11-06", "Bonus");
    L.refreshWaiting();
    expect(on("2026-11-06").payee).toBe("Bonus");
  });

  it("keeps the two payees' category histories apart", () => {
    const fun = (run({ type: "createCategory", parentId: null, name: "Fun money" }).result as any).id;
    const card = (L.execute({ type: "createAccount", name: "Card", accountType: "credit" } as Command).result as any).id;
    acct = card;
    sync(tx("2026-11-02", -500), tx("2026-11-03", -600));
    for (const d of ["2026-11-02", "2026-11-03"]) {
      name(d, EXPENSES);
      run({ type: "categorize", id: on(d).id, version: on(d).version, categoryId: fun });
      approve(d);
    }
    sync(tx("2026-11-20", -241200));
    expect(on("2026-11-20").category_id).not.toBe(fun);
  });

  it("is left alone by a bulk change", () => {
    const before = alias();
    const t = on("2026-10-30");
    run({ type: "applyChanges", changes: [{ id: t.id, payee: { from: t.payee, to: "Payroll" } }] });
    expect(alias()).toEqual(before);
    expect(on("2026-10-23").payee).toBe(EXPENSES);
  });
});

it("an import with no split description reads no rows for the chooser", () => {
  const seen: string[] = [];
  const prepare = L.db.prepare.bind(L.db);
  L.db.prepare = ((sql: string) => (seen.push(sql), prepare(sql))) as typeof L.db.prepare;
  sync(tx("2026-11-27", 241200));
  expect(seen.filter((s) => s.includes("split_at IS NOT NULL"))).toEqual([]);
});
