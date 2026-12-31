import { BEFORE_HISTORY } from "./transfer-wait.ts";
import { q, type Db } from "./db.ts";
import { INCOME_IDS } from "./categories.ts";
import { CommandError, GUESS_SOURCES, type CountedPart, type FacetColumn, type GuessSource, type TransactionList, type TransactionQuery, type SortColumn } from "./types.ts";

/**
 * A row in a tracking-only account (investments, loans, anything left out of the budget). It takes no category, is left
 * out of income and spending, and waits for review only when it needs a decision. Read from the account's setting each
 * time, never written to the row, so switching the account back brings everything back.
 */
export const TRACKING = `t.account_id IN (SELECT id FROM accounts WHERE on_budget = 0)`;

/** Why a category is refused on a tracking row. */
export const TRACKING_NO_CATEGORY = "Tracking-only accounts don't use categories.";

export function isTracking(db: Db, accountId: string): boolean {
  return q.get(db, "SELECT on_budget FROM accounts WHERE id = ?", accountId)?.on_budget === 0;
}

/** What a new account of this type starts as: investments and loans are tracking only. */
export function onBudgetByDefault(type: string): boolean {
  return type !== "investment" && type !== "loan";
}

/**
 * An assistant's suggested change (changes.ts, alias `p`, on the row `x`) that can still be answered: the row holds the
 * values it would replace, and a category or split can still go on it.
 */
export const CHANGE_LIVE = `(p.status = 'open' AND p.kind = 'change' AND x.deleted = 0
  AND ((p.category_id IS NOT NULL AND p.category_id IS NOT x.category_id)
    OR (p.name IS NOT NULL AND lower(p.name) != lower(COALESCE((SELECT y.name FROM payees y WHERE y.id = x.payee_id), '')))
    OR (json_type(p.parts, '$.memo') IS NOT NULL AND x.memo IS NOT json_extract(p.parts, '$.memo.to'))
    OR json_type(p.parts, '$.split') IS NOT NULL
    OR json_type(p.parts, '$.made') IS NOT NULL)
  AND (p.name IS NULL OR x.payee_id IS json_extract(p.parts, '$.payee_id'))
  AND (json_type(p.parts, '$.memo') IS NULL OR x.memo IS json_extract(p.parts, '$.memo.from'))
  AND (json_type(p.parts, '$.split') IS NULL OR (x.category_id IS json_extract(p.parts, '$.category_id') AND x.transfer_peer_id IS NULL
    AND x.account_id NOT IN (SELECT id FROM accounts WHERE on_budget = 0)
    AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = x.id)
    AND x.amount = (SELECT SUM(json_extract(j.value, '$.amount')) FROM json_each(p.parts, '$.split') j)
    AND NOT EXISTS (SELECT 1 FROM json_each(p.parts, '$.split') j WHERE NOT EXISTS (SELECT 1 FROM categories c WHERE c.id = json_extract(j.value, '$.category_id')))
    AND NOT EXISTS (WITH RECURSIVE up(id) AS (SELECT json_extract(j.value, '$.category_id') FROM json_each(p.parts, '$.split') j UNION SELECT c.parent_id FROM categories c JOIN up ON c.id = up.id)
      SELECT 1 FROM up JOIN categories c ON c.id = up.id WHERE c.hidden = 1)))
  AND ((p.category_id IS NULL AND json_type(p.parts, '$.made') IS NULL) OR (x.category_id IS json_extract(p.parts, '$.category_id') AND x.transfer_peer_id IS NULL
    AND x.account_id NOT IN (SELECT id FROM accounts WHERE on_budget = 0)
    AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = x.id)
    AND NOT EXISTS (WITH RECURSIVE up(id) AS (SELECT p.category_id UNION SELECT c.parent_id FROM categories c JOIN up ON c.id = up.id)
      SELECT 1 FROM up JOIN categories c ON c.id = up.id WHERE c.hidden = 1))))`;

