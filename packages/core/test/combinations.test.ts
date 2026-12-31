import { describe, it } from "vitest";
import { CommandError, importRetailOrders, Ledger, openDb, q, type Command, type ImportTx } from "../src/index.ts";
import { recomputeStartingBalance } from "../src/starting-balance.ts";

// Imports, transfers, orders, commands and undo in random order, with rules that must hold after every step. The bank's
// feed sometimes lags by a few days, gives an account's rows new ids now and then, and the bank is now and then
// connected again under a new source.
// Everything comes from the seed, so a failure repeats: COMBINATIONS_FROM=<seed> COMBINATIONS_SEEDS=1.
const SEEDS = Number(process.env.COMBINATIONS_SEEDS ?? 16);
const FROM = Number(process.env.COMBINATIONS_FROM ?? 1);
const STEPS = Number(process.env.COMBINATIONS_STEPS ?? 40);
const START = "2026-01-01";
const DAYS = 90;

/** One thing that really happened: what the bank, a file, a history and a store each tell of it. */
interface Purchase { id: string; acct: number; bought: string; posted: string; amount: number; authorized: number; desc: string; sameId: boolean; was?: number }
const SHOPS: [string, number[]][] = [["CORNER CAFE 0042", [-550, -1234]], ["GROVE MARKET 118", [-4210, -1234, -8800]], ["AMAZON MKTPL*AB12CD34", [-3000, -1550, -2000]], ["METRO TRANSIT", [-275]], ["TAVERN 9", [-3000, -4500]], ["ACME PAYROLL", [250000]]];

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function random(seed: number) {
  let a = (seed * 2654435761) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
    chance: (p: number) => next() < p,
  };
}

/** With `distinct` no two purchases have the same amount, so rows can be counted against purchases. */
function makePurchases({ int, pick, chance }: ReturnType<typeof random>, distinct: boolean): Purchase[] {
  const all: Purchase[] = [];
  let n = 0;
  for (let d = 0; d < DAYS; d++) {
    for (let k = int(0, 2); k > 0; k--, n++) {
      const bought = addDays(START, d);
      const base = { bought, sameId: chance(0.5) };
      if (chance(0.12)) {
        const amount = pick([20000, 50000, 1234]) + (distinct ? n * 100 : 0);
        const [from, to] = pick([[0, 1], [0, 2], [1, 0]] as const);
        const names = ["CHECKING", "SAVINGS"];
        all.push({ ...base, id: `t${n}a`, acct: from, posted: addDays(bought, int(0, 1)), amount: -amount, authorized: -amount, desc: to === 2 ? "CARD PAYMENT AUTOPAY" : `ONLINE TRANSFER TO ${names[to]}` });
        all.push({ ...base, id: `t${n}b`, acct: to, posted: addDays(bought, int(0, 3)), amount, authorized: amount, desc: to === 2 ? "PAYMENT THANK YOU" : `ONLINE TRANSFER FROM ${names[from]}` });
        continue;
      }
      const [desc, amounts] = pick(SHOPS);
      const authorized = desc === "ACME PAYROLL" ? 250000 + (distinct ? n : int(0, 40)) * 100 : pick(amounts) - (distinct ? n * 13 : chance(0.3) ? 0 : int(1, 3000));
      const tip = desc === "TAVERN 9" && chance(0.7) ? Math.round(authorized * 0.2) : 0;
      all.push({ ...base, id: `p${n}`, acct: authorized > 0 ? 0 : pick([0, 2, 2]), posted: addDays(bought, int(0, 4)), amount: authorized + tip, authorized, desc });
    }
  }
  return all;
}

const TABLES = ["accounts", "transactions", "splits", "imported_records", "match_suggestions", "proposals", "retail_orders", "retail_items", "retail_charges", "retail_charge_items", "retail_entries", "retail_product_categories", "payee_aliases", "rules"];
const VOLATILE = new Set(["version", "updated_at", "last_seen_at", "created_at", "resolved_at"]);

