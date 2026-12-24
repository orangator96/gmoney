import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, compareNames, findLookalike, lookalikeKey, openDb, proposeLookalike, q, type Command, type ImportTx } from "../src/index.ts";

const kind = (a: string, b: string) => compareNames(a, b)?.kind ?? null;

describe("compareNames", () => {
  it("matches look-alikes", () => {
    expect(kind("Starbucks Store 1234", "Starbucks")).toBe("same");
    expect(kind("Blue Bottle Coffee Sf", "Blue Bottle")).toBe("prefix");
    expect(kind("Whole Foods Market", "Whole Foods")).toBe("prefix");
    expect(kind("Shell Oil 57444", "Shell")).toBe("prefix");
    expect(kind("Peets Coffee & Tea", "Peets Coffee")).toBe("prefix");
    expect(kind("The Home Depot", "Home Depot Inc")).toBe("same");
    expect(kind("Trader Joe S", "Trader Joe's")).toBe("fuzzy");
    expect(kind("Starbuck", "Starbucks")).toBe("fuzzy");
  });

  it("leaves different places alone", () => {
    expect(kind("Amazon Prime", "Amazon")).toBeNull();
    expect(kind("Target Optical", "Target")).toBeNull();
    expect(kind("Costco Gas", "Costco")).toBeNull();
    expect(kind("Safeway", "Safelite")).toBeNull();
    expect(kind("Burger King", "Burger Barn")).toBeNull();
    expect(kind("Forever 21", "Forever 22")).toBeNull();
    expect(kind("Bp Oil", "Bp")).toBeNull();
  });

  it("keys: AT&T and H&M join, a short store number stays on a short name", () => {
    expect(lookalikeKey("AT&T")).toBe("ATT");
    expect(lookalikeKey("H&M")).toBe("HM");
    expect(lookalikeKey("Forever 21")).toBe("FOREVER 21");
  });
});

let L: Ledger;
let acct: string;
let n = 0;
const run = (cmd: Command, actor = "user") => L.execute(cmd, actor);
const tx = (description: string, amount = -1500): ImportTx => ({ externalId: `x${++n}`, date: "2026-11-05", amount, description, pending: false });
const sync = (...rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: rows }] });
const payee = (name: string) => q.get(L.db, "SELECT * FROM payees WHERE name = ? COLLATE NOCASE", name)!;
const open = () => L.listProposals({ status: "open" }).filter((p) => p.kind === "payee_merge");

beforeEach(() => {
  n = 0;
  L = new Ledger(openDb(":memory:"));
  acct = (run({ type: "createAccount", name: "Checking", last4: "1234" }).result as any).id;
});

