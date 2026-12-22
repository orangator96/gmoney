import { q, type Db, type Row } from "./db.ts";
import { categoryVisible, readyToAssignId } from "./categories.ts";
import { importedCategory, importedHint } from "./import-categories.ts";
import { payeeSetByUser, type Ledger } from "./ledger.ts";
import { similarModel, type SimilarModel } from "./similar.ts";
import { descriptionKey, payeeNameFromDescription } from "./payee.ts";
import { isTracking } from "./txquery.ts";

export interface CategoryGuess {
  categoryId: string | null;
  /** rule: the user's rule; inflow: money into an on-budget cash account, which goes to Ready to Assign; history: the payee's default; imported: what the row's source called it, mapped by the user (import-categories.ts); similar: a statistical guess from the user's own approved rows (similar.ts); model: an assistant's proposal (proposals.ts), never produced by `categorize` itself */
  source: "rule" | "inflow" | "history" | "imported" | "similar" | "model" | null;
  confidence: number | null;
  /** source "similar": how many approved rows like this one back the guess */
  similarCount: number | null;
  /** payee name set by a rule, if any */
  payee: string | null;
  /** the rule that matched (whether it set the payee, the category or both), else null */
  ruleId: string | null;
}

/** Accounts whose inflows are income to assign (YNAB's "checking inflows"), when they're on budget. */
const CASH_TYPES = new Set(["checking", "savings", "cash"]);

/**
 * Guess in a fixed order: the user's rules, then Ready to Assign for an inflow to an on-budget cash account,
 * then the payee's default category (see `payeeDefault`), then the source's own category when the user mapped it
 * (`imported`), then a guess from similar approved rows (`similar.ts`). A tracking-only account gets a rule's payee
 * and never a category.
 */
export function categorize(
  ledger: Ledger,
  input: { description: string; key: string; payeeId: string | null; amount: number; accountId?: string | null; imported?: { key: string; text: string } | null },
  similar?: SimilarModel,
): CategoryGuess {
  const db = ledger.db;
  const upper = input.description.toUpperCase();
  const tracking = !!input.accountId && isTracking(db, input.accountId);
  for (const rule of q.all(db, "SELECT * FROM rules ORDER BY priority DESC, created_at")) {
    const pattern = String(rule.pattern).toUpperCase();
    const hit = rule.match_type === "equals" ? input.key === descriptionKey(rule.pattern) : upper.includes(pattern) || input.key.includes(pattern);
    if (hit) {
      // A rule pointing at a hidden category gives no category guess; the rule itself stays as it is.
      const category = !tracking && rule.set_category_id && categoryVisible(db, rule.set_category_id) ? rule.set_category_id : null;
      return { categoryId: category, source: category ? "rule" : null, confidence: category ? 1 : null, similarCount: null, payee: rule.set_payee ?? null, ruleId: rule.id };
    }
  }

  if (tracking) return { categoryId: null, source: null, confidence: null, similarCount: null, payee: null, ruleId: null };

  if (input.amount > 0 && input.accountId && inflowIsIncome(db, input.accountId)) {
    const rta = readyToAssignId(db);
    if (rta) return { categoryId: rta, source: "inflow", confidence: 1, similarCount: null, payee: null, ruleId: null };
  }

  // The merchant's history: the payee given (an alias), plus the payees gmoney named from this description,
  // today's readable name and the older style (the cleaned description itself), so a renamed name keeps its past.
  const ids = new Set<string>(input.payeeId ? [input.payeeId] : []);
  for (const p of q.all(db, "SELECT id FROM payees WHERE name = ? COLLATE NOCASE OR UPPER(name) = ?", payeeNameFromDescription(input.description), input.key)) ids.add(p.id);
  const d = payeeDefault(db, [...ids]);
  if (d && categoryVisible(db, d.categoryId)) return { categoryId: d.categoryId, source: "history", confidence: d.confidence, similarCount: null, payee: null, ruleId: null };

  // Then what the row's source called it, when the user mapped that name to a category.
  if (input.imported) {
    const id = importedCategory(db, input.imported.key, input.imported.text);
    if (id) return { categoryId: id, source: "imported", confidence: 0.5, similarCount: null, payee: null, ruleId: null };
  }

  // Then rows like this one the user approved (naive Bayes over the description's words, payee, account and amount).
  const model = similar ?? similarModel(ledger);
  const g = model.guess(
    { text: input.description, payeeId: input.payeeId ?? [...ids][0] ?? null, accountId: input.accountId ?? null, amount: input.amount },
    (id) => categoryVisible(db, id),
  );
  if (g) return { categoryId: g.categoryId, source: "similar", confidence: g.confidence, similarCount: g.similarCount, payee: null, ruleId: null };
  return { categoryId: null, source: null, confidence: null, similarCount: null, payee: null, ruleId: null };
}

