// A debug bundle: a copy of the whole database, scrubbed, so a problem can be reproduced without seeing anyone's money.
// Same tables, same links, same matches and review decisions; every amount scaled by one random factor, every
// date moved back by one random number of whole weeks, every name, description and memo replaced with made-up
// words, account numbers and bank ids replaced, and stored bank credentials removed. The factor and shift are
// never written down, so the bundle can't be turned back into the real numbers.
//
// Every column of every table needs a rule below. A column without one stops the bundle, so a new migration
// can't leak a field by being forgotten here.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import { fingerprintFor, isRetailer, type Ledger, type Row } from "@gmoney/core";
import { Scrubber } from "./scrub.ts";
import type { DateFormat } from "./values.ts";

type Rule =
  | "keep" // structure: ids, flags, enums, versions, counts, the seeded categories
  | "amount" // integer cents
  | "date" // YYYY-MM-DD
  | "stamp" // ISO timestamp
  | "text" // free text a person or bank wrote
  | "unique-text" // free text in a UNIQUE column
  | "id" // an outside id or account number
  | "json" // JSON: walked, values scrubbed by key and shape
  | "null" // removed entirely
  | "fingerprint"; // recomputed from the scrubbed row

const RULES: Record<string, Record<string, Rule>> = {
  schema_migrations: { version: "keep", applied_at: "keep", checksum: "keep", channel: "keep" },
  sqlite_sequence: { name: "keep", seq: "keep" },
  accounts: {
    id: "keep", name: "text", type: "keep", on_budget: "keep", closed: "keep", last4: "id", currency: "keep",
    bank_balance: "amount", bank_balance_date: "date", created_at: "stamp", updated_at: "stamp", version: "keep",
    starting_balance_from: "date", sort_order: "keep", institution: "keep", subtype: "keep", notes: "text",
    opened_on: "date", closed_on: "date", credit_limit: "amount", interest_rate: "keep", payment_due_day: "keep",
    budget_joined_at: "stamp", budget_joined_date: "date",
  },
  bank_balances: {
    id: "keep", account_id: "keep", date: "date", balance: "amount", reported_at: "stamp", batch_id: "keep",
  },
  budget: { id: "keep", style: "keep", start_date: "date", started_at: "stamp", budgeting_on: "date", version: "keep", created_at: "stamp", updated_at: "stamp" },
  category_budgets: {
    category_id: "keep", split: "keep", used_from: "date", used_on: "date", level_since: "stamp", goal_kind: "keep", goal_amount: "amount", goal_n: "keep",
    goal_unit: "keep", goal_month: "date", goal_after: "keep", goal_since: "date", goal_done_on: "date", auto: "keep", auto_next_on: "date",
    auto_payday: "date", auto_owed: "amount", auto_move_id: "keep", version: "keep", created_at: "stamp", updated_at: "stamp",
  },
  envelope_moves: {
    id: "keep", date: "date", amount: "amount", from_category_id: "keep", from_account_id: "keep", to_category_id: "keep",
    to_account_id: "keep", kind: "keep", created_at: "stamp",
  },
  categories: {
    id: "keep", parent_id: "keep", name: "text", sort: "keep", hidden: "keep", role: "keep",
    created_at: "stamp", updated_at: "stamp", version: "keep",
  },
  payees: { id: "keep", name: "unique-text", created_at: "stamp", version: "keep", updated_at: "stamp", hidden_at: "stamp" },
  payee_aliases: { key: "text", payee_id: "keep", split_at: "stamp" },
  import_batches: { id: "keep", source: "keep", started_at: "stamp", finished_at: "stamp", summary: "json", undone: "keep" },
  transactions: {
    id: "keep", account_id: "keep", date: "date", amount: "amount", bank_description: "text", pending: "keep",
    payee_id: "keep", category_id: "keep", memo: "text", approved: "keep", cleared: "keep", category_source: "keep",
    category_confidence: "keep", transfer_peer_id: "keep", transfer_state: "keep", transfer_like: "keep",
    changed_by_bank: "keep", needs_review: "keep", bank_conflict: "json", user_touched: "keep", manual: "keep",
    created_batch_id: "keep", deleted: "keep", version: "keep", created_at: "stamp", updated_at: "stamp",
    is_starting_balance: "keep",
  },
  splits: { id: "keep", transaction_id: "keep", category_id: "keep", amount: "amount", memo: "text" },
  imported_records: {
    id: "keep", source: "keep", external_id: "id", account_id: "keep", fingerprint: "fingerprint", date: "date",
    amount: "amount", description: "text", pending: "keep", raw: "json", transaction_id: "keep", match_kind: "keep",
    match_score: "keep", batch_id: "keep", first_seen_at: "stamp", last_seen_at: "stamp", gone: "keep",
    source_category: "text", category_key: "keep",
  },
  match_suggestions: {
    id: "keep", kind: "keep", transaction_id: "keep", other_transaction_id: "keep", score: "keep", reasons: "keep",
    status: "keep", batch_id: "keep", created_at: "stamp",
  },
  // What an assistant proposed: the origin and reason are text the assistant wrote (self-reported), so they are scrubbed.
  proposals: {
    id: "keep", kind: "keep", status: "keep", transaction_id: "keep", category_id: "keep", payee_id: "keep", other_payee_id: "keep", other_transaction_id: "keep",
    parts: "json", pattern: "text", match_type: "keep", name: "text", confidence: "keep", reason: "text", dedupe_key: "null",
    origin_kind: "keep", origin_name: "text", origin_model: "text", ai_call_id: "keep", created_at: "stamp", updated_at: "stamp",
    resolved_at: "stamp", version: "keep",
  },
  rules: { id: "keep", match_type: "keep", pattern: "text", set_payee: "text", set_category_id: "keep", priority: "keep", created_at: "stamp" },
  transfer_patterns: { account_id: "keep", payee_key: "text", other_account_id: "keep", count: "keep" },
  data_sources: { id: "keep", kind: "keep", name: "text", credentials: "null", last_sync_at: "stamp", last_error: "text", created_at: "stamp" },
  source_accounts: { data_source_id: "keep", external_account_id: "id", account_id: "keep", external_name: "text", institution: "keep" },
  events: { seq: "keep", ts: "stamp", type: "keep", entity: "keep", entity_id: "keep", batch_id: "keep", actor: "keep", data: "json", action_id: "keep" },
  subscribers: { name: "keep", last_seq: "keep" },
  ai_providers: {
    id: "keep", name: "text", adapter: "keep", base_url: "text", api_key_enc: "null", location: "keep", models: "json",
    prices: "keep", limits: "keep", created_at: "stamp", updated_at: "stamp", version: "keep",
  },
  ai_features: {
    feature: "keep", enabled: "keep", provider_id: "keep", model: "keep", options: "json",
    consent_provider_id: "keep", consent_manifest_version: "keep", consented_at: "stamp", created_at: "stamp",
    updated_at: "stamp", version: "keep", consent_provider_epoch: "keep",
  },
  ai_settings: { key: "keep", value: "keep" },
  ai_calls: {
    id: "keep", feature: "keep", provider_id: "keep", model: "keep", location: "keep", client: "keep", started_at: "stamp",
    duration_ms: "keep", tokens_in: "keep", tokens_out: "keep", cost_estimate: "keep", status: "keep", error: "text",
    data_classes: "keep", request_body: "null", response_body: "null", body_expires_at: "stamp",
  },
  ai_asked: { transaction_id: "keep", feature: "keep", provider_id: "keep", model: "keep", asked_at: "stamp", call_id: "keep" },
  ai_eval_runs: {
    id: "keep", feature: "keep", provider_id: "keep", model: "keep", location: "keep", suite: "keep", source: "keep",
    started_at: "stamp", finished_at: "stamp", metrics: "json", gmoney_version: "keep",
  },
  // A built-in run keeps made-up names; a run on the user's own rows keeps their transaction and category ids, and its
  // rows are deleted from the bundle (scrubDatabase).
  ai_eval_results: {
    run_id: "keep", case_id: "keep", passed: "keep", confident: "keep", invalid: "keep", latency_ms: "keep",
    tokens_in: "keep", tokens_out: "keep", output: "json",
  },
  import_profiles: {
    id: "keep", format: "keep", layout: "keep", account_key: "id", account_id: "keep", mapping: "keep", invert: "keep",
    institution: "keep", download_url: "keep", last_import_at: "stamp", last_through: "date", created_at: "stamp",
    updated_at: "stamp", version: "keep",
  },
  import_category_settings: { key: "keep", label: "text", mode: "keep", created_at: "stamp", updated_at: "stamp", version: "keep" },
  import_category_maps: { id: "keep", key: "keep", source_category: "text", category_id: "keep", created_at: "stamp", updated_at: "stamp", version: "keep" },
  retail_orders: {
    id: "keep", retailer: "keep", order_ref: "id", date: "date", total: "amount", tax: "amount", shipping: "amount", gift_card: "amount",
    gift_card_user: "amount",
    card_total: "amount", refunded: "amount", digital: "keep", cancelled: "keep", last4: "id", status: "keep", source_rows: "null", batch_id: "keep", created_at: "stamp",
    updated_at: "stamp", version: "keep",
  },
  retail_items: {
    id: "keep", order_id: "keep", product_ref: "id", name: "text", quantity: "keep", amount: "amount", total: "amount",
    ship_date: "date", shipment_ref: "id", returned: "keep",
  },
  retail_charge_items: { id: "keep", charge_id: "keep", item_id: "keep" },
  retail_entries: {
    id: "keep", retailer: "keep", order_ref: "id", date: "date", amount: "amount", paid_with: "keep", batch_id: "keep", created_at: "stamp",
  },
  // A product's key is the store's id for it, else its name: replaced one to one, so two products stay two.
  retail_product_categories: { id: "keep", retailer: "keep", product_key: "id", category_id: "keep", charge_id: "keep", taught_at: "stamp" },
  retail_charges: {
    id: "keep", retailer: "keep", order_id: "keep", date: "date", amount: "amount", last4: "id", kind: "keep", transaction_id: "keep",
    state: "keep", score: "keep", reasons: "text", proposal_id: "keep", batch_id: "keep", created_at: "stamp", updated_at: "stamp",
    version: "keep",
  },
};

