import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, Ledger, openDb, q, type Command, type ImportTx } from "../src/index.ts";
import { PayeeLookup, pickPayee, trustedSamples, type Sample } from "../src/payee-split.ts";
import { reguessTransaction } from "../src/import-categories.ts";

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

const DESC = "CEDAR WORKS";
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
const alias = () => q.get(L.db, "SELECT p.name, a.split_at FROM payee_aliases a JOIN payees p ON p.id = a.payee_id WHERE a.key = ?", DESC);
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

  it("leaves an approved row as it is", () => {
    approve("2026-11-13");
    name("2026-10-30", PAY);
    expect(on("2026-11-13").payee).toBe(EXPENSES);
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

describe("categories when rows go back", () => {
  let cats: Record<string, string>;
  const category = (c: string) => (run({ type: "createCategory", parentId: null, name: c }).result as any).id as string;
  const row = (date: string) => q.get(L.db, "SELECT category_id, category_source, payee_id FROM transactions WHERE id = ?", on(date).id)!;
  const open = (date: string) => q.all(L.db, "SELECT category_id FROM proposals WHERE transaction_id = ? AND status = 'open'", on(date).id);

  beforeEach(() => {
    for (const d of PAYDAYS) approve(d);
    cats = { fun: category("Fun money"), dining: category("Eating out"), home: category("Home things") };
    acct = (L.execute({ type: "createAccount", name: "Card", accountType: "credit" } as Command).result as any).id;
    run({ type: "addTransaction", accountId: acct, date: "2026-09-01", amount: -100, payee: EXPENSES, categoryId: cats.fun });
    sync(tx("2026-11-02", -500), tx("2026-11-03", -600), tx("2026-11-04", -700), tx("2026-11-05", -800), tx("2026-11-06", -900));
    run({ type: "proposeSuggestions", origin: { kind: "feature", name: "categorize", model: "m", aiCallId: null }, items: [{ kind: "category", transactionId: on("2026-11-02").id, categoryId: cats.dining }] } as Command);
    name("2026-11-05", EXPENSES);
    // Named by hand since, by a bulk change, which leaves the other rows alone.
    const bonus = on("2026-11-04");
    run({ type: "applyChanges", changes: [{ id: bonus.id, payee: { from: bonus.payee, to: "Bonus" } }] } as Command);
  });

  it("puts guesses back and reopens the model's", () => {
    expect(row("2026-11-02")).toMatchObject({ category_id: cats.fun });
    expect(open("2026-11-02")).toEqual([]);
    expect(name("2026-11-06", PAY)).toMatchObject({ split: true });
    expect(row("2026-11-02")).toMatchObject({ category_id: cats.dining, category_source: "model" });
    expect(on("2026-11-02").payee).toBe(PAY);
    expect(open("2026-11-02")).toEqual([{ category_id: cats.dining }]);
    expect(row("2026-11-03")).toMatchObject({ category_id: null });
    expect(on("2026-11-04").payee).toBe("Bonus");
  });

  it("leaves an assistant's category where it is when the rows go back", () => {
    const [r] = run({ type: "proposeSuggestions", origin: { kind: "mcp", name: "Claude", model: "m", aiCallId: null }, items: [{ kind: "category", transactionId: on("2026-11-02").id, categoryId: cats.home }] } as Command).result as { status: string }[];
    expect(r!.status).toBe("created");
    name("2026-11-06", PAY);
    expect(on("2026-11-02").payee).toBe(PAY);
    expect(row("2026-11-02")).toMatchObject({ category_id: cats.home, category_source: "model" });
    expect(open("2026-11-02")).toEqual([{ category_id: cats.home }]);
  });

  it("keeps a category a person set since", () => {
    run({ type: "categorize", id: on("2026-11-03").id, version: on("2026-11-03").version, categoryId: cats.home });
    // Named by hand since, with the same name the rename gave it.
    name("2026-11-02", EXPENSES);
    name("2026-11-06", PAY);
    expect(on("2026-11-02").payee).toBe(EXPENSES);
    expect(row("2026-11-03")).toMatchObject({ category_id: cats.home, category_source: "user" });
    expect(on("2026-11-03").payee).toBe(PAY);
  });

  it("undoes and redoes all of it", () => {
    const state = () => ({ ...snapshot(), proposals: q.all(L.db, "SELECT id, status FROM proposals ORDER BY id") });
    const before = state();
    const res = run({ type: "setPayee", id: on("2026-11-06").id, version: on("2026-11-06").version, payee: PAY });
    const after = state();
    const undo = run({ type: "undoAction", actionId: res.actionId });
    expect(state()).toEqual(before);
    run({ type: "undoAction", actionId: undo.actionId });
    expect(state()).toEqual(after);
  });
});

describe("what a split leaves alone", () => {
  let other: string;
  beforeEach(() => {
    for (const d of PAYDAYS) approve(d);
    name("2026-10-23", EXPENSES);
    sync(tx("2026-10-30", 241200));
    name("2026-10-30", PAY);
    other = acct;
  });

  it("follows a second odd row to the waiting ones like it", () => {
    sync(tx("2026-11-05", 7525), tx("2026-11-06", 7600));
    expect(on("2026-11-06").payee).toBe(PAY);
    expect(name("2026-11-05", EXPENSES).followed).toBe(1);
    expect(on("2026-11-06").payee).toBe(EXPENSES);
  });

  it("takes no row as evidence about itself", () => {
    sync(tx("2026-11-05", 7525));
    name("2026-11-05", EXPENSES);
    const t = on("2026-11-05");
    const row = { accountId: acct, description: DESC, date: t.date, amount: t.amount };
    expect(new PayeeLookup(L).find(row)!.name).toBe(EXPENSES);
    expect(new PayeeLookup(L).find({ ...row, id: t.id })!.name).toBe(PAY);
  });

  it("takes no name nobody reviewed as evidence", () => {
    sync(tx("2026-11-13", 241200));
    // As if the chooser had named it: the other payee, set by no one.
    q.run(L.db, "UPDATE transactions SET payee_id = (SELECT id FROM payees WHERE name = ?) WHERE id = ?", EXPENSES, on("2026-11-13").id);
    sync(tx("2026-11-16", 18640));
    expect(on("2026-11-16").payee).toBe(PAY);
  });

  it("keeps the usual payee's category history off the other payee's rows", () => {
    const fun = (run({ type: "createCategory", parentId: null, name: "Fun money" }).result as any).id;
    acct = (L.execute({ type: "createAccount", name: "Card", accountType: "credit" } as Command).result as any).id;
    for (const d of ["2026-09-01", "2026-09-02"]) run({ type: "addTransaction", accountId: acct, date: d, amount: -100, payee: PAY, categoryId: fun });
    sync(tx("2026-11-20", -500));
    name("2026-11-20", EXPENSES);
    q.run(L.db, "UPDATE transactions SET category_id = NULL, category_source = NULL WHERE id = ?", on("2026-11-20").id);
    L.refreshWaiting();
    expect(on("2026-11-20").category_id).toBeNull();
    reguessTransaction(L, q.get(L.db, "SELECT * FROM transactions WHERE id = ?", on("2026-11-20").id)!);
    expect(on("2026-11-20")).toMatchObject({ category_id: null, payee: EXPENSES });
    expect(other).not.toBe(acct);
  });

  it("keeps a row's own category history through that refresh", () => {
    const category = (c: string) => (run({ type: "createCategory", parentId: null, name: c }).result as any).id as string;
    const [fun, home] = [category("Fun money"), category("Home things")];
    acct = (L.execute({ type: "createAccount", name: "Card", accountType: "credit" } as Command).result as any).id;
    for (const [d, payee, categoryId] of [["2026-09-01", PAY, home], ["2026-09-02", PAY, home], ["2026-09-03", EXPENSES, fun]]) {
      run({ type: "addTransaction", accountId: acct, date: d!, amount: -18640, payee: payee!, categoryId: categoryId! });
    }
    sync(tx("2026-11-20", -18600), tx("2026-11-21", -18610));
    const swept = on("2026-11-20");
    run({ type: "applyChanges", changes: [{ id: swept.id, payee: { from: swept.payee, to: EXPENSES } }] } as Command);
    const kept = () => q.get(L.db, "SELECT category_id FROM transactions WHERE id = ?", on("2026-11-21").id)!.category_id;
    expect(on("2026-11-21").payee).toBe(PAY);
    L.reguessPayees([q.get(L.db, "SELECT id FROM payees WHERE name = ?", PAY)!.id as string]);
    expect(kept()).toBe(home);
  });

  it("isn't renamed by the category refresh that follows a pick", () => {
    sync(tx("2026-11-05", 7525), tx("2026-11-09", 7600));
    name("2026-11-05", EXPENSES);
    q.run(L.db, "UPDATE transactions SET payee_id = (SELECT id FROM payees WHERE name = ?) WHERE id = ?", PAY, on("2026-11-09").id);
    L.reguessPayees([q.get(L.db, "SELECT id FROM payees WHERE name = ?", PAY)!.id as string]);
    expect(on("2026-11-09").payee).toBe(PAY);
  });
});

it("counts in followed only the rows whose payee moved", () => {
  for (const d of [...PAYDAYS, "2026-10-23"]) approve(d);
  const fun = (run({ type: "createCategory", parentId: null, name: "Fun money" }).result as any).id;
  acct = (L.execute({ type: "createAccount", name: "Card", accountType: "credit" } as Command).result as any).id;
  run({ type: "addTransaction", accountId: acct, date: "2026-09-01", amount: -100, payee: EXPENSES, categoryId: fun });
  sync(tx("2026-11-02", -500), tx("2026-11-03", -600));
  name("2026-11-02", "Bonus");
  expect(name("2026-11-03", EXPENSES)).toMatchObject({ followed: 0, alsoUpdated: 1 });
});

it("changes back to the payee the earlier name was merged into", () => {
  const id = (n: string) => q.get(L.db, "SELECT id, version FROM payees WHERE name = ?", n)!;
  approve("2026-09-04");
  sync(tx("2026-10-30", 241200));
  name("2026-10-23", EXPENSES);
  const from = id(PAY);
  run({ type: "addTransaction", accountId: acct, date: "2026-09-01", amount: 100, payee: "Cedar Works Inc", categoryId: null });
  run({ type: "mergePayees", id: from.id as string, version: from.version as number, intoId: id("Cedar Works Inc").id as string } as Command);
  sync(tx("2026-11-13", 241200));
  expect(name("2026-11-13", "Cedar Works Inc")).toMatchObject({ split: true });
});

describe("undoing an older rename after a split", () => {
  const conflict = (actionId: string) => expect(() => run({ type: "undoAction", actionId })).toThrow(/changed/i);
  const split = () => {
    for (const d of PAYDAYS) approve(d);
    sync(tx("2026-10-30", 241200));
    name("2026-10-23", EXPENSES);
    name("2026-10-30", PAY);
  };

  it.each([
    ["created the alias", []],
    ["changed an existing one", ["Old Co"]],
  ])("is refused when it %s", (_, first) => {
    q.run(L.db, "DELETE FROM payee_aliases");
    for (const n of first) name("2026-09-18", n);
    const older = run({ type: "setPayee", id: on("2026-09-04").id, version: on("2026-09-04").version, payee: PAY });
    split();
    const before = q.all(L.db, "SELECT * FROM payee_aliases");
    conflict(older.actionId);
    expect(q.all(L.db, "SELECT * FROM payee_aliases")).toEqual(before);
  });

  it("is refused for a rename recorded before split_at existed", () => {
    q.run(L.db, "DELETE FROM payee_aliases");
    const older = run({ type: "setPayee", id: on("2026-09-04").id, version: on("2026-09-04").version, payee: PAY });
    q.run(L.db, "UPDATE events SET data = json_remove(data, '$.undo.row.split_at', '$.after.split_at') WHERE type = 'payee.alias_learned'");
    split();
    conflict(older.actionId);
  });
});

it("an import with no split description reads no rows for the chooser", () => {
  const seen: string[] = [];
  const prepare = L.db.prepare.bind(L.db);
  L.db.prepare = ((sql: string) => (seen.push(sql), prepare(sql))) as typeof L.db.prepare;
  sync(tx("2026-11-27", 241200));
  expect(seen.filter((s) => s.includes("split_at IS NOT NULL"))).toEqual([]);
});