/** The id of such a change waiting on the row `t`, or null. Looked up by the row's own index, so reading one row stays cheap. */
export const CHANGE_ID = `(SELECT p.id FROM proposals p INDEXED BY idx_proposals_tx JOIN transactions x ON x.id = p.transaction_id WHERE p.transaction_id = t.id AND ${CHANGE_LIVE} AND json_type(p.parts, '$.made') IS NULL LIMIT 1)`;

/**
 * Waiting for the user: not approved yet (tracking rows don't need that), or needing a decision (a possible duplicate or transfer pair, a row the
 * bank changed after approval, a reconciled row the bank changed, a pending charge that disappeared).
 */
export const TO_REVIEW = `((t.approved = 0 AND NOT ${TRACKING}) OR t.needs_review IS NOT NULL OR t.changed_by_bank = 1 OR t.transfer_state = 'suggested'
  OR t.id IN (SELECT transaction_id FROM match_suggestions WHERE status = 'open')
  OR t.id IN (SELECT other_transaction_id FROM match_suggestions WHERE status = 'open'))`;

/** Waiting for approval and not blocked: the SQL twin of the web's `needsApprove && !blocked`. */
export const APPROVABLE = `(((t.approved = 0 AND NOT ${TRACKING}) OR t.changed_by_bank = 1 OR t.needs_review = 'pending_disappeared')
  AND COALESCE(t.needs_review, '') NOT IN ('split_mismatch', 'reconciled_changed'))`;

/** No category, not split, not a transfer between accounts (or one older than history), not a starting balance and not in a tracking account. */
export const UNCATEGORIZED = `(NOT ${TRACKING} AND t.category_id IS NULL AND t.transfer_peer_id IS NULL AND t.is_starting_balance = 0 AND NOT ${BEFORE_HISTORY}
  AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id))`;

/** Money moving between the user's accounts: linked pairs, and rows that look like one side of a transfer. */
export const TRANSFERS = `(t.transfer_peer_id IS NOT NULL OR t.transfer_state IN ('awaiting', 'suggested', 'expected', 'before_history'))`;

// The reports' rule for what counts (docs/specs/2026-12-23-reports). report.ts adds up the rows it picks, and the
// `counted` filter lists them; summary.ts totals by it too.

/** Money changing form in a tracking-only investment account: a purchase or a sale. */
const TRADE = `(t.account_id IN (SELECT id FROM accounts WHERE on_budget = 0 AND type = 'investment')
  AND COALESCE(activity_kind(t.bank_description), '') IN ('purchase', 'sale'))`;

/** The person chose the category or split, or approved the row with one. A tracking row's stored category means nothing. */
const CHOSEN = `(NOT ${TRACKING} AND (EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id)
  OR (t.category_id IS NOT NULL AND (t.category_source IS 'user' OR t.approved = 1))))`;

/** A linked transfer, or one side of a transfer older than history: settled, so in no figure of a report. */
export const SETTLED_TRANSFER = `(t.transfer_peer_id IS NOT NULL OR ${BEFORE_HISTORY})`;

/** Looks like one side of a transfer and nothing says otherwise. */
export const POSSIBLE_TRANSFER = `(t.transfer_state IN ('awaiting', 'expected', 'before_history', 'suggested') AND NOT ${CHOSEN})`;

/** A row a report can take in at all, settled transfers aside. */
export const REPORTABLE = `(t.is_starting_balance = 0 AND NOT ${TRADE})`;

const COUNTED = `(${REPORTABLE} AND NOT ${SETTLED_TRANSFER} AND NOT ${POSSIBLE_TRANSFER})`;
const LEFT_OUT = `(${REPORTABLE} AND NOT ${SETTLED_TRANSFER} AND ${POSSIBLE_TRANSFER})`;

/** The SQL twin of report.ts's `sideOf`: money in is an income category, and uncategorized money into an account that isn't owed on. */
const moneyIn = (category: string, amount: string) =>
  `(COALESCE(${category} IN (${INCOME_IDS}), 0)
    OR (${category} IS NULL AND ${amount} > 0 AND t.account_id NOT IN (SELECT id FROM accounts WHERE type IN ('credit', 'loan'))))`;

