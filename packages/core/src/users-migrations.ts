import type { Migration } from "./migrations.ts";

/**
 * The schema of users.db (beside households.json). Its own list and its own schema_migrations table, but the same
 * guard as a household's database (migrate.ts). Never edit an applied migration: add a new one.
 */
export const USERS_MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE passkeys (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT, rp_id TEXT NOT NULL, device_type TEXT,
  backed_up INTEGER NOT NULL DEFAULT 0, label TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT,
  version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE passwords (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, hash TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  remember INTEGER NOT NULL, cookie_secure INTEGER NOT NULL, user_agent TEXT, created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE TABLE memberships (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, household_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','member','view-only')), created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, household_id));
CREATE TABLE reset_codes (code_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
CREATE TABLE auth_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, user_id TEXT, kind TEXT NOT NULL, data TEXT);
`,
  },
  {
    version: 2,
    sql: `
CREATE TABLE api_tokens (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL, scope TEXT NOT NULL,
  household_id TEXT, created_at TEXT NOT NULL, expires_at TEXT, last_used_at TEXT, revoked_at TEXT,
  version INTEGER NOT NULL DEFAULT 1);
CREATE INDEX idx_api_tokens_user ON api_tokens(user_id);
`,
  },
  {
    version: 3,
    // AI model providers, set up once per server (docs/specs/2026-12-17-ai-features). A provider belongs to the person
    // who added it and is usable in a household when it is shared or its owner is a member. api_key_enc is sealed with
    // the server's secret key and never leaves the server. consent_epoch is bumped when the address or location changes,
    // so a household's earlier cloud consent stops counting. ai_provider_usage counts across every household.
    sql: `CREATE TABLE ai_providers (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  adapter TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key_enc TEXT,
  location TEXT NOT NULL,
  models TEXT,
  prices TEXT,
  limits TEXT,
  shared INTEGER NOT NULL DEFAULT 0,
  consent_epoch INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE ai_provider_usage (
  provider_id TEXT NOT NULL,
  household_id TEXT NOT NULL,
  day TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (provider_id, household_id, day)
);`,
  },
  {
    version: 4,
    // One-time recovery codes (docs/specs/2026-12-21-recovery-codes): a set of 10 per user, shown once, only their
    // SHA-256 kept. Making a new set deletes the old one. A used code keeps its row (used_at) so "7 of 10 left" counts.
    sql: `CREATE TABLE recovery_codes (code_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, used_at TEXT);
CREATE INDEX idx_recovery_codes_user ON recovery_codes(user_id);`,
  },
  {
    version: 5,
    // People and shared households (docs/specs/2026-12-21-shared-households): one-time invites (only their SHA-256),
    // every household users.db has ever seen (so one that someone owns or owned is never handed to the server owner),
    // a version on memberships for role changes, and the tombstone date of a removed person.
    sql: `CREATE TABLE invites (id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('account','household')),
  household_id TEXT, role TEXT CHECK (role IN ('owner','member','view-only')),
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  used_at TEXT, used_by TEXT REFERENCES users(id) ON DELETE SET NULL, revoked_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  CHECK ((household_id IS NULL) = (role IS NULL)), CHECK (kind = 'account' OR household_id IS NOT NULL));
CREATE INDEX idx_invites_household ON invites(household_id);
CREATE TABLE known_households (household_id TEXT PRIMARY KEY, first_seen_at TEXT NOT NULL);
INSERT INTO known_households (household_id, first_seen_at)
  SELECT household_id, MIN(created_at) FROM memberships GROUP BY household_id;
ALTER TABLE memberships ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN removed_at TEXT;`,
  },
  {
    version: 6,
    // Who made a reset code: the server owner's one-time link replaces every way in; a CLI code (null) doesn't.
    sql: `ALTER TABLE reset_codes ADD COLUMN created_by TEXT REFERENCES users(id) ON DELETE SET NULL;`,
  },
  {
    version: 7,
    // When each person last looked at each household's Today, so it can say what is new (docs/specs/2026-12-22-today).
    sql: `CREATE TABLE visits (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, household_id TEXT NOT NULL,
  current_visit_at TEXT NOT NULL, previous_visit_at TEXT, last_seen_at TEXT NOT NULL, PRIMARY KEY (user_id, household_id));`,
  },
  {
    version: 8,
    // What each person keeps about reports in each household: the settings last looked at, which the sidebar's Reports
    // opens, and the tiles pinned to Today (docs/specs/2026-12-23-reports). Both JSON, shaped by the server.
    sql: `CREATE TABLE report_settings (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, household_id TEXT NOT NULL,
  last TEXT, tiles TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (user_id, household_id));`,
  },
  {
    version: 9,
    // Settings for the whole server that are changed in the app (docs/specs/2026-12-23-connect-assistant). The row
    // `mcp` = on or off is whether outside assistants may connect; no row means nobody has used the switch.
    sql: `CREATE TABLE server_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);`,
  },
  {
    version: 10,
    // How each person looks at a household's budget: the period shown, rows opened, notices answered. JSON, shaped by
    // the server.
    sql: `ALTER TABLE report_settings ADD COLUMN budget TEXT;`,
  },
];
