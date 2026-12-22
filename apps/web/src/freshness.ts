import type { State } from "./api.ts";
import { daysAgo, relativeDay } from "./dates.ts";

type FileAccount = State["fileAccounts"][number];

/** A file account not imported for a month is getting old. */
export const STALE_DAYS = 30;

/**
 * Local days since the account's last import; null when it has had none. An account is as fresh as its last import:
 * a file can end weeks back (a statement, a quiet card) and still be the newest the bank has.
 */
export const fileAge = (f: FileAccount, now: Date = new Date()) => (f.last_import_at ? daysAgo(f.last_import_at, now) : null);

/** Time for a newer file. Never for an account a bank connection also keeps up to date. */
export function needsFile(f: FileAccount, now: Date = new Date()): boolean {
  if (f.synced) return false;
  const age = fileAge(f, now);
  return age == null || age > STALE_DAYS;
}

/** The account that has gone longest without a file (one that never had any comes first), if any needs one. */
export function mostOverdue(files: FileAccount[], now: Date = new Date()): FileAccount | undefined {
  const rank = (f: FileAccount) => fileAge(f, now) ?? Number.MAX_SAFE_INTEGER;
  return files.filter((f) => needsFile(f, now)).sort((a, b) => rank(b) - rank(a))[0];
}

/** "Imported today", "Imported yesterday", "Imported Dec 9", or "No file yet". */
export function importedText(f: FileAccount, now: Date = new Date()): string {
  if (!f.last_import_at) return "No file yet";
  return `Imported ${fileAge(f, now) === 0 ? "today" : relativeDay(f.last_import_at, now)}`;
}
