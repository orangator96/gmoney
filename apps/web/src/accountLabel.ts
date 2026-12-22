import type { Account } from "./api.ts";

/** A trailing account number as banks write it: "...1234", "··1234", "x1234", "(1234)", "- 1234", " 1234". */
const TRAILING_NUMBER = /(?:\s+|\s*[-–(]\s*)(?:(?:\.{2,}|…|·{2,}|•+|\*+|[xX]+|#)\s*)?(\d{4})\)?$/;

/**
 * How the sidebar names an account: a name on one line, and its bank and last four digits under it. Syncing puts
 * both into the name too ("Everyday Checking ...1234 (Northwind Bank)"), so they're dropped from the first line when
 * they match what the second one says. Display only: the account keeps its name.
 */
export function accountLabel(a: Pick<Account, "name" | "institution" | "last4">): { name: string; bank: string | null; digits: string | null } {
  const bank = a.institution?.trim() || null;
  let name = a.name.trim();
  if (bank && name.toLowerCase().endsWith(`(${bank.toLowerCase()})`)) name = name.slice(0, -(bank.length + 2)).trim();
  const number = TRAILING_NUMBER.exec(name);
  if (number && number[1] === a.last4) name = name.slice(0, number.index).trim();
  return { name: name || a.name, bank, digits: a.last4 ? `··${a.last4}` : null };
}