/** Keys inside JSON whose values are structure, not personal: kept as they are. */
const SAFE_KEYS = new Set(
  `type kind status cleared source transfer_state needs_review match_kind category_source format layout actor currency
   mode delimiter decimal institution download_url entity reasons on_budget closed pending approved deleted manual
   user_touched transfer_like changed_by_bank is_starting_balance invert version sort sort_order hidden category_confidence
   match_score score count payee_by op table pk of role subtype interest_rate payment_due_day origin_kind match_type by similar_count category_key started_by paid_with
   split style goal_kind goal_n goal_unit goal_after auto`.split(/\s+/).filter(Boolean),
);
const AMOUNT_KEY = /(^|_)(amount|balance|bank_balance|total|price|value|available|transaction_amount|delta|limit|tax|shipping|gift_card|gift_card_user|card_total|refunded|owed)s?$/i;
const ID_KEY = /(^|_)(id|fitid|external_id|external_account_id|acctid|last4|account_key|order_ref|product_ref|product_key|shipment_ref)$|^(order ?id|asin)$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_SOURCE = /^file:[a-z]+:[0-9a-f-]{36}$/i;

export interface DebugBundle {
  /** The scrubbed SQLite database, gzipped */
  bytes: Buffer;
  sha256: string;
  fileName: string;
  /** What changed, for the person sharing it */
  report: string[];
}

