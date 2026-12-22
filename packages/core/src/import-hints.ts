import { q, type Db } from "./db.ts";
import { categoryVisible } from "./categories.ts";

export interface ImportHint {
  key: string;
  text: string;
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
