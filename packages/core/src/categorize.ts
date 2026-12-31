import { q, type Db, type Row } from "./db.ts";
import { categoryVisible, incomeIds, readyToAssignId } from "./categories.ts";
import { importedCategory, importedHint } from "./import-hints.ts";
import type { Ledger } from "./ledger.ts";
import { payeeChosenByUser, payeeWasLearned } from "./undo.ts";
import { hasOrderSuggestion } from "./retail-settle.ts";
import { hasAssistantSuggestion, keepsSuggestion, supersedeGuess } from "./guess-rank.ts";
import { similarModel, type SimilarInput, type SimilarModel } from "./similar.ts";
import { ATM_PAYEE, bankPayeeName, descriptionKey, isBlankCheck, payeeNameFromDescription, plainPayeeName } from "./payee.ts";
import { isHistorySource, notUndone } from "./history-records.ts";
import { isTracking } from "./txquery.ts";
import { namesBank, nearAmount, PayeeLookup, renamedSince, sameCheck } from "./payee-split.ts";
import { PayeeNames } from "./payee-names.ts";
import { CASH_TYPES, incomeFilter, trainingFilter } from "./training.ts";
import { mixedStore } from "./retail-stores.ts";

export interface CategoryGuess {
  categoryId: string | null;
  /** rule: the user's rule; inflow: money into an on-budget cash account, which goes to Ready to Assign; history: the payee's default (for money coming in, the income category the payee's past gives); imported: what the row's source called it, mapped by the user (import-categories.ts); similar: a statistical guess from the user's own approved rows (similar.ts); model: an assistant's proposal (proposals.ts), never produced by `categorize` itself */
  source: "rule" | "inflow" | "history" | "imported" | "similar" | "model" | null;
  confidence: number | null;
  /** source "similar": how many approved rows like this one back the guess */
  similarCount: number | null;
  /** payee name set by a rule, if any */
  payee: string | null;
  /** the rule that matched (whether it set the payee, the category or both), else null */
  ruleId: string | null;
}

/**
 * Guess in a fixed order: the user's rules; for an inflow to an on-budget cash account, the payee's past income
 * category, the source's own category when it maps to an income one, else Ready to Assign; for any other row, the payee's default category (see `payeeDefault`), then the source's own category when the user mapped it
 * (`imported`), then a guess from similar approved rows (`similar.ts`). A blank check (`isBlankCheck`) has no payee's
 * past and no similar rows: only checks of its amount (`sameCheck`) speak for it. A tracking-only account gets a rule's payee
 * and never a category.
 */