export class BundleError extends Error {}

export function makeDebugBundle(ledger: Ledger, opts: { seed?: string; keepAmounts?: boolean; now?: Date } = {}): DebugBundle {
  const s = new Scrubber(opts.seed ?? randomBytes(16).toString("hex"), { keepAmounts: opts.keepAmounts });
  const dir = workDir();
  const path = join(dir, "bundle.db");
  try {
    // A consistent snapshot of the live database, WAL included, without stopping anything.
    ledger.db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = OFF; PRAGMA secure_delete = ON;");
      const counts = scrubDatabase(db, s);
      // Rebuild the file so no page still holds an old value.
      db.exec("VACUUM");
      db.close();
      const bytes = gzipSync(readFileSync(path));
      const day = (opts.now ?? new Date()).toISOString().slice(0, 10);
      return {
        bytes,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        fileName: `gmoney-debug-${day}.db.gz`,
        report: [
          `${counts.rows} rows in ${counts.tables} tables, links and matches kept.`,
          opts.keepAmounts ? "Amounts left exactly as they are (you chose to keep them)." : "Amounts scaled by one random factor that isn't recorded anywhere.",
          "Dates moved back by a random number of whole weeks (not recorded), so weekdays stay the same.",
          "Names, descriptions, memos and payees replaced with made-up words; generic banking words kept.",
          "Account numbers and bank ids replaced; stored bank credentials removed.",
          "Category names replaced with made-up words; the category tree and its links kept.",
        ],
      };
    } finally {
      if (db.isOpen) db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Outside ids replaced one to one: the same id always gets the same replacement, and two different ids never get
 * the same one (short numeric ids would otherwise collide).
 */
function idMapper(s: Scrubber) {
  const seen = new Map<string, string>();
  const taken = new Set<string>();
  return (v: string) => {
    let out = seen.get(v);
    if (out == null) {
      out = s.id(v);
      for (let n = 1; taken.has(out); n++) out = s.id(`${v}#${n}`);
      seen.set(v, out);
      taken.add(out);
    }
    return out;
  };
}

/** A private scratch folder: the system's temp folder, or the data folder if that one is read-only. */
function workDir() {
  try {
    return mkdtempSync(join(tmpdir(), "gmoney-bundle-"));
  } catch {
    return mkdtempSync(join(process.env.GMONEY_DATA ?? "data", ".bundle-"));
  }
}

function scrubDatabase(db: InstanceType<typeof import("node:sqlite").DatabaseSync>, s: Scrubber) {
  const uid = idMapper(s);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Row[]).map((r) => r.name as string);
  const plan = tables.map((t) => {
    const rules = RULES[t];
    if (!rules) throw new BundleError(`The debug bundle has no rule for table ${t}. Add one in packages/fileimport/src/bundle.ts.`);
    const cols = (db.prepare(`PRAGMA table_info("${t}")`).all() as Row[]).map((c) => c.name as string);
    const missing = cols.filter((c) => !rules[c]);
    if (missing.length) throw new BundleError(`The debug bundle has no rule for ${t}.${missing.join(`, ${t}.`)}. Add one in packages/fileimport/src/bundle.ts.`);
    return { t, cols };
  });

  let rows = 0;
  db.exec("BEGIN");
  try {
    for (const { t, cols } of plan) {
      const rules = RULES[t];
      const change = cols.filter((c) => rules[c] !== "keep" && rules[c] !== "fingerprint");
      if (!change.length) continue;
      const all = db.prepare(`SELECT rowid AS _rowid, ${change.map((c) => `"${c}"`).join(", ")} FROM "${t}"`).all() as Row[];
      // A new name can equal another row's old one that hasn't been replaced yet, so unique columns get a placeholder
      // first; the new values are unique among themselves (scrubColumn checks), so the final writes can't collide.
      for (const c of change.filter((c) => rules[c] === "unique-text")) db.exec(`UPDATE "${t}" SET "${c}" = '~bundle-placeholder-' || rowid`);
      const used = new Set<string>();
      const update = db.prepare(`UPDATE "${t}" SET ${change.map((c) => `"${c}" = ?`).join(", ")} WHERE rowid = ?`);
      for (const r of all) {
        rows++;
        const values = change.map((c) => scrubColumn(s, uid, rules[c], r[c], used));
        update.run(...(values as any[]), r._rowid);
      }
    }
    // A test on the person's own rows says which of their transactions went which way; the run's figures are enough.
    db.exec("DELETE FROM ai_eval_results WHERE run_id IN (SELECT id FROM ai_eval_runs WHERE source = 'history')");
    fixSplits(db);
    refingerprint(db);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { rows, tables: plan.length };
}

function scrubColumn(s: Scrubber, uid: (v: string) => string, rule: Rule, v: unknown, used: Set<string>): unknown {
  if (v == null) return v;
  switch (rule) {
    case "amount":
      return typeof v === "number" ? s.money(v) : v;
    case "date":
    case "stamp":
      return typeof v === "string" ? s.stamp(v) : v;
    case "text":
      return typeof v === "string" ? s.text(v, DATE_GUESS) : v;
    case "unique-text": {
      let out = typeof v === "string" ? s.text(v, DATE_GUESS) : String(v);
      // Two different names can come out the same; keep the column unique.
      for (let n = 2; used.has(out.toUpperCase()); n++) out = `${out.replace(/ \d+$/, "")} ${n}`;
      used.add(out.toUpperCase());
      return out;
    }
    case "id":
      return uid(String(v));
    case "json":
      return typeof v === "string" ? scrubJsonText(s, uid, v) : v;
    case "null":
      return null;
    default:
      return v;
  }
}

/** Keys whose string value is itself JSON. */
const JSON_STRING_KEYS = new Set(["parts", "raw", "bank_conflict"]);

const DATE_GUESS: DateFormat[] = ["YMD", "MDY", "DMY"];

function scrubJsonText(s: Scrubber, uid: (v: string) => string, text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return s.text(text, DATE_GUESS);
  }
  return JSON.stringify(scrubJson(s, uid, parsed, ""));
}

/** Walk a JSON value: structure kept, values scrubbed by what their key and shape say they are. */
function scrubJson(s: Scrubber, uid: (v: string) => string, v: unknown, key: string): unknown {
  if (Array.isArray(v)) return v.map((x) => scrubJson(s, uid, x, key));
  // A line of YNAB's register, kept on the record under the file's own headers: scrubbed as the file would be.
  if (v && typeof v === "object" && "Outflow" in v && "Inflow" in v)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === "string" ? s.ynabCell(k, x) : null]));
  // A provider's sealed API key must never travel, wherever it shows up.
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "api_key_enc").map(([k, x]) => [k, scrubJson(s, uid, x, k)]));
  if (SAFE_KEYS.has(key)) return v;
  // Which store it was, and nothing else that might be written under that name.
  if (key === "retailer" && isRetailer(v)) return v;
  // A store's rows as received: amounts under headers of its own, so none of it travels.
  if (key === "source_rows") return null;
  if (typeof v === "number") {
    if (AMOUNT_KEY.test(key)) return Number.isInteger(v) ? s.money(v) : s.money(Math.round(v * 100)) / 100;
    // Unix times (seconds or milliseconds), as SimpleFIN sends them.
    if (Number.isInteger(v) && v > 1e9 && v < 4e9) return v + s.days * 86400;
    if (Number.isInteger(v) && v > 1e12 && v < 4e12) return v + s.days * 86400000;
    return v;
  }
  if (typeof v !== "string" || !v) return v;
  // A JSON column's value stored as a string (the `parts` of a proposal in an undo row): walk it like any JSON.
  if (JSON_STRING_KEYS.has(key) && /^[[{]/.test(v)) {
    try {
      return JSON.stringify(scrubJson(s, uid, JSON.parse(v), key));
    } catch {}
  }
  if (UUID.test(v) || FILE_SOURCE.test(v)) return v;
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return s.stamp(v);
  // OFX dates: 20260302120000[-5:EST]
  const ofx = /^(\d{4})(\d{2})(\d{2})(\d{6}(?:\.\d+)?)?(\[[^\]]*\])?$/.exec(v);
  if (ofx) {
    const moved = s.stamp(`${ofx[1]}-${ofx[2]}-${ofx[3]}`);
    if (moved !== `${ofx[1]}-${ofx[2]}-${ofx[3]}`) return moved.replace(/-/g, "") + (ofx[4] ?? "") + (ofx[5] ?? "");
  }
  if (AMOUNT_KEY.test(key) && /^[-+]?\d+(\.\d+)?$/.test(v.trim())) {
    const places = v.split(".")[1]?.length ?? 0;
    const cents = Math.round(Number(v) * 100);
    const out = s.money(cents) / 100;
    return places ? out.toFixed(places) : String(Math.round(out));
  }
  if (ID_KEY.test(key)) return uid(v);
  return s.text(v, DATE_GUESS);
}