// Each query finds what must never exist.
const BROKEN: Record<string, string> = {
  "a transfer link that isn't mutual, opposite, across accounts, live and without category or split": `
    SELECT t.id FROM transactions t LEFT JOIN transactions p ON p.id = t.transfer_peer_id
    WHERE t.transfer_peer_id IS NOT NULL AND (p.id IS NULL OR p.transfer_peer_id IS NOT t.id OR t.deleted OR p.deleted OR p.amount != -t.amount
      OR p.account_id = t.account_id OR t.category_id IS NOT NULL OR EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id))`,
  "an open question about a row that is gone, or a transfer or duplicate question that can't be answered": `
    SELECT s.id, s.kind FROM match_suggestions s JOIN transactions a ON a.id = s.transaction_id JOIN transactions b ON b.id = s.other_transaction_id
    WHERE s.status = 'open' AND (a.deleted OR b.deleted OR CASE s.kind
      WHEN 'transfer' THEN a.account_id = b.account_id OR a.amount != -b.amount OR a.transfer_peer_id IS NOT NULL OR b.transfer_peer_id IS NOT NULL
      ELSE a.account_id != b.account_id END)`,
  "a row shown as asked about as a transfer with no open question": `
    SELECT t.id FROM transactions t WHERE t.deleted = 0 AND t.transfer_state = 'suggested' AND NOT EXISTS (
      SELECT 1 FROM match_suggestions s WHERE s.status = 'open' AND s.kind = 'transfer' AND t.id IN (s.transaction_id, s.other_transaction_id))`,
  "a split that doesn't add up and isn't flagged": `
    SELECT t.id FROM transactions t WHERE t.deleted = 0 AND t.needs_review IS NOT 'split_mismatch' AND t.bank_conflict IS NULL
      AND t.amount != (SELECT SUM(amount) FROM splits s WHERE s.transaction_id = t.id)`,
  // A file's row may turn pending, since a feed can lag a file; what the feed itself posted may not.
  "a pending row that a feed has posted": `
    SELECT t.id, r.source FROM transactions t JOIN imported_records r ON r.transaction_id = t.id JOIN import_batches b ON b.id = r.batch_id
    WHERE t.deleted = 0 AND t.pending = 1 AND r.pending = 0 AND r.gone = 0 AND b.undone = 0 AND r.source LIKE 'simplefin:%'`,
  // Not checked: an accepted charge keeps the older amount after the bank corrects the row.
  "an order charge on a row that is hidden or a transfer": `
    SELECT c.id FROM retail_charges c JOIN transactions t ON t.id = c.transaction_id
    WHERE c.state IN ('suggested', 'accepted', 'candidate') AND (t.deleted OR t.transfer_peer_id IS NOT NULL)`,
  "two starting balances in one account": `
    SELECT account_id FROM transactions WHERE is_starting_balance = 1 AND deleted = 0 GROUP BY account_id HAVING COUNT(*) > 1`,
  "two order charges on one row": `
    SELECT transaction_id FROM retail_charges WHERE state IN ('suggested', 'accepted', 'candidate') GROUP BY transaction_id HAVING COUNT(*) > 1`,
  // A history record may stay on a hidden row, and a bank's or file's on one the person deleted.
  "a standing record on a hidden row, or in another account than its row": `
    SELECT r.id, r.source FROM imported_records r JOIN transactions t ON t.id = r.transaction_id
    WHERE r.gone = 0 AND (r.account_id != t.account_id OR (t.deleted AND r.source NOT LIKE 'history:%' AND NOT EXISTS (SELECT 1 FROM events e WHERE e.entity_id = t.id AND e.type = 'transaction.deleted')))`,
  "a waiting match by hand whose order or row another purchase charge has": `
    SELECT a.id, b.id AS other FROM retail_charges a JOIN retail_charges b ON b.id != a.id AND (b.order_id = a.order_id OR b.transaction_id = a.transaction_id)
    WHERE a.kind = 'hand' AND a.state = 'suggested' AND a.amount < 0 AND b.amount < 0 AND b.state IN ('suggested', 'accepted')`,
  // A payee_merge proposal is about two payees, so it may stay open on a row that became a transfer.
  "an open proposal on a row that is gone or a transfer": `
    SELECT p.id, p.kind FROM proposals p JOIN transactions t ON t.id = p.transaction_id
    WHERE p.status = 'open' AND (t.deleted OR (t.transfer_peer_id IS NOT NULL AND p.kind != 'payee_merge'))`,
};

/** Rows with no import left that hasn't been undone: only a person's change may hold one. */
const LET_GO = `
  SELECT t.id FROM transactions t WHERE t.deleted = 0 AND t.manual = 0 AND t.is_starting_balance = 0
    AND NOT EXISTS (SELECT 1 FROM imported_records r JOIN import_batches b ON b.id = r.batch_id WHERE r.transaction_id = t.id AND b.undone = 0)`;

/**
 * One seeded run. `counting` sticks to what can't add or remove rows on purpose, and counts rows against purchases.
 * `byHand` adds orders the user matches themselves.
 */