/** True when money coming into this account is income to assign: an on-budget checking, savings or cash account. */
export function inflowIsIncome(db: Db, accountId: string): boolean {
  const a = q.get(db, "SELECT type, on_budget FROM accounts WHERE id = ?", accountId);
  return !!a && !!a.on_budget && CASH_TYPES.has(String(a.type));
}

/**
 * A payee's default category, the way YNAB remembers one. Walking the payee's categorized history oldest first,
 * the default starts as the first row's category and moves only when 2 of the 3 most recent rows agree on a
 * different one, so one odd purchase doesn't move it, but a real change sticks after the second time.
 *
 * What counts: rows the user approved or categorized by hand (never gmoney's own unreviewed guesses), not
 * deleted, not split (a split has no one category), not transfers and not starting balances. Inflows to on-budget
 * cash accounts are left out too: they're Ready to Assign by default, not something the payee says about
 * spending. Confidence is the share of those last 3 rows that agree with the default. Null without history.
 */
export function payeeDefault(db: Db, payeeIds: string[]): { categoryId: string; confidence: number } | null {
  if (!payeeIds.length) return null;
  return defaultOf(countedHistory(db, `t.payee_id IN (${payeeIds.map(() => "?").join(", ")})`, payeeIds).map((r) => r.category_id));
}

/** Every payee's default at once (for the payee list): payee id to its default category. */
export function payeeDefaults(db: Db): Map<string, string> {
  const byPayee = new Map<string, string[]>();
  for (const r of countedHistory(db, "t.payee_id IS NOT NULL", [])) {
    const list = byPayee.get(r.payee_id) ?? [];
    list.push(r.category_id);
    byPayee.set(r.payee_id, list);
  }
  const out = new Map<string, string>();
  for (const [id, cats] of byPayee) out.set(id, defaultOf(cats)!.categoryId);
  return out;
}

/** The FROM and WHERE shared by everything that learns from the user's approved rows (payee defaults, the similar-rows guesser). */
export function trainingFilter(where: string): string {
  return `FROM transactions t JOIN accounts a ON a.id = t.account_id
     WHERE ${where} AND t.deleted = 0 AND t.category_id IS NOT NULL AND a.on_budget = 1
       AND (t.approved = 1 OR t.category_source = 'user')
       AND t.transfer_peer_id IS NULL AND t.is_starting_balance = 0
       AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id)
       AND NOT (t.amount > 0 AND a.type IN (${[...CASH_TYPES].map(() => "?").join(", ")}))`;
}

/** The rows that count toward a payee's default (see `payeeDefault`), oldest first. */
function countedHistory(db: Db, where: string, params: string[]): { payee_id: string; category_id: string }[] {
  return q.all(db, `SELECT t.payee_id, t.category_id ${trainingFilter(where)} ORDER BY t.date, t.created_at, t.rowid`, ...params, ...CASH_TYPES) as {
    payee_id: string;
    category_id: string;
  }[];
}

/** The most recent `limit` training rows, oldest first, with the text the similar-rows guesser reads. */
export function trainingRows(db: Db, limit: number): Row[] {
  const rows = q.all(
    db,
    `SELECT t.id, t.date, t.account_id, t.amount, t.category_id, t.payee_id, COALESCE(t.bank_description, (SELECT name FROM payees WHERE id = t.payee_id), '') AS text
     ${trainingFilter("1 = 1")} ORDER BY t.date DESC, t.created_at DESC, t.rowid DESC LIMIT ?`,
    ...CASH_TYPES,
    limit,
  );
  return rows.reverse();
}

/** The 2-of-3 walk over one payee's categories, oldest first. */
export function defaultOf(cats: string[]): { categoryId: string; confidence: number } | null {
  if (!cats.length) return null;
  let current = cats[0];
  for (let i = 1; i < cats.length; i++) {
    const last3 = cats.slice(Math.max(0, i - 2), i + 1);
    const moved = last3.find((c) => c !== current && last3.filter((x) => x === c).length >= 2);
    if (moved) current = moved;
  }
  const last3 = cats.slice(-3);
  return { categoryId: current, confidence: Math.round((last3.filter((c) => c === current).length / last3.length) * 100) / 100 };
}

