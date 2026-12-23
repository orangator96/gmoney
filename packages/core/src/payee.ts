// Turning messy bank descriptions into stable keys and readable payee names.

const PROCESSOR_PREFIXES = [
  /^SQ\s*\*\s*/,
  /^TST\s*\*\s*/,
  /^PAYPAL\s*\*\s*/,
  /^PP\s*\*\s*/,
  /^SP\s*\*?\s+/,
  /^SP\s*\*\s*/,
  /^DD\s*\*\s*/,
  /^DOORDASH\s*\*?\s*/,
  /^(UBER\s*EATS|GRUBHUB|POSTMATES|INSTACART)\s*\*?\s*/,
  /^UBER\s*\*\s*/,
  /^LYFT\s*\*\s*/,
  /^GOOGLE\s*\*\s*/,
  /^APPLE\.COM\/BILL\s*/,
  /^AMZN\s+MKTP\s+US\s*\*?\s*/,
  /^POS\s+(PURCHASE|DEBIT|AUTH)\s+/,
  /^(PENDING|AUTH|PREAUTH)\s*[:-]?\s+/,
  /^(DEBIT|CHECKCARD|CHECK CARD|PURCHASE)\s+(CARD\s+)?(PURCHASE\s+)?/,
  /^RECURRING\s+(PAYMENT\s+)?/,
];

export const US_STATES =
  "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split(
    " ",
  );

/**
 * A stable key for a bank description: uppercase, processor prefixes, store numbers,
 * card numbers, dates, phone numbers and trailing city/state removed.
 * Used for fingerprints, payee aliases and learned transfer patterns.
 */
