import { beforeEach, describe, expect, it } from "vitest";
import { ConflictError, Ledger, compareNames, descriptionKey, jsonExport, openDb, q, type Command, type ImportTx } from "../src/index.ts";

let L: Ledger;
let acct: string;
let n = 0;
const run = (cmd: Command, actor = "user", actionId?: string) => L.execute(cmd, actor, actionId);
const tx = (description: string, amount = -1500, extra: Partial<ImportTx> = {}): ImportTx => ({ externalId: `x${++n}`, date: "2026-11-05", amount, description, pending: false, ...extra });
const sync = (...rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: rows }] });
const payee = (name: string) => q.get(L.db, "SELECT * FROM payees WHERE name = ? COLLATE NOCASE", name)!;
const rows = () => L.listTransactions({ accountId: acct });
const rowsOf = (id: string) => rows().filter((t) => t.payee_id === id);
const add = (name: string, date = "2026-11-01") => (run({ type: "addTransaction", accountId: acct, date, amount: -500, payee: name }).result as any).id as string;
const rename = (name: string, to: string) => run({ type: "renamePayee", id: payee(name).id, version: payee(name).version, name: to });
const hide = (name: string, hidden = true) => run({ type: "setPayeesHidden", payees: [{ id: payee(name).id, version: payee(name).version }], hidden });
const hidden = (name: string) => !!payee(name).hidden_at;

// Everything these commands can touch, without the version and timestamp columns undo does not put back.
const snapshot = () =>
  ["payees", "payee_aliases", "rules", "proposals", "transactions"]
    .map((t) => q.all(L.db, `SELECT * FROM ${t} ORDER BY 1, 2`).map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => k !== "version" && k !== "updated_at")))).join("\n"))
    .join("\n--\n");

beforeEach(() => {
  n = 0;
  L = new Ledger(openDb(":memory:"));
  acct = (run({ type: "createAccount", name: "Checking", last4: "1234" }).result as any).id;
});

