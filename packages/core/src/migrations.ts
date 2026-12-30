// Plain, portable SQL: no SQLite-only features beyond AUTOINCREMENT on the event log,
// so a Postgres dialect can be added later. Money is always integer cents.

export type Migration = { version: number; sql: string; /** Ask for a `.pre-migration` copy first even if the SQL doesn't look destructive. */ destructive?: boolean;
  /** Rebuilds a table: foreign keys are off while it runs, then checked (`PRAGMA foreign_key_check`) before it commits. */
  foreignKeysOff?: boolean;
};

/**
 * The words a card payment's description starts with, as CARD_PAYMENT in payee.ts had them for migration 9. A
 * copy frozen with that migration: changing it would change the migration's checksum.
 */
const CARD_PAYMENT_STARTS = ["PAYMENT", "PMT", "PYMT", "AUTOPAY", "AUTO PAY", "AUTOMATIC PAYMENT", "ONLINE PAYMENT", "MOBILE PAYMENT", "INTERNET PAYMENT", "ELECTRONIC PAYMENT"];

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'checking',
  on_budget INTEGER NOT NULL DEFAULT 1,
  closed INTEGER NOT NULL DEFAULT 0,
  last4 TEXT,
  currency TEXT NOT NULL DEFAULT 'USD',
  bank_balance INTEGER,
  bank_balance_date TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE category_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES category_groups(id),
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE payees (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

-- Learned renames: a cleaned bank description that maps to a payee the user chose.
CREATE TABLE payee_aliases (
  key TEXT PRIMARY KEY,
  payee_id TEXT NOT NULL REFERENCES payees(id)
);

CREATE TABLE import_batches (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  summary TEXT,
  undone INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE transactions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  -- bank-owned
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  bank_description TEXT,
  pending INTEGER NOT NULL DEFAULT 0,
  -- user-owned
  payee_id TEXT REFERENCES payees(id),
  category_id TEXT REFERENCES categories(id),
  memo TEXT,
  approved INTEGER NOT NULL DEFAULT 0,
  cleared TEXT NOT NULL DEFAULT 'uncleared',
  -- core-owned
  category_source TEXT,
  category_confidence REAL,
  transfer_peer_id TEXT,
  transfer_state TEXT NOT NULL DEFAULT 'none',
  transfer_like INTEGER NOT NULL DEFAULT 0,
  changed_by_bank INTEGER NOT NULL DEFAULT 0,
  needs_review TEXT,
  bank_conflict TEXT,
  user_touched INTEGER NOT NULL DEFAULT 0,
  manual INTEGER NOT NULL DEFAULT 0,
  created_batch_id TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_tx_account_date ON transactions(account_id, date);
CREATE INDEX idx_tx_amount ON transactions(amount);

CREATE TABLE splits (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id),
  category_id TEXT REFERENCES categories(id),
  amount INTEGER NOT NULL,
  memo TEXT
);
CREATE INDEX idx_splits_tx ON splits(transaction_id);

-- Every row a data source has ever reported, exactly as received.
CREATE TABLE imported_records (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  external_id TEXT,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  fingerprint TEXT NOT NULL,
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  description TEXT,
  pending INTEGER NOT NULL DEFAULT 0,
  raw TEXT,
  transaction_id TEXT REFERENCES transactions(id),
  match_kind TEXT,
  match_score REAL,
  batch_id TEXT REFERENCES import_batches(id),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  gone INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX idx_records_source_ext ON imported_records(source, external_id);
CREATE INDEX idx_records_fp ON imported_records(account_id, fingerprint);
CREATE INDEX idx_records_tx ON imported_records(transaction_id);

CREATE TABLE match_suggestions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  transaction_id TEXT NOT NULL REFERENCES transactions(id),
  other_transaction_id TEXT NOT NULL REFERENCES transactions(id),
  score REAL NOT NULL,
  reasons TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  batch_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE rules (
  id TEXT PRIMARY KEY,
  match_type TEXT NOT NULL DEFAULT 'contains',
  pattern TEXT NOT NULL,
  set_payee TEXT,
  set_category_id TEXT REFERENCES categories(id),
  priority INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Learned by a subscriber when the user confirms a transfer.
CREATE TABLE transfer_patterns (
  account_id TEXT NOT NULL,
  payee_key TEXT NOT NULL,
  other_account_id TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (account_id, payee_key, other_account_id)
);

CREATE TABLE data_sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  credentials TEXT,
  last_sync_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE source_accounts (
  data_source_id TEXT NOT NULL REFERENCES data_sources(id),
  external_account_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  external_name TEXT,
  institution TEXT,
  PRIMARY KEY (data_source_id, external_account_id)
);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  batch_id TEXT,
  actor TEXT NOT NULL,
  data TEXT
);
CREATE INDEX idx_events_batch ON events(batch_id);

CREATE TABLE subscribers (
  name TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0
);
`,
  },
  {
    version: 2,
    sql: `ALTER TABLE transactions ADD COLUMN is_starting_balance INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    version: 3,
    // Rows dated before this day are already inside the starting balance.
    sql: `ALTER TABLE accounts ADD COLUMN starting_balance_from TEXT;`,
  },
  {
    version: 4,
    // File import: which account a file's statement belongs to, and how to read a CSV layout.
    // account_key is a hash from the file (never a full account number); layout is a CSV header fingerprint.
    sql: `
CREATE TABLE import_profiles (
  id TEXT PRIMARY KEY,
  format TEXT NOT NULL,
  layout TEXT NOT NULL DEFAULT '',
  account_key TEXT NOT NULL DEFAULT '',
  account_id TEXT NOT NULL REFERENCES accounts(id),
  mapping TEXT,
  invert INTEGER NOT NULL DEFAULT 0,
  institution TEXT,
  download_url TEXT,
  last_import_at TEXT,
  last_through TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (format, layout, account_key, account_id)
);
CREATE INDEX idx_profiles_account ON import_profiles(account_id);`,
  },
  {
    version: 5,
    // The user's own order for accounts within each type group in the sidebar. NULL sorts last, by name.
    sql: `ALTER TABLE accounts ADD COLUMN sort_order INTEGER;`,
  },
  {
    version: 6,
    // Repair: undoing an import used to leave the other side of a transfer linked to the removed row.
    // That side goes back to waiting for its match, and suggestions involving removed rows close.
    sql: `
UPDATE transactions
   SET transfer_peer_id = NULL, transfer_state = CASE WHEN transfer_like = 1 THEN 'awaiting' ELSE 'none' END, version = version + 1
 WHERE deleted = 0 AND transfer_peer_id IN (SELECT id FROM transactions WHERE deleted = 1);
UPDATE transactions SET transfer_peer_id = NULL, transfer_state = 'none' WHERE deleted = 1 AND transfer_peer_id IS NOT NULL;
UPDATE match_suggestions SET status = 'superseded'
 WHERE status = 'open' AND (transaction_id IN (SELECT id FROM transactions WHERE deleted = 1) OR other_transaction_id IN (SELECT id FROM transactions WHERE deleted = 1));
UPDATE transactions
   SET transfer_state = CASE WHEN transfer_like = 1 THEN 'awaiting' ELSE 'none' END, version = version + 1
 WHERE deleted = 0 AND transfer_state = 'suggested' AND NOT EXISTS (
   SELECT 1 FROM match_suggestions s WHERE s.status = 'open' AND s.kind = 'transfer' AND (s.transaction_id = transactions.id OR s.other_transaction_id = transactions.id));`,
  },
  {
    version: 7,
    // Looking up a row's history in the event log (did the user name this payee?) without scanning the whole log.
    sql: `CREATE INDEX idx_events_entity ON events(entity_id, type);`,
  },
  {
    version: 8,
    // Keyset paging over the whole list (date, created_at, id) reads this index instead of sorting the table per page.
    sql: `CREATE INDEX idx_tx_order ON transactions(date, created_at, id);`,
  },
  {
    version: 9,
    // Payments arriving on a credit card ("Payment SAN FRANCISCO CA") now read like a transfer (CARD_PAYMENT in
    // payee.ts). Mark the ones already imported and still unpaired, so the next import looks for their other side;
    // never one that was unlinked before, which the user may have separated on purpose.
    sql: `
UPDATE transactions
   SET transfer_like = 1, transfer_state = 'awaiting', version = version + 1
 WHERE deleted = 0 AND transfer_peer_id IS NULL AND transfer_state = 'none' AND amount > 0 AND is_starting_balance = 0
   AND account_id IN (SELECT id FROM accounts WHERE type = 'credit')
   AND NOT EXISTS (SELECT 1 FROM events e WHERE e.entity_id = transactions.id AND e.type = 'transfer.unlinked')
   AND (${CARD_PAYMENT_STARTS.map((w) => `UPPER(LTRIM(bank_description)) = '${w}' OR UPPER(LTRIM(bank_description)) GLOB '${w}[^A-Z0-9_]*'`).join("\n     OR ")});`,
  },
  {
    version: 10,
    // Starting balances were adjusted for every older row imported, but not put back when one of those rows was
    // merged away as a duplicate, so an account imported twice (an OFX and a CSV file) drifted from the bank. Set each
    // one again from scratch with the rule of recomputeStartingBalance in importer.ts: the amount it was created with,
    // minus the posted rows from the bank dated before the bank balance's coverage that it didn't already count (rows
    // that arrived after it was created, or posted after it); dated the day before the oldest row. Only starting
    // balances that change are touched, each with a "recalculated" event for its history.
    sql: `
CREATE INDEX IF NOT EXISTS idx_events_entity ON events(entity_id);
CREATE TEMP TABLE sb_fix AS
WITH sb AS (
  SELECT t.id, t.account_id, t.amount AS old_amount, t.date AS old_date, a.starting_balance_from AS f,
         (SELECT e.seq FROM events e WHERE e.type = 'transaction.starting_balance' AND e.entity_id = t.id ORDER BY e.seq LIMIT 1) AS seq
    FROM transactions t JOIN accounts a ON a.id = t.account_id
   WHERE t.is_starting_balance = 1 AND t.deleted = 0 AND a.starting_balance_from IS NOT NULL
), calc AS (
  SELECT sb.*,
         (SELECT json_extract(e.data, '$.amount') FROM events e WHERE e.seq = sb.seq)
         - (SELECT COALESCE(SUM(o.amount), 0) FROM transactions o
             WHERE o.account_id = sb.account_id AND o.deleted = 0 AND o.pending = 0 AND o.is_starting_balance = 0
               AND o.date < sb.f AND EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = o.id)
               AND ((SELECT MIN(e.seq) FROM events e WHERE e.entity_id = o.id) > sb.seq
                 OR EXISTS (SELECT 1 FROM events e WHERE e.entity_id = o.id AND e.seq > sb.seq AND e.type = 'transaction.bank_updated'
                             AND json_extract(e.data, '$.after.pending') = 0
                      AND json_extract(e.data, '$.undo.before.pending') = 1))) AS amount,
         date(MIN(sb.f, COALESCE((SELECT MIN(o.date) FROM transactions o WHERE o.account_id = sb.account_id
                                    AND o.deleted = 0 AND o.is_starting_balance = 0), '9999-12-31')), '-1 day') AS date
    FROM sb
   WHERE sb.seq IS NOT NULL AND (SELECT json_extract(e.data, '$.amount') FROM events e WHERE e.seq = sb.seq) IS NOT NULL
)
SELECT * FROM calc WHERE amount != old_amount OR date != old_date;
UPDATE transactions SET amount = f.amount, date = f.date, version = transactions.version + 1
  FROM sb_fix f WHERE transactions.id = f.id;
INSERT INTO events (ts, type, entity, entity_id, actor, data)
  SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'transaction.starting_balance_adjusted', 'transactions', id, 'gmoney',
         json_object('delta', old_amount - amount, 'recomputed', json('true'))
    FROM sb_fix;
DROP TABLE sb_fix;`,
  },
  {
    version: 11,
    // Undo and redo: every event written while one user action runs carries the same action id (see ledger.ts,
    // undo.ts). Old events have none and can't be undone that way.
    sql: `ALTER TABLE events ADD COLUMN action_id TEXT;
CREATE INDEX idx_events_action ON events(action_id) WHERE action_id IS NOT NULL;`,
  },
  {
    version: 12,
    // Categories become one tree: the groups turn into top-level categories (same ids), `categories` gets parent_id,
    // role (Ready to Assign is found by role, not by name) and version, and category_groups goes away.
    foreignKeysOff: true,
    sql: `
CREATE TABLE categories_new (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES categories(id),
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  role TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
INSERT INTO categories_new (id, parent_id, name, sort, hidden, role, created_at, updated_at)
  SELECT id, NULL, name, sort, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM category_groups;
INSERT INTO categories_new (id, parent_id, name, sort, hidden, role, created_at, updated_at)
  SELECT c.id, c.group_id, c.name, c.sort, c.hidden,
         CASE WHEN c.id = (SELECT MIN(id) FROM categories WHERE name = 'Ready to Assign') THEN 'ready_to_assign' END,
         strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM categories c;
DROP TABLE categories;
DROP TABLE category_groups;
ALTER TABLE categories_new RENAME TO categories;
CREATE INDEX idx_categories_parent ON categories(parent_id);`,
  },
  {
    version: 13,
    // Account details the user keeps: the bank's name (copied from a synced account's connection), a subtype (401(k),
    // mortgage...), notes, when it was opened and closed, and card and loan terms. Rates are thousandths of a percent
    // (6.125% is 6125), limits are cents, the due day is a day of the month.
    sql: `ALTER TABLE accounts ADD COLUMN institution TEXT;
ALTER TABLE accounts ADD COLUMN subtype TEXT;
ALTER TABLE accounts ADD COLUMN notes TEXT;
ALTER TABLE accounts ADD COLUMN opened_on TEXT;
ALTER TABLE accounts ADD COLUMN closed_on TEXT;
ALTER TABLE accounts ADD COLUMN credit_limit INTEGER;
ALTER TABLE accounts ADD COLUMN interest_rate INTEGER;
ALTER TABLE accounts ADD COLUMN payment_due_day INTEGER;
UPDATE accounts SET institution = (SELECT s.institution FROM source_accounts s WHERE s.account_id = accounts.id AND s.institution IS NOT NULL LIMIT 1)
 WHERE institution IS NULL;`,
  },
  {
    version: 14,
    // AI features (docs/specs/2026-12-17-ai-features): model providers, a switch per feature, settings, and the log of
    // every call. ai_calls is a log, not user data: written outside the event log and undo, pruned by age.
    sql: `CREATE TABLE ai_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  adapter TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key_enc TEXT,
  location TEXT NOT NULL,
  models TEXT,
  prices TEXT,
  limits TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE ai_features (
  feature TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT REFERENCES ai_providers(id) ON DELETE SET NULL,
  model TEXT,
  options TEXT,
  consent_provider_id TEXT,
  consent_manifest_version INTEGER,
  consented_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE ai_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE ai_calls (
  id TEXT PRIMARY KEY,
  feature TEXT NOT NULL,
  provider_id TEXT,
  model TEXT,
  location TEXT,
  client TEXT,
  started_at TEXT NOT NULL,
  duration_ms INTEGER,
  tokens_in INTEGER,
  tokens_out INTEGER,
  cost_estimate REAL,
  status TEXT NOT NULL,
  error TEXT,
  data_classes TEXT,
  request_body TEXT,
  response_body TEXT,
  body_expires_at TEXT
);
CREATE INDEX idx_ai_calls_started ON ai_calls(started_at);`,
  },
  {
    version: 15,
    // AI evals (docs/specs/2026-12-17-ai-features): one row per run of a feature's question suite against a model,
    // and one per question. Like ai_calls these are a log, written directly outside the event log and undo. Outputs are
    // kept only for the built-in (made-up) suite; a run on the user's own history never stores what the model said.
    sql: `CREATE TABLE ai_eval_runs (
  id TEXT PRIMARY KEY,
  feature TEXT NOT NULL,
  provider_id TEXT,
  model TEXT NOT NULL,
  location TEXT,
  suite TEXT NOT NULL,
  source TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  metrics TEXT,
  gmoney_version TEXT
);
CREATE INDEX idx_ai_eval_runs_started ON ai_eval_runs(started_at);
CREATE TABLE ai_eval_results (
  run_id TEXT NOT NULL REFERENCES ai_eval_runs(id) ON DELETE CASCADE,
  case_id TEXT NOT NULL,
  passed INTEGER NOT NULL,
  confident INTEGER NOT NULL DEFAULT 0,
  invalid INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  tokens_in INTEGER,
  tokens_out INTEGER,
  output TEXT,
  PRIMARY KEY (run_id, case_id)
);`,
  },
  {
    version: 16,
    // Providers move to the users database (docs/specs/2026-12-17-ai-features, "Models are set up once per server"), so
    // ai_features loses its foreign key to the household's ai_providers (which stays, empty once moved, so old debug
    // bundles still open) and records which consent epoch of the provider was agreed to.
    foreignKeysOff: true,
    sql: `CREATE TABLE ai_features_new (
  feature TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT,
  model TEXT,
  options TEXT,
  consent_provider_id TEXT,
  consent_manifest_version INTEGER,
  consented_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  consent_provider_epoch INTEGER
);
INSERT INTO ai_features_new (feature, enabled, provider_id, model, options, consent_provider_id, consent_manifest_version, consented_at, created_at, updated_at, version, consent_provider_epoch)
  SELECT feature, enabled, provider_id, model, options, consent_provider_id, consent_manifest_version, consented_at, created_at, updated_at, version, 1 FROM ai_features;
DROP TABLE ai_features;
ALTER TABLE ai_features_new RENAME TO ai_features;`,
  },
  {
    version: 17,
    // Assistant proposals (docs/specs/2026-12-17-mcp-suggestions): what an MCP client or an in-app feature suggests and
    // the user decides. Written only through insertRow/updateRow, so accepting and dismissing undo like any action.
    sql: `CREATE TABLE proposals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  transaction_id TEXT REFERENCES transactions(id),
  category_id TEXT REFERENCES categories(id),
  payee_id TEXT REFERENCES payees(id),
  other_payee_id TEXT REFERENCES payees(id),
  parts TEXT,
  pattern TEXT,
  match_type TEXT,
  name TEXT,
  confidence REAL,
  reason TEXT,
  dedupe_key TEXT,
  origin_kind TEXT NOT NULL,
  origin_name TEXT NOT NULL,
  origin_model TEXT,
  ai_call_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_proposals_status ON proposals(status, kind);
CREATE INDEX idx_proposals_tx ON proposals(transaction_id);
CREATE UNIQUE INDEX idx_proposals_open ON proposals(dedupe_key) WHERE status = 'open';`,
  },
  {
    version: 18,
    // Payees are versioned so mergePayees can check the version it was shown (docs/specs/2026-12-17-payee-merge).
    sql: `ALTER TABLE payees ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE payees ADD COLUMN updated_at TEXT;`,
  },
  {
    version: 19,
    // Categories from a source (docs/specs/2026-12-17-empower-import): what a file's own Category column said, kept on
    // the record as received, and the per-source setting that says whether it becomes a guess. Written only by the
    // importer and the setImportCategories command, through insertRow/updateRow.
    sql: `ALTER TABLE imported_records ADD COLUMN source_category TEXT;
ALTER TABLE imported_records ADD COLUMN category_key TEXT;
CREATE INDEX idx_imported_records_category ON imported_records(category_key, source_category);
CREATE TABLE import_category_settings (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('map', 'ignore')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE import_category_maps (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL REFERENCES import_category_settings(key),
  source_category TEXT NOT NULL,
  category_id TEXT REFERENCES categories(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (key, source_category)
);`,
  },
  {
    version: 20,
    // Every category guess reads the payee's history; without this index that was a full scan per imported row,
    // which made a large file take minutes.
    sql: `CREATE INDEX idx_tx_payee ON transactions(payee_id);`,
  },
  {
    version: 21,
    // Store orders (docs/specs/2026-12-16-retail-orders). Written only by core/src/retail-orders.ts, through
    // insertRow/updateRow/deleteRow, so an import undoes. A charge is signed like a transaction.
    sql: `CREATE TABLE retail_orders (
  id TEXT PRIMARY KEY,
  retailer TEXT NOT NULL,
  order_ref TEXT NOT NULL,
  date TEXT NOT NULL,
  total INTEGER,
  tax INTEGER,
  shipping INTEGER,
  gift_card INTEGER,
  refunded INTEGER NOT NULL DEFAULT 0,
  digital INTEGER NOT NULL DEFAULT 0,
  cancelled INTEGER NOT NULL DEFAULT 0,
  last4 TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  source_rows TEXT,
  batch_id TEXT REFERENCES import_batches(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX idx_retail_orders_ref ON retail_orders(retailer, order_ref);
CREATE TABLE retail_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES retail_orders(id),
  product_ref TEXT,
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  amount INTEGER NOT NULL,
  total INTEGER,
  ship_date TEXT,
  shipment_ref TEXT,
  returned INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_retail_items_order ON retail_items(order_id);
CREATE TABLE retail_charges (
  id TEXT PRIMARY KEY,
  retailer TEXT NOT NULL,
  order_id TEXT REFERENCES retail_orders(id),
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  last4 TEXT,
  kind TEXT NOT NULL,
  transaction_id TEXT REFERENCES transactions(id),
  state TEXT NOT NULL DEFAULT 'open',
  score REAL,
  reasons TEXT,
  proposal_id TEXT REFERENCES proposals(id),
  batch_id TEXT REFERENCES import_batches(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_retail_charges_order ON retail_charges(order_id);
CREATE INDEX idx_retail_charges_tx ON retail_charges(transaction_id);`,
  },
  {
    version: 22,
    // What a charge paid for, and what the user filed each product under (docs/specs/2026-12-16-retail-orders).
    sql: `CREATE TABLE retail_charge_items (
  id TEXT PRIMARY KEY,
  charge_id TEXT NOT NULL REFERENCES retail_charges(id),
  item_id TEXT NOT NULL REFERENCES retail_items(id)
);
CREATE UNIQUE INDEX idx_retail_charge_items ON retail_charge_items(charge_id, item_id);
CREATE INDEX idx_retail_charge_items_item ON retail_charge_items(item_id);
-- One row for each product a charge taught. charge_id has no foreign key: what the user taught outlives the charge.
CREATE TABLE retail_product_categories (
  id TEXT PRIMARY KEY,
  retailer TEXT NOT NULL,
  product_key TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id),
  charge_id TEXT NOT NULL,
  taught_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_retail_product_categories ON retail_product_categories(charge_id, product_key);
CREATE INDEX idx_retail_product_categories_key ON retail_product_categories(retailer, product_key);`,
  },
  {
    version: 23,
    // Set when a bank description covers more than one payee; payee_id is then the usual one (payee-split.ts).
    sql: `ALTER TABLE payee_aliases ADD COLUMN split_at TEXT;`,
  },
  {
    version: 24,
    // Pasted store pages (docs/specs/2026-12-23-paste-store-orders): an item's price can be unknown (NULL, not 0), an
    // order can say only what the card paid, and the store's list of payments is kept as evidence. SQLite can't drop
    // NOT NULL, so retail_items is rebuilt, keeping rowids: the order items are listed in.
    foreignKeysOff: true,
    sql: `CREATE TABLE retail_items_new (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES retail_orders(id),
  product_ref TEXT,
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  amount INTEGER,
  total INTEGER,
  ship_date TEXT,
  shipment_ref TEXT,
  returned INTEGER NOT NULL DEFAULT 0
);
INSERT INTO retail_items_new (rowid, id, order_id, product_ref, name, quantity, amount, total, ship_date, shipment_ref, returned)
  SELECT rowid, id, order_id, product_ref, name, quantity, amount, total, ship_date, shipment_ref, returned FROM retail_items;
DROP TABLE retail_items;
ALTER TABLE retail_items_new RENAME TO retail_items;
CREATE INDEX idx_retail_items_order ON retail_items(order_id);
ALTER TABLE retail_orders ADD COLUMN card_total INTEGER;
-- One row for each payment or refund a store's page listed, signed like transactions. It links to no transaction and
-- has no order_id: the order may not have been imported yet.
CREATE TABLE retail_entries (
  id TEXT PRIMARY KEY,
  retailer TEXT NOT NULL,
  order_ref TEXT NOT NULL,
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  paid_with TEXT NOT NULL,
  batch_id TEXT REFERENCES import_batches(id),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_retail_entries_order ON retail_entries(retailer, order_ref);`,
  },
  {
    version: 25,
    // Every balance the bank has reported, for finding when an account went off (docs/specs/2026-12-23-reconcile). Only
    // the latest was kept until now, so that is all there is to start from.
    sql: `CREATE TABLE bank_balances (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  date TEXT, -- NULL when the bank or file didn't date it: it stands as the latest, but says nothing about a day
  balance INTEGER NOT NULL,
  reported_at TEXT NOT NULL,
  batch_id TEXT REFERENCES import_batches(id)
);
CREATE INDEX idx_bank_balances_account ON bank_balances(account_id, date, reported_at);
-- No batch, so nothing undoes it, and older than any report that follows.
INSERT INTO bank_balances (id, account_id, date, balance, reported_at)
  SELECT lower(hex(randomblob(16))), id, bank_balance_date, bank_balance, '1970-01-01T00:00:00.000Z'
    FROM accounts WHERE bank_balance IS NOT NULL;`,
  },
  {
    version: 26,
    // A hidden payee isn't offered any more; its rows keep it (docs/specs/2026-12-23-payees). Null when shown.
    sql: `ALTER TABLE payees ADD COLUMN hidden_at TEXT;`,
  },
  {
    version: 27,
    // Which rows a model was already asked about, so a "none" answer isn't paid for at every sync
    // (docs/specs/2026-12-23-model-category-guesses). A log like ai_calls: no foreign key, outside undo.
    sql: `CREATE TABLE ai_asked (
  transaction_id TEXT NOT NULL,
  feature TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  asked_at TEXT NOT NULL,
  call_id TEXT,
  PRIMARY KEY (transaction_id, feature, provider_id, model)
);`,
  },
  {
    version: 28,
    // Envelope budgeting (docs/specs/2026-12-24-envelopes). No balances are stored: envelopes are the category tree, and
    // what each has is worked out from the rows and the moves. A move has both its ends in one row, so it can't be
    // unbalanced; an end with neither column set is To distribute. The account ends have no foreign key: a card that is
    // gone reads as To distribute.
    sql: `CREATE TABLE budget (
  id TEXT PRIMARY KEY,
  style TEXT NOT NULL,
  start_date TEXT NOT NULL,
  started_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE category_budgets (
  category_id TEXT PRIMARY KEY REFERENCES categories(id),
  split INTEGER NOT NULL DEFAULT 0,
  used_from TEXT,
  level_since TEXT,
  goal_kind TEXT,
  goal_amount INTEGER,
  goal_n INTEGER,
  goal_unit TEXT,
  goal_month TEXT, -- the first day of the month
  goal_after TEXT,
  goal_since TEXT,
  goal_done_on TEXT,
  auto INTEGER NOT NULL DEFAULT 0,
  auto_next_on TEXT,
  auto_payday TEXT,
  auto_owed INTEGER NOT NULL DEFAULT 0,
  auto_move_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- When a card joined a running budget, and its day; empty is since the budget's start.
ALTER TABLE accounts ADD COLUMN budget_joined_at TEXT;
ALTER TABLE accounts ADD COLUMN budget_joined_date TEXT;
CREATE TABLE envelope_moves (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  from_category_id TEXT REFERENCES categories(id),
  from_account_id TEXT,
  to_category_id TEXT REFERENCES categories(id),
  to_account_id TEXT,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL
);`,
  },
  {
    version: 29,
    // The revised envelope rules. `used_on` is the day a category was given money, `budgeting_on` the day money was
    // first allocated. `cover` moves are no longer written: what went over is card debt, or stays negative. A budget
    // that was stopped is now one with nothing in use.
    sql: `ALTER TABLE budget ADD COLUMN budgeting_on TEXT;
ALTER TABLE category_budgets ADD COLUMN used_on TEXT;
DELETE FROM envelope_moves WHERE kind = 'cover';
UPDATE category_budgets SET used_from = NULL WHERE EXISTS (SELECT 1 FROM budget WHERE style = 'none');
UPDATE category_budgets SET used_on = COALESCE((SELECT MIN(date) FROM envelope_moves m WHERE m.to_category_id = category_budgets.category_id AND m.kind <> 'adjust'), used_from)
  WHERE used_from IS NOT NULL;
UPDATE budget SET budgeting_on = (SELECT MIN(date) FROM envelope_moves m WHERE m.kind <> 'adjust' AND (m.to_category_id IS NOT NULL OR m.to_account_id IS NOT NULL) AND m.created_at >= budget.started_at)
  WHERE style = 'envelopes';
UPDATE budget SET style = 'envelopes';`,
  },
  {
    version: 30,
    // Fixes an assistant suggests (docs/specs/2026-12-29-assistant-fixes): the row that stays when one is removed.
    sql: `ALTER TABLE proposals ADD COLUMN other_transaction_id TEXT REFERENCES transactions(id);
CREATE INDEX idx_proposals_other_tx ON proposals(other_transaction_id);`,
  },
  {
    version: 31,
    // What the user says a gift card paid of an order, in cents: null when they said nothing, 0 for none. Only the
    // `setOrderGiftCard` command writes it, so no import overwrites it.
    sql: `ALTER TABLE retail_orders ADD COLUMN gift_card_user INTEGER;`,
  },
];