export function categorize(
  ledger: Ledger,
  input: { /** the row being guessed, so it is never its own evidence */ id?: string; description: string; key: string; payeeId: string | null; amount: number; accountId?: string | null; imported?: { key: string; text: string } | null; /** the description covers several payees: only this row's own has history */ onePayee?: boolean; /** `payeeId` is the bank's own payee for the row: its history comes first */ stated?: boolean; /** the bank's records say cash from an ATM; a row with an `id` is looked up instead */ atm?: boolean },
  similar?: SimilarModel,
  memo?: CategorizeMemo,
): CategoryGuess {
  const db = ledger.db;
  const tracking = !!input.accountId && isTracking(db, input.accountId);
  const rule = matchingRule(db, input.description, input.key);
  if (rule) {
    const category = tracking ? null : ruleCategory(db, rule);
    return { categoryId: category, source: category ? "rule" : null, confidence: category ? 1 : null, similarCount: null, payee: rule.set_payee ?? null, ruleId: rule.id };
  }

  if (tracking) return { categoryId: null, source: null, confidence: null, similarCount: null, payee: null, ruleId: null };

  const blank = !input.stated && isBlankCheck(input.description);
  const checked = blank ? checkPast(ledger, input, memo?.history) : null;

  const rta = inflowCategory(db, input.amount, input.accountId);
  if (rta) {
    const past = blank
      ? checked && checked.categoryId !== rta && incomeIds(db).has(checked.categoryId) ? checked : null
      : incomeHistory(db, input, merchantIds(db, input, memo?.names), undefined, memo?.history);
    if (past) return { categoryId: past.categoryId, source: "history", confidence: past.confidence, similarCount: null, payee: null, ruleId: null };
    const own = input.imported && importedCategory(db, input.imported.key, input.imported.text);
    if (own && own !== rta && incomeIds(db).has(own)) return { categoryId: own, source: "imported", confidence: 0.5, similarCount: null, payee: null, ruleId: null };
    return { categoryId: rta, source: "inflow", confidence: 1, similarCount: null, payee: null, ruleId: null };
  }

  // A charge from a store that sells all sorts says nothing about its category: neither its past nor rows like it do.
  const mixed = mixedRow(db, input);
  const ids = merchantIds(db, input, memo?.names);
  const d = blank ? checked : mixed ? null : merchantHistory(db, input, ids, undefined, memo?.history);
  if (d) return { categoryId: d.categoryId, source: "history", confidence: d.confidence, similarCount: null, payee: null, ruleId: null };

  // Then what the row's source called it, when the user mapped that name to a category.
  if (input.imported) {
    const id = importedCategory(db, input.imported.key, input.imported.text);
    if (id) return { categoryId: id, source: "imported", confidence: 0.5, similarCount: null, payee: null, ruleId: null };
  }

  if (mixed || blank) return { categoryId: null, source: null, confidence: null, similarCount: null, payee: null, ruleId: null };

  // Then rows like this one the user approved (naive Bayes over the description's words, payee, account and amount).
  const model = similar ?? similarModel(ledger);
  const g = model.guess(similarInput(input, ids), (id) => categoryVisible(db, id));
  if (g) return { categoryId: g.categoryId, source: "similar", confidence: g.confidence, similarCount: g.similarCount, payee: null, ruleId: null };
  return { categoryId: null, source: null, confidence: null, similarCount: null, payee: null, ruleId: null };
}

/**
 * What the past says about a check the bank says nothing about. "Check" stands for every such row, so its past says
 * nothing: checks of this amount speak (`sameCheck`), else the past of the payee the row was given, and only that one.
 */
export function checkPast(ledger: Ledger, input: PastInput & { id?: string }, memo?: HistoryMemo): { categoryId: string; confidence: number } | null {
  const db = ledger.db;
  const same = sameCheck(ledger, "category_id", input);
  if (same && categoryVisible(db, same)) return { categoryId: same, confidence: 1 };
  const name = input.payeeId ? payeeName(db, input.payeeId) : undefined;
  if (!name || isBlankCheck(name)) return null;
  const filter = input.amount > 0 && input.accountId && inflowIsIncome(db, input.accountId) ? incomeFilter : trainingFilter;
  return pastCategory(db, input, [input.payeeId!], input.id, memo, filter);
}

// One function for each way of guessing, shared by `categorize` and `compareGuesses` (compare-guesses.ts).

const payeeName = (db: Db, id: string) => q.get(db, "SELECT name FROM payees WHERE id = ?", id)?.name as string | undefined;

/**
 * Whether a row is a charge from a store that sells all sorts (`mixedStore`), by its description and payee. A
 * description the person split between payees covers several, so then only the row's own payee is judged.
 */
export function mixedRow(db: Db, row: { description: string; key: string; payeeId: string | null }): boolean {
  const split = !!q.get(db, "SELECT 1 FROM payee_aliases WHERE key = ? AND split_at IS NOT NULL", row.key);
  const name = (row.payeeId && payeeName(db, row.payeeId)) || "";
  return !!mixedStore(split ? name : `${row.description} ${row.key} ${name}`);
}

/** The first of the user's rules that matches. It ends the search even when it only names a payee. */
export function matchingRule(db: Db, description: string, key: string): Row | undefined {
  const upper = description.toUpperCase();
  return q.all(db, "SELECT * FROM rules ORDER BY priority DESC, created_at").find((rule) => {
    const pattern = String(rule.pattern).toUpperCase();
    return rule.match_type === "equals" ? key === descriptionKey(rule.pattern) : upper.includes(pattern) || key.includes(pattern);
  });
}

/** A rule pointing at a hidden category gives no category guess; the rule itself stays as it is. */
export function ruleCategory(db: Db, rule: Row): string | null {
  return rule.set_category_id && categoryVisible(db, rule.set_category_id) ? rule.set_category_id : null;
}