describe("renamePayee", () => {
  it("shows the new name on every row without writing one, and later imports follow", () => {
    sync(tx("GREENGROCER 12 PORTLAND OR"), tx("GREENGROCER 12 PORTLAND OR"));
    const old = rows()[0].payee!;
    const id = payee(old).id;
    run({ type: "approve", id: rows()[0].id, version: rows()[0].version });
    run({ type: "createRule", pattern: "NOTHING", payee: old } as Command);
    const versions = rows().map((t) => t.version);

    rename(old, "Green Grocer");

    expect(rows().map((t) => t.payee)).toEqual(["Green Grocer", "Green Grocer"]);
    expect(rows().map((t) => t.version)).toEqual(versions);
    expect(q.get(L.db, "SELECT set_payee FROM rules WHERE pattern = 'NOTHING'")!.set_payee).toBe("Green Grocer");
    expect(L.getPayee(id)!.descriptions).toEqual([descriptionKey("GREENGROCER 12 PORTLAND OR")]);
    const count = q.all(L.db, "SELECT 1 FROM payees").length;
    sync(tx("GREENGROCER 12 PORTLAND OR"));
    expect(rowsOf(id)).toHaveLength(3);
    expect(q.all(L.db, "SELECT 1 FROM payees")).toHaveLength(count);
  });

  it("undo restores all of it", () => {
    sync(tx("GREENGROCER 12 PORTLAND OR"));
    const old = rows()[0].payee!;
    run({ type: "createRule", pattern: "NOTHING", payee: old } as Command);
    const before = snapshot();
    const { actionId } = rename(old, "Green Grocer");
    run({ type: "undoAction", actionId });
    expect(snapshot()).toBe(before);
  });

  it("learns the bank's own payee name, so another description with it follows", () => {
    sync(tx("00012345 SPRINGFIELD IL", -900, { raw: { payee: "Pine Market" } }));
    const id = payee("Pine Market").id;
    rename("Pine Market", "Pine");
    sync(tx("00067890 RIVERTON WY", -900, { raw: { payee: "Pine Market" } }));
    expect(rowsOf(id)).toHaveLength(2);
    expect(q.get(L.db, "SELECT 1 FROM payees WHERE name = 'Pine Market'")).toBeUndefined();
    expect(L.getPayee(id)!.descriptions).toContain("PINE MARKET");
  });

  it("leaves a description that already means another payee", () => {
    sync(tx("PINE MARKET"));
    add("Other");
    const key = descriptionKey("PINE MARKET");
    q.run(L.db, "INSERT INTO payee_aliases (key, payee_id) VALUES (?, ?)", key, payee("Other").id);
    rename(rows().find((t) => t.bank_description)!.payee!, "Pine");
    expect(q.get(L.db, "SELECT payee_id FROM payee_aliases WHERE key = ?", key)!.payee_id).toBe(payee("Other").id);
  });

  it("leaves a shared description meaning what it did", () => {
    sync(tx("CEDAR WORKS", -200000), tx("CEDAR WORKS", -4100));
    const [a, b] = rows();
    const usual = a.payee!;
    run({ type: "setPayee", id: a.id, version: a.version, payee: "Cedar Works expenses" });
    const followed = rows().find((t) => t.id === b.id)!;
    run({ type: "setPayee", id: b.id, version: followed.version, payee: usual });
    const alias = () => q.get(L.db, "SELECT payee_id, split_at FROM payee_aliases WHERE key = ?", descriptionKey("CEDAR WORKS"))!;
    const before = { ...alias() };
    expect(before.split_at).not.toBeNull();
    const id = payee(usual).id;
    expect(before.payee_id).toBe(id);

    rename(usual, "Cedar Pay");
    expect({ ...alias() }).toEqual(before);
    const count = q.all(L.db, "SELECT 1 FROM payees").length;
    // The chooser still names a row like the one changed back with the renamed payee.
    sync(tx("CEDAR WORKS", b.amount));
    expect(rows().filter((t) => t.amount === b.amount).map((t) => t.payee_id)).toEqual([id, id]);
    expect(q.all(L.db, "SELECT 1 FROM payees")).toHaveLength(count);
  });

  it("refuses a stale version, a taken name, no name and the starting balance", () => {
    run({ type: "createAccount", name: "Savings", startingBalance: 100 });
    add("Green Grocer");
    add("Pine Market");
    const p = payee("Pine Market");
    expect(() => run({ type: "renamePayee", id: p.id, version: p.version + 1, name: "Pine" })).toThrow(ConflictError);
    expect(() => rename("Pine Market", "green grocer")).toThrow(expect.objectContaining({ code: "payee_exists" }));
    expect(() => rename("Pine Market", "  ")).toThrow(/1 to 100/);
    expect(() => rename("Pine Market", "x".repeat(101))).toThrow(/1 to 100/);
    expect(() => rename("Pine Market", "starting balance")).toThrow(/starting balance/i);
    expect(() => rename("Starting Balance", "Opening")).toThrow(/starting balance/i);
    rename("Pine Market", "PINE MARKET");
    expect(payee("Pine Market").name).toBe("PINE MARKET");
  });

  it("an undo that would repeat a name taken since is refused", () => {
    add("Green Grocer");
    const { actionId } = rename("Green Grocer", "Grocer");
    add("Green Grocer");
    expect(() => run({ type: "undoAction", actionId })).toThrow(expect.objectContaining({ code: "undo_conflict" }));
    expect(payee("Grocer")).toBeTruthy();
  });
});

