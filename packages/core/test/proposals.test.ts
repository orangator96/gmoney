import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, PROPOSAL_LIMITS, openDb, q, type Command, type ImportTx, type ProposalItem, type ProposalOrigin, type ProposalResult } from "../src/index.ts";

let L: Ledger;
let acct: string;

const ORIGIN: ProposalOrigin = { kind: "mcp", name: "Test Client", model: "test-model" };
const run = (cmd: Command, actor = "user:u1/token:t1", actionId?: string) => L.execute(cmd, actor, actionId);
const propose = (items: ProposalItem[], origin: ProposalOrigin = ORIGIN) => run({ type: "proposeSuggestions", origin, items }).result as ProposalResult[];
const cat = (name: string) => L.listCategories().find((c) => c.name === name)!.id;
const row = (desc: string) => L.listTransactions({ accountId: acct }).find((t) => t.bank_description === desc)!;
const tx = (externalId: string, amount: number, description: string): ImportTx => ({ externalId, date: "2026-11-05", amount, description, pending: false });
const proposals = (status = "open") => L.listProposals({ status });
const undo = (actionId: string) => run({ type: "undoAction", actionId }, "user");

beforeEach(() => {
  L = new Ledger(openDb(":memory:"));
  acct = (run({ type: "createAccount", name: "Checking", last4: "1234" }).result as any).id;
  L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: [tx("a", -2000, "CORNER CAFE"), tx("b", -3000, "GREEN GROCER"), tx("c", -1500, "BOOK SHOP")] }] });
});