function play(seed: number, counting: boolean, byHand = false) {
  const rng = random(seed);
  const { int, pick, chance } = rng;
  // Counted ids and times, from the start: the ledger makes its categories as it is created.
  let ids = 0;
  let ticks = 0;
  class Counted extends Ledger {
    override id(): ReturnType<Ledger["id"]> {
      return `${(Math.imul(++ids, 2654435761) >>> 0).toString(16).padStart(8, "0")}-0000-0000-0000-${String(ids).padStart(12, "0")}`;
    }
    override now() {
      return new Date(Date.UTC(2026, 0, 1) + ticks++).toISOString();
    }
  }
  const L = new Counted(openDb(":memory:"));
  const db = L.db;
  const create = (command: object) => (L.execute(command as Command).result as { id: string }).id;
  const accounts = [["Checking", "checking"], ["Savings", "savings"], ["Card", "credit"]].map(([name, accountType]) => create({ type: "createAccount", name, accountType }));
  const categories = ["Aa", "Bb", "Cc"].map((name) => create({ type: "createCategory", name, parentId: null }));
  // Money in an envelope from the first day, so the rules hold with envelopes in use too.
  L.execute({ type: "moveMoney", from: null, to: { categoryId: categories[0]! }, amount: 50_000, date: START, lastMoveId: null });
  const purchases = makePurchases(rng, counting);
  const opening = [int(1000, 9000) * 100, int(1000, 9000) * 100, -int(10, 900) * 100];
  const filesGivePurchaseDates = chance(0.4);
  const lastSync: (string | undefined)[] = [];
  let day = addDays(START, 20);
  let lastBatch = "";
  let connection = 1;
  /** The accounts each connection has reported: the first sync of one reads 90 days back. */
  const reported = new Set<string>();
  /** How often the feed has given each account's rows new ids. */
  const renamed = [0, 0, 0];
  /** What the sync just run said: for which accounts, and whether it was behind. */
  let synced: { accounts: number[]; lagging: boolean } | null = null;
  const live = (a: number) => !!q.get(db, "SELECT 1 FROM accounts WHERE id = ?", accounts[a]!);

  const log: string[] = [];
  const fail = (what: string, detail: unknown): never => {
    throw new Error(`seed ${seed}${counting ? " (counting)" : ""}, step ${log.length}: ${what}\n${JSON.stringify(detail)}\nlast actions:\n  ${log.slice(-6).join("\n  ")}`);
  };

  const liveRows = () => q.all(db, "SELECT * FROM transactions WHERE deleted = 0 AND is_starting_balance = 0 ORDER BY date, id");
  const balanceAt = (acct: number, date: string) => opening[acct]! + purchases.filter((p) => p.acct === acct && p.posted <= date).reduce((s, p) => s + p.amount, 0);
  const fileRow = (p: Purchase, externalId: string | null, date: string, pending = false): ImportTx =>
    ({ externalId, date, amount: pending ? p.authorized : p.amount, description: p.desc, pending, raw: { p: p.id } });
  const imported = (result: { batchId: string }) => (lastBatch = result.batchId);

  function sync() {
    // Sometimes the bank's data is a few days old, though never older than what an account was already given.
    const newest = lastSync.filter(Boolean).sort().at(-1);
    const lagged = chance(0.25) ? addDays(day, -int(1, 4)) : day;
    const asOf = newest && lagged < newest ? newest : lagged;
    // The window reaches at least two weeks before the last sync, as a real one does.
    const since = lastSync.filter(Boolean).sort()[0];
    const start = addDays(asOf, -Math.max(int(20, 45), since ? (Date.parse(asOf) - Date.parse(since)) / 86_400_000 + 14 : 0));
    const chosen = [0, 1, 2].filter((a) => chance(0.9) && live(a));
    if (!chosen.length) return null;
    const first = chosen.filter((a) => !reported.has(`${connection} ${a}`));
    imported(L.importBatch({ source: `simplefin:${connection}`, accounts: chosen.map((a) => {
      lastSync[a] = asOf;
      const from = first.includes(a) ? addDays(START, -10) : start;
      reported.add(`${connection} ${a}`);
      const transactions = purchases.filter((p) => p.acct === a && p.bought <= asOf).flatMap((p) => {
        const feedId = (id: string) => (renamed[a] ? `${id}~${renamed[a]}` : id);
        if (p.posted > asOf) return [fileRow(p, feedId(p.id), p.bought, true)];
        return p.posted >= from ? [fileRow(p, feedId(p.sameId ? p.id : `${p.id}-post`), p.posted)] : [];
      });
      return { accountId: accounts[a]!, transactions, window: { start: from, end: asOf }, balance: balanceAt(a, asOf), balanceDate: asOf };
    }) }));
    synced = { accounts: chosen, lagging: asOf < day };
    return `sync on ${asOf}${asOf < day ? ` (today is ${day})` : ""} from ${start}, accounts ${chosen}${first.length ? ` (${first} read for the first time)` : ""}`;
  }

  /** The same purchases arrive under a new source from here on. */
  const reconnect = () => `bank connected again as simplefin:${++connection}`;

  /** Everything the feed already sent for an account arrives under new ids from here on. */
  function newIds() {
    const a = int(0, 2);
    renamed[a]!++;
    return `the bank gives account ${a} new ids`;
  }

  function loadFile(format: "csv" | "ofx") {
    const a = int(0, 2);
    if (!live(a)) return null;
    const to = addDays(day, -int(0, 10));
    const from = addDays(to, -int(10, 60));
    const dateOf = (p: Purchase) => (format === "csv" && filesGivePurchaseDates ? p.bought : p.posted);
    const transactions = purchases.filter((p) => p.acct === a && dateOf(p) >= from && dateOf(p) <= to && p.posted <= day)
      .map((p) => fileRow(p, format === "ofx" ? `F${p.id}` : null, dateOf(p)));
    if (!transactions.length) return null;
    const balance = format === "ofx" && chance(0.7) ? { balance: balanceAt(a, to), balanceDate: to } : {};
    imported(L.importBatch({ source: `file:${format}:${accounts[a]}`, accounts: [{ accountId: accounts[a]!, transactions, ...balance }] }));
    return `${format} for account ${a}, ${from} to ${to}`;
  }

  function loadHistory() {
    const rows = (a: number) => purchases.filter((p) => p.acct === a && p.posted <= addDays(day, -5)).map((p) => ({
      date: p.posted, amount: p.amount, payee: p.desc.split(" ")[0]!, memo: null, cleared: "cleared" as const, raw: { account: `x${a}`, lines: [], p: p.id },
      ...(p.id.startsWith("t") ? { transferTo: null } : { category: { text: "Aa", id: categories[0]! } }),
    }));
    imported(L.importHistory({ origin: "ynab", leftovers: pick(["leave", "review"]), accounts: [0, 1, 2].filter(live).map((a) => ({ accountId: accounts[a]!, rows: rows(a), startingBalance: { date: START, amount: opening[a]! } })) }));
    return `history import on ${day}`;
  }

  function loadOrders() {
    const bought = purchases.filter((p) => p.desc.startsWith("AMAZON") && p.bought <= day && chance(0.7));
    if (!bought.length) return null;
    const orders = bought.map((p) => ({
      orderRef: `112-${p.id}`, date: p.bought, total: -p.amount, tax: 0, shipping: 0, giftCard: 0, refunded: 0, digital: false, cancelled: false, raw: [{ "order id": p.id }],
      items: [{ name: "Lamp", quantity: 1, amount: -p.amount - 500, total: null }, { name: `Pen ${p.id.length % 2}`, quantity: 1, amount: 500, total: null }],
    }));
    const result = importRetailOrders(L, { retailer: "amazon", refunds: [], orders });
    if (result.batchId) lastBatch = result.batchId;
    return `${orders.length} store orders`;
  }

  /** The bank corrects a posted amount, or takes its correction back. The next sync carries it. */
  function correctAmount() {
    const recent = purchases.filter((p) => p.posted <= day && p.posted >= addDays(day, -14));
    if (!recent.length) return null;
    const p = pick(recent);
    if (p.was != null && chance(0.6)) [p.amount, p.was] = [p.was, undefined];
    else [p.was, p.amount] = [p.was ?? p.amount, p.amount - int(1, 3) * 100];
    return `bank corrects ${p.id} to ${p.amount}`;
  }

  /** A command a person could send now, or null when the one drawn has nothing to act on. */
  function someCommand(): Record<string, unknown> | null {
    const rows = liveRows();
    if (!rows.length) return null;
    const t = pick(rows);
    const base = { id: t.id, version: t.version };
    const one = (list: typeof rows, make: (row: (typeof rows)[number]) => Record<string, unknown>) => (list.length ? make(pick(list)) : null);
    const questions = q.all(db, "SELECT id FROM match_suggestions WHERE status = 'open'");
    const charges = q.all(db, "SELECT * FROM retail_charges");
    const proposals = L.listProposals() as unknown as typeof rows;
    const typed = rows.filter((r) => r.manual);
    const elsewhere = () => pick(accounts.filter((a, i) => a !== t.account_id && live(i)));
    const safe = [
      () => ({ type: "approve", ...base }),
      () => ({ type: "categorize", ...base, categoryId: pick([...categories, null]) }),
      () => ({ type: "setPayee", ...base, payee: pick(["Cafe", "Market", "Acme"]) }),
      () => ({ type: "setMemo", ...base, memo: `memo ${log.length}` }),
      () => ({ type: "split", ...base, splits: [{ categoryId: pick(categories), amount: t.amount - 100 }, { categoryId: pick(categories), amount: 100 }] }),
      () => ({ type: "setCleared", ...base, cleared: pick(["cleared", "uncleared"]) }),
      () => {
        const account = pick(L.listAccounts()) as unknown as { id: string; bank_balance: number; bank_check?: { agrees: boolean; through: string } };
        return account.bank_check?.agrees ? { type: "reconcile", accountId: account.id, throughDate: account.bank_check.through, balance: account.bank_balance } : null;
      },
    ];
    const accept = () => one(questions, (s) => ({ type: "acceptSuggestion", suggestionId: s.id }));
    // These can merge, separate, add or remove rows because the person says so.
    const reshaping = [
      accept, accept, accept,
      () => ({ type: "deleteTransactions", rows: [base] }),
      () => one(q.all(db, "SELECT t.id, t.version FROM transactions t WHERE t.deleted = 1 AND EXISTS (SELECT 1 FROM events e WHERE e.entity_id = t.id AND e.type = 'transaction.deleted')"), (r) => ({ type: "restoreTransaction", id: r.id, version: r.version })),
      // Any two rows the person picks, mostly ones that can merge.
      () => one(rows.filter((r) => r.id !== t.id && r.account_id === t.account_id && (r.amount === t.amount || chance(0.05))), (o) => ({ type: "mergeTransactions", keepId: t.id, keepVersion: t.version, dropId: o.id, dropVersion: o.version })),
      () => one(questions, (s) => ({ type: "rejectSuggestion", suggestionId: s.id })),
      () => one(rows.filter((r) => r.amount === -t.amount && r.account_id !== t.account_id), (o) => ({ type: "linkTransfer", id: t.id, otherId: o.id })),
      () => {
        const ids = rows.filter(() => chance(0.2)).map((r) => r.id);
        const pairs = ids.length ? L.planTransfers(ids.slice(0, 500)).pairs : [];
        return pairs.length ? { type: "linkTransfers", pairs } : null;
      },
      () => one(rows.filter((r) => r.cleared === "reconciled" && !r.is_starting_balance), (r) => ({ type: "unlockTransaction", id: r.id, version: r.version })),
      () => one(rows.filter((r) => r.transfer_state === "awaiting"), (r) => ({ type: "setTransferWait", id: r.id, version: r.version, until: pick(["account", "history"]) })),
      () => ({ type: "markTransfer", ...base, accountId: elsewhere() }),
      () => one(rows.filter((r) => r.transfer_peer_id), (r) => ({ type: "unlinkTransfer", id: r.id })),
      () => one(rows.filter((r) => r.transfer_state === "awaiting" || r.transfer_state === "suggested"), (r) => ({ type: "notTransfer", id: r.id, version: r.version })),
      () => one(q.all(db, "SELECT id FROM imported_records WHERE gone = 0 AND transaction_id IN (SELECT transaction_id FROM imported_records GROUP BY 1 HAVING COUNT(*) > 1)"), (r) => ({ type: "unmatch", recordId: r.id })),
      () => one(rows.filter((r) => r.bank_conflict), (r) => ({ type: "resolveConflict", id: r.id, version: r.version, acceptBank: chance(0.6) })),
      () => one(typed, (hand) => one(rows.filter((r) => !r.manual && r.account_id === hand.account_id && Math.abs(r.amount - hand.amount) < 1000).slice(0, 1), (bank) => ({ type: "useBankAmount", handId: hand.id, handVersion: hand.version, bankId: bank.id, bankVersion: bank.version })) ?? {}),
      () => {
        const p = pick(purchases.filter((x) => x.bought <= day));
        return { type: "addTransaction", accountId: accounts[p.acct], date: p.bought, amount: p.authorized, payee: p.desc.split(" ")[0], cleared: "uncleared", categoryId: pick([categories[0], null]) };
      },
      () => one(typed, (r) => ({ type: "editManualTransaction", id: r.id, version: r.version, amount: r.amount - 100 })),
      () => one(typed, (r) => ({ type: "deleteManualTransaction", id: r.id, version: r.version })),
      () => ({ type: "moveTransactions", rows: [base], accountId: elsewhere() }),
      // Rarely, or few runs would keep their accounts.
      () => {
        const account = pick(L.listAccounts()) as unknown as { id: string; version: number; name: string };
        return chance(0.3) ? { type: "deleteAccount", id: account.id, version: account.version, confirm: account.name } : null;
      },
      // The card leaves the budget, or comes back to it.
      () => {
        if (!live(2)) return null;
        const card = q.get(db, "SELECT version, on_budget FROM accounts WHERE id = ?", accounts[2]!)!;
        return { type: "updateAccount", id: accounts[2], version: card.version, onBudget: !card.on_budget };
      },
      () => one(charges.filter((c) => c.state === "candidate"), (c) => ({ type: "attachOrder", chargeId: c.id, version: c.version })),
      () => one(charges.filter((c) => c.transaction_id && c.state !== "dismissed"), (c) => ({ type: "dismissOrderMatch", chargeId: c.id, version: c.version })),
      () => one(proposals, (p) => ({ type: "acceptProposal", id: p.id, version: p.version })),
      () => one(proposals, (p) => ({ type: "acceptProposal", id: p.id, version: p.version })),
    ];
    // An order matched to any spending row, whatever its amount.
    const matching = byHand
      ? [1, 2, 3].map(() => () => {
          const orders = q.all(db, "SELECT id FROM retail_orders WHERE cancelled = 0");
          const rows = q.all(db, "SELECT id, version FROM transactions WHERE deleted = 0 AND amount < 0");
          if (!orders.length || !rows.length) return null;
          const row = pick(rows);
          return { type: "matchOrder", orderId: pick(orders).id, transactionId: row.id, version: row.version };
        })
      : [];
    const command = pick(counting ? safe : [...safe, ...reshaping, ...matching])();
    return command && "type" in command ? command : null;
  }

  /** What the budget says, the card with this id aside. */
  const budgetWithout = (accountId: string) => {
    const view = L.budgetView({ today: day });
    return JSON.stringify({
      toDistribute: view.toDistribute.amount,
      envelopes: view.lines.map((l) => [l.categoryId, l.available, l.onDebt]),
      cards: view.cards.filter((c) => c.accountId !== accountId).map((c) => [c.accountId, c.available, c.setAside]),
    });
  };

  function tables() {
    const all = new Map<string, string>();
    for (const table of TABLES) {
      for (const row of q.all(db, `SELECT * FROM ${table}`)) {
        const kept = JSON.stringify(Object.fromEntries(Object.entries(row).filter(([column]) => !VOLATILE.has(column))));
        all.set(`${table} ${row.id ?? kept}`, kept);
      }
    }
    return all;
  }
  const sameTables = (what: string, expected: Map<string, string>) => {
    const now = tables();
    const differ = [...new Set([...expected.keys(), ...now.keys()])].filter((k) => expected.get(k) !== now.get(k));
    if (differ.length) fail(what, differ.slice(0, 5).map((k) => ({ row: k, expected: expected.get(k), now: now.get(k) })));
  };

  // What could still be undone, by the command that started it, however many undos and redos ago.
  const past: { actionId: string; command: string }[] = [];

  /** The amount of a row that action wrote changes: the bank corrects it and syncs, or the person edits what they typed. */
  function changeAmountOf(actionId: string) {
    const touched = liveRows().filter((t) => q.get(db, "SELECT 1 FROM events WHERE action_id = ? AND entity_id = ? AND entity = 'transactions'", actionId, t.id));
    if (!touched.length) return null;
    const t = pick(touched);
    if (t.manual) {
      try {
        L.execute({ type: "editManualTransaction", id: t.id, version: t.version, amount: t.amount - 100 });
      } catch (e) {
        if (!(e instanceof CommandError)) throw e;
        return null;
      }
      return `edit of ${t.id}`;
    }
    const of = q.get(db, "SELECT json_extract(raw, '$.p') AS p FROM imported_records WHERE transaction_id = ? AND source LIKE 'simplefin:%'", t.id)?.p;
    const p = purchases.find((x) => x.id === of);
    if (!p || p.posted > day) return null;
    [p.was, p.amount] = [p.was ?? p.amount, p.amount - 100];
    return `bank corrects ${p.id}, ${sync()}`;
  }

  /** Undo an earlier action, with whatever has happened since, and sometimes redo it. Refusing is fine. */
  function undoOlder() {
    if (!past.length) return null;
    // Half the time one about a transfer, which has the most that can have changed underneath it.
    const transfers = past.filter((x) => /Transfer|Suggestion/.test(x.command));
    const chosen = pick(transfers.length && chance(0.5) ? transfers : past);
    past.splice(past.indexOf(chosen), 1);
    const { actionId, command } = chosen;
    const changed = !counting && chance(0.5) ? changeAmountOf(actionId) : null;
    const attempt = (id: string) => {
      try {
        return L.execute({ type: "undoAction", actionId: id });
      } catch (e) {
        if (e instanceof CommandError) return null;
        throw e;
      }
    };
    const undone = attempt(actionId);
    const since = changed ? ` after ${changed}` : "";
    if (!undone) return `refused undo of older ${command}${since}`;
    const redone = chance(0.4) ? attempt(undone.actionId) : null;
    past.push({ actionId: (redone ?? undone).actionId, command });
    return `undo of older ${command}${since}${redone ? ", redone" : ""}`;
  }

  /** Run a command; then undo it, and most times redo it. */
  function command() {
    const cmd = someCommand();
    if (!cmd) return null;
    const before = tables();
    const joining = cmd.type === "updateAccount" && cmd.onBudget ? budgetWithout(cmd.id as string) : null;
    let done;
    try {
      done = L.execute(cmd as unknown as Command);
    } catch (e) {
      if (e instanceof CommandError) return `refused ${cmd.type}: ${e.message}`;
      throw e;
    }
    const name = JSON.stringify(cmd);
    if (joining && joining !== budgetWithout(cmd.id as string)) fail("a card that joins the budget changes something else", { command: cmd, before: joining, after: budgetWithout(cmd.id as string) });
    if (!done.undoable) return name;
    const after = tables();
    let undone;
    try {
      undone = L.execute({ type: "undoAction", actionId: done.actionId });
    } catch (e) {
      return fail(`undoing ${cmd.type} straight away is refused`, { command: cmd, error: (e as Error).message });
    }
    // Follow-up links from learned transfer patterns are not part of the action, so its undo leaves them.
    const learned = q.get(db, "SELECT 1 FROM events WHERE seq > (SELECT MIN(seq) FROM events WHERE action_id = ?) AND type = 'suggestion.auto_accepted'", done.actionId);
    if (!learned) sameTables(`undoing ${cmd.type} doesn't restore`, before);
    const kept = (actionId: string) => past.push({ actionId, command: name });
    if (chance(0.3)) {
      kept(undone.actionId);
      return `${name}, undone`;
    }
    try {
      kept(L.execute({ type: "undoAction", actionId: undone.actionId }).actionId);
    } catch (e) {
      // A move is never redone.
      if (e instanceof CommandError && /move/i.test(e.message)) return `${name}, undone, redo refused`;
      return fail(`redoing ${cmd.type} is refused`, { command: cmd, error: (e as Error).message });
    }
    sameTables(`redoing ${cmd.type} differs`, after);
    return `${name}, undone and redone`;
  }

  function undoImport() {
    const batches = q.all(db, "SELECT id, source FROM import_batches WHERE undone = 0 AND id IN (SELECT entity_id FROM events WHERE type = 'batch.finished' OR type LIKE 'retail.imported')");
    if (!batches.length) return null;
    const batch = chance(0.6) ? batches.at(-1)! : pick(batches);
    try {
      L.execute({ type: "undoBatch", batchId: batch.id });
    } catch (e) {
      if (e instanceof CommandError) return `refused undo of ${batch.source}: ${e.message}`;
      throw e;
    }
    return `undo import ${batch.source}`;
  }

  // Not compared, since each may rightly differ: transfer columns, a category (guessed again) and the starting balance's date.
  const unedited = () => new Map(q.all(db, "SELECT id, account_id, date, amount, pending, approved, cleared, needs_review, is_starting_balance, user_touched FROM transactions WHERE deleted = 0")
    .map((t) => [t.id, t.user_touched ? "edited" : JSON.stringify({ ...t, date: t.is_starting_balance ? null : t.date })]));

  function importAndUndo() {
    const before = unedited();
    const what = chance(0.5) ? sync() : loadFile(pick(["csv", "ofx"]));
    if (!what) return null;
    L.execute({ type: "undoBatch", batchId: lastBatch });
    const after = unedited();
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((id) => before.get(id) !== "edited" && before.get(id) !== after.get(id));
    if (changed.length) fail(`an import undone at once changes rows (${what})`, changed.slice(0, 4).map((id) => ({ before: before.get(id), after: after.get(id) })));
    return `${what}, undone at once`;
  }

  /** What a person set on each approved row. */
  const approved = () => new Map(q.all(db, "SELECT * FROM transactions WHERE deleted = 0 AND approved = 1 AND is_starting_balance = 0")
    .map((t) => [t.id as string, { payee_id: t.payee_id, category_id: t.category_id, memo: t.memo, transfer_peer_id: t.transfer_peer_id, splits: JSON.stringify(q.all(db, "SELECT category_id, amount, memo FROM splits WHERE transaction_id = ? ORDER BY id", t.id)) }]));

  /** `history`: by its spec a history import may name the payee the person never named, and fill an empty category. */
  function checkApproved(before: ReturnType<typeof approved>, action: string, history: boolean) {
    const after = approved();
    for (const [id, was] of before) {
      const is = after.get(id);
      if (!is) continue;
      // Linking a transfer clears the category.
      const linked = !was.transfer_peer_id && is.transfer_peer_id && !is.category_id;
      const kept = (history || is.payee_id === was.payee_id) && is.memo === was.memo && is.splits === was.splits && (linked || (history && !was.category_id) || is.category_id === was.category_id);
      if (!kept) fail(`an import changed what the person set (${action})`, { id, was, is });
    }
  }

  /** After a sync that isn't behind, each synced account's posted rows add up to what the bank holds. */
  function checkBalances() {
    if (!synced || synced.lagging) return;
    for (const a of synced.accounts) {
      const account = accounts[a]!;
      // A duplicate question or a bank change waiting for an answer can leave a difference. Without a starting balance there is nothing to compare.
      if (q.get(db, "SELECT 1 FROM match_suggestions s JOIN transactions t ON t.id = s.transaction_id WHERE s.status = 'open' AND s.kind = 'duplicate' AND t.account_id = ?", account)) continue;
      if (q.get(db, "SELECT 1 FROM transactions WHERE deleted = 0 AND bank_conflict IS NOT NULL AND account_id = ?", account)) continue;
      if (!q.get(db, "SELECT 1 FROM transactions WHERE deleted = 0 AND is_starting_balance = 1 AND account_id = ?", account)) continue;
      const total = q.get(db, "SELECT COALESCE(SUM(amount), 0) AS n FROM transactions WHERE deleted = 0 AND pending = 0 AND account_id = ?", account)!.n;
      if (total !== balanceAt(a, day)) fail("the balance after a sync isn't the bank's", { account: a, total, bank: balanceAt(a, day) });
    }
  }

  const reconciled = new Map<string, string>();
  function checkRules(action: string) {
    for (const [rule, sql] of Object.entries(BROKEN)) {
      const found = q.all(db, sql);
      if (found.length) fail(rule, found.slice(0, 3));
    }
    const dangling = q.all(db, "PRAGMA foreign_key_check");
    if (dangling.length) fail("a dangling reference", dangling.slice(0, 3));
    for (const { id } of q.all(db, LET_GO)) {
      const events = q.all(db, "SELECT seq, type, json_extract(data, '$.undoes') AS undoes FROM events WHERE entity_id = ? AND action_id IS NOT NULL AND json_type(data, '$.undo') IS NOT NULL", id);
      const stands = (seq: number): boolean => !events.some((e) => e.undoes === seq && stands(e.seq));
      if (!events.some((e) => !e.undoes && e.type !== "transaction.payee_merged" && stands(e.seq))) fail("a row that every import let go of and no person's change holds", { id });
    }
    for (const t of q.all(db, "SELECT id, date, amount, cleared FROM transactions WHERE is_starting_balance = 0")) {
      const facts = `${t.date} ${t.amount}`;
      if (t.cleared !== "reconciled") reconciled.delete(t.id);
      else {
        const was = reconciled.get(t.id);
        if (was && was !== facts && !action.includes('"resolveConflict"')) fail("a reconciled row's date or amount changed", { id: t.id, was, now: facts });
        reconciled.set(t.id, facts);
      }
    }
    for (const account of accounts) {
      const balance = () => q.get(db, "SELECT amount FROM transactions WHERE account_id = ? AND is_starting_balance = 1 AND deleted = 0", account)?.amount;
      const stored = balance();
      if (stored == null) continue;
      let recomputed: unknown;
      // Thrown to roll the recompute back.
      const rollback = new Error("rollback");
      try {
        L.transaction(() => {
          recomputeStartingBalance(L, account);
          recomputed = balance();
          throw rollback;
        }, { actor: "check" });
      } catch (e) {
        if (e !== rollback) throw e;
      }
      if (recomputed !== stored) fail("recomputing a starting balance changes it", { account: accounts.indexOf(account), stored, recomputed });
    }
    const dates = { from: "2025-01-01", to: "2027-01-01" };
    const net = L.moneyReport({ dates, accounts: "all" }, { today: day, detail: true }).totals.net;
    const listed = L.listTransactions({ counted: "all", dateFrom: dates.from, dateTo: dates.to }).reduce((sum, t) => sum + t.amount, 0);
    if (net !== listed) fail("the report's net differs from the sum of its list", { net, listed });
    if (counting) {
      checkPurchases();
      checkBalances();
    }
  }

  /** Per account and shop: a row for every purchase reported, and no spare row without a duplicate question. */
  function checkPurchases() {
    const of = new Map(purchases.map((p) => [p.id, `${p.acct} ${p.desc}`]));
    const groups = new Map<string, { purchases: Set<string>; rows: number; asked: number; pending: boolean }>();
    const group = (p: string) => groups.get(of.get(p)!) ?? groups.set(of.get(p)!, { purchases: new Set(), rows: 0, asked: 0, pending: false }).get(of.get(p)!)!;
    for (const r of q.all(db, "SELECT json_extract(raw, '$.p') AS p FROM imported_records")) group(r.p).purchases.add(r.p);
    const first = (column: string) => `(SELECT json_extract(raw, '$.p') FROM imported_records r WHERE r.transaction_id = ${column} LIMIT 1) AS p`;
    for (const t of q.all(db, `SELECT pending, ${first("t.id")} FROM transactions t WHERE deleted = 0 AND is_starting_balance = 0`)) {
      group(t.p).rows++;
      group(t.p).pending ||= !!t.pending;
    }
    for (const s of q.all(db, `SELECT ${first("s.transaction_id")} FROM match_suggestions s WHERE kind = 'duplicate' AND status = 'open'`)) group(s.p).asked++;
    for (const [name, g] of groups) {
      // A pending row may still be folded into its posted one.
      if (g.pending) continue;
      const counts = { group: name, purchases: g.purchases.size, rows: g.rows, asked: g.asked };
      if (g.rows < g.purchases.size) fail("a purchase was lost", counts);
      if (g.rows - g.asked > g.purchases.size) fail("a duplicate with no question", counts);
    }
  }

  const wait = () => `day ${(day = addDays(day, int(1, 5)))}`;
  const csv = () => loadFile("csv");
  const ofx = () => loadFile("ofx");
  const imports = new Set<() => string | null>([sync, csv, ofx, loadOrders, loadHistory]);
  const actions: [number, () => string | null][] = [[14, sync], [6, csv], [4, ofx], [4, loadOrders], [45, command], [10, undoOlder], [14, wait], [2, reconnect], [2, newIds]];
  if (!counting) actions.push([1, loadHistory], [5, undoImport], [5, importAndUndo], [5, correctAmount]);
  const weighted = actions.flatMap(([weight, action]) => Array<typeof action>(weight).fill(action));
  for (let i = 0; i < STEPS && day < addDays(START, DAYS); i++) {
    const action = pick(weighted);
    const before = imports.has(action) ? approved() : null;
    synced = null;
    let done: string | null;
    try {
      done = action();
    } catch (e) {
      if (e instanceof Error && e.message.startsWith(`seed ${seed}`)) throw e;
      return fail(`${action.name || "an action"} threw: ${(e as Error).stack}`, null);
    }
    if (done === null) continue;
    log.push(done);
    if (before) checkApproved(before, done, action === loadHistory);
    checkRules(done);
  }
}

describe("imports, transfers, orders, commands and undo in any order", () => {
  const seeds = Array.from({ length: SEEDS }, (_, i) => FROM + i);
  const timeout = SEEDS * 5_000 + 10_000;

  it("keeps the ledger consistent", () => {
    for (const seed of seeds) play(seed, false);
  }, timeout);

  it("keeps it consistent with orders matched by hand too", () => {
    for (const seed of seeds) play(seed, false, true);
  }, timeout);

  it("loses no purchase and doubles none without asking", () => {
    for (const seed of seeds) play(seed, true);
  }, timeout);
});