describe("hiding", () => {
  beforeEach(() => {
    sync(tx("PINE MARKET"));
    add("Green Grocer");
  });

  it("changes no transaction, and undo shows it again", () => {
    const before = snapshot();
    const tx0 = JSON.stringify(q.all(L.db, "SELECT * FROM transactions"));
    const name = rows().find((t) => t.bank_description)!.payee!;
    const { actionId } = hide(name);
    expect(hidden(name)).toBe(true);
    expect(JSON.stringify(q.all(L.db, "SELECT * FROM transactions"))).toBe(tx0);
    expect(L.listPayees().find((p) => p.name === name)!.hidden).toBe(true);
    run({ type: "undoAction", actionId });
    expect(snapshot()).toBe(before);
  });

  it("an import shows it again", () => {
    const name = rows().find((t) => t.bank_description)!.payee!;
    hide(name);
    sync(tx("PINE MARKET"), tx("PINE MARKET"));
    expect(hidden(name)).toBe(false);
    expect(q.all(L.db, "SELECT 1 FROM events WHERE type = 'payee.shown'")).toHaveLength(1);
  });

  it("a bank update that keeps the row's payee leaves it hidden", () => {
    sync(tx("GREEN GROCER", -700, { externalId: "p1", pending: true }));
    const row = () => rows().find((t) => t.amount === -700)!;
    expect(row().payee_id).toBe(payee("Green Grocer").id);
    hide("Green Grocer");
    sync(tx("GREEN GROCER 1234 SPRINGFIELD IL", -700, { externalId: "p1" }));
    expect(row()).toMatchObject({ payee_id: payee("Green Grocer").id, pending: false, bank_description: "GREEN GROCER 1234 SPRINGFIELD IL" });
    expect(hidden("Green Grocer")).toBe(true);
  });

  it("undoing the import that showed it leaves it shown", () => {
    hide("Green Grocer");
    const first = sync(tx("GREEN GROCER", -700));
    sync(tx("GREEN GROCER", -800));
    const version = payee("Green Grocer").version;
    run({ type: "undoBatch", batchId: first.batchId });
    expect(hidden("Green Grocer")).toBe(false);
    expect(payee("Green Grocer").version).toBe(version);
  });

  it("undoing the history import that showed it leaves it shown", () => {
    hide("Green Grocer");
    L.importHistory({
      origin: "ynab",
      leftovers: "leave",
      accounts: [{ accountId: acct, rows: [{ date: "2026-10-01", amount: -300, payee: "Green Grocer", memo: null, cleared: "cleared", raw: { account: "Checking", lines: [] } }] }],
    });
    expect(hidden("Green Grocer")).toBe(false);
    L.undoLastImport();
    expect(hidden("Green Grocer")).toBe(false);
  });

  it("a typed name shows it again, and undoing that hides it again", () => {
    hide("Green Grocer");
    const row = rows().find((t) => t.bank_description)!;
    const { actionId } = run({ type: "setPayee", id: row.id, version: row.version, payee: "Green Grocer" });
    expect(hidden("Green Grocer")).toBe(false);
    run({ type: "undoAction", actionId });
    expect(hidden("Green Grocer")).toBe(true);
    add("green grocer");
    expect(hidden("Green Grocer")).toBe(false);
  });

  it("a merge into it shows it again", () => {
    hide("Green Grocer");
    const from = payee(rows().find((t) => t.bank_description)!.payee!);
    run({ type: "mergePayees", id: from.id, version: from.version, intoId: payee("Green Grocer").id });
    expect(hidden("Green Grocer")).toBe(false);
  });

  it("refuses the starting balance and a stale version, all or nothing", () => {
    run({ type: "createAccount", name: "Savings", startingBalance: 100 });
    expect(() => hide("Starting Balance")).toThrow(/starting balance/i);
    const a = payee("Green Grocer");
    const b = payee(rows().find((t) => t.bank_description)!.payee!);
    expect(() => run({ type: "setPayeesHidden", payees: [{ id: a.id, version: a.version }, { id: b.id, version: b.version + 1 }], hidden: true })).toThrow(ConflictError);
    expect(hidden("Green Grocer")).toBe(false);
  });
});