describe("proposeSuggestions", () => {
  it("a category proposal becomes a model guess on the row, and approving is the user's", () => {
    const t = row("CORNER CAFE");
    const [r] = propose([{ kind: "category", transactionId: t.id, categoryId: cat("Dining Out"), confidence: 0.8, reason: "A cafe" }]);
    expect(r.status).toBe("created");
    const after = L.getTransaction(t.id)!;
    expect(after).toMatchObject({ category_id: cat("Dining Out"), category_source: "model", approved: false });
    expect(proposals()).toHaveLength(1);
    expect(L.reviewQueue().proposals).toHaveLength(1);
  });

  it("skips with a reason: unknown, approved, categorized, bad category, bad sum", () => {
    const a = row("CORNER CAFE");
    const b = row("GREEN GROCER");
    run({ type: "categorize", id: b.id, version: b.version, categoryId: cat("Groceries") });
    const c = row("BOOK SHOP");
    const results = propose([
      { kind: "category", transactionId: "nope", categoryId: cat("Dining Out") },
      { kind: "category", transactionId: b.id, categoryId: cat("Dining Out") },
      { kind: "category", transactionId: a.id, categoryId: "no-such-category" },
      { kind: "split", transactionId: c.id, parts: [{ categoryId: cat("Dining Out"), amount: -1000 }, { categoryId: cat("Groceries"), amount: -1000 }] },
    ]);
    expect(results.map((r) => (r.status === "skipped" ? r.code : r.status))).toEqual(["not_found", "has_category", "bad_category", "bad_parts"]);
    run({ type: "approve", id: a.id, version: a.version });
    expect(propose([{ kind: "category", transactionId: a.id, categoryId: cat("Dining Out") }])[0]).toMatchObject({ status: "skipped", code: "already_approved" });
    expect(proposals()).toHaveLength(0);
  });

  it("skips a starting balance, a transfer, a split row and a malformed item", () => {
    const a = row("CORNER CAFE");
    const b = row("GREEN GROCER");
    const c = row("BOOK SHOP");
    run({ type: "split", id: b.id, version: b.version, splits: [{ categoryId: cat("Dining Out"), amount: -1000 }, { categoryId: cat("Groceries"), amount: -2000 }] } as Command);
    const start = run({ type: "createAccount", name: "Savings", startingBalance: 5000 } as Command).result as any;
    const sb = L.listTransactions({ accountId: start.id }).find((t) => t.is_starting_balance);
    L.db.prepare("UPDATE transactions SET transfer_like = 1 WHERE id = ?").run(c.id);
    L.db.prepare("UPDATE transactions SET approved = 0 WHERE id = ?").run(sb!.id); // reaches the starting-balance check
    const results = propose([
      { kind: "category", transactionId: sb!.id, categoryId: cat("Dining Out") },
      { kind: "category", transactionId: c.id, categoryId: cat("Dining Out") },
      { kind: "category", transactionId: b.id, categoryId: cat("Dining Out") },
      { kind: "bogus", transactionId: a.id } as unknown as ProposalItem,
    ]);
    expect(results.map((r) => (r.status === "skipped" ? r.code : r.status))).toEqual(["starting_balance", "transfer", "has_splits", "invalid"]);
  });

  it("stops at the per-origin open limit, but lets a replacement through", () => {
    const limits = PROPOSAL_LIMITS as { openPerOrigin: number };
    const saved = limits.openPerOrigin;
    limits.openPerOrigin = 1;
    try {
      const a = row("CORNER CAFE");
      const b = row("GREEN GROCER");
      expect(propose([{ kind: "category", transactionId: a.id, categoryId: cat("Dining Out") }])[0].status).toBe("created");
      expect(propose([{ kind: "category", transactionId: b.id, categoryId: cat("Groceries") }])[0]).toMatchObject({ status: "skipped", code: "limit_reached" });
      expect(propose([{ kind: "category", transactionId: a.id, categoryId: cat("Groceries") }])[0].status).toBe("created");
    } finally {
      limits.openPerOrigin = saved;
    }
  });

  it("a rule's guess supersedes a waiting model guess", () => {
    const t = row("CORNER CAFE");
    propose([{ kind: "category", transactionId: t.id, categoryId: cat("Groceries") }]);
    expect(L.getTransaction(t.id)!.category_source).toBe("model");
    run({ type: "createRule", pattern: "CORNER CAFE", categoryId: cat("Dining Out") });
    expect(L.getTransaction(t.id)).toMatchObject({ category_id: cat("Dining Out"), category_source: "rule" });
    expect(proposals()).toHaveLength(0);
    expect(proposals("superseded")).toHaveLength(1);
  });

  it("an identical repeat is a no-op; a different one from the same origin replaces it; another origin is refused", () => {
    const t = row("CORNER CAFE");
    const first = propose([{ kind: "category", transactionId: t.id, categoryId: cat("Dining Out") }])[0];
    const again = propose([{ kind: "category", transactionId: t.id, categoryId: cat("Dining Out") }])[0];
    expect(again).toMatchObject({ status: "already_suggested", id: (first as any).id });
    const changed = propose([{ kind: "category", transactionId: t.id, categoryId: cat("Groceries") }])[0];
    expect(changed.status).toBe("created");
    expect(proposals()).toHaveLength(1);
    expect(proposals("superseded")).toHaveLength(1);
    expect(L.getTransaction(t.id)!.category_id).toBe(cat("Groceries"));
    expect(propose([{ kind: "category", transactionId: t.id, categoryId: cat("Dining Out") }], { kind: "mcp", name: "Other" })[0]).toMatchObject({ status: "skipped", code: "already_proposed" });
  });

  it("caps one call at the item limit and cleans text", () => {
    const t = row("CORNER CAFE");
    const items: ProposalItem[] = Array.from({ length: PROPOSAL_LIMITS.itemsPerCall + 2 }, () => ({ kind: "category", transactionId: "nope", categoryId: "x" }));
    const results = propose(items);
    expect(results.slice(-2).every((r) => r.status === "skipped" && r.code === "limit_reached")).toBe(true);
    propose([{ kind: "category", transactionId: t.id, categoryId: cat("Dining Out"), reason: "  a\u0000b\u202e  " + "x".repeat(500) }], { kind: "mcp", name: "  Odd\nName\u0007 " });
    const p = proposals()[0];
    expect(p.reason!.length).toBeLessThanOrEqual(PROPOSAL_LIMITS.reasonMax);
    expect(p.reason).not.toMatch(/[\u0000\u202e]/);
    expect(p.origin.name).toBe("Odd Name");
  });

  it("the event actor is the token's, and the history shows the guess as gmoney's with who suggested it", () => {
    const t = row("CORNER CAFE");
    propose([{ kind: "category", transactionId: t.id, categoryId: cat("Dining Out") }]);
    const e = q.get(L.db, "SELECT actor FROM events WHERE type = 'transaction.suggested'");
    expect(e!.actor).toBe("user:u1/token:t1");
    const h = L.transactionDetail(t.id)!.history;
    expect(h.some((x: any) => x.kind === "category_guessed" && x.how === "model" && x.by === "gmoney" && x.suggestedBy?.name === "Test Client")).toBe(true);
  });
});