/** Ready to Assign, for money coming into an on-budget cash account. */
export function inflowCategory(db: Db, amount: number, accountId: string | null | undefined): string | null {
  return amount > 0 && accountId && inflowIsIncome(db, accountId) ? (readyToAssignId(db) ?? null) : null;
}

/**
 * The payees that stand for this merchant: the payee given (an alias), plus the payees gmoney named from this
 * description, today's readable name and the older style (the cleaned description itself), so a renamed name keeps
 * its past.
 */
export function merchantIds(db: Db, input: { description: string; key: string; payeeId: string | null; onePayee?: boolean }, names?: PayeeNames): string[] {
  const ids = new Set<string>(input.payeeId ? [input.payeeId] : []);
  if (!input.onePayee) {
    const readable = payeeNameFromDescription(input.description);
    const named = names ? names.ids(readable, input.key) : q.all(db, "SELECT id FROM payees WHERE name = ? COLLATE NOCASE OR UPPER(name) = ?", readable, input.key).map((p) => p.id as string);
    for (const id of named) ids.add(id);
  }
  return [...ids];
}

type HistoryMemo = Map<string, History>;

/**
 * What an import keeps for its batch, and a re-guess for its run, so many rows don't read the same tables each time: the payee names, and
 * `historyCategory` by payees. Whoever keeps one empties `history` when a row that may count toward a default changes.
 */
export interface CategorizeMemo {
  names: PayeeNames;
  history: HistoryMemo;
}

export const categorizeMemo = (db: Db): CategorizeMemo => ({ names: new PayeeNames(db), history: new Map() });

/**
 * The payees' rows that a guess may read. A payee named after a store that sells all sorts is left out: its past says
 * nothing about the next charge, and nothing about a row that isn't one of those (gas filed under the store's name).
 */
function historyRows(db: Db, payeeIds: string[], exceptId?: string, filter = trainingFilter): Counted[] {
  const ids = payeeIds.filter((id) => !mixedStore(payeeName(db, id) ?? ""));
  if (!ids.length) return [];
  const where = `t.payee_id IN (${ids.map(() => "?").join(", ")})${exceptId ? " AND t.id != ?" : ""}`;
  return countedHistory(db, where, exceptId ? [...ids, exceptId] : ids, filter);
}

/** The rows of some payees' past, and the default they give on their own. */
interface History {
  rows: Counted[];
  usual: { categoryId: string; confidence: number } | null;
}

/**
 * The category the payees' past gives a row of this amount. Its own default (`defaultOf`), unless the rows of the same
 * account and direction with a near amount say otherwise: two or more of them, or one of exactly this amount. When they
 * differ from the default, the last three of them have to agree. So one payee billed twice, for two things, keeps both.
 */
function categoryFor(db: Db, { rows, usual: all }: History, input: { amount: number; accountId?: string | null }): { categoryId: string; confidence: number } | null {
  const visible = (d: { categoryId: string; confidence: number } | null) => (d && categoryVisible(db, d.categoryId) ? d : null);
  const usual = visible(all);
  const near = rows.filter((r) => r.account_id === input.accountId && nearAmount(input.amount, r.amount));
  if (near.length < 2 && !near.some((r) => r.amount === input.amount)) return usual;
  const own = visible(defaultOf(near.map((r) => r.category_id)));
  if (!own || (own.categoryId !== usual?.categoryId && own.confidence < 1)) return usual;
  return own;
}

/** History for a row: the bank's own payee's when it has one (`stated`), else that of every payee in `ids`. */
export function merchantHistory(db: Db, input: PastInput, ids: string[], exceptId?: string, memo?: HistoryMemo): { categoryId: string; confidence: number } | null {
  return pastCategory(db, input, ids, exceptId, memo, trainingFilter);
}

/**
 * The income category the payees' past gives money coming in, by the rules of `merchantHistory`. Null when that is Ready
 * to Assign, which is what such a row gets anyway, and for a store that sells all sorts (its money back says nothing).
 */
export function incomeHistory(db: Db, input: PastInput & { description: string; key: string }, ids: string[], exceptId?: string, memo?: HistoryMemo): { categoryId: string; confidence: number } | null {
  if (mixedRow(db, input)) return null;
  const d = pastCategory(db, input, ids, exceptId, memo, incomeFilter);
  return d && d.categoryId !== readyToAssignId(db) ? d : null;
}