/**
 * Whether some part of a row passes `test`. The parts are the ones report.ts adds up: the row itself, or its splits
 * plus what they don't cover. A tracking row is always whole and has no category, and so is a row not yet approved
 * (docs/specs/2026-12-28-unapproved-uncategorized), unless `stored` asks for the parts as saved.
 */
function somePart(test: (category: string, amount: string) => { sql: string; params: unknown[] }, stored = false): { sql: string; params: unknown[] } {
  const hasSplits = `EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id)`;
  const rest = `(t.amount - (SELECT COALESCE(SUM(s.amount), 0) FROM splits s WHERE s.transaction_id = t.id))`;
  const waiting = stored ? "0" : "t.approved = 0";
  const whole = test(`(CASE WHEN ${TRACKING} OR ${waiting} THEN NULL ELSE t.category_id END)`, `t.amount`);
  const split = test(`s.category_id`, `s.amount`);
  const left = test("NULL", rest);
  return {
    sql: `(((${TRACKING} OR ${waiting} OR NOT ${hasSplits}) AND ${whole.sql})
      OR (NOT ${TRACKING} AND NOT ${waiting} AND EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id AND ${split.sql}))
      OR (NOT ${TRACKING} AND NOT ${waiting} AND ${hasSplits} AND ${rest} <> 0 AND ${left.sql}))`,
    params: [...whole.params, ...split.params, ...left.params],
  };
}

/**
 * Read search text as money, by the same rule as the web's parseMoney: strip $, commas and spaces, "−" reads as "-",
 * optional leading sign, at most two decimals. Returns null when it isn't a number.
 * With decimals: exact cents. Without: the whole-dollar range. No sign: either direction.
 */