describe("accept, dismiss, settle", () => {
  it("accepting a category approves the row; undo restores the guess and the open proposal", () => {
    const t = row("CORNER CAFE");
    propose([{ kind: "category", transactionId: t.id, categoryId: cat("Dining Out") }]);
    const p = proposals()[0];
    const r = run({ type: "acceptProposal", id: p.id, version: p.version }, "user");
    expect(L.getTransaction(t.id)).toMatchObject({ approved: true, category_id: cat("Dining Out") });
    expect(proposals("accepted")).toHaveLength(1);
    undo(r.actionId);
    expect(L.getTransaction(t.id)).toMatchObject({ approved: false, category_source: "model" });
    expect(proposals()).toHaveLength(1);
  });

  it("accepting a split splits then approves, as one action", () => {
    const t = row("BOOK SHOP");
    const parts = [{ categoryId: cat("Dining Out"), amount: -500 }, { categoryId: cat("Groceries"), amount: -1000 }];
    expect(propose([{ kind: "split", transactionId: t.id, parts }])[0].status).toBe("created");
    expect(L.getTransaction(t.id)!.category_id).toBeNull();
    const p = proposals()[0];
    const r = run({ type: "acceptProposal", id: p.id, version: p.version }, "user");
    expect(q.all(L.db, "SELECT * FROM splits WHERE transaction_id = ?", t.id)).toHaveLength(2);
    expect(L.getTransaction(t.id)!.approved).toBe(true);
    undo(r.actionId);
    expect(q.all(L.db, "SELECT * FROM splits WHERE transaction_id = ?", t.id)).toHaveLength(0);
    expect(L.getTransaction(t.id)!.approved).toBe(false);
    expect(proposals()).toHaveLength(1);
  });

  it("approving a row with an open split proposal splits and approves in one action; undo restores", () => {
    const t = row("BOOK SHOP");
    propose([{ kind: "split", transactionId: t.id, parts: [{ categoryId: cat("Dining Out"), amount: -500 }, { categoryId: cat("Groceries"), amount: -1000 }] }]);
    const r = run({ type: "approve", id: t.id, version: L.getTransaction(t.id)!.version }, "user");
    expect(q.all(L.db, "SELECT * FROM splits WHERE transaction_id = ?", t.id)).toHaveLength(2);
    expect(L.getTransaction(t.id)!.approved).toBe(true);
    expect(proposals("accepted")).toHaveLength(1);
    expect(proposals()).toHaveLength(0);
    undo(r.actionId);
    expect(q.all(L.db, "SELECT * FROM splits WHERE transaction_id = ?", t.id)).toHaveLength(0);
    expect(L.getTransaction(t.id)!.approved).toBe(false);
    expect(proposals()).toHaveLength(1);
  });

  it("approving a row whose split proposal went stale just approves it", () => {
    const t = row("BOOK SHOP");
    propose([{ kind: "split", transactionId: t.id, parts: [{ categoryId: cat("Dining Out"), amount: -500 }, { categoryId: cat("Groceries"), amount: -1000 }] }]);
    L.db.prepare("UPDATE transactions SET amount = -1600 WHERE id = ?").run(t.id);
    run({ type: "approve", id: t.id, version: L.getTransaction(t.id)!.version }, "user");
    expect(q.all(L.db, "SELECT * FROM splits WHERE transaction_id = ?", t.id)).toHaveLength(0);
    expect(L.getTransaction(t.id)!.approved).toBe(true);
    expect(proposals("superseded")).toHaveLength(1);
  });

  it("a split proposal on a row that has since been categorized by a rule is not applied on approve", () => {
    const t = row("BOOK SHOP");
    propose([{ kind: "split", transactionId: t.id, parts: [{ categoryId: cat("Dining Out"), amount: -500 }, { categoryId: cat("Groceries"), amount: -1000 }] }]);
    run({ type: "createRule", pattern: "BOOK SHOP", categoryId: cat("Groceries") } as any, "user");
    const cur = L.getTransaction(t.id)!;
    expect(cur.category_id).toBe(cat("Groceries"));
    run({ type: "approve", id: t.id, version: cur.version }, "user");
    expect(q.all(L.db, "SELECT * FROM splits WHERE transaction_id = ?", t.id)).toHaveLength(0);
    expect(L.getTransaction(t.id)!.category_id).toBe(cat("Groceries"));
    expect(L.getTransaction(t.id)!.approved).toBe(true);
    expect(proposals("superseded")).toHaveLength(1);
    expect((L.transactionDetail(t.id)!.history as any[]).map((h) => h.kind)).not.toContain("proposal_changed");
  });

  it("a stale proposal can't be accepted, and a wrong version is a conflict", () => {
    const t = row("CORNER CAFE");
    propose([{ kind: "category", transactionId: t.id, categoryId: cat("Dining Out") }]);
    const p = proposals()[0];
    expect(() => run({ type: "acceptProposal", id: p.id, version: p.version + 5 }, "user")).toThrow();
    const cur = L.getTransaction(t.id)!;
    L.execute({ type: "categorize", id: t.id, version: cur.version, categoryId: cat("Groceries") }, "user");
    // The user's own choice settled it: superseded, not open.
    expect(proposals()).toHaveLength(0);
    expect(proposals("superseded")).toHaveLength(1);
  });

  it("the user choosing the proposed category accepts it; a different one supersedes it", () => {
    const a = row("CORNER CAFE");
    const b = row("GREEN GROCER");
    propose([{ kind: "category", transactionId: a.id, categoryId: cat("Dining Out") }, { kind: "category", transactionId: b.id, categoryId: cat("Dining Out") }]);
    run({ type: "approve", id: a.id, version: L.getTransaction(a.id)!.version }, "user");
    run({ type: "categorize", id: b.id, version: L.getTransaction(b.id)!.version, categoryId: cat("Groceries") }, "user");
    expect(proposals("accepted")).toHaveLength(1);
    expect(proposals("superseded")).toHaveLength(1);
    expect(proposals()).toHaveLength(0);
  });

  it("dismisses three at once as one action", () => {
    propose(["CORNER CAFE", "GREEN GROCER", "BOOK SHOP"].map((d) => ({ kind: "category" as const, transactionId: row(d).id, categoryId: cat("Dining Out") })));
    const ids = proposals().map((p) => p.id);
    expect(ids).toHaveLength(3);
    const r = run({ type: "dismissProposals", ids }, "user");
    expect(proposals()).toHaveLength(0);
    expect(proposals("dismissed")).toHaveLength(3);
    undo(r.actionId);
    expect(proposals()).toHaveLength(3);
  });

  it("dismissing clears a still-standing guess, blocks the same kind later, and undoes", () => {
    const t = row("CORNER CAFE");
    propose([{ kind: "category", transactionId: t.id, categoryId: cat("Dining Out") }]);
    const p = proposals()[0];
    const r = run({ type: "dismissProposals", ids: [p.id] }, "user");
    expect(L.getTransaction(t.id)).toMatchObject({ category_id: null, category_source: null });
    expect(proposals("dismissed")).toHaveLength(1);
    expect(propose([{ kind: "category", transactionId: t.id, categoryId: cat("Groceries") }])[0]).toMatchObject({ status: "skipped", code: "dismissed_before" });
    undo(r.actionId);
    expect(proposals()).toHaveLength(1);
    expect(L.getTransaction(t.id)!.category_source).toBe("model");
  });

  it("flags a proposal stale when its category is gone from view or the amount changed", () => {
    const t = row("BOOK SHOP");
    propose([{ kind: "split", transactionId: t.id, parts: [{ categoryId: cat("Dining Out"), amount: -500 }, { categoryId: cat("Groceries"), amount: -1000 }] }]);
    expect(proposals()[0].stale).toBeNull();
    q.run(L.db, "UPDATE transactions SET amount = -1600 WHERE id = ?", t.id);
    expect(proposals()[0].stale).toMatch(/amount/);
  });

  it("deleting the transaction supersedes its proposals", () => {
    const m = (run({ type: "addTransaction", accountId: acct, date: "2026-11-06", amount: -900, payee: "Hand Shop" }).result as any).id;
    // Hand-entered rows start approved; put this one back in review so it can take a suggestion.
    q.run(L.db, "UPDATE transactions SET approved = 0, category_id = NULL, category_source = NULL WHERE id = ?", m);
    expect(propose([{ kind: "category", transactionId: m, categoryId: cat("Dining Out") }])[0]).toMatchObject({ status: "created" });
    const cur = L.getTransaction(m)!;
    run({ type: "deleteManualTransaction", id: m, version: cur.version }, "user");
    expect(proposals()).toHaveLength(0);
    expect(proposals("superseded")).toHaveLength(1);
  });
});

