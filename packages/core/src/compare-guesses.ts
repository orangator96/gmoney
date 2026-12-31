// What each way of guessing would pick for one row now, and which one the row's category came from. A read helper for
// testing the guessers: it writes nothing and calls no model. docs/specs/2026-12-22-compare-guessers
import { q, type Db, type Row } from "./db.ts";
import { categoryVisible } from "./categories.ts";
import { merchantHistory, incomeHistory, inflowCategory, matchingRule, merchantIds, ruleCategory, similarInput, bankPayeeOf, mixedRow } from "./categorize.ts";
import { importedCategory, importedHint } from "./import-hints.ts";
import { similarModelWithout, type SimilarInput } from "./similar.ts";
import { descriptionKey, isBlankCheck } from "./payee.ts";
import { isTracking } from "./txquery.ts";
import { PayeeLookup, sameCheck } from "./payee-split.ts";
import { payeeChosenByUser } from "./undo.ts";
import type { Ledger } from "./ledger.ts";

/** In the order they're tried. A model and a store order only suggest, after `categorize` has had its turn. */
export type GuessWay = "rule" | "inflow" | "history" | "imported" | "similar" | "model" | "order";

export interface WayResult {
  way: GuessWay;
  /** what it picks now, or null */
  categoryId: string | null;
  /** the category on the row came from this way */
  used: boolean;
  /** similar only */
  confidence?: number;
  similarCount?: number;
  /** why there's no pick */
  why?: "mixed_store" | "no_match" | "no_history" | "too_few_rows" | "too_few_similar" | "not_sure" | "no_suggestion" | "not_asked" | "no_guess";
  /** what stopped similar */
  detail?: { have?: number; need?: number; categoryId?: string; confidence?: number };
}

type Answer = Omit<WayResult, "way" | "used">;

const picked = (categoryId: string | null, why: NonNullable<WayResult["why"]>): Answer => (categoryId ? { categoryId } : { categoryId: null, why });

/** Undefined when there's no such row; an empty list when the row has nothing to guess. */
export function compareGuesses(ledger: Ledger, id: string): WayResult[] | undefined {
  const db = ledger.db;
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", id);
  if (!t) return undefined;
  if (t.deleted || t.transfer_peer_id || t.is_starting_balance || !t.bank_description || isTracking(db, t.account_id)) return [];

  // The payee and imported category as `reguessWaiting` works them out.
  const description = String(t.bank_description);
  const alias = new PayeeLookup(ledger).find({ id, accountId: t.account_id, description, date: t.date, amount: t.amount });
  const payeeId = alias?.split && payeeChosenByUser(ledger, id) ? t.payee_id : (alias?.id ?? t.payee_id ?? null);
  const stated = !alias && !t.manual && bankPayeeOf(db, id, t.amount) !== null;
  const input = { description, key: descriptionKey(description), payeeId, amount: t.amount, accountId: t.account_id, onePayee: alias?.split, stated };
  const ids = merchantIds(db, input);
  const rule = matchingRule(db, input.description, input.key);
  const hint = importedHint(db, id);

  const suggestedBy = t.category_source === "model" ? suggester(db, t) : null;
  const out: WayResult[] = [];
  const add = (way: GuessWay, answer: Answer) => out.push({ way, used: way === (suggestedBy ?? t.category_source), ...answer });
  /** Ways that are listed only when they have something to say. */
  const addIfAny = (way: GuessWay, answer: Answer) => {
    if (answer.categoryId || way === (suggestedBy ?? t.category_source)) add(way, answer);
  };

  add("rule", picked(rule ? ruleCategory(db, rule) : null, "no_match"));
  const inflow = inflowCategory(db, t.amount, t.account_id);
  addIfAny("inflow", picked(inflow, "no_match"));
  const mixed = mixedRow(db, input);
  // For money coming in, what `categorize` reads is the payee's past income.
  const blank = !stated && isBlankCheck(description);
  const checked = blank ? sameCheck(ledger, "category_id", { id, accountId: t.account_id, amount: t.amount }) : null;
  const past = blank
    ? checked && categoryVisible(db, checked) ? { categoryId: checked } : null
    : (inflow ? incomeHistory(db, input, ids, id) : null) ?? merchantHistory(db, input, ids, id);
  add("history", mixed ? { categoryId: null, why: "mixed_store" } : picked(past?.categoryId ?? null, "no_history"));
  addIfAny("imported", picked(hint ? importedCategory(db, hint.key, hint.text) : null, "no_match"));
  add("similar", mixed ? { categoryId: null, why: "mixed_store" } : blank ? { categoryId: null, why: "no_match" } : similarAnswer(ledger, id, similarInput(input, ids)));
  add("model", picked(suggestion(db, id, "!="), wasAsked(db, id) ? "no_guess" : "not_asked"));
  addIfAny("order", picked(suggestion(db, id, "="), "no_suggestion"));
  return out;
}

function similarAnswer(ledger: Ledger, id: string, input: SimilarInput): Answer {
  const db = ledger.db;
  const e = similarModelWithout(ledger, id).explain(input, (c) => categoryVisible(db, c));
  if (!e.stopped) return { categoryId: e.categoryId, confidence: e.confidence, similarCount: e.similarCount };
  if (e.stopped === "no_match") return { categoryId: null, why: "no_match" };
  const { stopped, ...detail } = e;
  return { categoryId: null, why: stopped, detail };
}

/** Whether a model was asked about this row by the category guess job. A one-off Ask isn't kept. */
function wasAsked(db: Db, txId: string): boolean {
  return !!q.get(db, "SELECT 1 FROM ai_asked WHERE transaction_id = ? AND feature = 'categorize'", txId);
}

/** The category of the row's newest suggestion from a store order ("=") or from anyone else ("!="), whatever became of it. */
function suggestion(db: Db, txId: string, fromOrder: "=" | "!="): string | null {
  const p = q.get(db, `SELECT category_id FROM proposals WHERE transaction_id = ? AND kind = 'category' AND origin_kind ${fromOrder} 'order' ORDER BY created_at DESC, rowid DESC LIMIT 1`, txId);
  return p?.category_id && categoryVisible(db, p.category_id) ? p.category_id : null;
}

/** Whose suggestion put the row's category there: both kinds leave `category_source = 'model'`. */
function suggester(db: Db, t: Row): "model" | "order" {
  const p = q.get(
    db,
    `SELECT origin_kind FROM proposals WHERE transaction_id = ? AND kind = 'category' AND category_id = ?
      ORDER BY status IN ('open', 'accepted') DESC, created_at DESC, rowid DESC LIMIT 1`,
    t.id,
    t.category_id,
  );
  return p?.origin_kind === "order" ? "order" : "model";
}