type PastInput = { id?: string; atm?: boolean; description?: string; payeeId: string | null; stated?: boolean; amount: number; accountId?: string | null };

function pastCategory(db: Db, input: PastInput, ids: string[], exceptId: string | undefined, memo: HistoryMemo | undefined, filter: typeof trainingFilter): { categoryId: string; confidence: number } | null {
  const of = (payeeIds: string[]) => {
    // Spending and income are two pasts of one payee; one memo holds both, so clearing it clears both.
    const key = (filter === incomeFilter ? "in:" : "") + payeeIds.join(",");
    let past = exceptId ? undefined : memo?.get(key);
    if (!past) {
      const rows = historyRows(db, payeeIds, exceptId, filter);
      past = { rows, usual: defaultOf(rows.map((r) => r.category_id)) };
      if (!exceptId) memo?.set(key, past);
    }
    return categoryFor(db, past, input);
  };
  const own = input.stated && input.payeeId ? of([input.payeeId]) : null;
  if (own) return own;
  // The wider past of all withdrawals only where the row's own payee has none.
  const atm = filter === trainingFilter ? atmPast(db, input, exceptId, memo) : null;
  if (atm) return (input.payeeId ? of([input.payeeId]) : null) ?? atm;
  return of(ids);
}

/**
 * For cash from an ATM: the past of every withdrawal the bank's records show to be one, whatever its payee. It speaks
 * when the row's own payee ("ATM Withdrawal", or what it was renamed to) has none: rows approved before their wording
 * was recognized keep a payee per machine.
 */
function atmPast(db: Db, input: PastInput, exceptId: string | undefined, memo: HistoryMemo | undefined): { categoryId: string; confidence: number } | null {
  if (input.amount >= 0) return null;
  const atm = input.atm || (!!input.description && bankPayeeName({ description: input.description, amount: input.amount }) === ATM_PAYEE) || (!!input.id && bankPayeeOf(db, input.id, input.amount) === ATM_PAYEE);
  if (!atm) return null;
  // A row whose description was renamed to another payee goes by that payee.
  if (input.payeeId && input.payeeId !== bankPayee(db, ATM_PAYEE).id) return null;
  let past = exceptId ? undefined : memo?.get("atm");
  if (!past) {
    const where = `t.amount < 0 AND t.id IN (SELECT transaction_id FROM imported_records WHERE (raw LIKE '%ATM%' OR description LIKE '%ATM%') AND transaction_id IS NOT NULL)${exceptId ? " AND t.id != ?" : ""}`;
    const rows = countedHistory(db, where, exceptId ? [exceptId] : []).filter((r) => bankPayeeOf(db, r.id, r.amount) === ATM_PAYEE);
    past = { rows, usual: defaultOf(rows.map((r) => r.category_id)) };
    if (!exceptId) memo?.set("atm", past);
  }
  return categoryFor(db, past, input);
}

