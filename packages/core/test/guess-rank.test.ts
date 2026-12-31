import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, openDb, q, type Command, type ImportTx, type ProposalItem, type ProposalOrigin, type ProposalResult } from "../src/index.ts";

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
});
