// Categories that come from a source (a file's own Category column, later a migrated YNAB budget): what the source said
// is kept on the imported record as received, and a per-source setting decides whether it becomes a guess (map) or is
// left unused (ignore). A mapped category is only ever a guess waiting in To review, ranked after the payee's history
// and before the similar-rows guess; it never approves anything and never replaces what the user chose.
// docs/specs/2026-12-17-empower-import
import { isTracking } from "./txquery.ts";
import { q, type Db, type Row } from "./db.ts";
import { categoryVisible } from "./categories.ts";
import { categorize } from "./categorize.ts";
import { similarModel, type SimilarModel } from "./similar.ts";
import { descriptionKey } from "./payee.ts";
import type { Ledger } from "./ledger.ts";
import { CommandError, ConflictError, type Command } from "./types.ts";

export const IMPORT_LABEL_MAX = 60;

export interface ImportHint {
  key: string;
  text: string;
}

export interface ImportCategoryItem {
  text: string;
  count: number;
  categoryId: string | null;
  /** a map row exists, even one that says "no guess" */
  decided: boolean;
}

export interface ImportCategorySetting {
  key: string;
  label: string;
  mode: "map" | "ignore";
  version: number;
  categories: ImportCategoryItem[];
}

/** The source category of a transaction's newest live record that has one, else null. */
export function importedHint(db: Db, transactionId: string): ImportHint | null {
  const r = q.get(
    db,
    `SELECT category_key AS key, source_category AS text FROM imported_records
      WHERE transaction_id = ? AND gone = 0 AND category_key IS NOT NULL AND source_category IS NOT NULL
      ORDER BY first_seen_at DESC, rowid DESC LIMIT 1`,
    transactionId,
  );
  return r ? { key: r.key as string, text: r.text as string } : null;
}

/** The gmoney category a source category maps to: setting in `map` mode, a map row with a category, still visible. */
export function importedCategory(db: Db, key: string, text: string): string | null {
  const r = q.get(
    db,
    `SELECT m.category_id AS id FROM import_category_maps m JOIN import_category_settings s ON s.key = m.key
      WHERE m.key = ? AND m.source_category = ? AND s.mode = 'map' AND m.category_id IS NOT NULL`,
    key,
    text,
  );
  const id = r?.id as string | undefined;
  return id && categoryVisible(db, id) ? id : null;
}

/** "Empower" for a setting key, for lines the user reads. */
export function importLabel(db: Db, key: string): string | null {
  return (q.get(db, "SELECT label FROM import_category_settings WHERE key = ?", key)?.label as string | undefined) ?? null;
}

export function setImportCategories(ledger: Ledger, cmd: Extract<Command, { type: "setImportCategories" }>): { key: string; version: number; reguessed: number } {
  const db = ledger.db;
  if (typeof cmd.key !== "string" || !cmd.key.trim()) throw new CommandError("Which source is this for?");
  if (cmd.mode != null && cmd.mode !== "map" && cmd.mode !== "ignore") throw new CommandError("Choose map or ignore");
  let label: string | undefined;
  if (cmd.label != null) {
    label = String(cmd.label).trim();
    if (!label || label.length > IMPORT_LABEL_MAX) throw new CommandError(`A name is 1 to ${IMPORT_LABEL_MAX} characters`);
  }
  const items = cmd.map ?? [];
  for (const m of items) {
    if (typeof m.sourceCategory !== "string" || !m.sourceCategory.trim()) throw new CommandError("A source category needs a name");
    if (m.categoryId && !q.get(db, "SELECT 1 FROM categories WHERE id = ?", m.categoryId)) throw new CommandError("Unknown category");
  }

  const now = ledger.now();
  const before = effectiveMap(db, cmd.key);
  const existing = q.get(db, "SELECT * FROM import_category_settings WHERE key = ?", cmd.key);
  const patch: Row = {};
  if (!existing) {
    if (!label || !cmd.mode) throw new CommandError("A new setting needs a name and a mode");
    ledger.insertRow("import_category_settings", { key: cmd.key, label, mode: cmd.mode, created_at: now, updated_at: now, version: 1 }, "import_categories.created", { mode: cmd.mode }, { pk: "key" });
  } else {
    if (cmd.version == null) throw new CommandError("Send the version you loaded");
    if (existing.version !== cmd.version) throw new ConflictError(existing);
    if (label != null && label !== existing.label) patch.label = label;
    if (cmd.mode && cmd.mode !== existing.mode) patch.mode = cmd.mode;
  }

  let mapChanged = false;
  for (const m of items) {
    const row = q.get(db, "SELECT * FROM import_category_maps WHERE key = ? AND source_category = ?", cmd.key, m.sourceCategory);
    if (!row) {
      ledger.insertRow(
        "import_category_maps",
        { id: ledger.id(), key: cmd.key, source_category: m.sourceCategory, category_id: m.categoryId, created_at: now, updated_at: now, version: 1 },
        "import_category_map.set",
        { key: cmd.key },
      );
      mapChanged = true;
    } else if ((row.category_id ?? null) !== (m.categoryId ?? null)) {
      ledger.updateRow("import_category_maps", row.id, { category_id: m.categoryId, updated_at: now, version: row.version + 1 }, "import_category_map.set", { extra: { key: cmd.key } });
      mapChanged = true;
    }
  }

  // Any change moves the setting's version, so one version check covers the whole setting.
  let version = 1;
  if (existing) {
    version = existing.version as number;
    if (Object.keys(patch).length || mapChanged) {
      version += 1;
      ledger.updateRow("import_category_settings", cmd.key, { ...patch, updated_at: now, version }, "import_categories.updated", { pk: "key" });
    }
  }

  // Only rows whose source category now leads somewhere else need a new guess: a first "ignore", or a save that
  // changed nothing, touches no rows (a large file used to be re-guessed in full here).
  const after = effectiveMap(db, cmd.key);
  const changedTexts = new Set([...before.keys(), ...after.keys()].filter((t) => (before.get(t) ?? null) !== (after.get(t) ?? null)));
  const reguessed = changedTexts.size ? reguessImported(ledger, cmd.key, changedTexts) : 0;
  return { key: cmd.key, version, reguessed };
}