export function parseAmountSearch(text: string): { lo: number; hi: number; sign: "any" | "out" | "in" } | null {
  const s = text.replace(/[$,\s]/g, "").replace(/−/g, "-");
  const m = /^([+-]?)(\d*)(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return null;
  const [, sign, whole, dec] = m;
  if (whole === "" && (dec === undefined || dec === "")) return null;
  const dollars = Number(whole || "0") * 100;
  if (!Number.isSafeInteger(dollars)) return null;
  let lo: number;
  let hi: number;
  if (dec !== undefined && dec !== "") {
    lo = hi = dollars + Number(dec.padEnd(2, "0"));
  } else {
    lo = dollars;
    hi = dollars + 99;
  }
  return { lo, hi, sign: sign === "-" ? "out" : sign === "+" ? "in" : "any" };
}

const like = (word: string) => "%" + word.replace(/[\\%_]/g, (c) => "\\" + c) + "%";

/**
 * The only place a transactions WHERE clause is built; list, page, count and resolve all use it. `asCounted` picks a
 * category the way totals count one (none until approved), which a `counted` list and `walkRows` do.
 */
export function transactionWhere(query: TransactionQuery, omit?: FacetColumn, asCounted = !!query.counted): { sql: string; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (!query.includeDeleted) where.push("t.deleted = 0");
  if (query.accountId) {
    where.push("t.account_id = ?");
    params.push(query.accountId);
  }
  if (query.dateFrom) {
    where.push("t.date >= ?");
    params.push(query.dateFrom);
  }
  if (query.dateTo) {
    where.push("t.date <= ?");
    params.push(query.dateTo);
  }
  const marks = (n: number) => Array(n).fill("?").join(",");
  if (omit !== "payee" && query.payeeIds?.length) {
    // "none" is the rows without a payee.
    const ids = query.payeeIds.filter((id) => id !== "none");
    const any = [...(ids.length ? [`t.payee_id IN (${marks(ids.length)})`] : []), ...(ids.length < query.payeeIds.length ? ["t.payee_id IS NULL"] : [])];
    where.push(`(${any.join(" OR ")})`);
    params.push(...ids);
  }
  if (omit !== "account" && query.accountIds?.length) {
    where.push(`t.account_id IN (${marks(query.accountIds.length)})`);
    params.push(...query.accountIds);
  }
  if (omit !== "category" && query.categoryIds?.length) {
    const ors: string[] = [];
    const ids: string[] = [];
    const transferAccounts: string[] = [];
    let uncategorized = false;
    for (const id of query.categoryIds) {
      if (id === "uncategorized") uncategorized = true;
      else if (id.startsWith("transfer:")) transferAccounts.push(id.slice("transfer:".length));
      else ids.push(id);
    }
    // A picked parent includes everything under it, unless the query asks for the picked ones alone.
    const sub = query.exactCategory
      ? `(${marks(ids.length)})`
      : `(WITH RECURSIVE sub(id) AS (SELECT id FROM categories WHERE id IN (${marks(ids.length)}) UNION SELECT c.id FROM categories c JOIN sub ON c.parent_id = sub.id) SELECT id FROM sub)`;
    if (asCounted) {
      // A report's number: one part has to be in the picked category and on the asked side, not one part each.
      if (ids.length || uncategorized) {
        const side = query.counted === "in" || query.counted === "out" ? query.counted : null;
        const part = somePart((category, amount) => {
          // A settled transfer has no category either, but it isn't uncategorized money, which totals with transfers must not take in.
          const any = [...(ids.length ? [`${category} IN ${sub}`] : []), ...(uncategorized ? [`(${category} IS NULL AND NOT ${SETTLED_TRANSFER})`] : [])].join(" OR ");
          const sided = side ? ` AND ${side === "in" ? "" : "NOT "}${moneyIn(category, amount)}` : "";
          return { sql: `((${any})${sided})`, params: ids };
          // The list of what waits for a category is by the category saved on each row.
        }, query.counted === "unapproved");
        ors.push(`(NOT ${TRACKING} AND ${part.sql})`);
        params.push(...part.params);
      }
    } else {
      if (ids.length) {
        // A category stored on a tracking row from before doesn't count.
        ors.push(`(NOT ${TRACKING} AND (t.category_id IN ${sub} OR EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id AND s.category_id IN ${sub})))`);
        params.push(...ids, ...ids);
      }
      if (uncategorized) ors.push(UNCATEGORIZED);
    }
    if (transferAccounts.length) {
      ors.push(`(t.transfer_peer_id IS NOT NULL AND EXISTS (SELECT 1 FROM transactions o WHERE o.id = t.transfer_peer_id AND o.account_id IN (${marks(transferAccounts.length)})))`);
      params.push(...transferAccounts);
    }
    where.push(`(t.is_starting_balance = 0 AND (${ors.join(" OR ")}))`);
  }
  if (query.counted === "leftOut") where.push(LEFT_OUT);
  else if (query.counted) where.push(COUNTED);
  if (query.counted === "unapproved") where.push(`t.approved = 0 AND NOT ${TRACKING}`);
  // With a category picked, the side is tested on the same part, above.
  if ((query.counted === "in" || query.counted === "out") && (omit === "category" || !query.categoryIds?.length)) {
    const part = somePart((category, amount) => ({ sql: `${query.counted === "in" ? "" : "NOT "}${moneyIn(category, amount)}`, params: [] }));
    where.push(part.sql);
  }
  if (query.amountDirection || query.amountMin !== undefined || query.amountMax !== undefined) {
    const lo = query.amountMin ?? 0;
    const hi = query.amountMax ?? Number.MAX_SAFE_INTEGER;
    if (query.amountDirection === "in") {
      where.push("t.amount BETWEEN ? AND ?");
      params.push(Math.max(lo, 1), hi);
    } else if (query.amountDirection === "out") {
      where.push("t.amount BETWEEN ? AND ?");
      params.push(-hi, -Math.max(lo, 1));
    } else {
      where.push("(t.amount BETWEEN ? AND ? OR t.amount BETWEEN ? AND ?)");
      params.push(lo, hi, -hi, -lo);
    }
  }
  if (query.ids) {
    const ids = query.ids.slice(0, 50);
    where.push(ids.length ? `t.id IN (${marks(ids.length)})` : "0");
    params.push(...ids);
  }
  if (query.guessedFrom?.length) {
    where.push(`(t.approved = 0 AND t.is_starting_balance = 0 AND t.category_id IS NOT NULL AND t.category_source IN (${marks(query.guessedFrom.length)}) AND NOT ${TRACKING})`);
    params.push(...query.guessedFrom);
  }
  if (query.show === "review") where.push(TO_REVIEW);
  if (query.status === "review") where.push(TO_REVIEW);
  if (query.status === "approved") where.push(`t.approved = 1 AND NOT ${TO_REVIEW}`);
  if (query.show === "uncategorized") where.push(UNCATEGORIZED);
  if (query.show === "transfers") where.push(TRANSFERS);
  const text = (query.search ?? "").trim();
  if (text) {
    const words = text.split(/\s+/);
    const textMatch = words
      .map(() => `(p.name LIKE ? ESCAPE '\\' OR t.bank_description LIKE ? ESCAPE '\\' OR t.memo LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id AND s.memo LIKE ? ESCAPE '\\'))`)
      .join(" AND ");
    const textParams = words.flatMap((w) => [like(w), like(w), like(w), like(w)]);
    const amt = parseAmountSearch(text);
    if (amt) {
      const amountParams: unknown[] = [];
      const clauses: string[] = [];
      if (amt.sign !== "out") {
        clauses.push("t.amount BETWEEN ? AND ?");
        amountParams.push(amt.lo, amt.hi);
      }
      if (amt.sign !== "in") {
        clauses.push("t.amount BETWEEN ? AND ?");
        amountParams.push(-amt.hi, -amt.lo);
      }
      where.push(`((${textMatch}) OR ${clauses.join(" OR ")})`);
      params.push(...textParams, ...amountParams);
    } else {
      where.push(`(${textMatch})`);
      params.push(...textParams);
    }
  }
  return { sql: where.length ? "WHERE " + where.join(" AND ") : "", params };
}

/** The paths of all categories, for sorting by the name a row shows. */
const CATEGORY_PATHS = `WITH RECURSIVE cat_path(id, path) AS (
  SELECT id, name FROM categories WHERE parent_id IS NULL
  UNION ALL SELECT c.id, cat_path.path || ' › ' || c.name FROM categories c JOIN cat_path ON c.parent_id = cat_path.id
)`;

/** "Transfer to X": the move a linked transfer is, or null for any other row. */
const MOVE = `'Transfer ' || CASE WHEN t.amount < 0 THEN 'to ' ELSE 'from ' END || (SELECT b.name FROM transactions o JOIN accounts b ON b.id = o.account_id WHERE o.id = t.transfer_peer_id)`;

/** "To X" or "From X": a linked transfer's category cell, unless its payee cell already reads as the move. */
const OTHER_ACCOUNT = `CASE WHEN COALESCE(p.name, t.bank_description) IS NULL OR COALESCE(p.name, t.bank_description) = ${MOVE} COLLATE NOCASE THEN 'Transfer'
  ELSE COALESCE(CASE WHEN t.amount < 0 THEN 'To ' ELSE 'From ' END || (SELECT b.name FROM transactions o JOIN accounts b ON b.id = o.account_id WHERE o.id = t.transfer_peer_id), 'Transfer') END`;

/** What each column sorts on: what its cell shows. Over `transactions t`, `payees p` and `accounts a`. */
const SORT_VALUES: Record<Exclude<SortColumn, "date">, string> = {
  payee: `COALESCE(p.name, t.bank_description, ${MOVE}, '')`,
  category: `CASE WHEN t.is_starting_balance THEN 'Starting balance' WHEN t.transfer_peer_id IS NOT NULL THEN ${OTHER_ACCOUNT} WHEN ${TRACKING} THEN ''
    WHEN EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id) THEN 'Split'
    ELSE COALESCE((SELECT path FROM cat_path WHERE cat_path.id = t.category_id), '') END`,
  account: "a.name || ''",
  amount: "t.amount",
};

/** Where a row sits in an order: its sort value (null for date) and the newest-first key that breaks ties. */
export interface CursorKey {
  value: string | number | null;
  date: string;
  createdAt: string;
  id: string;
}

/**
 * A query's order as SQL over the rows' ids. Equal values, other than dates, list newest first. The default order
 * keeps the cursor it always had; any other names its column and direction, so a cursor can't be used in another.
 */
export function transactionOrder(query: TransactionQuery) {
  const sort = query.sort ?? "date";
  const dir = query.sortDir ?? "desc";
  const byDate = sort === "date";
  const plain = byDate && dir === "desc";
  const text = sort === "payee" || sort === "category" || sort === "account";
  const collate = text ? " COLLATE NOCASE" : "";
  const up = dir === "asc";
  const tie = "(k.date, k.created_at, k.id)";

  const select = (where: string, extra: string) =>
    `${sort === "category" ? CATEGORY_PATHS : ""} SELECT k.id, k.date, k.created_at, k.value FROM (
       SELECT t.id, t.date, t.created_at, ${byDate ? "NULL" : SORT_VALUES[sort]} AS value
       FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id JOIN accounts a ON a.id = t.account_id ${where}
     ) k ${extra ? `WHERE ${extra}` : ""} ORDER BY ${byDate ? `k.date ${dir}, k.created_at ${dir}, k.id ${dir}` : `k.value${collate} ${dir}, k.date DESC, k.created_at DESC, k.id DESC`}`;

  /** Rows after the key, or with `through` those from the top down to and including it. */
  const bound = (key: CursorKey, through: boolean): { sql: string; params: unknown[] } => {
    const k = [key.date, key.createdAt, key.id];
    if (byDate) return { sql: `${tie} ${through ? (up ? "<=" : ">=") : up ? ">" : "<"} (?, ?, ?)`, params: k };
    const past = up !== through ? ">" : "<";
    return {
      sql: `(k.value${collate} ${past} ? OR (k.value = ?${collate} AND ${tie} ${through ? ">=" : "<"} (?, ?, ?)))`,
      params: [key.value, key.value, ...k],
    };
  };

  const encode = (row: { date: unknown; created_at: unknown; id: unknown; value: unknown }) =>
    Buffer.from(
      JSON.stringify(plain ? [row.date, row.created_at, row.id] : { s: sort, d: dir, v: row.value, date: row.date, created_at: row.created_at, id: row.id }),
    ).toString("base64url");

  const decode = (cursor: string): CursorKey => {
    let v: any;
    try {
      v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    } catch {
      v = null;
    }
    const key = plain
      ? Array.isArray(v) && v.length === 3 && { value: null, date: v[0], createdAt: v[1], id: v[2] }
      : v && v.s === sort && v.d === dir && { value: v.v, date: v.date, createdAt: v.created_at, id: v.id };
    const valueOk = key && (byDate ? key.value === null : typeof key.value === (sort === "amount" ? "number" : "string"));
    if (!key || !valueOk || ![key.date, key.createdAt, key.id].every((x) => typeof x === "string")) {
      throw new CommandError("That page marker isn't valid.", "bad_cursor");
    }
    return key;
  };

  return { select, bound, encode, decode };
}

const SHOWS: TransactionList[] = ["all", "review", "uncategorized", "transfers"];
const MAX_IDS = 500;
const COUNTED_PARTS: CountedPart[] = ["all", "in", "out", "leftOut", "unapproved"];
const SORTS: SortColumn[] = ["date", "payee", "category", "account", "amount"];

const bad = (message: string) => new CommandError(message, "bad_query");

function text(raw: Record<string, unknown>, key: string): string | undefined {
  const v = raw[key];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw bad(`${key} must be text`);
  return v;
}

function date(raw: Record<string, unknown>, key: string): string | undefined {
  const v = text(raw, key);
  if (v === undefined) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!m || !d || d.toISOString().slice(0, 10) !== v) throw bad(`${key} must be a date like 2026-12-31`);
  return v;
}