describe("history", () => {
  const lines = (id: string) => (L.transactionDetail(id)!.history as any[]).map((h) => h.kind);

  it("shows a proposed split, then its acceptance; an undone acceptance leaves no accepted line", () => {
    const t = row("BOOK SHOP");
    propose([{ kind: "split", transactionId: t.id, parts: [{ categoryId: cat("Dining Out"), amount: -500 }, { categoryId: cat("Groceries"), amount: -1000 }] }]);
    expect(lines(t.id)).toContain("proposed");
    const p = proposals()[0];
    const r = run({ type: "acceptProposal", id: p.id, version: p.version }, "user");
    expect(lines(t.id)).toContain("proposal_accepted");
    undo(r.actionId);
    expect(lines(t.id)).not.toContain("proposal_accepted");
  });

  it("shows a dismissed suggestion", () => {
    const t = row("CORNER CAFE");
    propose([{ kind: "category", transactionId: t.id, categoryId: cat("Dining Out") }]);
    run({ type: "dismissProposals", ids: [proposals()[0].id] }, "user");
    expect(lines(t.id)).toContain("proposal_dismissed");
  });

  it("hides a superseded proposal on purpose", () => {
    const t = row("CORNER CAFE");
    propose([{ kind: "category", transactionId: t.id, categoryId: cat("Dining Out") }]);
    run({ type: "categorize", id: t.id, version: L.getTransaction(t.id)!.version, categoryId: cat("Groceries") }, "user");
    expect(proposals("superseded")).toHaveLength(1);
    expect(lines(t.id).filter((k) => k.startsWith("proposal_"))).toEqual(["proposal_changed"]);
    expect(lines(t.id)).toContain("category_guessed");
  });
});

