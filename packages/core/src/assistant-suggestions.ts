// What assistants suggested, read and applied in one place (docs/specs/2026-12-31-assistant-suggestions). The person
// applies them through the commands they'd use by hand, so those commands' refusals, events and undo hold. Applying
// never approves a row. Commands are run through `run`, since this file can't import commands.ts.
import { categoryPaths } from "./categories.ts";
import { basisOf, budgeted, madeCategory, madeNames, openCategorySet, parseSetParts, type CategorySetView } from "./category-changes.ts";
import { applyChange, changeLive, madeStale, parseChangeParts, type SplitPart } from "./changes.ts";
import { q, type Db, type Row } from "./db.ts";
import { accountState, fixAccounts, NOT_FIX_SQL, parseFixParts, runFix, type AccountOutcome } from "./fixes.ts";
import type { Ledger } from "./ledger.ts";
import { ANSWERABLE, refuseUnfilled, staleReason } from "./proposals.ts";
import { startingBalancesOnce } from "./starting-balance.ts";
import { CommandError, ConflictError, isFixKind, PROPOSAL_LIMITS, type Command } from "./types.ts";

type Run = (cmd: Command) => unknown;

/**
 * The order kinds are applied in. The category set comes after all of them. `add` stays before `duplicate` and `delete`:
 * its stale check reads the dates of rows of its amount, the starting balance's among them, which are put right only
 * after the last removal (`startingBalancesOnce`).
 */
const ORDER = ["cleared", "unlink", "link", "change", "category", "split", "add", "duplicate", "delete"];
/** The kinds that can change an account's figures. Working out what applying comes to starts from these. */
const MONEY = new Set(["cleared", "add", "duplicate", "delete"]);

/** An open suggestion left by an assistant (an MCP client or Ask Glen) that this list answers. */
const ASSISTANTS = `status = 'open' AND (origin_kind = 'mcp' OR (origin_kind = 'feature' AND origin_name = 'ask'))
  AND kind IN (${ORDER.map((k) => `'${k}'`).join(", ")})`;
const LISTED = `FROM proposals WHERE ${ASSISTANTS} AND ${ANSWERABLE}`;

/** A transaction as a suggestion shows it. */
export interface SuggestionRow {
  id: string;
  accountId: string;
  account: string;
  date: string;
  amount: number;
  payee: string | null;
  bankDescription: string | null;
  memo: string | null;
  categoryId: string | null;
  categoryPath: string | null;
  cleared: string;
  pending: boolean;
  approved: boolean;
}

/** The old or the new side of a suggestion; only what it would change is there. */
export interface SuggestionValues {
  payee?: string | null;
  categoryId?: string | null;
  categoryPath?: string | null;
  memo?: string | null;
  split?: { categoryId: string; categoryPath: string | null; amount: number; memo: string | null }[];
  cleared?: string;
}

export interface AssistantSuggestion {
  id: string;
  version: number;
  kind: string;
  reason: string | null;
  origin: { kind: string; name: string; model: string | null };
  /** Why it can't be applied, or null. */
  stale: string | null;
  accountIds: string[];
  /** The row acted on (for a duplicate, the one removed); null for an add. */
  row: SuggestionRow | null;
  /** duplicate: the row that stays. link and unlink: the other side. delete: the transfer's other side, which stays. */
  other: SuggestionRow | null;
  /** A duplicate linked pair's other sides, removed with `row` and staying with `other`. */
  rowPeer: SuggestionRow | null;
  otherPeer: SuggestionRow | null;
  add: { accountId: string; account: string; date: string; amount: number; payee: string; categoryId: string | null; categoryPath: string | null; memo: string | null } | null;
  from: SuggestionValues;
  to: SuggestionValues;
  /** The new category waits on this step of the set, numbered from 1; null once it exists. */
  made: { setId: string; step: number; name: string } | null;
}

export interface AssistantSuggestions {
  /** Oldest first. */
  suggestions: AssistantSuggestion[];
  /** The open set of category changes; null when one account is asked about. */
  categories: CategorySetView | null;
}