it("merging several through one action id is one undo", () => {
  for (const name of ["Alpha", "Bravo", "Charlie", "Delta"]) add(name);
  const before = snapshot();
  const into = payee("Delta");
  for (const name of ["Alpha", "Bravo", "Charlie"]) run({ type: "mergePayees", id: payee(name).id, version: payee(name).version, intoId: into.id }, "user", "together");
  expect(rowsOf(into.id)).toHaveLength(4);
  run({ type: "undoAction", actionId: "together" });
  expect(snapshot()).toBe(before);
});

describe("reads", () => {
  it("lists count, last use and descriptions", () => {
    sync(tx("PINE MARKET"));
    add("Green Grocer", "2026-10-02");
    add("Green Grocer", "2026-12-02");
    const list = L.listPayees();
    expect(list[0]).toMatchObject({ name: "Green Grocer", n: 2, lastUsed: "2026-12-02", hidden: false, descriptions: [] });
    expect(list[1]).toMatchObject({ n: 1, lastUsed: "2026-11-05", descriptions: [] });
    rename(list[1].name, "Pine");
    expect(L.getPayee(list[1].id)!.descriptions).toEqual([descriptionKey("PINE MARKET")]);
    expect(L.getPayee(list[0].id)).toEqual(list[0]);
    expect(L.getPayee("nope")).toBeUndefined();
  });

  it("the JSON download says which are hidden", () => {
    add("Green Grocer");
    hide("Green Grocer");
    const data = JSON.parse([...jsonExport(L.db, { household: "Home", exportedAt: "2026-12-01T00:00:00Z" })].join(""));
    expect(data.payees).toEqual([{ id: payee("Green Grocer").id, name: "Green Grocer", hiddenAt: expect.any(String) }]);
  });
});

/** What `listLookalikes` should answer, the slow way: every pair through `compareNames`. */
function everyPair() {
  const list = L.listPayees().filter((p) => !p.hidden);
  const created = new Map(q.all(L.db, "SELECT id, created_at FROM payees").map((r) => [r.id as string, r.created_at as string]));
  const best = new Map<string, { into: (typeof list)[number]; score: number; kind: string }>();
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const [a, b] = [list[i], list[j]];
      const hit = compareNames(a.name, b.name);
      if (!hit) continue;
      const aNewer = created.get(a.id)! > created.get(b.id)! || (created.get(a.id) === created.get(b.id) && a.id > b.id);
      const [from, into] = a.n < b.n || (a.n === b.n && aNewer) ? [a, b] : [b, a];
      const old = best.get(from.id);
      if (!old || hit.score > old.score || (hit.score === old.score && (into.name.localeCompare(old.into.name, "en", { sensitivity: "base" }) || (into.id < old.into.id ? -1 : 1)) < 0)) best.set(from.id, { into, ...hit });
    }
  }
  return [...best].map(([from, x]) => `${from}>${x.into.id} ${x.kind} ${x.score}`).sort();
}
const pairs = () => L.listLookalikes().map((p) => `${p.from.id}>${p.into.id} ${p.kind} ${p.score}`).sort();
const names = () => L.listLookalikes().map((p) => `${p.from.name} > ${p.into.name} (${p.kind})`);

/** Payees with one row each, straight into the tables: thousands of commands would take too long. */
function seed(list: string[]) {
  L.db.exec("BEGIN");
  const p = L.db.prepare("INSERT INTO payees (id, name, created_at) VALUES (?, ?, '2026-01-01')");
  const t = L.db.prepare("INSERT INTO transactions (id, account_id, date, amount, payee_id, created_at, updated_at) VALUES (?, ?, '2026-11-01', -100, ?, '2026-01-01', '2026-01-01')");
  list.forEach((name, i) => {
    p.run(`p${i}`, name);
    t.run(`t${i}`, acct, `p${i}`);
  });
  L.db.exec("COMMIT");
}

/** The same run of numbers every time. */
function random(seedValue: number) {
  let s = seedValue;
  return (below: number) => {
    s = (s * 48271) % 2147483647;
    return s % below;
  };
}

