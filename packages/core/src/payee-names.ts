// The payee names, held for one import batch or re-guess: reading the table for every row made a large file take minutes.
import { q, type Db } from "./db.ts";
import { ATM_PAYEE } from "./payee.ts";

interface Named {
  /** the order the payees were made in, which decides between two that fit alike */
  row: number;
  id: string;
  /** the name in capitals */
  upper: string;
}

/** A name the way SQLite's NOCASE and UPPER() compare it: only the letters a to z change case. */
const sqlUpper = (s: string) => s.replace(/[a-z]+/g, (m) => m.toUpperCase());

/**
 * Every payee by name. Each question first reads the payees made since the last one, so it answers what a query of the
 * table would. An import or re-guess never renames or deletes a payee; don't keep one of these across anything that does.
 */
export class PayeeNames {
  private db: Db;
  private last = 0;
  private bySqlName = new Map<string, Named[]>();
  /** the two below leave out gmoney's own payees: no description is read as one of them */
  private byUpper = new Map<string, Named>();
  private sorted: Named[] = [];

  constructor(db: Db) {
    this.db = db;
  }

  private refresh() {
    for (const p of q.all(this.db, "SELECT rowid AS row, id, name FROM payees WHERE rowid > ? ORDER BY rowid", this.last)) {
      this.last = p.row as number;
      const name = String(p.name);
      const n: Named = { row: p.row as number, id: p.id as string, upper: name.toUpperCase() };
      const same = this.bySqlName.get(sqlUpper(name));
      if (same) same.push(n);
      else this.bySqlName.set(sqlUpper(name), [n]);
      // Only `bankPayeeName` puts a row on the ATM payee: a fee or a deposit can start with the same words.
      if (name === "Starting Balance" || n.upper === ATM_PAYEE.toUpperCase()) continue;
      if (!this.byUpper.has(n.upper)) this.byUpper.set(n.upper, n);
      this.sorted.splice(this.firstFrom(n.upper), 0, n);
    }
  }

  /** Where `text` goes in `sorted`, before any equal to it. */
  private firstFrom(text: string): number {
    let lo = 0;
    let hi = this.sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.sorted[mid].upper < text) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** The payee of this name, ignoring case: what `name = ? COLLATE NOCASE` finds first. */
  id(name: string): string | undefined {
    this.refresh();
    return this.bySqlName.get(sqlUpper(name))?.[0].id;
  }

  /** What `name = readable COLLATE NOCASE OR UPPER(name) = key` finds, in the order made. */
  ids(readable: string, key: string): string[] {
    this.refresh();
    const found = new Set([...(this.bySqlName.get(sqlUpper(readable)) ?? []), ...(this.bySqlName.get(key) ?? [])]);
    return [...found].sort((a, b) => a.row - b.row).map((n) => n.id);
  }

  /**
   * The payee whose name `key` (two words or more) is a cut-off form of, or whose name of two words or more `key`
   * starts with. The longest name wins, then the first made.
   */
  alike(key: string): { id: string; upper: string } | undefined {
    this.refresh();
    let best: Named | undefined;
    // Longer names that start with the key sit together, and beat any name the key starts with.
    for (let i = this.firstFrom(key); i < this.sorted.length && this.sorted[i].upper.startsWith(key); i++) {
      const n = this.sorted[i];
      if (n.upper.length === key.length) continue;
      if (!best || n.upper.length > best.upper.length || (n.upper.length === best.upper.length && n.row < best.row)) best = n;
    }
    for (let end = key.length; !best && end > 0; end = key.lastIndexOf(" ", end - 1)) {
      const start = key.slice(0, end);
      if (start.split(" ").length >= 2) best = this.byUpper.get(start);
    }
    return best;
  }
}