/** Splits still add up to their transaction after rounding: the difference goes on the largest split. */
function fixSplits(db: InstanceType<typeof import("node:sqlite").DatabaseSync>) {
  const off = db
    .prepare(
      `SELECT t.id, t.amount, SUM(s.amount) AS total FROM transactions t JOIN splits s ON s.transaction_id = t.id
       GROUP BY t.id HAVING SUM(s.amount) != t.amount`,
    )
    .all() as Row[];
  for (const t of off) {
    const big = db.prepare("SELECT id FROM splits WHERE transaction_id = ? ORDER BY ABS(amount) DESC LIMIT 1").get(t.id) as Row;
    db.prepare("UPDATE splits SET amount = amount + ? WHERE id = ?").run(t.amount - t.total, big.id);
  }
}

/** Fingerprints are hashes of the real row; recompute them from the scrubbed one so they give nothing away. */
function refingerprint(db: InstanceType<typeof import("node:sqlite").DatabaseSync>) {
  const recs = db.prepare("SELECT id, source, fingerprint, account_id, date, amount, description, pending FROM imported_records ORDER BY first_seen_at, rowid").all() as Row[];
  const occ = new Map<string, number>();
  const update = db.prepare("UPDATE imported_records SET fingerprint = ? WHERE id = ?");
  for (const r of recs) {
    const row = { date: r.date, amount: r.amount, description: r.description ?? "", pending: !!r.pending };
    const probe = fingerprintFor(r.account_id, row, 0);
    const n = (occ.get(probe) ?? 0) + 1;
    occ.set(probe, n);
    // Another app's records carry its name in front, which is how they never equal a bank's.
    const prefix = String(r.source).startsWith("history:") ? String(r.fingerprint).slice(0, String(r.fingerprint).indexOf(":") + 1) : "";
    update.run(prefix + fingerprintFor(r.account_id, row, n), r.id);
  }
}

