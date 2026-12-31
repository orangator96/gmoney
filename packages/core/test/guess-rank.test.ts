import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, normalizeTransactionQuery, openDb, q, type Command, type ImportTx, type ProposalItem, type ProposalOrigin, type ProposalResult } from "../src/index.ts";

let L: Ledger;
let acct: string;

const mine: ProposalOrigin = { kind: "mcp", name: "Test Client", model: "test-model" };
const run = (cmd: Command, actor = "user:u1/token:t1", actionId?: string) => L.execute(cmd, actor, actionId);
const propose = (items: ProposalItem[], origin: ProposalOrigin = mine) => run({ type: "proposeSuggestions", origin, items } as Command).result as ProposalResult[];
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const tx = (externalId: string, date: string, description: string): ImportTx => ({ externalId, date, amount: -2000, description, pending: false });
const load = (...transactions: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions }] });
const byDate = (date: string) => L.listTransactions({ accountId: acct }).find((t) => t.date === date)!;
const get = (id: string) => L.getTransaction(id)!;
const open = () => L.listProposals({ status: "open" }).filter((p) => p.kind === "category");
const suggest = (id: string, name: string, origin = mine) => propose([{ kind: "category", transactionId: id, categoryId: cat(name) }], origin)[0]!;
const code = (r: ProposalResult) => (r.status === "skipped" ? r.code : r.status);

/** A row guessed Dining Out from the payee's past. */
const guessed = () => {
  load(tx("old", "2026-11-01", "CORNER CAFE"));
  const old = byDate("2026-11-01");
  run({ type: "categorize", id: old.id, version: old.version, categoryId: cat("Dining Out") });
  run({ type: "approve", id: old.id, version: get(old.id).version });
  load(tx("new", "2026-11-05", "CORNER CAFE"));
  const t = byDate("2026-11-05");
  expect(t).toMatchObject({ category_id: cat("Dining Out"), category_source: "history" });
  return t.id;
};

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (run({ type: "createAccount", name: "Checking", last4: "1234" }).result as { id: string }).id;
});

