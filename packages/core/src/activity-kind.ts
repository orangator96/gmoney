/**
 * The kind of an investment row, read from the bank's description. Imports nothing, so the database layer can register it as the
 * SQLite function `activity_kind` (the reports' rule for purchases and sales runs in SQL).
 */
export type ActivityKind = "dividend" | "interest" | "contribution" | "purchase" | "sale" | "fee";

/** In the order they're listed. */
export const ACTIVITY_WORDS: [ActivityKind, RegExp][] = [
  ["dividend", /\b(dividends?|div)\b/i],
  ["interest", /\binterest\b/i],
  ["contribution", /\b(contributions?|contrib)\b/i],
  ["purchase", /\b(purchase[ds]?|buy|bought)\b/i],
  ["sale", /\b(sale|sell|sold|redemption)\b/i],
  ["fee", /\bfees?\b/i],
];

/**
 * A kind read from the bank's description, or null. A reinvestment is a purchase. A description that names two kinds
 * (a purchase of a fund with "dividend" in its name) isn't clear.
 */
export function activityKind(description: string | null): ActivityKind | null {
  if (!description) return null;
  if (/\breinvest/i.test(description)) return "purchase";
  const found = ACTIVITY_WORDS.filter(([, re]) => re.test(description));
  return found.length === 1 ? found[0]![0] : null;
}
