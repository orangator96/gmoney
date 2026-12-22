// What kind of account a file's statement is, for an account the import is about to create. Aggregator exports
// (Empower, eMoney and the like) put many accounts in one file with only a name for each, so the name is read first,
// then the rows. Words that most banks use, never one bank's product names.
import type { ImportTx } from "@gmoney/core";

export interface TypeGuess {
  /** checking, savings, credit, investment or loan */
  type: string;
  /** For the preview: what gave it away */
  why: string;
}

// Order matters: "Auto Loan" is a loan even though nothing else in it says so, and "Visa Debit Card" is checking.
const BY_NAME: { type: string; test: RegExp }[] = [
  { type: "checking", test: /\b(debit|checking|chequing|share draft)\b/i },
  { type: "loan", test: /\b(mortgage|heloc|loan|lease)\b/i },
  { type: "investment", test: /\b(401 ?\(?k\)?|403 ?\(?b\)?|457 ?\(?b\)?|ira|roth|sep|brokerage|investments?|retirement|pension|529|espp|stock plan|annuity)\b/i },
  // Before cards: "Discover Online Savings" and "Credit Union Money Market" are savings.
  { type: "savings", test: /\b(savings?|money market|certificate|cd)\b/i },
  // "Credit Union" is a kind of bank, not of account.
  { type: "credit", test: /\b(credit cards?|credit(?!\s+union)|visa|master ?card|amex|american express|discover|card)\b/i },
];
// Names that could go either way ("Cash Card" is a debit card at one company and a rewards credit card at another):
// the rows decide.
const AMBIGUOUS_NAME = /\bcash card\b|\bprepaid\b/i;

// Category texts that aggregators give trades and payroll deductions inside an investment account.
const INVESTMENT_CATEGORY = /^(securities trades?|investment income|retirement contributions?|dividends?( received)?|buy|sell|capital gains?|reinvest(ment)?)$/i;
// How a card's payments look from the card's side: money in, called a card payment.
const CARD_PAYMENT_CATEGORY = /credit card payments?/i;
const CARD_PAYMENT_TEXT = /payment.{0,20}thank|thank you.{0,20}payment|autopay(ment)? payment|^(online |mobile |electronic |ach )?payment( received)?$/i;
const LOAN_CATEGORY = /^(loans?|mortgages?|loan payments?|mortgage payments?)$/i;

/** The account's kind from its name in the file, or from how its rows look; null when nothing is clear. */
export function guessAccountType(name: string | undefined, txs: ImportTx[]): TypeGuess | null {
  if (name && !AMBIGUOUS_NAME.test(name)) {
    for (const k of BY_NAME) {
      const m = k.test.exec(name);
      if (m) return { type: k.type, why: `"${m[0]}" in its name` };
    }
  }
  if (!txs.length) return null;
  const inflows = txs.filter((t) => t.amount > 0);
  const cat = (t: ImportTx) => t.category?.text?.trim() ?? "";
  if (txs.filter((t) => INVESTMENT_CATEGORY.test(cat(t))).length > txs.length * 0.5) return { type: "investment", why: "its rows are trades and investment income" };
  // A loan only receives payments (interest charged shows as money out, but rarely).
  if (inflows.length >= txs.length * 0.8 && inflows.filter((t) => LOAN_CATEGORY.test(cat(t))).length >= inflows.length * 0.8) return { type: "loan", why: "its rows are loan payments" };
  // A card: mostly spending, and the money that comes in is card payments. A checking account sees the same
  // payments as money out, and its money in is pay, transfers and refunds.
  const payments = inflows.filter((t) => CARD_PAYMENT_CATEGORY.test(cat(t)) || CARD_PAYMENT_TEXT.test(t.description.trim()));
  if (payments.length >= 1 && payments.length >= inflows.length * 0.5 && inflows.length <= txs.length * 0.4) return { type: "credit", why: "money in is card payments" };
  return null;
}