describe("rule proposals", () => {
  const rule = (o: Partial<Extract<ProposalItem, { kind: "rule" }>> = {}): ProposalItem => ({ kind: "rule", pattern: "Corner Cafe", categoryId: cat("Dining Out"), payee: "Corner Cafe", ...o });
  const code = (r: ProposalResult) => (r.status === "skipped" ? r.code : r.status);

  it("skips bad patterns, no effect, a missing category, an equal rule and a dismissed idea; repeats are not new", () => {
    run({ type: "createRule", pattern: "BOOK SHOP", categoryId: cat("Groceries") });
    const results = propose([
      rule({ pattern: "ab" }),
      rule({ pattern: "x".repeat(101) }),
      rule({ categoryId: null, payee: null }),
      rule({ categoryId: "nope" }),
      rule({ pattern: "book shop" }),
      rule(),
      rule(),
    ]);
    expect(results.map(code)).toEqual(["bad_pattern", "bad_pattern", "invalid", "bad_category", "rule_exists", "created", "already_suggested"]);
    const open = proposals()[0];
    expect(open).toMatchObject({ kind: "rule", pattern: "Corner Cafe", matchType: "contains", name: "Corner Cafe", transactionId: null, matches: 1, stale: null });
    run({ type: "dismissProposals", ids: [open.id] }, "user");
    expect(propose([rule({ pattern: "CORNER CAFE" })]).map(code)).toEqual(["dismissed_before"]);
  });

  it("another origin's open idea for the same pattern is skipped; the same origin's is replaced", () => {
    propose([rule()]);
    expect(propose([rule({ categoryId: cat("Groceries") })], { kind: "mcp", name: "Other" }).map(code)).toEqual(["already_proposed"]);
    expect(propose([rule({ categoryId: cat("Groceries") })]).map(code)).toEqual(["created"]);
    expect(proposals()).toHaveLength(1);
    expect(proposals("superseded")).toHaveLength(1);
  });

  it("accepting creates the rule, applies it to waiting rows, and undo reverses all of it as one action", () => {
    propose([rule()]);
    const p = proposals()[0];
    const r = run({ type: "acceptProposal", id: p.id, version: p.version }, "user");
    expect(q.all(L.db, "SELECT * FROM rules")).toHaveLength(1);
    expect(row("CORNER CAFE")).toMatchObject({ category_id: cat("Dining Out"), category_source: "rule" });
    expect(proposals("accepted")).toHaveLength(1);
    expect(proposals()).toHaveLength(0);
    undo(r.actionId);
    expect(q.all(L.db, "SELECT * FROM rules")).toHaveLength(0);
    expect(row("CORNER CAFE").category_source).not.toBe("rule");
    expect(proposals()).toHaveLength(1);
  });

  it("is stale once an equal rule exists, or its category is gone, and accept refuses it", () => {
    propose([rule()]);
    const p = proposals()[0];
    run({ type: "createRule", pattern: "corner cafe", categoryId: cat("Groceries") });
    expect(proposals()[0].stale).toMatch(/rule/);
    expect(() => run({ type: "acceptProposal", id: p.id, version: p.version }, "user")).toThrow(/out of date/);
  });
});