/** What the similar-rows guesser reads about a row; `ids` are its `merchantIds`. */
export function similarInput(input: { description: string; payeeId: string | null; amount: number; accountId?: string | null }, ids: string[]): SimilarInput {
  return { text: input.description, payeeId: input.payeeId ?? ids[0] ?? null, accountId: input.accountId ?? null, amount: input.amount };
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
 * `exceptId` leaves one row out, for asking about that row without it counting as its own evidence.
 */
export function payeeDefault(db: Db, payeeIds: string[], exceptId?: string): { categoryId: string; confidence: number } | null {
  if (!payeeIds.length) return null;
  const where = `t.payee_id IN (${payeeIds.map(() => "?").join(", ")})${exceptId ? " AND t.id != ?" : ""}`;
  return defaultOf(countedHistory(db, where, exceptId ? [...payeeIds, exceptId] : payeeIds).map((r) => r.category_id));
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
  for (const [id, cats] of byPayee) if (!mixedStore(payeeName(db, id) ?? "")) out.set(id, defaultOf(cats)!.categoryId);
  return out;
}

interface Counted {
  payee_id: string;
  category_id: string;
  id: string;
  account_id: string;
  amount: number;
}

/** The rows that count toward a payee's default (see `payeeDefault`), oldest first. */
function countedHistory(db: Db, where: string, params: string[], filter = trainingFilter): Counted[] {
  return q.all(db, `SELECT t.id, t.payee_id, t.category_id, t.account_id, t.amount ${filter(where)} ORDER BY t.date, t.created_at, t.rowid`, ...params, ...CASH_TYPES) as unknown as Counted[];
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
 * Today's readable name for a row whose payee gmoney named the older way, straight from the cleaned description
 * ("Luna Taqueria 88" -> "Luna Taqueria"); null when the payee is anything else (a name the user gave, a match to
 * a longer existing name) or already clean.
 */
function cleanerName(ledger: Ledger, t: Row, key: string): string | null {
  const current = t.payee_id ? q.get(ledger.db, "SELECT name FROM payees WHERE id = ?", t.payee_id) : null;
  if (current && String(current.name).toUpperCase() !== key) return null;
  const name = plainPayeeName(t.bank_description);
  if (current && current.name === name) return null;
  return ledger.ensurePayee(name);
}

/** `bankPayeeName` for a row already imported: the newest of the bank's records that states one. */
export function bankPayeeOf(db: Db, txId: string, amount: number): string | null {
  for (const r of q.all(db, "SELECT source, description, raw FROM imported_records WHERE transaction_id = ? AND " + notUndone("imported_records") + " ORDER BY gone, pending, first_seen_at DESC, rowid DESC", txId)) {
    const name = isHistorySource(r.source) ? null : bankPayeeName({ description: r.description, amount, raw: r.raw == null ? null : JSON.parse(r.raw) });
    if (name) return name;
  }
  return null;
}

export function payeeIdByName(db: Db, name: string): string | null {
  return (q.get(db, "SELECT id FROM payees WHERE name = ? COLLATE NOCASE", name)?.id as string | undefined) ?? null;
}

/**
 * The key under which a rename of the bank's payee is learned, beside the descriptions in `payee_aliases`. The prefix
 * is in small letters, which no cleaned description has.
 */
export function bankAliasKey(name: string): string {
  return `bank:${name.toUpperCase()}`;
}

/** Remember that the bank's payee `name` means `payeeId`. */
export function learnBankPayee(ledger: Ledger, name: string, payeeId: string) {
  // A bank's own name stands for all it sends, so a rename of it is never learned (see `bankPayee`).
  if (namesBank(ledger.db, name)) return;
  const key = bankAliasKey(name);
  const now = q.get(ledger.db, "SELECT payee_id FROM payee_aliases WHERE key = ?", key);
  if (!now) ledger.insertRow("payee_aliases", { key, payee_id: payeeId, split_at: null }, "payee.alias_learned", {}, { pk: "key" });
  else if (now.payee_id !== payeeId) ledger.updateRow("payee_aliases", key, { payee_id: payeeId, split_at: null }, "payee.alias_learned", { pk: "key" });
}

/** What the bank's payee means here: the payee it was renamed to, else the one of that name (no id until there is one). */
export function bankPayee(db: Db, name: string): { id: string | null; name: string; renamed: boolean } {
  if (namesBank(db, name)) {
    const now = renamedSince(db, name);
    return { id: payeeIdByName(db, now), name: now, renamed: false };
  }
  const a = q.get(db, "SELECT p.id, p.name FROM payee_aliases a JOIN payees p ON p.id = a.payee_id WHERE a.key = ?", bankAliasKey(name));
  return a ? { id: a.id as string, name: a.name as string, renamed: true } : { id: payeeIdByName(db, name), name, renamed: false };
}

/**
 * Whether a re-guess may name this row from the bank's payee: cash from an ATM always; any other payee only on a row
 * that arrived under it, so rows stored before the bank's payee was used keep their names.
 */
function followsBank(db: Db, txId: string, name: string): boolean {
  return name === ATM_PAYEE || !!q.get(db, `SELECT 1 AS x FROM events WHERE entity_id = ? AND data LIKE '%"payee_by":"bank"%' LIMIT 1`, txId);
}

/**
 * Give the waiting ATM withdrawals their one payee, whenever they were imported. A row a person named or typed in, one whose
 * description they renamed and one a rule names stay as they are.
 */
export function nameAtmWithdrawals(ledger: Ledger): void {
  const db = ledger.db;
  const rows = q.all(
    db,
    `SELECT * FROM transactions t WHERE t.deleted = 0 AND t.approved = 0 AND t.manual = 0 AND t.is_starting_balance = 0 AND t.transfer_peer_id IS NULL
       AND t.bank_description IS NOT NULL
       AND t.id IN (SELECT transaction_id FROM imported_records WHERE (raw LIKE '%ATM%' OR description LIKE '%ATM%') AND transaction_id IS NOT NULL)`,
  );
  const ids = rows.filter((t) => {
    const name = bankPayeeOf(db, t.id, t.amount);
    if (name !== ATM_PAYEE) return false;
    // Cheapest first: after the first run nearly every row already has its name.
    const target = bankPayee(db, name).id;
    if (target && target === t.payee_id) return false;
    const key = descriptionKey(t.bank_description);
    return !q.get(db, "SELECT 1 AS x FROM payee_aliases WHERE key = ?", key) && !payeeChosenByUser(ledger, t.id) && !matchingRule(db, t.bank_description, key)?.set_payee;
  });
  if (ids.length) reguessWaiting(ledger, { onlyIds: new Set(ids.map((t) => t.id as string)) });
}

/**
 * After a new rule, a payee rename or a category the user picked, redo gmoney's guesses on the rows still waiting for review, so the user
 * doesn't fix the same thing again on every copy in the list. Approved rows are left alone, and so is anything
 * the user set by hand (a payee they typed, a category they picked, splits). A history or similar-rows guess that would
 * no longer be made is cleared, as is a model's guess on a store charge that could be anything (`mixedRow`); any other
 * guess is only replaced by another. Nothing is approved. `onlyKey` limits it to rows whose bank description cleans to that
 * key (a rename), `onlyPayeeId` to one payee's rows (a category picked for that payee), `onlyAccountId` to one account's
 * (it went on budget); `skipId` leaves out the row the user just edited. Returns how many rows changed.
 */
export function reguessWaiting(ledger: Ledger, opts: { onlyKey?: string; onlyPayeeId?: string; onlyAccountId?: string; onlyIds?: Set<string>; /** with `onlyKey`: also the rows the bank gives this payee */ orBank?: string; skipId?: string; /** told each row that changed, and whether its payee did */ changed?: (id: string, payeeMoved: boolean) => void } = {}): number {
  const db = ledger.db;
  const base = "SELECT * FROM transactions WHERE deleted = 0 AND approved = 0 AND is_starting_balance = 0 AND bank_description IS NOT NULL";
  const rows = (opts.onlyPayeeId ? q.all(db, `${base} AND payee_id = ?`, opts.onlyPayeeId) : q.all(db, base)).filter(
    (t) => t.id !== opts.skipId && (!opts.onlyAccountId || t.account_id === opts.onlyAccountId) && (!opts.onlyKey || descriptionKey(t.bank_description) === opts.onlyKey || (!!opts.orBank && bankPayeeOf(db, t.id, t.amount) === opts.orBank)) && (!opts.onlyIds || opts.onlyIds.has(t.id)),
  );
  if (!rows.length) return 0;
  let count = 0;
  const similar = similarModel(ledger);
  const payees = new PayeeLookup(ledger);
  // Rows of one payee share its history, read once rather than for each row.
  const memo = categorizeMemo(db);
  for (const t of rows) {
    const key = descriptionKey(t.bank_description);
    // The payee another app had for the row is the user's own choice too.
    const named = payeeChosenByUser(ledger, t.id);
    const lookup = { id: t.id, accountId: t.account_id, description: t.bank_description, date: t.date, amount: t.amount };
    const alias = payees.find(lookup);
    // A name learned for a bank's name, on a row it no longer reaches, goes back to the plain one.
    const unlearn = !alias && !named && !opts.onlyPayeeId && payees.heldBack(lookup) && payeeWasLearned(ledger, t.id);
    // The row's own payee counts too: one the user picked or merged into keeps its history. On a split description only
    // one payee's history is used, so a row that keeps its name is guessed from that name.
    // Picking a category refreshes the payee's other rows' categories; on a split description it must not rename them
    // (it follows bulk changes, which rename only their own rows).
    const keeps = !!alias?.split && (named || !!opts.onlyPayeeId);
    const read = alias || t.manual ? null : bankPayeeOf(db, t.id, t.amount);
    const stated = read && followsBank(db, t.id, read) ? read : null;
    const bank = stated && !named ? bankPayee(db, stated) : null;
    const payee = keeps ? t.payee_id : bank ? bank.id : (alias?.id ?? (unlearn ? null : t.payee_id) ?? null);
    const guess = categorize(ledger, { id: t.id, description: t.bank_description, key, payeeId: payee, amount: t.amount, accountId: t.account_id, imported: importedHint(db, t.id), onePayee: alias?.split, stated: !!stated }, similar, memo);
    const patch: Record<string, unknown> = {};
    const extra: Record<string, unknown> = {};

    if (!named && !keeps) {
      const payeeId = alias?.id ?? (guess.payee ? ledger.ensurePayee(guess.payee) : bank ? (bank.id ?? ledger.ensurePayee(bank.name)) : unlearn ? ledger.ensurePayee(renamedSince(db, payeeNameFromDescription(t.bank_description))) : cleanerName(ledger, t, key));
      if (payeeId && payeeId !== t.payee_id) {
        patch.payee_id = payeeId;
        extra.payee_by = alias ? alias.by : guess.payee ? "rule" : bank ? "bank" : "name";
        if (!alias && guess.payee) extra.rule_id = guess.ruleId;
      }
    }

    const hasSplits = q.get(db, "SELECT 1 AS x FROM splits WHERE transaction_id = ? LIMIT 1", t.id);
    const guessOnly = t.category_source !== "user" && t.category_source !== "system" && !t.transfer_peer_id && t.transfer_state !== "before_history" && !hasSplits && !hasOrderSuggestion(db, t.id);
    // Same as on import: something that reads like a transfer takes a category only from a rule.
    const category = t.transfer_like && guess.source !== "rule" ? null : guess.categoryId;
    // A similar-rows or imported guess never takes the place of an assistant's.
    const keepsModel = (guess.source === "similar" || guess.source === "imported") && t.category_source === "model";
    if (guessOnly && category && !keepsModel && (category !== t.category_id || guess.source !== t.category_source) && !keepsSuggestion(db, t, guess.source)) {
      // A rule takes the place of an assistant's suggestion, and any new guess that of gmoney's own model.
      if (t.category_source === "model") supersedeGuess(ledger, t.id);
      patch.category_id = category;
      patch.category_source = guess.source;
      patch.category_confidence = guess.confidence;
      if (guess.source === "rule") extra.rule_id = guess.ruleId;
      if (guess.source === "similar") extra.similar_count = guess.similarCount;
    }

    // A guess from the past that wouldn't be made now is taken back, and so is a model's own guess (never an outside
    // assistant's) for a store charge that could be anything, which it could only guess from the past.
    if (guessOnly && !category && !hasAssistantSuggestion(db, t)) {
      const mixed = mixedRow(db, { description: t.bank_description, key, payeeId: payee });
      // A rule that only names the payee ends the search without looking at the past, so the row keeps what it has.
      let stale = (t.category_source === "history" || t.category_source === "similar") && (!guess.ruleId || mixed);
      if (!stale && mixed && t.category_source === "model") {
        const own = q.all(db, "SELECT id FROM proposals WHERE transaction_id = ? AND kind = 'category' AND status = 'open' AND origin_kind = 'feature'", t.id);
        for (const p of own) ledger.updateRow("proposals", p.id, { status: "superseded", resolved_at: ledger.now() }, "proposal.superseded", { extra: { by: "guess" } });
        stale = own.length > 0;
      }
      if (stale) Object.assign(patch, { category_id: null, category_source: null, category_confidence: null });
    }

    if (Object.keys(patch).length) {
      ledger.updateRow("transactions", t.id, patch, "transaction.reguessed", { extra });
      // A category the user picked counts toward a payee's history before approval, so renaming its payee moves it.
      if (t.category_source === "user" && "payee_id" in patch) memo.history.clear();
      opts.changed?.(t.id, "payee_id" in patch);
      count++;
    }
  }
  return count;
}