export interface SuggestionsChoice {
  /** Suggestions not to apply. */
  leaveOut?: string[];
  /** Steps of the category set not to apply, numbered from 1. */
  leaveOutSteps?: number[];
  accountId?: string | null;
}

export interface SuggestionsOutcome {
  /** Every account that a suggestion able to change its figures touches, now and with the chosen ones applied. */
  accounts: AccountOutcome[];
  /** When the set of category changes is listed and something is budgeted. */
  toDistribute: { now: number; after: number } | null;
  refused: { id: string; reason: string }[];
}

export interface ApplySuggestionsResult {
  applied: number;
  leftOut: { id: string; reason: string }[];
  categorizedPayees: string[];
}

const list = (db: Db) => q.all(db, `SELECT * ${LISTED} ORDER BY created_at, rowid`);

/** For `reviewCounts`: the suggestions listed, and each step of the category set. */
export const assistantCount = (db: Db): number =>
  (q.get(db, `SELECT COUNT(*) AS n ${LISTED}`)!.n as number) + parseSetParts(openCategorySet(db)?.parts).steps.length;

/** How many listed suggestions touch each account. */
export function assistantCountByAccount(db: Db): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (id: string, n: number) => counts.set(id, (counts.get(id) ?? 0) + n);
  // There can be thousands, so those about one row are counted at once; fixes say their accounts themselves.
  for (const r of q.all(db, `SELECT t.account_id AS id, COUNT(*) AS n FROM transactions t JOIN (SELECT transaction_id AS tx ${LISTED} AND ${NOT_FIX_SQL}) p ON t.id = p.tx GROUP BY t.account_id`)) add(r.id as string, r.n as number);
  for (const p of q.all(db, `SELECT * ${LISTED} AND NOT (${NOT_FIX_SQL})`)) for (const id of fixAccounts(db, p)) add(id, 1);
  return counts;
}

/** The accounts a suggestion touches. */
function accountsOf(db: Db, p: Row): string[] {
  if (isFixKind(p.kind)) return fixAccounts(db, p);
  const id = q.get(db, "SELECT account_id FROM transactions WHERE id = ?", p.transaction_id)?.account_id as string | undefined;
  return id ? [id] : [];
}

function listed(db: Db, accountId: string | null | undefined) {
  if (accountId && !q.get(db, "SELECT 1 FROM accounts WHERE id = ?", accountId)) throw new CommandError("There's no account with that id.", "not_found");
  return list(db)
    .map((p) => ({ p, accountIds: accountsOf(db, p) }))
    .filter((x) => !accountId || x.accountIds.includes(accountId));
}