describe("listLookalikes", () => {
  it("finds each kind, and a typo in the only word; fewer rows merge into more", () => {
    seed(["Starbucks", "Starbuck", "Shell", "Shell Oil 57444", "The Home Depot", "Home Depot Inc", "Amazon", "Amazon Prime"]);
    add("Starbucks");
    add("Shell");
    add("Home Depot Inc");
    expect(names()).toEqual(["Shell Oil 57444 > Shell (prefix)", "Starbuck > Starbucks (fuzzy)", "The Home Depot > Home Depot Inc (same)"]);
    expect(pairs()).toEqual(everyPair());
  });

  it("matches comparing every pair on many made-up names", () => {
    const next = random(7);
    const words = ["SHELL", "SHEL", "STARBUCKS", "STARBUCK", "BLUE", "BOTTLE", "COFFEE", "OIL", "MARKET", "PINE", "PINES", "GREEN", "GROCER", "GROCERS", "AB", "THE", "INC", "12", "3456", "PORTLAND", "MARTHAS", "MARHTAS"];
    const letter = () => "ABCDEFGHIJKLMNOPQRSTUVWXYZ"[next(26)];
    const made = new Set<string>();
    while (made.size < 500) {
      const parts = Array.from({ length: 1 + next(3) }, () => words[next(words.length)]);
      // A typo, a dropped or an added letter.
      let name = parts.join(" ");
      const at = next(name.length);
      if (next(3) === 0) name = name.slice(0, at) + letter() + name.slice(at + next(2));
      made.add(name.trim() || "X");
    }
    seed([...new Set([...made].map((s) => s.replace(/\s+/g, " ")))]);
    expect(pairs().length).toBeGreaterThan(50);
    expect(pairs()).toEqual(everyPair());
  });

  it("answers quickly for 2,000 payees", () => {
    const next = random(11);
    const word = () => Array.from({ length: 4 + next(8) }, () => "AEIOUBCDLMNRST"[next(14)]).join("");
    const made = new Set<string>();
    while (made.size < 2000) made.add(next(4) === 0 ? word() : `${word()} ${word()}`);
    seed([...made]);
    const start = performance.now();
    L.listLookalikes();
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("a pair kept apart stays gone, and undo brings it back", () => {
    add("Starbucks");
    add("Starbuck");
    expect(names()).toHaveLength(1);
    const [p] = L.listLookalikes();
    const { actionId } = run({ type: "keepPayeesApart", id: p.from.id, otherId: p.into.id });
    expect(names()).toEqual([]);
    expect(L.listProposals({ status: "all" })[0]).toMatchObject({ status: "dismissed", transactionId: null, origin: { kind: "gmoney", name: "lookalike" } });
    run({ type: "keepPayeesApart", id: p.into.id, otherId: p.from.id });
    expect(L.listProposals({ status: "all" })).toHaveLength(1);
    run({ type: "undoAction", actionId });
    expect(names()).toHaveLength(1);
  });

  it("lists a pair already asked about, and Keep separate dismisses that question", () => {
    sync(tx("SHELL 100"));
    sync(tx("SHELL OIL 57444 SAN JOSE CA"));
    const question = L.listProposals({ status: "open" })[0];
    expect(names()).toHaveLength(1);
    const [p] = L.listLookalikes();
    const { actionId } = run({ type: "keepPayeesApart", id: p.from.id, otherId: p.into.id });
    expect(L.listProposals({ status: "all" })).toHaveLength(1);
    expect(L.listProposals({ status: "all" })[0]).toMatchObject({ id: question.id, status: "dismissed" });
    expect(names()).toEqual([]);
    run({ type: "undoAction", actionId });
    expect(L.listProposals({ status: "open" })[0].id).toBe(question.id);
  });

  it("leaves hidden payees out, and is empty while look-alike questions are off", () => {
    add("Starbucks");
    add("Starbuck");
    hide("Starbuck");
    expect(names()).toEqual([]);
    hide("Starbuck", false);
    run({ type: "setAiSetting", key: "lookalike_payees", value: "off" });
    expect(names()).toEqual([]);
  });
});