describe("replacing gmoney's own guess", () => {
  it("takes the guess's place, and history doesn't take it back", () => {
    const id = guessed();
    expect(code(suggest(id, "Groceries"))).toBe("created");
    const stays = () => {
      expect(get(id)).toMatchObject({ category_id: cat("Groceries"), category_source: "model", approved: false });
      expect(open()).toHaveLength(1);
    };
    stays();
    L.refreshWaiting();
    L.reguessPayees([get(id).payee_id!]);
    stays();
    const payee = q.get(L.db, "SELECT id, version FROM payees WHERE id = ?", get(id).payee_id)!;
    run({ type: "renamePayee", id: payee.id as string, version: payee.version as number, name: "Corner Cafe Downtown" });
    stays();
    load(tx("new", "2026-11-05", "CORNER CAFE STORE 12"));
    stays();
  });

  it("replaces the model guess of gmoney's own feature", () => {
    load(tx("a", "2026-11-05", "BOOK SHOP"));
    const id = byDate("2026-11-05").id;
    expect(code(suggest(id, "Dining Out", { kind: "feature", name: "categorize", model: "m" }))).toBe("created");
    expect(code(suggest(id, "Groceries"))).toBe("created");
    expect(open().map((p) => p.origin.kind)).toEqual(["mcp"]);
    expect(get(id).category_id).toBe(cat("Groceries"));
  });

  it("leaves rules, choices, other assistants and the same category alone", () => {
    const id = guessed();
    const at = get(id).version;
    expect(code(suggest(id, "Dining Out"))).toBe("no_difference");
    expect(code(suggest(id, "Groceries", { kind: "feature", name: "categorize", model: "m" }))).toBe("has_category");
    expect(get(id).version).toBe(at);
    expect(code(suggest(id, "Groceries"))).toBe("created");
    expect(code(suggest(id, "Coffee", { ...mine, name: "Other" }))).toBe("already_proposed");
    run({ type: "categorize", id, version: get(id).version, categoryId: cat("Coffee") });
    expect(code(suggest(id, "Groceries"))).toBe("has_category");
    run({ type: "createRule", pattern: "BOOK", categoryId: cat("Shopping") });
    load(tx("b", "2026-11-07", "BOOK SHOP"));
    expect(code(suggest(byDate("2026-11-07").id, "Groceries"))).toBe("set_by_rule");
  });

  it("gives way to a rule made afterwards", () => {
    const id = guessed();
    suggest(id, "Groceries");
    run({ type: "createRule", pattern: "CORNER", categoryId: cat("Coffee") });
    L.refreshWaiting();
    expect(get(id)).toMatchObject({ category_id: cat("Coffee"), category_source: "rule" });
    expect(open()).toHaveLength(0);
  });

  it("gives the row gmoney's guess again when dismissed, and undo brings the suggestion back", () => {
    const id = guessed();
    const r = suggest(id, "Groceries") as { id: string };
    const { actionId } = run({ type: "dismissProposals", ids: [r.id] }, "user");
    expect(get(id)).toMatchObject({ category_id: cat("Dining Out"), category_source: "history" });
    run({ type: "undoAction", actionId }, "user");
    expect(get(id)).toMatchObject({ category_id: cat("Groceries"), category_source: "model" });
    expect(open()).toHaveLength(1);
  });

  it("finds waiting rows by how they were guessed", () => {
    const id = guessed();
    const ids = (guessedFrom: ("history" | "model")[]) => L.listTransactions({ guessedFrom }).map((t) => t.id);
    expect(ids(["history"])).toEqual([id]);
    expect(ids(["model"])).toEqual([]);
    suggest(id, "Groceries");
    expect(ids(["history"])).toEqual([]);
    expect(ids(["model"])).toEqual([id]);
  });

  it("gives way to a bank update a rule or a transfer reading takes, and undoing that import brings it back", () => {
    const rule = guessed();
    suggest(rule, "Groceries");
    run({ type: "createRule", pattern: "PLAZA", categoryId: cat("Coffee") });
    const { batchId } = load(tx("new", "2026-11-05", "CORNER CAFE PLAZA"));
    expect(get(rule)).toMatchObject({ category_id: cat("Coffee"), category_source: "rule" });
    expect(open()).toHaveLength(0);
    run({ type: "undoBatch", batchId }, "user");
    expect(get(rule)).toMatchObject({ category_id: cat("Groceries"), category_source: "model" });
    expect(open()).toHaveLength(1);
    load(tx("new", "2026-11-05", "ONLINE TRANSFER TO SAVINGS"));
    expect(get(rule)).toMatchObject({ category_id: null });
    expect(open()).toHaveLength(0);
  });

  it("takes a transfer's category off even when the new guess comes from similar rows or the file", () => {
    const id = guessed();
    suggest(id, "Groceries");
    const hint = { key: "file:x", text: "Coffee" };
    q.run(L.db, "INSERT INTO import_category_settings (key, label, mode, version, created_at, updated_at) VALUES ('file:x', 'File', 'map', 1, '2026-01-01', '2026-01-01')");
    q.run(L.db, "INSERT INTO import_category_maps (id, key, source_category, category_id, version, created_at, updated_at) VALUES ('m1', 'file:x', 'Coffee', ?, 1, '2026-01-01', '2026-01-01')", cat("Coffee"));
    load({ ...tx("new", "2026-11-05", "ONLINE TRANSFER TO SAVINGS"), category: hint });
    expect(get(id)).toMatchObject({ category_id: null });
    expect(open()).toHaveLength(0);
  });

  it("leaves no suggestion open on a row that an import brings back", () => {
    load(tx("old", "2026-11-01", "BOOK SHOP"));
    const { batchId } = load(tx("new", "2026-11-05", "CORNER CAFE"));
    const id = byDate("2026-11-05").id;
    suggest(id, "Groceries");
    run({ type: "undoBatch", batchId }, "user");
    load(tx("new", "2026-11-05", "CORNER CAFE"));
    expect(get(byDate("2026-11-05").id)).toBeTruthy();
    expect(open()).toHaveLength(0);
    expect(code(suggest(byDate("2026-11-05").id, "Groceries"))).toBe("created");
    expect(get(byDate("2026-11-05").id).category_id).toBe(cat("Groceries"));
  });

  it("replaces only the sources nobody chose, on rows still open", () => {
    const id = guessed();
    const as = (source: string | null) => q.run(L.db, "UPDATE transactions SET category_source = ? WHERE id = ?", source, id);
    for (const source of ["system", "user", null]) {
      as(source);
      expect(code(suggest(id, "Groceries"))).toBe("has_category");
    }
    for (const source of ["inflow", "imported", "similar"]) {
      as(source);
      const r = suggest(id, "Groceries");
      expect(code(r)).toBe("created");
      run({ type: "dismissProposals", ids: [(r as { id: string }).id] }, "user");
      q.run(L.db, "DELETE FROM proposals");
      q.run(L.db, "UPDATE transactions SET category_id = ? WHERE id = ?", cat("Dining Out"), id);
    }
    as("history");
    q.run(L.db, "UPDATE transactions SET approved = 1 WHERE id = ?", id);
    expect(code(suggest(id, "Groceries"))).toBe("already_approved");
    expect(L.listTransactions({ guessedFrom: ["history"] })).toEqual([]);
    q.run(L.db, "UPDATE transactions SET approved = 0 WHERE id = ?", id);
    q.run(L.db, "UPDATE accounts SET on_budget = 0, type = 'investment' WHERE id = ?", acct);
    expect(L.listTransactions({ guessedFrom: ["history"] })).toEqual([]);
    q.run(L.db, "UPDATE accounts SET on_budget = 1, type = 'checking' WHERE id = ?", acct);
    run({ type: "split", id, version: get(id).version, splits: [{ categoryId: cat("Coffee"), amount: -1000 }, { categoryId: cat("Groceries"), amount: -1000 }] } as Command);
    expect(code(suggest(id, "Groceries"))).toBe("has_splits");
    expect(() => normalizeTransactionQuery({ guessedFrom: ["user"] })).toThrow("guessedFrom");
  });

  it("leaves the row empty when dismissed and nothing can be guessed, and undoing a later choice brings it back", () => {
    load(tx("a", "2026-11-05", "BOOK SHOP"));
    const id = byDate("2026-11-05").id;
    const r = suggest(id, "Groceries") as { id: string };
    const { actionId } = run({ type: "categorize", id, version: get(id).version, categoryId: cat("Coffee") });
    expect(open()).toHaveLength(0);
    run({ type: "undoAction", actionId }, "user");
    expect(get(id)).toMatchObject({ category_id: cat("Groceries"), category_source: "model" });
    expect(open()).toHaveLength(1);
    run({ type: "dismissProposals", ids: [r.id] }, "user");
    expect(get(id).category_id).toBeNull();
  });

  it("doesn't reopen a suggestion when the person chose a category before the import is undone", () => {
    const id = guessed();
    suggest(id, "Groceries");
    run({ type: "createRule", pattern: "PLAZA", categoryId: cat("Coffee") });
    const { batchId } = load(tx("new", "2026-11-05", "CORNER CAFE PLAZA"));
    run({ type: "categorize", id, version: get(id).version, categoryId: cat("Shopping") });
    run({ type: "undoBatch", batchId }, "user");
    expect(get(id)).toMatchObject({ category_id: cat("Shopping"), category_source: "user" });
    expect(open()).toHaveLength(0);
  });

  it("doesn't reopen it for a brought-back row the person then categorized", () => {
    load(tx("old", "2026-11-01", "BOOK SHOP"));
    const { batchId } = load(tx("new", "2026-11-05", "CORNER CAFE"));
    suggest(byDate("2026-11-05").id, "Groceries");
    run({ type: "undoBatch", batchId }, "user");
    const again = load(tx("new", "2026-11-05", "CORNER CAFE"));
    const id = byDate("2026-11-05").id;
    run({ type: "categorize", id, version: get(id).version, categoryId: cat("Coffee") });
    run({ type: "undoBatch", batchId: again.batchId }, "user");
    expect(open()).toHaveLength(0);
  });

  it("makes a suggestion again when an open one no longer sits on the row", () => {
    const id = guessed();
    suggest(id, "Groceries");
    q.run(L.db, "UPDATE transactions SET category_id = ?, category_source = 'history' WHERE id = ?", cat("Dining Out"), id);
    expect(code(suggest(id, "Groceries"))).toBe("created");
    expect(get(id)).toMatchObject({ category_id: cat("Groceries"), category_source: "model" });
    expect(open()).toHaveLength(1);
    expect(code(suggest(id, "Groceries"))).toBe("already_suggested");
  });

  it("doesn't reopen a suggestion on a row approved before the import is undone", () => {
    const id = guessed();
    suggest(id, "Groceries");
    run({ type: "createRule", pattern: "PLAZA", categoryId: cat("Coffee") });
    const { batchId } = load(tx("new", "2026-11-05", "CORNER CAFE PLAZA"));
    run({ type: "approve", id, version: get(id).version });
    run({ type: "undoBatch", batchId }, "user");
    expect(get(id).approved).toBe(true);
    expect(open()).toHaveLength(0);
  });
});