function ids(raw: Record<string, unknown>, key: string): string[] | undefined {
  let v = raw[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") v = [v];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw bad(`${key} must be a list of text`);
  if (v.length > MAX_IDS) throw bad(`${key} can hold at most ${MAX_IDS} values`);
  const list = (v as string[]).filter((x) => x !== "");
  return list.length ? list : undefined;
}

function cents(raw: Record<string, unknown>, key: string): number | undefined {
  const v = raw[key];
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n) || n < 0) throw bad(`${key} must be a whole number of cents, zero or more`);
  return n;
}

/** The one allow-list and validator for a query that comes from outside (HTTP). Never takes `includeDeleted`. */
export function normalizeTransactionQuery(raw: Record<string, unknown>): TransactionQuery {
  const out: TransactionQuery = {};
  const show = text(raw, "show");
  if (show !== undefined) {
    if (!SHOWS.includes(show as TransactionList)) throw bad("show must be all, review, uncategorized or transfers");
    out.show = show as TransactionList;
  }
  const accountId = text(raw, "accountId");
  if (accountId) out.accountId = accountId;
  const search = text(raw, "search");
  if (search) out.search = search;
  const dateFrom = date(raw, "dateFrom");
  const dateTo = date(raw, "dateTo");
  if (dateFrom && dateTo && dateFrom > dateTo) throw bad("dateFrom can't be after dateTo");
  if (dateFrom) out.dateFrom = dateFrom;
  if (dateTo) out.dateTo = dateTo;
  for (const key of ["payeeIds", "categoryIds", "accountIds"] as const) {
    const list = ids(raw, key);
    if (list) out[key] = list;
  }
  const dir = text(raw, "amountDirection");
  if (dir !== undefined) {
    if (dir !== "in" && dir !== "out") throw bad("amountDirection must be in or out");
    out.amountDirection = dir;
  }
  const min = cents(raw, "amountMin");
  const max = cents(raw, "amountMax");
  if (min !== undefined && max !== undefined && min > max) throw bad("amountMin can't be above amountMax");
  if (min !== undefined) out.amountMin = min;
  if (max !== undefined) out.amountMax = max;
  const guessed = ids(raw, "guessedFrom");
  if (guessed) {
    if (guessed.some((g) => !(GUESS_SOURCES as readonly string[]).includes(g))) throw bad(`guessedFrom must be ${GUESS_SOURCES.join(", ")}`);
    out.guessedFrom = guessed as GuessSource[];
  }
  const only = ids(raw, "ids");
  if (only) {
    if (only.length > 50) throw bad("ids can hold at most 50 values");
    out.ids = only;
  }
  const status = text(raw, "status");
  if (status !== undefined) {
    if (status !== "review" && status !== "approved") throw bad("status must be review or approved");
    out.status = status;
  }
  const sort = text(raw, "sort");
  if (sort !== undefined) {
    if (!SORTS.includes(sort as SortColumn)) throw bad(`sort must be ${SORTS.join(", ")}`);
    out.sort = sort as SortColumn;
  }
  const sortDir = text(raw, "sortDir");
  if (sortDir !== undefined) {
    if (sortDir !== "asc" && sortDir !== "desc") throw bad("order must be asc or desc");
    out.sortDir = sortDir;
  }
  const counted = text(raw, "counted");
  if (counted !== undefined) {
    if (!COUNTED_PARTS.includes(counted as CountedPart)) throw bad(`counted must be ${COUNTED_PARTS.join(", ")}`);
    out.counted = counted as CountedPart;
  }
  const exact = raw.exactCategory;
  if (exact === true || exact === "1" || exact === "true") out.exactCategory = true;
  else if (exact !== undefined && exact !== null && exact !== "" && exact !== false && exact !== "0" && exact !== "false") throw bad("exactCategory must be true or false");
  return out;
}