/**
 * After a setting or its map changed: redo the guess on rows still waiting for review that this source categorized.
 * Only unapproved rows whose category is a guess (none, imported or similar) and that have no splits and no transfer
 * peer; never anything the user, a rule, the inflow rule, payee history or an assistant set, and never `approved`.
 * An imported guess whose mapping went away falls back to the similar guess or to none. Returns how many rows changed.
 */
export function reguessImported(ledger: Ledger, key: string, onlyTexts?: Set<string>): number {
  const db = ledger.db;
  const rows = q.all(
    db,
    `SELECT t.* FROM transactions t
      WHERE t.deleted = 0 AND t.approved = 0 AND t.is_starting_balance = 0 AND t.transfer_peer_id IS NULL AND t.bank_description IS NOT NULL
        AND (t.category_source IS NULL OR t.category_source IN ('imported', 'similar'))
        AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id)
        AND EXISTS (SELECT 1 FROM imported_records r WHERE r.transaction_id = t.id AND r.gone = 0 AND r.category_key = ?)`,
    key,
  );
  let changed = 0;
  // Re-guessing approves nothing, so the similar-rows model stays the same for the whole run: build it once.
  const similar = similarModel(ledger);
  for (const t of rows) {
    const hint = importedHint(db, t.id);
    if (onlyTexts && (!hint || hint.key !== key || !onlyTexts.has(hint.text))) continue;
    if (reguessTransaction(ledger, t, similar, hint)) changed++;
  }
  return changed;
}

/** What each of a source's categories leads to right now: a gmoney category, or null (ignored, no guess, hidden). */
function effectiveMap(db: Db, key: string): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const mode = q.get(db, "SELECT mode FROM import_category_settings WHERE key = ?", key)?.mode;
  for (const m of q.all(db, "SELECT source_category, category_id FROM import_category_maps WHERE key = ?", key)) {
    const id = m.category_id as string | null;
    out.set(m.source_category as string, mode === "map" && id && categoryVisible(db, id) ? id : null);
  }
  return out;
}

/** One transaction, same rules as `reguessImported`. Callers have checked it is unapproved and guess-only. */
export function reguessTransaction(ledger: Ledger, t: Row, similar?: SimilarModel, hint?: ImportHint | null): boolean {
  const db = ledger.db;
  // A tracking row gets no guess, and keeps the one stored from before.
  if (isTracking(db, t.account_id)) return false;
  const alias = ledger.findPayeeByAlias(t.bank_description);
  const guess = categorize(
    ledger,
    { description: t.bank_description, key: descriptionKey(t.bank_description), payeeId: alias?.id ?? null, amount: t.amount, accountId: t.account_id, imported: hint === undefined ? importedHint(db, t.id) : hint },
    similar,
  );
  const category = t.transfer_like && guess.source !== "rule" ? null : guess.categoryId;
  const patch: Row = {};
  const extra: Row = {};
  if (category) {
    if (category === t.category_id && guess.source === t.category_source) return false;
    patch.category_id = category;
    patch.category_source = guess.source;
    patch.category_confidence = guess.confidence;
    if (guess.source === "rule") extra.rule_id = guess.ruleId;
    if (guess.source === "similar") extra.similar_count = guess.similarCount;
  } else if (t.category_source === "imported") {
    patch.category_id = null;
    patch.category_source = null;
    patch.category_confidence = null;
  } else return false;
  ledger.updateRow("transactions", t.id, patch, "transaction.reguessed", { extra });
  return true;
}

/** Every setting with the source categories its live records carry, how many each, and what each is mapped to. */
export function listImportCategories(db: Db): ImportCategorySetting[] {
  return q.all(db, "SELECT * FROM import_category_settings ORDER BY label, key").map((s) => ({
    key: s.key as string,
    label: s.label as string,
    mode: s.mode as "map" | "ignore",
    version: s.version as number,
    categories: q
      .all(
        db,
        `SELECT r.source_category AS text, COUNT(*) AS n, m.category_id AS category_id, m.id AS map_id
           FROM imported_records r LEFT JOIN import_category_maps m ON m.key = r.category_key AND m.source_category = r.source_category
          WHERE r.category_key = ? AND r.gone = 0 AND r.source_category IS NOT NULL
          GROUP BY r.source_category ORDER BY n DESC, r.source_category`,
        s.key,
      )
      .map((r) => ({ text: r.text as string, count: r.n as number, categoryId: (r.category_id as string | null) ?? null, decided: r.map_id != null })),
  }));
}