export function descriptionKey(description: string): string {
  let s = (description || "").toUpperCase().trim();
  s = s.replace(/\s+/g, " ");
  for (const p of PROCESSOR_PREFIXES) s = s.replace(p, "");
  s = s
    .replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, " ") // dates
    .replace(/\b(X{2,}|\*{2,})\d{2,4}\b/g, " ") // masked card numbers
    .replace(/#\s*\d+/g, " ") // store numbers
    .replace(/\b\d{3}[-.]\d{3}[-.]\d{4}\b/g, " ") // phone numbers
    .replace(/\bREF\s*#?\s*[A-Z0-9]+\b/g, " ")
    .replace(/\*\s*[A-Z0-9]{5,}\b/g, " ") // marketplace order codes ("MKTP US*2K4LP09R2")
    .replace(/\b(MKTP|MKTPLACE|MARKETPLACE)\s+US\b/g, " ")
    .replace(/\.COM\b/g, "")
    .replace(/\b(PPD|WEB|CCD|TEL)\s+ID:?\s*[A-Z0-9]*/g, " ") // ACH entry ids
    .replace(/\bID:\s*[A-Z0-9]+/g, " ")
    .replace(/\.{2,}\s*\d{2,}/g, " ") // "...1234" account references
    .replace(/\b\d{6,}\b/g, " ") // long reference numbers
    .replace(/[:\-–]+\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // trailing state code, optionally preceded by a city word
  const words = s.split(" ");
  if (words.length >= 2 && US_STATES.includes(words[words.length - 1])) {
    words.pop();
    if (words.length >= 2) words.pop(); // the city before the state
  }
  s = words.join(" ");
  // trailing long numbers (store or terminal ids)
  s = s.replace(/(\s\d{3,})+$/, "").trim();
  return s || (description || "").toUpperCase().trim();
}

/**
 * Phrases at the end that say how a bill was paid, not who was paid ("CITY POWER AUTOPAY", "CITI CARD ONLINE
 * PAYMENT"). Whole phrases only, never a bare AUTO, PAY, BILL or ONLINE: those end real names ("OREILLY AUTO",
 * "APPLE PAY", "BUFFALO BILL").
 */
const BILLING_PHRASES = ["ONLINE PAYMENT", "ONLINE PMT", "BILL PAYMENT", "BILL PAY", "AUTO PAY", "AUTOPAY", "BILLPAY", "EPAY", "PAYMENT", "PMT", "PYMT", "RECURRING"].map((p) => p.split(" "));

/**
 * A readable payee name from a description: "SQ *BLUE BOTTLE COFFEE #12" -> "Blue Bottle Coffee". Only the name
 * changes here; the description key (fingerprints, aliases, transfer patterns) stays as it is.
 */
/** First words of two-word city names ("SAN FRANCISCO", "LOS ANGELES", "ST LOUIS"), left behind when the key drops "City ST". */
export const CITY_STARTS = new Set(["SAN", "SANTA", "LOS", "LAS", "NEW", "ST", "SAINT", "FORT", "FT", "EL", "MT", "BATON", "CORPUS"]);

export function payeeNameFromDescription(description: string): string {
  const words = descriptionKey(description).split(" ");
  // The key drops a trailing state and one city word; "SAN FRANCISCO CA" leaves "SAN" behind ("STUBHUB SAN").
  const original = (description || "").toUpperCase().trim().split(/\s+/);
  if (words.length >= 2 && US_STATES.includes(original[original.length - 1]) && CITY_STARTS.has(words[words.length - 1])) words.pop();
  // A short store number after a name of two words or more ("LUNA TAQUERIA 88"), not a name like "FOREVER 21".
  if (words.length >= 3 && /^\d{1,2}$/.test(words[words.length - 1])) words.pop();
  // How it was paid, at the end, only when a name of two words or more is left ("GEICO AUTOPAY" stays as it is).
  for (let again = true; again; ) {
    again = false;
    for (const phrase of BILLING_PHRASES) {
      const tail = words.slice(-phrase.length);
      if (words.length - phrase.length >= 2 && tail.join(" ") === phrase.join(" ")) {
        words.splice(-phrase.length);
        again = true;
        break;
      }
    }
  }
  return words
    .join(" ")
    .toLowerCase()
    .split(" ")
    // Initials joined by "&" stay in capitals ("AT&T", "H&M", "A&W"), never "At&t".
    .map((w) => ((w.length <= 3 && /^(llc|inc|co|usa|atm|ach)$/.test(w)) || /^[a-z]{1,2}(&[a-z]{1,2})+$/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

export const ATM_PAYEE = "ATM Withdrawal";
/** How banks word cash taken from an ATM, at the start of whichever field says it. */
const ATM_WITHDRAWAL = /^\s*(NON[- ]?\S+\s+)?(ATM (CASH )?(WITHDRAWAL|W\/D)|CASH WITHDRAWAL ((AT|FROM) )?(AN )?ATM)\b/i;
/** Words that make a row about an ATM something else than cash taken out. */
export const ATM_NOT_CASH = /\b(FEES?|REBATE|REFUND|REIMB(URSE(D|MENT)?)?|SURCHARGE|SURCHG|CHARGE|CHRG|CHG|REVERSAL)\b/i;

/**
 * A payee the row states outright, ahead of the name read from its description; null to use the description.
 * `raw` is what the source sent. Only cash from an ATM for now: said in words by the description or the source's
 * payee, name or memo, or by an OFX file's TRNTYPE (`type`).
 */
export function bankPayeeName(row: { description: string; amount: number; raw?: unknown }): string | null {
  if (row.amount >= 0) return null;
  const r = (row.raw && typeof row.raw === "object" ? row.raw : {}) as Record<string, unknown>;
  const fields = [row.description, r.payee, r.name, r.memo].filter((v): v is string => typeof v === "string");
  if (fields.some((v) => ATM_NOT_CASH.test(v))) return null;
  const atm = String(r.type ?? "").toUpperCase() === "ATM" || fields.some((v) => ATM_WITHDRAWAL.test(v));
  return atm ? ATM_PAYEE : null;
}

const TRANSFER_PATTERNS = [
  /\bTRANSFER\b/,
  /\bXFER\b/,
  /\bTRNSFR\b/,
  /\bPAYMENT\s*-?\s*THANK\s*YOU\b/,
  /\bAUTOPAY\b/,
  /\bAUTO\s*PAY\b/,
  /\bPAYMENT\s+RECEIVED\b/,
  /\bPMT\s+RECEIVED\b/,
  /\bCRD\s+PMT\b|\bCARD\s+PMT\b|\bCREDIT\s+CRD\b|\bCREDIT\s+CARD\s+PAYMENT\b/,
  /\bEPAY\b/,
  /\bZELLE\s+(TO|FROM)\b/,
  /\bVENMO\b/,
  /\bFROM\s+(CHK|CHECKING|SAV|SAVINGS)\b/,
  /\bTO\s+(CHK|CHECKING|SAV|SAVINGS)\b/,
];

/** True when a description reads like money moving between accounts, not spending. */
export function isTransferLike(description: string): boolean {
  const s = (description || "").toUpperCase();
  return TRANSFER_PATTERNS.some((p) => p.test(s));
}

/**
 * Money arriving on a credit card whose description starts with the word payment ("Payment SAN FRANCISCO CA",
 * "PMT RECEIVED", "AUTOPAY"): the card being paid, which is a transfer from the account that paid it. Only at the
 * start, so a refund that merely mentions payments ("AMAZON MKTPLACE PMTS") stays a refund.
 */
export const CARD_PAYMENT = /^\s*(PAYMENT|PMT|PYMT|AUTOPAY|AUTO PAY|AUTOMATIC PAYMENT|ONLINE PAYMENT|MOBILE PAYMENT|INTERNET PAYMENT|ELECTRONIC PAYMENT)\b/;
export function isCardPayment(description: string, amount: number, accountType: string | null | undefined): boolean {
  return accountType === "credit" && amount > 0 && CARD_PAYMENT.test((description || "").toUpperCase());
}

/**
 * "ONLINE PMT": on a card, money arriving that way is the card being paid. Leaving a bank account it is usually
 * the bank's bill pay to a biller ("CITY POWER ONLINE PMT"), so it doesn't read like a transfer by itself there; a
 * card paid by bill pay still pairs by amount and date when the card's side arrives.
 */
const ONLINE_PAYMENT = /\bONLINE\s+(PMT|PM|PAYMENT|PYMT)\b/;

/** Reads like a transfer, from its wording or as a payment arriving on a card. */
export function readsLikeTransfer(description: string, amount: number, accountType: string | null | undefined): boolean {
  if (isTransferLike(description) || isCardPayment(description, amount, accountType)) return true;
  return ONLINE_PAYMENT.test((description || "").toUpperCase()) && !(amount < 0 && accountType !== "credit");
}

/** Words in account names that say nothing about which account it is. */
const GENERIC_ACCOUNT_WORDS = new Set(
  "CARD CARDS CREDIT DEBIT BANK CHECKING CHECK SAVINGS SAVING ACCOUNT ACCT VISA MASTERCARD AMEX GOLD PLATINUM SILVER BLUE CASH BACK REWARDS PREFERRED PREMIER EVERYDAY DOUBLE ONLINE JOINT PERSONAL BUSINESS MONEY MARKET PLUS SELECT SIGNATURE WORLD ELITE".split(" "),
);

/** Distinctive words of an account's name that also appear in a description ("Harbor Card Payment" and "Harbor Rewards Card"). */
export function namesAccount(description: string, accountName: string): string | null {
  const words = new Set(descriptionKey(description).split(" "));
  for (const w of (accountName || "").toUpperCase().split(/[^A-Z0-9]+/)) {
    if (w.length >= 4 && !/^\d+$/.test(w) && !GENERIC_ACCOUNT_WORDS.has(w) && words.has(w)) return w;
  }
  return null;
}

/** Last-4 style account hints found in a description ("...1234", "x1234", "XXXX1234", "ACCT 1234"). */
export function accountHints(description: string): string[] {
  const s = (description || "").toUpperCase();
  const out = new Set<string>();
  for (const m of s.matchAll(/(?:\.{2,}|X{1,}|\*{1,}|ACCT\s*|ACCOUNT\s*|#)(\d{4})\b/g)) out.add(m[1]);
  return [...out];
}

/** Word-overlap similarity of two description keys, 0..1. */
export function similarity(a: string, b: string): number {
  const ta = new Set(a.split(" ").filter((w) => w.length > 1));
  const tb = new Set(b.split(" ").filter((w) => w.length > 1));
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const w of ta) if (tb.has(w)) common++;
  // Average of "share of the shorter" and "share of the longer", so a truncated
  // pending description still scores well against its full posted version.
  return (common / Math.min(ta.size, tb.size) + common / Math.max(ta.size, tb.size)) / 2;
}