const jsonParts = (s: unknown): SplitPart[] => {
  try {
    const v = JSON.parse(String(s ?? "[]"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** The open suggestions, each with its rows and what it would change. Read only. */
export function assistantSuggestions(ledger: Ledger, accountId?: string | null): AssistantSuggestions {
  const db = ledger.db;
  const found = listed(db, accountId);
  const paths = categoryPaths(db);
  const path = (id: string | null) => (id ? (paths.get(id) ?? null) : null);
  const payeeName = (id: string | null) => (id ? ((q.get(db, "SELECT name FROM payees WHERE id = ?", id)?.name as string | undefined) ?? null) : null);
  const accounts = new Map(q.all(db, "SELECT id, name FROM accounts").map((a) => [a.id as string, a.name as string]));

  // Every row named, read at once: there can be thousands.
  const ids = found.flatMap(({ p }) => [p.transaction_id, p.other_transaction_id, ...(isFixKind(p.kind) ? parseFixParts(p.parts).rows.flatMap((r) => [r.id, r.peer]) : [])]);
  const rows = new Map(
    q
      .all(
        db,
        `SELECT t.id, t.account_id, t.date, t.amount, y.name AS payee, t.bank_description, t.memo, t.category_id, t.cleared, t.pending, t.approved
           FROM transactions t LEFT JOIN payees y ON y.id = t.payee_id WHERE t.id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(ids.filter(Boolean)),
      )
      .map((t): [string, SuggestionRow] => [
        t.id as string,
        {
          id: t.id as string,
          accountId: t.account_id as string,
          account: accounts.get(t.account_id as string) ?? "",
          date: t.date as string,
          amount: t.amount as number,
          payee: (t.payee as string | null) ?? null,
          bankDescription: (t.bank_description as string | null) ?? null,
          memo: (t.memo as string | null) ?? null,
          categoryId: (t.category_id as string | null) ?? null,
          categoryPath: path(t.category_id as string | null),
          cleared: t.cleared as string,
          pending: !!t.pending,
          approved: !!t.approved,
        },
      ]),
  );
  const row = (id: unknown) => rows.get(id as string) ?? null;
  const splitOf = (split: SplitPart[]) => split.map((x) => ({ categoryId: x.category_id, categoryPath: path(x.category_id), amount: x.amount, memo: x.memo ?? null }));
  const category = (id: string | null) => ({ categoryId: id, categoryPath: path(id) });
  /** A waiting row's old category is what the guess replaced. */
  const before = (p: Row): string | null => {
    const e = q.get(db, "SELECT data FROM events WHERE entity_id = ? AND type = 'transaction.suggested' AND json_extract(data, '$.proposal_id') = ? ORDER BY seq DESC LIMIT 1", p.transaction_id, p.id);
    return e?.data ? (JSON.parse(e.data as string).undo?.before?.category_id ?? null) : null;
  };

  const suggestions = found.map(({ p, accountIds }): AssistantSuggestion => {
    const fix = isFixKind(p.kind) ? parseFixParts(p.parts) : null;
    let from: SuggestionValues = {};
    let to: SuggestionValues = {};
    let made: AssistantSuggestion["made"] = null;
    if (p.kind === "category") {
      from = category(before(p));
      to = category(p.category_id as string);
    } else if (p.kind === "split") {
      from = category(null);
      to = { split: splitOf(jsonParts(p.parts)) };
    } else if (p.kind === "change") {
      const parts = parseChangeParts(p.parts);
      if (p.name) {
        from.payee = payeeName(parts.payee_id);
        to.payee = p.name as string;
      }
      if (p.category_id) {
        Object.assign(from, category(parts.category_id));
        Object.assign(to, category(p.category_id as string));
      }
      if (parts.made) {
        const found = madeCategory(db, parts.made);
        const names = madeNames(db, parts.made);
        Object.assign(from, category(parts.category_id));
        Object.assign(to, found && "id" in found ? category(found.id) : { categoryId: null, categoryPath: names.path });
        if (!found || "waiting" in found) made = { setId: parts.made.set, step: parts.made.step, name: names.name };
      }
      if (parts.memo) {
        from.memo = parts.memo.from;
        to.memo = parts.memo.to;
      }
      if (parts.split) {
        Object.assign(from, category(parts.category_id));
        to.split = splitOf(parts.split);
      }
    } else if (p.kind === "cleared") {
      from = { cleared: fix!.to ? "cleared" : "uncleared" };
      to = { cleared: fix!.to ?? "cleared" };
    }
    const paired = p.kind === "duplicate" && fix!.rows.length === 4;
    const add = fix?.add;
    return {
      id: p.id as string,
      version: p.version as number,
      kind: p.kind as string,
      reason: (p.reason as string | null) ?? null,
      origin: { kind: p.origin_kind as string, name: p.origin_name as string, model: (p.origin_model as string | null) ?? null },
      stale: staleReason(ledger, p),
      accountIds,
      row: row(p.transaction_id),
      other: row(p.kind === "delete" ? fix!.rows[0]?.peer : p.other_transaction_id),
      rowPeer: paired ? row(fix!.rows[2]!.id) : null,
      otherPeer: paired ? row(fix!.rows[3]!.id) : null,
      add: add ? { ...add, account: accounts.get(add.accountId) ?? "", payee: p.name as string, ...category((p.category_id as string | null) ?? null) } : null,
      from,
      to,
      made,
    };
  });
  return { suggestions, categories: accountId ? null : ledger.categoryChanges() };
}

const inOrder = (found: Row[]) => found.map((p, i) => ({ p, i })).sort((a, b) => ORDER.indexOf(a.p.kind) - ORDER.indexOf(b.p.kind) || a.i - b.i).map((x) => x.p);

/** One suggestion, by the commands the person would use. Returns the payees whose rows it gave a category. */
function runSuggestion(ledger: Ledger, p: Row, run: Run): string[] {
  const db = ledger.db;
  const id = p.transaction_id as string;
  const version = () => q.get(db, "SELECT version FROM transactions WHERE id = ?", id)!.version as number;
  const payee = (rowId: unknown) => (q.get(db, "SELECT payee_id FROM transactions WHERE id = ?", rowId)?.payee_id as string | null | undefined) ?? null;
  let filed: string | null = null;
  if (p.kind === "category") {
    // Never `acceptProposal` or `approve`: agreeing with the category doesn't say the person is done with the row.
    run({ type: "categorize", id, version: version(), categoryId: p.category_id as string });
    filed = payee(id);
  } else if (p.kind === "split") {
    refuseUnfilled(p);
    run({ type: "split", id, version: version(), splits: jsonParts(p.parts).map((x) => ({ categoryId: x.category_id, amount: x.amount, ...(x.memo ? { memo: x.memo } : {}) })) });
  } else if (p.kind === "change") {
    applyChange(ledger, p, run);
    if (p.category_id || parseChangeParts(p.parts).made) filed = payee(id);
  } else {
    runFix(db, p, run, { waiting: true });
    if (p.kind === "add" && p.category_id) filed = payee(q.get(db, "SELECT id FROM transactions ORDER BY rowid DESC LIMIT 1")!.id);
  }
  if (q.get(db, "SELECT status FROM proposals WHERE id = ?", p.id)?.status === "open") {
    ledger.updateRow("proposals", p.id as string, { status: "accepted", resolved_at: ledger.now() }, "proposal.accepted");
  }
  return filed ? [filed] : [];
}

/**
 * Each suggestion in turn, each on what the ones before it left and kept or taken back on its own. What no longer fits
 * is reported; any other error goes up and stops everything.
 */
function runEach(ledger: Ledger, chosen: Row[], run: Run, stale = (p: Row) => staleReason(ledger, p)) {
  let applied = 0;
  const leftOut: ApplySuggestionsResult["leftOut"] = [];
  const payees = new Set<string>();
  // Each account's starting balance is worked out when this returns, so what reads totals or the category set comes after.
  startingBalancesOnce(ledger, (mark) => {
    for (const { id } of inOrder(chosen)) {
      const p = q.get(ledger.db, "SELECT * FROM proposals WHERE id = ?", id);
      const why = !p || p.status !== "open" ? "another change here settled it" : stale(p);
      if (why) {
        leftOut.push({ id: id as string, reason: why });
        continue;
      }
      const back = mark();
      try {
        for (const x of ledger.attempt(() => runSuggestion(ledger, p!, run))) payees.add(x);
        applied++;
      } catch (e) {
        back();
        if (!(e instanceof CommandError)) throw e;
        leftOut.push({ id: id as string, reason: e.message });
      }
    }
  });
  return { applied, leftOut, payees };
}

/** Waits for a category that a set creates, so it is applied after the set. */
const needsSet = (p: Row) => p.kind === "change" && !!parseChangeParts(p.parts).made;

/**
 * Those rows are checked against their own row before the set runs, which may move the category they are filed under
 * now, and against the set after it. Returns what runs them, to call once the set has run.
 */
function rowsAfterSet(ledger: Ledger, chosen: Row[], run: Run) {
  const held: Row[] = [];
  const changed: ApplySuggestionsResult["leftOut"] = [];
  for (const p of chosen.filter(needsSet)) {
    if (changeLive(ledger.db, p.id as string)) held.push(p);
    else changed.push({ id: p.id as string, reason: "the transaction changed" });
  }
  return () => {
    const done = runEach(ledger, held, run, (p) => madeStale(ledger.db, p) ?? (madeWaits(ledger.db, p) ? `Needs ${madeNames(ledger.db, parseChangeParts(p.parts).made!).name}` : null));
    return { ...done, leftOut: [...changed, ...done.leftOut] };
  };
}

/** The set it waits on wasn't applied. */
const madeWaits = (db: Db, p: Row) => {
  const found = madeCategory(db, parseChangeParts(p.parts).made!);
  return !!found && "waiting" in found;
};

/** The category set, whole or not at all. The basis is the caller's to check, before anything is written. */
function runSet(ledger: Ledger, id: string, leaveOut: number[], run: Run): { applied: number } | { reason: string } {
  const version = q.get(ledger.db, "SELECT version FROM proposals WHERE id = ?", id)!.version as number;
  try {
    return ledger.attempt(() => run({ type: "applyCategoryChanges", id, version, basis: basisOf(ledger.db), leaveOut }) as { applied: number });
  } catch (e) {
    if (e instanceof ConflictError) return { reason: "the category changes no longer fit" };
    if (e instanceof CommandError) return { reason: e.message };
    throw e;
  }
}

/** The rows a suggestion names, the other sides of their transfers among them. */
function rowsOf(p: Row): string[] {
  const seen = isFixKind(p.kind) ? parseFixParts(p.parts).rows.flatMap((r) => [r.id, r.peer]) : [];
  return [p.transaction_id, p.other_transaction_id, ...seen].filter((id): id is string => typeof id === "string");
}

/** Whether it can move To distribute: it changes what an approved row is filed under. */
const refiles = (p: Row) => p.kind === "link" || p.kind === "unlink" || (p.kind === "change" && (!!p.category_id || !!parseChangeParts(p.parts).split || needsSet(p)));

/**
 * The suggestions that move money (with `budget`, To distribute too) and every other one tied to them by a shared row,
 * directly or through others. Apply runs those in the same pass, so one of them can put a removal or a mark out of date.
 */
function tiedToMoney(ticked: Row[], budget: boolean): Row[] {
  const named = new Map<string, Row[]>();
  for (const p of ticked) for (const id of rowsOf(p)) named.set(id, [...(named.get(id) ?? []), p]);
  // With a row that waits for a new category goes whatever Apply runs on that row before it.
  const tied = new Set(ticked.filter((p) => MONEY.has(p.kind as string) || needsSet(p) || (budget && refiles(p))));
  // A set is walked as it grows, so what is added is followed too.
  for (const p of tied) for (const id of rowsOf(p)) for (const other of named.get(id)!) tied.add(other);
  return ticked.filter((p) => tied.has(p));
}

/** What applying comes to: the accounts' figures and To distribute, from doing it in a dry run. */
export function suggestionsOutcome(ledger: Ledger, opts: SuggestionsChoice, run: Run): SuggestionsOutcome {
  const db = ledger.db;
  const leaveOut = new Set(opts.leaveOut ?? []);
  // What can be ticked: Apply isn't sent what is out of date.
  const usable = listed(db, opts.accountId).filter(({ p }) => !staleReason(ledger, p));
  const money = usable.filter(({ p }) => MONEY.has(p.kind as string));
  const ticked = usable.map((x) => x.p).filter((p) => !leaveOut.has(p.id as string));
  const set = opts.accountId ? undefined : openCategorySet(db);
  const steps = parseSetParts(set?.parts).steps.length;
  const leaveOutSteps = opts.leaveOutSteps ?? [];
  const today = ledger.now().slice(0, 10);
  const touched = [...new Set(money.flatMap((x) => x.accountIds))];
  const state = () => new Map(touched.map((id) => [id, accountState(db, id)]));
  let now = state();
  let after = now;
  let toDistribute: SuggestionsOutcome["toDistribute"] = null;
  let refused: SuggestionsOutcome["refused"] = [];
  ledger.transaction(
    () => {
      // Before anything is applied.
      const before = set ? budgeted(db, today) : null;
      // To distribute is only said with a set, and only when something is budgeted.
      const tied = tiedToMoney(ticked, before !== null);
      refused = runEach(ledger, tied.filter((p) => !needsSet(p)), run).leftOut;
      // Rows that wait for a new category all run, moving money or not, so that each one refused is said.
      const later = rowsAfterSet(ledger, ticked, run);
      if (set) {
        if (new Set(leaveOutSteps.filter((n) => Number.isInteger(n) && n >= 1 && n <= steps)).size < steps) {
          const done = runSet(ledger, set.id as string, leaveOutSteps, run);
          if ("reason" in done) refused.push({ id: set.id as string, reason: done.reason });
        }
      }
      refused = [...refused, ...later().leftOut];
      if (set && before !== null) toDistribute = { now: before, after: budgeted(db, today) ?? before };
      after = state();
    },
    { dryRun: true },
  );
  return {
    accounts: touched.map((id) => ({
      accountId: id,
      name: now.get(id)!.name,
      now: { total: now.get(id)!.total, check: now.get(id)!.check },
      after: { total: after.get(id)!.total, check: after.get(id)!.check },
    })),
    toDistribute,
    refused,
  };
}

/** The most that can be listed: every assistant's room and Ask Glen's. */
const ITEMS_MAX = PROPOSAL_LIMITS.openPerHousehold + PROPOSAL_LIMITS.openPerFeature;

/** The person applies what they were shown, in this one action. */
export function applySuggestions(ledger: Ledger, cmd: Extract<Command, { type: "applySuggestions" }>, run: Run): ApplySuggestionsResult {
  const db = ledger.db;
  const items = cmd.items;
  const set = cmd.categories;
  if (!Array.isArray(items) || items.length > ITEMS_MAX || items.some((x) => typeof x?.id !== "string" || !Number.isInteger(x.version)) || (!items.length && !set)) {
    throw new CommandError("Choose the suggestions to apply.");
  }
  if (set !== undefined && (typeof set?.id !== "string" || typeof set.basis !== "string" || !Number.isInteger(set.version) || !Array.isArray(set.leaveOut))) {
    throw new CommandError("Choose the category changes to apply.");
  }
  if (new Set(items.map((x) => x.id)).size !== items.length) throw new CommandError("The same suggestion is listed twice.");

  // All versions are read before anything is written: applying one raises the versions of others, which isn't someone
  // else's change.
  const leftOut: ApplySuggestionsResult["leftOut"] = [];
  const chosen: Row[] = [];
  const open = new Map(list(db).map((p) => [p.id as string, p]));
  for (const { id, version } of items) {
    const p = open.get(id);
    if (!p) leftOut.push({ id, reason: "it isn't waiting any more" });
    else if (p.version !== version) leftOut.push({ id, reason: "it changed since it was listed" });
    else chosen.push(p);
  }
  let setFits = false;
  if (set) {
    const p = openCategorySet(db);
    setFits = p?.id === set.id && p.version === set.version && basisOf(db) === set.basis;
    if (!setFits) leftOut.push({ id: set.id, reason: "the categories changed since they were listed" });
  }

  const done = runEach(ledger, chosen.filter((p) => !needsSet(p)), run);
  leftOut.push(...done.leftOut);
  let applied = done.applied;
  const later = rowsAfterSet(ledger, chosen, run);
  if (setFits) {
    const went = runSet(ledger, set!.id, set!.leaveOut, run);
    if ("reason" in went) leftOut.push({ id: set!.id, reason: went.reason });
    else applied += went.applied;
  }
  const last = later();
  leftOut.push(...last.leftOut);
  applied += last.applied;
  if (!applied) throw new ConflictError({ leftOut });
  return { applied, leftOut, categorizedPayees: [...new Set([...done.payees, ...last.payees])] };
}