describe("a row waiting for a category that is only suggested", () => {
  const toPets = (id: string) => propose([{ kind: "change", transactionId: id, categoryId: "new:pets" }])[0]!;
  const createPets = () => expect(code(propose([{ kind: "categories", changes: [{ action: "create", ref: "new:pets", name: "Pets", parent: null }] }])[0]!)).toBe("created");
  const stale = () => L.assistantSuggestions().suggestions.map((s) => s.stale);
  const listed = (id: string) => L.assistantSuggestions().suggestions.find((s) => s.row!.id === id)!;
  const apply = (ids: string[], withSet: boolean) => {
    const set = L.categoryChanges()!;
    const items = ids.map((id) => ({ id: listed(id).id, version: listed(id).version }));
    return run({ type: "applySuggestions", items, ...(withSet && set ? { categories: { id: set.id, version: set.version, basis: set.basis, leaveOut: [] } } : {}) }, "user:u1").result as { applied: number; leftOut: { reason: string }[] };
  };
  const payeeOf = (id: string) => q.get(L.db, "SELECT id, version FROM payees WHERE id = ?", get(id).payee_id)!;

  it("keeps its guess through a re-guess, and a sync that says the row again", () => {
    const id = guessed();
    createPets();
    expect(code(toPets(id))).toBe("created");
    const stays = () => {
      expect(get(id)).toMatchObject({ category_id: cat("Dining Out"), category_source: "history" });
      expect(stale()).toEqual([null, null].slice(0, stale().length));
    };
    // The payee's history now says another category.
    const old = byDate("2026-11-01");
    run({ type: "categorize", id: old.id, version: old.version, categoryId: cat("Groceries") });
    run({ type: "approve", id: old.id, version: get(old.id).version });
    L.refreshWaiting();
    L.reguessPayees([get(id).payee_id!]);
    stays();
    const payee = payeeOf(id);
    run({ type: "renamePayee", id: payee.id as string, version: payee.version as number, name: "Corner Cafe Downtown" });
    stays();
    load(tx("new", "2026-11-05", "CORNER CAFE STORE 12"));
    stays();
  });

  it("takes no guess when it had none, but one of the person's rules", () => {
    load(tx("new", "2026-11-05", "PET SHOP"));
    const id = byDate("2026-11-05").id;
    expect(get(id).category_id).toBeNull();
    createPets();
    toPets(id);
    load(tx("other", "2026-11-01", "PET SHOP"));
    const other = byDate("2026-11-01");
    run({ type: "categorize", id: other.id, version: other.version, categoryId: cat("Groceries") });
    L.refreshWaiting();
    expect(get(id).category_id).toBeNull();
    expect(stale()).toEqual([null]);
    expect(code(suggest(id, "Coffee", { kind: "feature", name: "categorize", model: "m" }))).toBe("already_proposed");
    expect(code(suggest(id, "Coffee", { kind: "mcp", name: "Another", model: "m" }))).toBe("already_proposed");
    run({ type: "createRule", pattern: "PET SHOP", matchType: "contains", categoryId: cat("Shopping"), payee: null });
    expect(get(id)).toMatchObject({ category_id: cat("Shopping"), category_source: "rule" });
    expect(stale()).toEqual(["the transaction changed"]);
  });

  it("leaves the other rows of a payee applicable when one is applied", () => {
    load(tx("old", "2026-10-01", "PET SHOP"));
    const old = byDate("2026-10-01");
    run({ type: "categorize", id: old.id, version: old.version, categoryId: cat("Groceries") });
    run({ type: "approve", id: old.id, version: get(old.id).version });
    load(tx("a", "2026-11-01", "PET SHOP"), tx("b", "2026-11-02", "PET SHOP"), tx("c", "2026-11-03", "PET SHOP"));
    const ids = ["2026-11-01", "2026-11-02", "2026-11-03"].map((d) => byDate(d).id);
    createPets();
    for (const id of ids) toPets(id);
    expect(apply([ids[0]!], true)).toMatchObject({ leftOut: [] });
    expect(stale()).toEqual([null, null]);
    // Two picks of the payee's last three move its usual category, which the third row's guess mustn't follow.
    expect(apply([ids[1]!], false)).toMatchObject({ applied: 1, leftOut: [] });
    L.refreshWaiting();
    expect(stale()).toEqual([null]);
    expect(apply([ids[2]!], false)).toMatchObject({ applied: 1, leftOut: [] });
    for (const id of ids) expect(get(id)).toMatchObject({ category_id: cat("Pets"), approved: false });
  });
});