describe("detection on import", () => {
  beforeEach(() => {
    sync(tx("SHELL 100"));
  });

  it("asks about a new look-alike payee, with gmoney as the origin", () => {
    sync(tx("SHELL OIL 57444 SAN JOSE CA"));
    const [p] = open();
    expect(p).toMatchObject({ payee: "Shell Oil 57444", otherPayee: "Shell", matchType: "prefix", origin: { kind: "gmoney", name: "lookalike" } });
    expect(p.transactionId).toBeTruthy();
  });

  it("asks even where an older version's switch was left off", () => {
    run({ type: "setAiSetting", key: "lookalike_payees", value: "off" });
    sync(tx("SHELL OIL 57444 SAN JOSE CA"));
    expect(open()).toHaveLength(1);
  });

  it("asks once: the same description again creates no payee and no question", () => {
    sync(tx("SHELL OIL 57444 SAN JOSE CA"));
    sync(tx("SHELL OIL 57444 SAN JOSE CA"));
    expect(L.listProposals({ status: "all" }).filter((p) => p.kind === "payee_merge")).toHaveLength(1);
  });

  it("never asks about a rule-named, alias-named or transfer-like row", () => {
    run({ type: "createRule", pattern: "SHELL GAS", payee: "Shell Oil" } as Command);
    sync(tx("SHELL GAS 1"));
    expect(open()).toHaveLength(0);
    sync(tx("SHELL OIL TRANSFER TO SAVINGS"));
    expect(open()).toHaveLength(0);
  });

  it("two new look-alikes in one batch ask once, the later about the earlier", () => {
    sync(tx("TRADER JOES"), tx("TRADER JOE S"));
    const ps = open();
    expect(ps).toHaveLength(1);
    expect(ps[0].payee).toBe("Trader Joe S");
    expect(ps[0].otherPayee).toBe("Trader Joes");
  });

  it("drops the question when the pending row it was asked on leaves the feed", () => {
    const feed = (...rows: ImportTx[]) => L.importBatch({ source: "test:bank", accounts: [{ accountId: acct, transactions: rows, window: { start: "2026-11-01", end: "2026-11-08" } }] });
    const posted = tx("GROVE MARKET");
    feed(posted, { ...tx("GROVE MARKETS", -900), pending: true });
    expect(open()).toHaveLength(1);
    const dropped = feed(posted);
    expect(dropped).toMatchObject({ pendingRemoved: 1 });
    expect(open()).toHaveLength(0);
    // Undoing that import brings the row back, and its question with it.
    run({ type: "undoBatch", batchId: dropped.batchId });
    expect(open()).toHaveLength(1);
  });

  it("changes nothing on the transactions", () => {
    const base = (withDetection: boolean) => {
      const l = new Ledger(openDb(":memory:"));
      const a = (l.execute({ type: "createAccount", name: "Checking", last4: "1234" }).result as any).id;
      if (!withDetection) l.db.exec("CREATE TEMP TRIGGER no_lookalike BEFORE INSERT ON proposals BEGIN SELECT RAISE(IGNORE); END");
      l.importBatch({ source: "t:b", accounts: [{ accountId: a, transactions: [{ externalId: "1", date: "2026-11-05", amount: -100, description: "STARBUCKS 12", pending: false }, { externalId: "2", date: "2026-11-06", amount: -200, description: "STARBUCKS STORE 5 SAN JOSE CA", pending: false }] }] });
      return l.listTransactions({ accountId: a }).map((t) => [t.bank_description, t.payee, t.category_id, t.approved]);
    };
    expect(base(true)).toEqual(base(false));
  });
});

describe("findLookalike", () => {
  it("equal scores pick the name first alphabetically", () => {
    sync(tx("ONE 1"), tx("TWO 2"), tx("THREE 3"));
    const rows = L.listTransactions({ accountId: acct });
    const assign = (name: string, i: number) => L.db.prepare("UPDATE transactions SET payee_id = ? WHERE id = ?").run(L.ensurePayee(name), rows[i].id);
    assign("Acme Store", 0);
    assign("Acme Inc", 1);
    assign("Acme", 2);
    const hit = findLookalike(L.db, payee("Acme").id);
    expect(hit).toMatchObject({ name: "Acme Inc", kind: "same", score: 1 });
  });

  it("a dismissed pair is never asked again, and undoing the import keeps the dismissal", () => {
    sync(tx("SHELL 100"));
    const batch = sync(tx("SHELL OIL 57444 SAN JOSE CA"));
    const [p] = open();
    run({ type: "dismissProposals", ids: [p.id] });
    const id = payee("Shell Oil 57444").id;
    expect(findLookalike(L.db, id)).toBeNull();
    expect(proposeLookalike(L, id, p.transactionId!)).toBeNull();
    run({ type: "undoBatch", batchId: batch.batchId });
    expect(L.listProposals({ status: "dismissed" })).toHaveLength(1);
    expect(findLookalike(L.db, id)).toBeNull();
  });

  it("undoing the import takes an open question with it", () => {
    sync(tx("SHELL 100"));
    const batch = sync(tx("SHELL OIL 57444 SAN JOSE CA"));
    expect(open()).toHaveLength(1);
    run({ type: "undoBatch", batchId: batch.batchId });
    expect(L.listProposals({ status: "all" }).filter((p) => p.kind === "payee_merge")).toHaveLength(0);
  });
});
