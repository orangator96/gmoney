import { q, type Db } from "./db.ts";

/**
 * Guessers built into gmoney that use no model and send nothing anywhere. Each is on unless switched off in
 * Settings → AI (an `ai_settings` row with the value "off").
 */
export const LOCAL_AI = {
  /** category guesses from rows like this one you approved (similar.ts) */
  similar: "similar_guess",
  /** "Same as X?" for a new payee close to an existing one (lookalike.ts) */
  lookalike: "lookalike_payees",
} as const;
export type LocalAiKey = (typeof LOCAL_AI)[keyof typeof LOCAL_AI];
export const LOCAL_AI_KEYS: readonly string[] = Object.values(LOCAL_AI);

export function localAiOn(db: Db, key: LocalAiKey): boolean {
  return q.get(db, "SELECT value FROM ai_settings WHERE key = ?", key)?.value !== "off";
}