/**
 * After a new rule, a payee rename or a category the user picked, redo gmoney's guesses on the rows still waiting for review, so the user
 * doesn't fix the same thing again on every copy in the list. Approved rows are left alone, and so is anything
 * the user set by hand (a payee they typed, a category they picked, splits). A guess is only replaced by another
 * guess, never cleared, and nothing is approved. `onlyKey` limits it to rows whose bank description cleans to that
 * key (a rename), `onlyPayeeId` to one payee's rows (a category picked for that payee), `onlyAccountId` to one account's
 * (it went on budget); `skipId` leaves out the row the user just edited. Returns how many rows changed.
 */
/**
 * Today's readable name for a row whose payee gmoney named the older way, straight from the cleaned description
 * ("Luna Taqueria 88" -> "Luna Taqueria"); null when the payee is anything else (a name the user gave, a match to
 * a longer existing name) or already clean.
 */
function cleanerName(ledger: Ledger, t: Row, key: string): string | null {
  const current = t.payee_id ? q.get(ledger.db, "SELECT name FROM payees WHERE id = ?", t.payee_id) : null;
  if (current && String(current.name).toUpperCase() !== key) return null;
  const name = payeeNameFromDescription(t.bank_description);
  if (current && current.name === name) return null;
  return ledger.ensurePayee(name);
}

export function reguessWaiting(ledger: Ledger, opts: { onlyKey?: string; onlyPayeeId?: string; onlyAccountId?: string; skipId?: string } = {}): number {
  const db = ledger.db;
  const base = "SELECT * FROM transactions WHERE deleted = 0 AND approved = 0 AND is_starting_balance = 0 AND bank_description IS NOT NULL";
  const rows = (opts.onlyPayeeId ? q.all(db, `${base} AND payee_id = ?`, opts.onlyPayeeId) : q.all(db, base)).filter(
    (t) => t.id !== opts.skipId && (!opts.onlyAccountId || t.account_id === opts.onlyAccountId) && (!opts.onlyKey || descriptionKey(t.bank_description) === opts.onlyKey),
  );
  if (!rows.length) return 0;
  let changed = 0;
  const similar = similarModel(ledger);
  for (const t of rows) {
    const key = descriptionKey(t.bank_description);
    const alias = ledger.findPayeeByAlias(t.bank_description);
    // The row's own payee counts too: one the user picked or merged into keeps its history.
    const guess = categorize(ledger, { description: t.bank_description, key, payeeId: alias?.id ?? t.payee_id ?? null, amount: t.amount, accountId: t.account_id, imported: importedHint(db, t.id) }, similar);
    const patch: Record<string, unknown> = {};
    const extra: Record<string, unknown> = {};

    if (!payeeSetByUser(ledger, t.id)) {
      const payeeId = alias?.id ?? (guess.payee ? ledger.ensurePayee(guess.payee) : cleanerName(ledger, t, key));
      if (payeeId && payeeId !== t.payee_id) {
        patch.payee_id = payeeId;
        extra.payee_by = alias ? "alias" : guess.payee ? "rule" : "name";
        if (!alias && guess.payee) extra.rule_id = guess.ruleId;
      }
    }

    const hasSplits = q.get(db, "SELECT 1 AS x FROM splits WHERE transaction_id = ? LIMIT 1", t.id);
    const guessOnly = t.category_source !== "user" && t.category_source !== "system" && !t.transfer_peer_id && !hasSplits;
    // Same as on import: something that reads like a transfer takes a category only from a rule.
    const category = t.transfer_like && guess.source !== "rule" ? null : guess.categoryId;
    // A similar-rows or imported guess never takes the place of an assistant's.
    const keepsModel = (guess.source === "similar" || guess.source === "imported") && t.category_source === "model";
    if (guessOnly && category && !keepsModel && (category !== t.category_id || guess.source !== t.category_source)) {
      // A rule or history guess takes the place of an assistant's: its open proposal is superseded.
      if (t.category_source === "model") {
        for (const p of q.all(db, "SELECT id FROM proposals WHERE transaction_id = ? AND kind = 'category' AND status = 'open'", t.id)) {
          ledger.updateRow("proposals", p.id, { status: "superseded", resolved_at: ledger.now() }, "proposal.superseded", { extra: { by: "guess" } });
        }
      }
      patch.category_id = category;
      patch.category_source = guess.source;
      patch.category_confidence = guess.confidence;
      if (guess.source === "rule") extra.rule_id = guess.ruleId;
      if (guess.source === "similar") extra.similar_count = guess.similarCount;
    }

    if (Object.keys(patch).length) {
      ledger.updateRow("transactions", t.id, patch, "transaction.reguessed", { extra });
      changed++;
    }
  }
  return changed;
}
