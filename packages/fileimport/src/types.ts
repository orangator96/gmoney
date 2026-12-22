import type { ImportTx } from "@gmoney/core";

export type FileFormat = "ofx" | "csv";

/** What a file says about the account it belongs to. Never holds a full account number. */
export interface AccountHint {
  /** Stable, non-reversible key for this account in this kind of file (a hash). */
  key: string;
  institution?: string;
  /** checking, savings, credit, investment, loan, other */
  type?: string;
  /** What gave the type away, when it was guessed from a name or the rows rather than stated by the file */
  typeWhy?: string;
  last4?: string;
  /** A name taken from the file (a CSV "Account" column, for example) */
  name?: string;
}

export interface FileStatement {
  account: AccountHint;
  transactions: ImportTx[];
  /** The date range the file says it covers, or the range of its rows. */
  range: { start: string; end: string } | null;
  balance?: number;
  balanceDate?: string;
  /** Rows left out on purpose (pending rows, zero amounts, unreadable rows), with why. */
  skipped: { reason: string; count: number }[];
}

export interface ParsedFile {
  format: FileFormat;
  statements: FileStatement[];
  notes: string[];
}

export interface Review {
  /** True when the user should look at the preview before anything is imported. */
  needed: boolean;
  reasons: string[];
}