describe("a row that drops out or is hidden with a question waiting", () => {
  type Sent = [id: string, date: string, amount: number, description: string, pending?: boolean];
  const window = { start: "2026-11-01", end: "2026-11-20" };
  const feed = (...sent: Sent[]) =>
    L.importBatch({ source: "simplefin:x", accounts: [{ accountId: acct, transactions: sent.map(([externalId, date, amount, description, pending = false]) => ({ externalId, date, amount, description, pending })), window }] });
  const GROVE: Sent = ["g", "2026-11-01", -4200, "GROVE MARKET"];
  const at = (amount: number) => L.listTransactions({ accountId: acct }).find((t) => t.amount === amount)!;
  const split = (transactionId: string) => propose([{ kind: "split", transactionId, parts: [{ categoryId: cat("Dining Out"), amount: -400 }, { categoryId: cat("Groceries"), amount: -500 }] }]);

  it.each([
    ["a same payee question", "payee_merge", "GROVE MARKETS"],
    ["an assistant's split", "split", "TAVERN 9"],
  ])("asks %s again when the row comes back under its id, and History doesn't say the person changed it", (_, kind, description) => {
    const pending: Sent = ["p", "2026-11-05", -900, description, true];
    feed(GROVE);
    feed(GROVE, pending);
    const t = at(-900);
    if (kind === "split") split(t.id);
    const [asked] = proposals();
    expect(asked).toMatchObject({ kind, transactionId: t.id });
    feed(GROVE);
    expect(proposals()).toHaveLength(0);
    feed(GROVE, ["p", "2026-11-06", -900, description]);
    expect(proposals()).toMatchObject([{ id: asked!.id }]);
    expect((L.transactionDetail(t.id)!.history as any[]).map((h) => h.kind)).not.toContain("proposal_changed");
  });

  it("doesn't ask a same payee question again when the row comes back under another payee", () => {
    feed(GROVE);
    feed(GROVE, ["p", "2026-11-05", -900, "GROVE MARKETS", true]);
    const [asked] = proposals();
    feed(GROVE);
    feed(GROVE, ["p", "2026-11-06", -900, "TAVERN 9"]);
    expect(at(-900).payee).toBe("Tavern 9");
    expect(proposals().map((p) => p.id)).not.toContain(asked!.id);
  });

  const payee = (name: string) => q.get(L.db, "SELECT id, version FROM payees WHERE name = ?", name) as { id: string; version: number };

  it.each([
    ["the two payees were kept apart meanwhile", () => run({ type: "keepPayeesApart", id: payee("Grove Markets").id, otherId: payee("Grove Market").id }, "user")],
    ["the other payee was merged into a third meanwhile", () => run({ type: "mergePayees", id: payee("Grove Market").id, version: payee("Grove Market").version, intoId: payee("Tavern 9").id }, "user")],
  ])("leaves a same payee question closed when %s", (_, decide) => {
    const other: Sent = ["q", "2026-11-04", -700, "GROVE MARKETS"];
    const tavern: Sent = ["t", "2026-11-02", -100, "TAVERN 9"];
    const pending: Sent = ["p", "2026-11-05", -900, "GROVE MARKETS", true];
    feed(GROVE, tavern);
    feed(GROVE, tavern, pending);
    expect(proposals()).toMatchObject([{ kind: "payee_merge", transactionId: at(-900).id }]);
    feed(GROVE, tavern, pending, other);
    feed(GROVE, tavern, other);
    decide();
    feed(GROVE, tavern, other, ["p", "2026-11-06", -900, "GROVE MARKETS"]);
    expect(at(-900).payee).toBe("Grove Markets");
    expect(proposals()).toHaveLength(0);
  });

  it("closes the question of a row folded into the pending row it replaces", () => {
    const pending: Sent = ["p", "2026-11-05", -5000, "TAVERN 9", true];
    const posted: Sent = ["x", "2026-11-06", -5000, "GROVE MARKET 118"];
    feed(pending);
    const batch = feed(pending, posted).batchId;
    propose([{ kind: "category", transactionId: L.listTransactions({ accountId: acct }).find((t) => t.bank_description === "GROVE MARKET 118")!.id, categoryId: cat("Dining Out") }]);
    run({ type: "undoBatch", batchId: batch }, "user");
    feed(posted);
    expect(proposals("all")).toMatchObject([{ status: "superseded" }]);
  });

  it("counts and lists no question on a row an undone import hid, and both return with the row", () => {
    const load = () => feed(["s", "2026-11-05", -900, "TAVERN 9"]);
    const batch = load().batchId;
    split(at(-900).id);
    run({ type: "undoBatch", batchId: batch }, "user");
    expect(L.reviewCounts().proposals).toBe(0);
    expect(proposals()).toHaveLength(0);
    load();
    expect(L.reviewCounts().proposals).toBe(1);
    expect(proposals()).toHaveLength(1);
  });
});
