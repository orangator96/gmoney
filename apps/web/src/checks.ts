/**
 * The check number in a bank's description of a paper check: "CHECK 1042", "Check # 1042", "CHK #001042",
 * "Check # Xxxxxx7289" (a bank that pads it with a mask). Null when the description isn't a check.
 */
export function checkNumber(description: string | null | undefined): string | null {
  const m = /^\s*(?:check|chk|cheque)\s*(?:paid\s*)?(?:no\.?|num(?:ber)?\.?|#)?\s*[x*]*\s*(\d{1,10})\b/i.exec(description ?? "");
  if (!m) return null;
  const n = m[1].replace(/^0+(?=\d)/, "");
  return n === "0" ? null : n;
}

/** A payee that says only "Check" (how gmoney names a check from the bank's wording), with or without a "#". */
const GENERIC_CHECK = /^\s*(check|chk|cheque)\s*#?\s*$/i;

/** "Check #1042" for a check whose payee is just "Check"; null for anything else, a name the user gave included. */
export function checkPayee(payee: string | null | undefined, description: string | null | undefined): string | null {
  if (payee != null && !GENERIC_CHECK.test(payee)) return null;
  const n = checkNumber(description);
  return n ? `Check #${n}` : null;
}
