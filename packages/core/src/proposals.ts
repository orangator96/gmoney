import { isWaiting } from "./transfer-wait.ts";
import { createHash } from "node:crypto";
import { q, type Db, type Row } from "./db.ts";
import { categoryPaths, categoryVisible, listCategories } from "./categories.ts";
import type { Ledger } from "./ledger.ts";
import { dismissOrderSuggestion, settleRetail } from "./retail-settle.ts";
import { descriptionKey } from "./payee.ts";
import { isTracking, TRACKING_NO_CATEGORY } from "./txquery.ts";
import { applyChange, changeKey, changeLive, parseChangeParts, planChange, staleChange, type ChangeItem, type ChangeParts, type SplitPart } from "./changes.ts";
import { reguessWaiting } from "./categorize.ts";
import { madeSuggestion, REPLACEABLE_GUESSES } from "./guess-rank.ts";
import { fixKey, inAnotherFix, NOT_FIX_SQL, parseFixParts, planFix, planRow, staleFix } from "./fixes.ts";
import { eventStands } from "./undo.ts";
import { createByRef, describeSet, madeNames, openCategorySet, parseSetParts, planCategorySet } from "./category-changes.ts";
import { mergePayees } from "./payee-merge.ts";
import { CommandError, ConflictError, PROPOSAL_LIMITS, isFixKind, waitsElsewhere, type Command, type FixItem, type ProposalItem, type ProposalOrigin, type ProposalResult, type ProposalSkipCode } from "./types.ts";

/**
 * Proposals: what an assistant (an MCP client, or one of gmoney's own AI features) suggests, and the user decides.
 * A category proposal is also written onto the row as a guess (`category_source = 'model'`), so it waits in To review
 * like a rule or history guess; a split lives only in the `proposals` table until accepted. Nothing here changes a
 * user-owned field on its own: accepting is the user's command, and it is one undoable action. Every write goes
 * through insertRow/updateRow so undo can reverse it.
 */

const MAX_CENTS = 100_000_000_000;

/** Trimmed, control and invisible characters turned into spaces, whitespace collapsed, capped. Never trusted as markup. */
export const cleanProposalText = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

const skip = (code: ProposalSkipCode, message: string): ProposalResult => ({ status: "skipped", code, message });

/** A host's way to propose: runs `proposeSuggestions` on the live ledger so browsers hear about it. */
export function proposer(ledger: Ledger, defaultActor = "user") {
  return (origin: ProposalOrigin, items: ProposalItem[], actor?: string): ProposalResult[] => {
    // What a command would refuse in a fix is found by a dry run, which can't be made inside the command that writes the
    // suggestions, so it happens first. Items past the limit of a call are left to be refused for that.
    const refused = (Array.isArray(items) ? items : []).map((item, i) => {
      if (i >= PROPOSAL_LIMITS.itemsPerCall) return null;
      if (item?.kind === "categories") return ledger.categorySetRefusal(item);
      return isFixKind(item?.kind) ? ledger.fixRefusal(item as FixItem) : null;
    });
    const results: ProposalResult[] = refused.map((r, i) => r ?? (i < PROPOSAL_LIMITS.itemsPerCall ? undefined : limitResult())) as ProposalResult[];
    const sent = items.map((item, i) => ({ item, i })).filter(({ i }) => !results[i]);
    const made = sent.length ? (ledger.execute({ type: "proposeSuggestions", origin, items: sent.map((s) => s.item) }, actor ?? defaultActor).result as ProposalResult[]) : [];
    sent.forEach(({ i }, n) => (results[i] = made[n]!));
    return results;
  };
}

const limitResult = () => skip("limit_reached", `Only ${PROPOSAL_LIMITS.itemsPerCall} suggestions are taken in one call.`);

/** One fix: the same checks as `planFix`, then whether it may be left open. */
function proposeFix(ledger: Ledger, origin: CleanOrigin, item: FixItem): ProposalResult {
  const db = ledger.db;
  const planned = planFix(ledger, item);
  if ("code" in planned) return skip(planned.code, planned.message);
  const { plan } = planned;
  const key = fixKey(plan);
  const same = q.get(db, "SELECT id FROM proposals WHERE dedupe_key = ? AND status = 'open'", key);
  if (same && !staleFix(db, q.get(db, "SELECT * FROM proposals WHERE id = ?", same.id)!)) return { status: "already_suggested", id: same.id as string };
  if (q.get(db, "SELECT 1 FROM proposals WHERE dedupe_key = ? AND status = 'dismissed' LIMIT 1", key)) return skip("dismissed_before", "The user dismissed this fix.");
  if (inAnotherFix(db, plan)) return skip("in_another_fix", "A transaction of this is in another fix that is still open. Suggest it again once that one is applied.");
  if (overLimit(ledger, origin, false)) return skip("limit_reached", LIMIT_MESSAGE);

  const now = ledger.now();
  // The same fix, out of date: the new one takes its place.
  if (same) ledger.updateRow("proposals", same.id as string, { status: "superseded", resolved_at: now }, "proposal.superseded", { extra: { by: "newer" } });
  const id = ledger.id();
  const stamp = { origin_kind: origin.kind, origin_name: origin.name, origin_model: origin.model, ai_call_id: origin.aiCallId };
  ledger.insertRow(
    "proposals",
    { id, status: "open", ...planRow(plan), reason: plan.reason, dedupe_key: key, ...stamp, created_at: now, updated_at: now },
    "proposal.created",
    { kind: plan.kind, ...(plan.transactionId ? { transaction_id: plan.transactionId } : {}), ...stamp },
  );
  return { status: "created", id };
}

/** Creates what can be created, item by item; an item that can't be is skipped with a reason, never an error. */
export function proposeItems(ledger: Ledger, originIn: ProposalOrigin, items: ProposalItem[]): ProposalResult[] {
  if (!Array.isArray(items)) throw new CommandError("Send a list of suggestions");
  const origin = {
    kind: originIn?.kind === "feature" ? ("feature" as const) : ("mcp" as const),
    name: cleanProposalText(originIn?.name, PROPOSAL_LIMITS.nameMax) || "An assistant",
    model: cleanProposalText(originIn?.model, PROPOSAL_LIMITS.nameMax) || null,
    aiCallId: typeof originIn?.aiCallId === "string" ? originIn.aiCallId.slice(0, 80) : null,
  };
  return items.map((item, i) =>
    i >= PROPOSAL_LIMITS.itemsPerCall ? limitResult() : proposeOne(ledger, origin, item),
  );
}

type CleanOrigin = { kind: "mcp" | "feature" | "order"; name: string; model: string | null; aiCallId: string | null };

function proposeOne(ledger: Ledger, origin: CleanOrigin, item: ProposalItem): ProposalResult {
  const db = ledger.db;
  if (item?.kind === "rule") return proposeRule(ledger, origin, item);
  if (item && isFixKind(item.kind)) return proposeFix(ledger, origin, item as FixItem);
  if (item?.kind === "change") return proposeChange(ledger, origin, item);
  if (item?.kind === "categories") return proposeCategorySet(ledger, origin, item);
  if (!item || (item.kind !== "category" && item.kind !== "split") || typeof item.transactionId !== "string") return skip("invalid", "That suggestion isn't a category, a split or a rule.");
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", item.transactionId);
  if (!t) return skip("not_found", "There's no transaction with that id.");
  const never = closedToSuggestions(db, t);
  if (never) return never;

  // The payload, checked and normalized, and the key that makes an identical repeat a no-op.
  let categoryId: string | null = null;
  let parts: { category_id: string; amount: number; memo: string | null }[] | null = null;
  let payload: string;
  const reason = cleanProposalText(item.reason, PROPOSAL_LIMITS.reasonMax) || null;
  let confidence: number | null = null;
  if (item.kind === "category") {
    if (typeof item.categoryId !== "string" || !categoryVisible(db, item.categoryId)) return skip("bad_category", "That category doesn't exist or is hidden.");
    categoryId = item.categoryId;
    if (typeof item.confidence === "number" && Number.isFinite(item.confidence)) confidence = Math.round(Math.min(1, Math.max(0, item.confidence)) * 100) / 100;
    payload = categoryId;
  } else {
    const read = readSplit(db, item.parts);
    if (!Array.isArray(read)) return read;
    parts = read;
    const sum = parts.reduce((s, p) => s + p.amount, 0);
    if (sum !== t.amount) return skip("bad_parts", `The parts add up to ${sum} cents, not ${t.amount}.`);
    payload = JSON.stringify(parts.map((p) => [p.category_id, p.amount]).sort());
  }
  const key = createHash("sha256").update([item.kind, t.id, payload].join("\n")).digest("hex");

  const same = q.get(db, "SELECT id FROM proposals WHERE dedupe_key = ? AND status = 'open'", key);
  // A category suggestion the row no longer carries is made again, taking the old one's place.
  if (same && (item.kind !== "category" || t.category_id === categoryId)) return { status: "already_suggested", id: same.id as string };

  if (onPurposeUncategorized(ledger, t.id)) return skip("uncategorized_on_purpose", "The user chose to leave this uncategorized.");
  // A suggestion for a new category puts nothing on the row, and still only its own assistant may take its place.
  const made = item.kind === "category" ? madeSuggestion(db, t) : undefined;
  if (made && (made.origin_kind !== origin.kind || made.origin_name !== origin.name)) return skip("already_proposed", "Another assistant already suggested this for the transaction.");
  const open = q.all(db, "SELECT * FROM proposals WHERE transaction_id = ? AND status = 'open'", t.id);
  const sameKind = open.filter((p) => p.kind === item.kind);
  if (item.kind === "category" && open.some((p) => p.kind === "split")) return skip("already_proposed", "A split is already suggested for this transaction.");
  const hasModelGuess = item.kind === "category" && t.category_source === "model" && sameKind.length > 0;
  if (origin.kind === "mcp" && item.kind === "category" && t.category_id) {
    // An outside assistant may take the place of a guess gmoney made itself, never of a choice or a rule.
    if (t.category_source === "rule") return skip("set_by_rule", "One of the user's rules set this category. Tell them if the rule looks wrong.");
    if (!REPLACEABLE_GUESSES.has(t.category_source) && !hasModelGuess) return skip("has_category", "This transaction already has a category.");
    if (t.category_id === categoryId) return skip("no_difference", "That is the category on it already.");
  } else if (t.category_id && !hasModelGuess) return skip("has_category", "This transaction already has a category.");
  if (dismissedBefore(db, t.id, item.kind)) {
    return skip("dismissed_before", "The user dismissed this kind of suggestion for this transaction.");
  }
  const own = sameKind.filter((p) => p.origin_kind === origin.kind && p.origin_name === origin.name);
  // gmoney's own model gives way to an outside assistant; nothing else gives way to another.
  const others = sameKind.filter((p) => !own.includes(p) && !(origin.kind === "mcp" && item.kind === "category" && p.origin_kind === "feature"));
  if (others.length) return skip("already_proposed", "Another assistant already suggested this for the transaction.");

  if (overLimit(ledger, origin, own.length > 0)) return skip("limit_reached", LIMIT_MESSAGE);

  const now = ledger.now();
  for (const old of sameKind) ledger.updateRow("proposals", old.id, { status: "superseded", resolved_at: now }, "proposal.superseded", { extra: { by: "newer" } });
  const id = ledger.id();
  const stamp = { origin_kind: origin.kind, origin_name: origin.name, origin_model: origin.model, ai_call_id: origin.aiCallId };
  ledger.insertRow(
    "proposals",
    {
      id,
      kind: item.kind,
      status: "open",
      transaction_id: t.id,
      category_id: categoryId,
      parts: parts ? JSON.stringify(parts) : null,
      confidence,
      reason,
      dedupe_key: key,
      ...stamp,
      created_at: now,
      updated_at: now,
    },
    "proposal.created",
    { kind: item.kind, transaction_id: t.id, ...stamp },
  );
  if (categoryId) {
    ledger.updateRow("transactions", t.id, { category_id: categoryId, category_source: "model", category_confidence: confidence }, "transaction.suggested", { extra: { proposal_id: id, ...stamp } });
  }
  return { status: "created", id };
}

/** A suggested split's parts, checked and cleaned, or why they can't be one. Their sum is the caller's to check. */
function readSplit(db: Db, raw: unknown): SplitPart[] | ProposalResult {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length < PROPOSAL_LIMITS.partsMin || list.length > PROPOSAL_LIMITS.partsMax) return skip("bad_parts", `A split has ${PROPOSAL_LIMITS.partsMin} to ${PROPOSAL_LIMITS.partsMax} parts.`);
  const parts: SplitPart[] = [];
  for (const p of list) {
    if (!p || typeof p.categoryId !== "string" || !categoryVisible(db, p.categoryId)) return skip("bad_category", "A part's category doesn't exist or is hidden.");
    if (!Number.isInteger(p.amount) || p.amount === 0 || Math.abs(p.amount) > MAX_CENTS) return skip("bad_parts", "Each part's amount is a nonzero whole number of cents.");
    parts.push({ category_id: p.categoryId, amount: p.amount, memo: cleanProposalText(p.memo, PROPOSAL_LIMITS.memoMax) || null });
  }
  return parts;
}

/**
 * A set of category changes (category-changes.ts): one row, one open per household, and nothing written on a category.
 * What the commands would refuse was found by `proposer`, in a dry run before this.
 */
function proposeCategorySet(ledger: Ledger, origin: CleanOrigin, item: Extract<ProposalItem, { kind: "categories" }>): ProposalResult {
  const db = ledger.db;
  const { steps, problems } = planCategorySet(listCategories(db), item.changes);
  if (problems.length) return { status: "skipped", code: "invalid", message: "Nothing was suggested: some changes can't be made.", problems };
  const key = createHash("sha256").update(JSON.stringify(["categories", steps.map(({ reason: _, ref: _r, ...s }) => s)])).digest("hex");
  const open = openCategorySet(db);
  // Rows are suggested by ref, so the same changes under other refs take the old set's place.
  const refs = (list: typeof steps) => JSON.stringify(list.map((s) => s.ref ?? null));
  if (open && open.dedupe_key === key && refs(parseSetParts(open.parts).steps) === refs(steps)) return { status: "already_suggested", id: open.id as string };
  if (q.get(db, "SELECT 1 FROM proposals WHERE dedupe_key = ? AND status = 'dismissed' LIMIT 1", key)) return skip("dismissed_before", "The user dismissed these changes.");
  if (open && (open.origin_kind !== origin.kind || open.origin_name !== origin.name)) return skip("already_proposed", "Another assistant's category changes are waiting.");
  if (overLimit(ledger, origin, !!open)) return skip("limit_reached", LIMIT_MESSAGE);

  const now = ledger.now();
  if (open) ledger.updateRow("proposals", open.id as string, { status: "superseded", resolved_at: now }, "proposal.superseded", { extra: { by: "newer" } });
  const id = ledger.id();
  const stamp = { origin_kind: origin.kind, origin_name: origin.name, origin_model: origin.model, ai_call_id: origin.aiCallId };
  ledger.insertRow(
    "proposals",
    { id, kind: "categories", status: "open", parts: JSON.stringify({ steps }), reason: cleanProposalText(item.summary, PROPOSAL_LIMITS.reasonMax) || null, dedupe_key: key, ...stamp, created_at: now, updated_at: now },
    "proposal.created",
    { kind: "categories", ...stamp },
  );
  return { status: "created", id };
}

/** Another payee, category, memo or split for a row (changes.ts). One is open on a row at a time, and nothing is written on it. */
function proposeChange(ledger: Ledger, origin: CleanOrigin, item: ChangeItem): ProposalResult {
  const db = ledger.db;
  const split = item.split ? readSplit(db, item.split) : null;
  if (split && !Array.isArray(split)) return split;
  let made: (NonNullable<ReturnType<typeof createByRef>> & { path: string }) | undefined;
  if (typeof item.categoryId === "string" && item.categoryId.startsWith("new:")) {
    const found = createByRef(db, origin, item.categoryId);
    if (!found) return skip("bad_category", `Your open category changes create nothing called "${cleanProposalText(item.categoryId, 80)}". Suggest the category set first.`);
    made = { ...found, path: madeNames(db, found).path };
  }
  const planned = planChange(db, item, {
    payee: cleanProposalText(item.payee, PROPOSAL_LIMITS.payeeMax) || null,
    memo: typeof item.memo === "string" ? cleanProposalText(item.memo, PROPOSAL_LIMITS.memoMax) : undefined,
    split,
    made,
  });
  if ("code" in planned) return skip(planned.code, planned.message);
  const key = changeKey(planned);
  const open = q.all(db, "SELECT * FROM proposals WHERE kind = 'change' AND transaction_id = ? AND status = 'open'", planned.transactionId);
  const live = open.filter((p) => !staleChange(db, p));
  const same = live.find((p) => p.dedupe_key === key);
  if (same) return { status: "already_suggested", id: same.id as string };
  if (live.some((p) => p.origin_kind !== origin.kind || p.origin_name !== origin.name)) return skip("already_proposed", "Another assistant already suggested a change to this transaction.");
  // A new category on a waiting row is held to what a category suggestion for it is.
  const waiting = planned.made ? q.get(db, "SELECT * FROM transactions WHERE id = ? AND approved = 0", planned.transactionId) : undefined;
  const filing = waiting ? q.all(db, "SELECT * FROM proposals WHERE transaction_id = ? AND status = 'open' AND kind IN ('category', 'split')", waiting.id) : [];
  const own = filing.filter((p) => p.origin_kind === origin.kind && p.origin_name === origin.name);
  if (planned.made && q.get(db, "SELECT 1 FROM proposals WHERE kind = 'change' AND status = 'dismissed' AND dedupe_key = ? LIMIT 1", key)) {
    return skip("dismissed_before", "The user kept this transaction as it is.");
  }
  if (waiting) {
    const never = closedToSuggestions(db, waiting);
    if (never) return never;
    if (onPurposeUncategorized(ledger, waiting.id)) return skip("uncategorized_on_purpose", "The user chose to leave this uncategorized.");
    if (waiting.category_source === "rule") return skip("set_by_rule", "One of the user's rules set this category. Tell them if the rule looks wrong.");
    const guessed = waiting.category_source === "model" && filing.some((p) => p.kind === "category");
    if (waiting.category_id && !REPLACEABLE_GUESSES.has(waiting.category_source) && !guessed) return skip("has_category", "This transaction already has a category.");
    if (dismissedBefore(db, waiting.id, "category")) return skip("dismissed_before", "The user dismissed this kind of suggestion for this transaction.");
    // gmoney's own model gives way, as to any assistant's category; another assistant or a store order doesn't.
    if (filing.some((p) => !own.includes(p) && p.origin_kind !== "feature")) return skip("already_proposed", "Another suggestion for this transaction's category is waiting.");
  }
  if (overLimit(ledger, origin, live.length > 0 || own.length > 0)) return skip("limit_reached", LIMIT_MESSAGE);

  const now = ledger.now();
  // This assistant's own earlier category or split gives way, and the guess it put on the row goes with it.
  for (const old of own) ledger.updateRow("proposals", old.id, { status: "superseded", resolved_at: now }, "proposal.superseded", { extra: { by: "newer" } });
  const guess = own.find((p) => p.kind === "category" && p.category_id === waiting!.category_id && waiting!.category_source === "model");
  if (guess) {
    ledger.updateRow("transactions", waiting!.id, { category_id: null, category_source: null, category_confidence: null }, "transaction.guess_cleared", { extra: { proposal_id: guess.id } });
    reguessWaiting(ledger, { onlyIds: new Set([waiting!.id as string]) });
    planned.was.category_id = (q.get(db, "SELECT category_id FROM transactions WHERE id = ?", waiting!.id)!.category_id as string | null) ?? null;
  }
  // A newer one takes the place of this assistant's own, and of one the row has moved past.
  for (const old of open) ledger.updateRow("proposals", old.id, { status: "superseded", resolved_at: now }, "proposal.superseded", { extra: { by: "newer" } });
  const id = ledger.id();
  const stamp = { origin_kind: origin.kind, origin_name: origin.name, origin_model: origin.model, ai_call_id: origin.aiCallId };
  ledger.insertRow(
    "proposals",
    {
      id,
      kind: "change",
      status: "open",
      transaction_id: planned.transactionId,
      name: planned.name,
      category_id: planned.categoryId,
      parts: JSON.stringify({ ...planned.was, ...(planned.memo ? { memo: planned.memo } : {}), ...(planned.split ? { split: planned.split } : {}), ...(planned.made ? { made: { set: planned.made.set, step: planned.made.step } } : {}) }),
      reason: cleanProposalText(item.reason, PROPOSAL_LIMITS.reasonMax) || null,
      dedupe_key: key,
      ...stamp,
      created_at: now,
      updated_at: now,
    },
    "proposal.created",
    { kind: "change", transaction_id: planned.transactionId, ...stamp },
  );
  return { status: "created", id };
}

/** What the row is rules a suggestion out: approved, tracking only, a starting balance, a transfer or a split. */
function closedToSuggestions(db: Db, t: Row): ProposalResult | null {
  if (t.approved) return skip("already_approved", "The user already approved this transaction.");
  if (isTracking(db, t.account_id)) return skip("tracking_account", TRACKING_NO_CATEGORY);
  if (t.is_starting_balance) return skip("starting_balance", "A starting balance isn't categorized by suggestion.");
  if (t.transfer_peer_id || t.transfer_like || isWaiting(t.transfer_state) || t.transfer_state === "suggested") {
    return skip("transfer", "This looks like a transfer between accounts; only the user's rules categorize those.");
  }
  if (q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id)) return skip("has_splits", "This transaction is already split.");
  return null;
}

const dismissedBefore = (db: Db, txId: string, kind: string) =>
  !!q.get(db, "SELECT 1 FROM proposals WHERE kind = ? AND transaction_id = ? AND status = 'dismissed' AND origin_kind != 'order' LIMIT 1", kind, txId);

/**
 * Whether a category suggestion for this row, which has no category, would be taken: the same checks `proposeOne` makes,
 * and no open category or split suggestion on it already.
 */
export function takesCategorySuggestion(ledger: Ledger, t: Row): boolean {
  const db = ledger.db;
  return (
    !t.category_id &&
    !closedToSuggestions(db, t) &&
    !onPurposeUncategorized(ledger, t.id) &&
    !q.get(db, "SELECT 1 FROM proposals WHERE transaction_id = ? AND status = 'open' AND (kind IN ('category', 'split') OR (kind = 'change' AND json_type(parts, '$.made') IS NOT NULL)) LIMIT 1", t.id) &&
    !dismissedBefore(db, t.id, "category")
  );
}

/** How many more suggestions a feature of gmoney's own may leave open. */
export function featureSuggestionRoom(db: Db, name: string): number {
  const open = (q.get(db, "SELECT COUNT(*) AS n FROM proposals WHERE status = 'open' AND origin_kind = 'feature' AND origin_name = ?", name) as Row).n as number;
  return Math.max(0, PROPOSAL_LIMITS.openPerFeature - open);
}

const LIMIT_MESSAGE = "Too many suggestions are waiting; the user needs to review some first.";

/** The per-origin and per-household caps; `mine` is a replacement of this origin's own open proposal, which adds none. */
function overLimit(ledger: Ledger, origin: CleanOrigin, mine: boolean): boolean {
  const db = ledger.db;
  const count = (sql: string, ...a: unknown[]) => (q.get(db, sql, ...a) as Row).n as number;
  if (origin.kind === "feature") return !mine && featureSuggestionRoom(db, origin.name) === 0;
  return (
    !mine &&
    (count("SELECT COUNT(*) AS n FROM proposals WHERE status = 'open' AND origin_kind = ? AND origin_name = ?", origin.kind, origin.name) >= PROPOSAL_LIMITS.openPerOrigin ||
      count("SELECT COUNT(*) AS n FROM proposals WHERE status = 'open' AND origin_kind NOT IN ('order', 'feature')") >= PROPOSAL_LIMITS.openPerHousehold)
  );
}

export interface OrderPart {
  categoryId: string | null;
  amount: number;
  memo: string | null;
  /** The order's items this part pays for, so an accepted part teaches them */
  items: string[];
  /** the model that labelled an item in this part, when one did */
  model?: string;
}

const ORDER_ORIGIN = { kind: "order" as const, name: "Store order", model: null, aiCallId: null };

/** Whether a store order's suggestion may go on this row: one the person hasn't decided. */
export function takesOrderSuggestion(ledger: Ledger, t: Row): boolean {
  const db = ledger.db;
  if (t.deleted || t.approved || t.category_source === "user" || t.category_source === "system" || t.transfer_peer_id || isTracking(db, t.account_id)) return false;
  return !q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id) && !onPurposeUncategorized(ledger, t.id);
}

/**
 * A suggestion from a store order (retail-match.ts). Only core code can make one. Unlike an assistant's it may replace
 * a category gmoney guessed (never one the user chose or approved), supersedes another origin's, has no caps, and may
 * have parts without a category, which the user fills in before accepting. One part is a category suggestion (none
 * without a category); several are a split.
 */
export function proposeFromOrder(ledger: Ledger, txId: string, parts: OrderPart[], retailer: string): string | null {
  const db = ledger.db;
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ? AND deleted = 0", txId);
  if (!t || !takesOrderSuggestion(ledger, t)) return null;
  const split = parts.length > 1;
  if (!parts.length || (!split && !parts[0].categoryId)) return null;
  // A split with nothing filled in says less than the person's own rule or the file's category, which stays.
  if (parts.every((p) => !p.categoryId) && (t.category_source === "rule" || t.category_source === "imported")) return null;
  const kind = split ? "split" : "category";
  const categoryId = split ? null : parts[0].categoryId;
  const stored = split ? parts.map((p) => ({ category_id: p.categoryId, amount: p.amount, memo: p.memo, items: p.items })) : null;

  const now = ledger.now();
  for (const old of q.all(db, "SELECT id FROM proposals WHERE transaction_id = ? AND status = 'open' AND kind IN ('category', 'split')", t.id)) {
    ledger.updateRow("proposals", old.id, { status: "superseded", resolved_at: now }, "proposal.superseded", { extra: { by: "order" } });
  }
  const id = ledger.id();
  // Said when a model labelled one of the items.
  const stamp = { origin_kind: ORDER_ORIGIN.kind, origin_name: ORDER_ORIGIN.name, origin_model: parts.find((p) => p.model)?.model ?? null, ai_call_id: null };
  ledger.insertRow(
    "proposals",
    {
      id,
      kind,
      status: "open",
      transaction_id: t.id,
      category_id: categoryId,
      parts: stored ? JSON.stringify(stored) : null,
      dedupe_key: createHash("sha256").update([kind, t.id, JSON.stringify(stored?.map((p) => [p.category_id, p.amount]) ?? categoryId)].join("\n")).digest("hex"),
      ...stamp,
      created_at: now,
      updated_at: now,
    },
    "proposal.created",
    { kind, transaction_id: t.id, ...stamp, retailer },
  );
  // A split waits with no category on the row; the guess it replaces is kept in this event for a dismissal.
  const patch = categoryId ? { category_id: categoryId, category_source: "model", category_confidence: null } : { category_id: null, category_source: null, category_confidence: null };
  if (categoryId || t.category_id) ledger.updateRow("transactions", t.id, patch, "transaction.suggested", { extra: { proposal_id: id, ...stamp } });
  return id;
}

/** A rule exists with this pattern (any case) and match type. */
const ruleExists = (db: Db, pattern: string, matchType: string) =>
  !!q.get(db, "SELECT 1 FROM rules WHERE pattern = ? COLLATE NOCASE AND match_type = ? LIMIT 1", pattern, matchType);

/** A rule idea: no transaction, so it waits in the proposals table only, and the app shows it as a rule idea card. */
function proposeRule(ledger: Ledger, origin: CleanOrigin, item: Extract<ProposalItem, { kind: "rule" }>): ProposalResult {
  const db = ledger.db;
  const pattern = cleanProposalText(item.pattern, PROPOSAL_LIMITS.patternMax + 1);
  if (pattern.length < PROPOSAL_LIMITS.patternMin || pattern.length > PROPOSAL_LIMITS.patternMax) {
    return skip("bad_pattern", `A rule's pattern is ${PROPOSAL_LIMITS.patternMin} to ${PROPOSAL_LIMITS.patternMax} characters.`);
  }
  const matchType = item.matchType === "equals" ? "equals" : item.matchType == null || item.matchType === "contains" ? "contains" : null;
  if (!matchType) return skip("invalid", "A rule matches by contains or equals.");
  const categoryId = typeof item.categoryId === "string" && item.categoryId ? item.categoryId : null;
  if (categoryId && !categoryVisible(db, categoryId)) return skip("bad_category", "That category doesn't exist or is hidden.");
  const payee = cleanProposalText(item.payee, PROPOSAL_LIMITS.payeeMax) || null;
  if (!categoryId && !payee) return skip("invalid", "A rule needs a category, a payee name, or both.");
  const reason = cleanProposalText(item.reason, PROPOSAL_LIMITS.reasonMax) || null;
  const key = createHash("sha256").update(["rule", pattern.toLowerCase(), matchType, categoryId ?? "", (payee ?? "").toLowerCase()].join("\n")).digest("hex");

  const same = q.get(db, "SELECT id FROM proposals WHERE dedupe_key = ? AND status = 'open'", key);
  if (same) return { status: "already_suggested", id: same.id as string };
  if (ruleExists(db, pattern, matchType)) return skip("rule_exists", "A rule with this pattern already exists.");
  if (q.get(db, "SELECT 1 FROM proposals WHERE kind = 'rule' AND status = 'dismissed' AND pattern = ? COLLATE NOCASE AND match_type = ? LIMIT 1", pattern, matchType)) {
    return skip("dismissed_before", "The user dismissed a rule idea for this pattern.");
  }
  const sameKind = q.all(db, "SELECT * FROM proposals WHERE kind = 'rule' AND status = 'open' AND pattern = ? COLLATE NOCASE AND match_type = ?", pattern, matchType);
  if (sameKind.some((p) => p.origin_kind !== origin.kind || p.origin_name !== origin.name)) return skip("already_proposed", "Another assistant already suggested a rule for this pattern.");
  if (overLimit(ledger, origin, sameKind.length > 0)) return skip("limit_reached", LIMIT_MESSAGE);

  const now = ledger.now();
  for (const old of sameKind) ledger.updateRow("proposals", old.id, { status: "superseded", resolved_at: now }, "proposal.superseded", { extra: { by: "newer" } });
  const id = ledger.id();
  const stamp = { origin_kind: origin.kind, origin_name: origin.name, origin_model: origin.model, ai_call_id: origin.aiCallId };
  ledger.insertRow(
    "proposals",
    { id, kind: "rule", status: "open", category_id: categoryId, pattern, match_type: matchType, name: payee, reason, dedupe_key: key, ...stamp, created_at: now, updated_at: now },
    "proposal.created",
    { kind: "rule", ...stamp },
  );
  return { status: "created", id };
}

/** How many existing transactions a rule would match (the same test `categorize` applies), for the idea card. */
function ruleMatches(db: Db, pattern: string, matchType: string): number {
  const upper = pattern.toUpperCase();
  const key = descriptionKey(pattern);
  let n = 0;
  for (const t of q.all(db, "SELECT bank_description FROM transactions WHERE deleted = 0 AND bank_description IS NOT NULL")) {
    const d = String(t.bank_description);
    const k = descriptionKey(d);
    if (matchType === "equals" ? k === key : d.toUpperCase().includes(upper) || k.includes(upper)) n++;
  }
  return n;
}

/** The user's latest standing categorize left this row uncategorized (they cleared it on purpose). */
function onPurposeUncategorized(ledger: Ledger, txId: string): boolean {
  const e = q.get(ledger.db, "SELECT data FROM events WHERE entity_id = ? AND type = 'transaction.categorized' ORDER BY seq DESC LIMIT 1", txId);
  if (!e?.data || !eventStands(ledger.db, txId, "transaction.categorized")) return false;
  try {
    return (JSON.parse(e.data).after?.category_id ?? null) === null;
  } catch {
    return false;
  }
}

/** Why an open proposal can't be accepted any more, in plain words, or null. Read-only; checked on read and on accept. */
export function staleReason(ledger: Ledger, p: Row): string | null {
  const db = ledger.db;
  if (p.kind === "payee_merge") {
    if (!p.payee_id || !p.other_payee_id || !q.get(db, "SELECT 1 FROM payees WHERE id = ?", p.payee_id) || !q.get(db, "SELECT 1 FROM payees WHERE id = ?", p.other_payee_id)) {
      return "one of the payees was merged or removed";
    }
    if (!q.get(db, "SELECT 1 FROM transactions WHERE payee_id = ? AND deleted = 0 LIMIT 1", p.payee_id)) return "nothing uses that payee any more";
    return null;
  }
  if (p.kind === "rule") {
    if (p.category_id && !categoryVisible(db, p.category_id)) return "the category was deleted or hidden";
    if (ruleExists(db, p.pattern, p.match_type)) return "a rule like this already exists";
    return null;
  }
  if (isFixKind(p.kind)) return staleFix(db, p);
  if (p.kind === "change") return staleChange(db, p);
  if (p.kind !== "category" && p.kind !== "split") return null;
  const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", p.transaction_id);
  if (!t || t.deleted) return "the transaction is gone";
  if (t.approved) return "the transaction was already approved";
  if (isTracking(db, t.account_id)) return "the account is tracking only now";
  if (p.kind === "category") {
    if (!categoryVisible(db, p.category_id)) return "the category was deleted or hidden";
    if (t.category_id !== p.category_id || t.category_source !== "model") return "the transaction's category changed";
    return null;
  }
  const parts = parseParts(p.parts);
  if (t.category_id) return "the transaction's category changed";
  if (parts.some((x) => (x.category_id || p.origin_kind !== "order") && !categoryVisible(db, x.category_id))) return "a category was deleted or hidden";
  if (parts.reduce((s, x) => s + x.amount, 0) !== t.amount) return "the amount changed";
  if (q.get(db, "SELECT 1 FROM splits WHERE transaction_id = ? LIMIT 1", t.id)) return "the transaction was split already";
  if (t.transfer_peer_id) return "the transaction became a transfer";
  return null;
}

/** An order's split that still has a part to categorize can't be accepted: there is nothing to file it under. */
export function refuseUnfilled(p: Row) {
  if (p.kind === "split" && parseParts(p.parts).some((x) => !x.category_id)) throw new CommandError("Pick a category for each part of this split first.");
}

function parseParts(s: unknown): { category_id: string | null; amount: number; memo: string | null }[] {
  try {
    const v = JSON.parse(String(s ?? "[]"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** The user accepts one proposal: a category approves the row, a split splits it and approves. One action. */
export function acceptProposal(ledger: Ledger, cmd: { id: string; version: number }, run: (cmd: Command) => unknown) {
  const db = ledger.db;
  const p = q.get(db, "SELECT * FROM proposals WHERE id = ?", cmd.id);
  if (!p) throw new CommandError("Suggestion not found", "not_found");
  if (p.version !== cmd.version) throw new ConflictError(p);
  if (p.status !== "open") throw new CommandError("This suggestion was already handled.");
  if (isFixKind(p.kind)) throw new CommandError("A fix is applied from the suggestions screen.");
  if (p.kind === "categories") throw new CommandError("Category changes are applied from the Suggestions screen.");
  const stale = staleReason(ledger, p);
  if (stale) throw new CommandError(`This suggestion is out of date (${stale}). Dismiss it.`);
  if (p.kind === "payee_merge") {
    ledger.updateRow("proposals", p.id, { status: "accepted", resolved_at: ledger.now() }, "proposal.accepted");
    const payee = q.get(db, "SELECT version FROM payees WHERE id = ?", p.payee_id)!;
    mergePayees(ledger, { id: p.payee_id, version: payee.version, intoId: p.other_payee_id });
    return p.transaction_id ? ledger.getTransaction(p.transaction_id) : null;
  }
  if (p.kind === "rule") {
    const made = run({ type: "createRule", pattern: p.pattern, matchType: p.match_type, categoryId: p.category_id ?? null, payee: p.name ?? null }) as { id: string; applied: number };
    ledger.updateRow("proposals", p.id, { status: "accepted", resolved_at: ledger.now() }, "proposal.accepted", { extra: { rule_id: made.id } });
    return made;
  }
  if (p.kind === "change") {
    // Change alone approves nothing: a waiting row stays waiting.
    applyChange(ledger, p, run);
    return ledger.getTransaction(p.transaction_id);
  }
  const version = () => q.get(db, "SELECT version FROM transactions WHERE id = ?", p.transaction_id)!.version as number;
  if (p.kind === "split") {
    refuseUnfilled(p);
    const splits = parseParts(p.parts).map((x) => ({ categoryId: x.category_id, amount: x.amount, ...(x.memo ? { memo: x.memo } : {}) }));
    run({ type: "split", id: p.transaction_id, version: version(), splits });
  }
  // Approving settles the proposal (it matches); the explicit update below only covers the case it somehow didn't.
  run({ type: "approve", id: p.transaction_id, version: version() });
  if (q.get(db, "SELECT status FROM proposals WHERE id = ?", p.id)?.status === "open") {
    ledger.updateRow("proposals", p.id, { status: "accepted", resolved_at: ledger.now() }, "proposal.accepted");
  }
  return ledger.getTransaction(p.transaction_id);
}

/** The user dismisses proposals (up to 5,000). A category proposal whose guess still sits on the row gives way to gmoney's own. */
export function dismissProposals(ledger: Ledger, cmd: { ids: string[] }) {
  const db = ledger.db;
  if (!Array.isArray(cmd.ids) || cmd.ids.length < 1 || cmd.ids.length > PROPOSAL_LIMITS.dismissMax || cmd.ids.some((x) => typeof x !== "string")) {
    throw new CommandError(`Dismiss between 1 and ${PROPOSAL_LIMITS.dismissMax} suggestions at a time`);
  }
  let dismissed = 0;
  const emptied = new Set<string>();
  for (const id of new Set(cmd.ids)) {
    const p = q.get(db, "SELECT * FROM proposals WHERE id = ? AND status = 'open'", id);
    if (!p) continue;
    ledger.updateRow("proposals", p.id, { status: "dismissed", resolved_at: ledger.now() }, "proposal.dismissed");
    dismissed++;
    if (p.origin_kind === "order") dismissOrderSuggestion(ledger, p);
    else if (p.kind === "category") {
      const t = q.get(db, "SELECT * FROM transactions WHERE id = ?", p.transaction_id);
      if (t && !t.deleted && !t.approved && t.category_id === p.category_id && t.category_source === "model") {
        ledger.updateRow("transactions", t.id, { category_id: null, category_source: null, category_confidence: null }, "transaction.guess_cleared", { extra: { proposal_id: p.id } });
        emptied.add(t.id as string);
      }
    }
  }
  // A suggestion may have taken the place of a guess: the row gets what gmoney would guess now. Once, for all of them.
  if (emptied.size) reguessWaiting(ledger, { onlyIds: emptied });
  return { dismissed };
}

/** What the user just did to a transaction, as far as its open proposals care. */
export type Settle = { how: "approve" } | { how: "categorize"; categoryId: string | null } | { how: "split"; parts: { categoryId: string | null; amount: number }[] } | { how: "gone"; by?: "sync" } | { how: "payee" };

/**
 * Called in the same action as the user's change: a proposal the user's choice agrees with is accepted, any other open
 * proposal on the row is superseded. Their own choice is never undone by this; undo reopens the proposals with it.
 */
export function settleProposals(ledger: Ledger, txId: string, what: Settle) {
  const db = ledger.db;
  settleRetail(ledger, txId, what);
  // A fix is answered on the suggestions screen only: an approval or a change says nothing about it.
  const open = q.all(db, `SELECT * FROM proposals WHERE transaction_id = ? AND status = 'open' AND ${NOT_FIX_SQL}`, txId);
  if (!open.length) return;
  const t = q.get(db, "SELECT category_id, account_id FROM transactions WHERE id = ?", txId);
  // Approving a tracking row accepts no category: its row shows none.
  const unseen = !!t && isTracking(db, t.account_id);
  const pairs = (parts: { categoryId?: string | null; category_id?: string | null; amount: number }[]) => JSON.stringify(parts.map((x) => [x.categoryId ?? x.category_id ?? null, x.amount]).sort());
  // An order's part with no category agrees with whatever the user files it under.
  const filled = (p: Row, mine: { categoryId: string | null; amount: number }[]) => {
    const left = [...mine];
    const parts = parseParts(p.parts).sort((a, b) => Number(!a.category_id) - Number(!b.category_id));
    return (
      parts.length === left.length &&
      parts.every((x) => {
        const i = left.findIndex((m) => m.amount === x.amount && (!x.category_id || m.categoryId === x.category_id));
        if (i >= 0) left.splice(i, 1);
        return i >= 0;
      })
    );
  };
  for (const p of open) {
    // A change stays while the row still holds what it would replace.
    if (p.kind === "change" && what.how !== "gone" && changeLive(db, p.id)) continue;
    // A look-alike payee question is only answered by approving (superseded), going away, or renaming the row's payee.
    if (p.kind === "payee_merge" && (what.how === "categorize" || what.how === "split")) continue;
    if (what.how === "payee" && p.kind !== "payee_merge" && p.kind !== "change") continue;
    const agrees =
      (what.how === "approve" && !unseen && p.kind === "category" && t?.category_id === p.category_id) ||
      (what.how === "categorize" && p.kind === "category" && what.categoryId === p.category_id) ||
      (what.how === "split" && p.kind === "split" && (p.origin_kind === "order" ? filled(p, what.parts) : pairs(what.parts) === pairs(parseParts(p.parts))));
    ledger.updateRow("proposals", p.id, { status: agrees ? "accepted" : "superseded", resolved_at: ledger.now() }, agrees ? "proposal.accepted" : "proposal.superseded", { extra: { by: what.how === "approve" ? "approve" : what.how === "gone" && what.by ? what.by : "user" } });
  }
}

/** Opens a superseded proposal again, unless an open one is in its way: the same suggestion, or another category or split for its row. */
export function reopenProposal(ledger: Ledger, p: Row): boolean {
  const rowTaken = p.kind === "category" || p.kind === "split" ? p.transaction_id : null;
  const changeTaken = p.kind === "change" ? p.transaction_id : null;
  if (q.get(ledger.db, "SELECT 1 FROM proposals WHERE status = 'open' AND (dedupe_key = ? OR (transaction_id = ? AND kind IN ('category', 'split')) OR (transaction_id = ? AND kind = 'change'))", p.dedupe_key, rowTaken, changeTaken)) return false;
  ledger.updateRow("proposals", p.id, { status: "open", resolved_at: null }, "proposal.reopened");
  return true;
}

/** A row a sync dropped is back: ask again what the sync closed with it. */
export function reopenDropped(ledger: Ledger, txId: string) {
  const db = ledger.db;
  const payee = q.get(db, "SELECT payee_id FROM transactions WHERE id = ?", txId)?.payee_id;
  const closed = q.all(
    db,
    `SELECT p.* FROM proposals p WHERE p.transaction_id = ? AND p.status = 'superseded'
        AND (SELECT json_extract(e.data, '$.by') FROM events e WHERE e.entity_id = p.id AND e.type = 'proposal.superseded' ORDER BY e.seq DESC LIMIT 1) = 'sync'
      ORDER BY p.created_at, p.rowid`,
    txId,
  );
  // A same payee question may have been answered elsewhere, or a payee of it merged or removed, while the row was away.
  const moot = (p: Row) => p.payee_id !== payee || !!q.get(db, "SELECT 1 FROM proposals WHERE status = 'dismissed' AND dedupe_key = ?", p.dedupe_key) || !!staleReason(ledger, p);
  for (const p of closed) if (p.kind !== "payee_merge" || !moot(p)) reopenProposal(ledger, p);
}

export interface ProposalView {
  id: string;
  version: number;
  kind: string;
  status: string;
  transactionId: string | null;
  /** duplicate: the row that stays. */
  otherTransactionId: string | null;
  /** cleared: the mark it would set. */
  cleared: "cleared" | "uncleared" | null;
  /** categories: each change in words, and whether the person left it out when applying. */
  changes: { change: string; leftOut: boolean }[] | null;
  /** add: what would be added; its payee is `name` and its category `categoryId`. */
  add: { accountId: string; date: string; amount: number; memo: string | null } | null;
  categoryId: string | null;
  categoryPath: string | null;
  parts: { categoryId: string | null; categoryPath: string | null; amount: number; memo: string | null }[] | null;
  /** change: the memo it would set (`to` null clears it). Its split, if it has one, is in `parts`. */
  memo: ChangeParts["memo"] | null;
  /** Rule ideas: what to match, how, the payee to set, and how many existing transactions it would match. matchType
   * is also payee_merge's "same", "prefix" or "fuzzy". */
  pattern: string | null;
  matchType: string | null;
  name: string | null;
  matches: number | null;
  reason: string | null;
  confidence: number | null;
  /** payee_merge: the new payee (merged away), the existing one (kept) and why they look alike */
  payeeId: string | null;
  payee: string | null;
  otherPayeeId: string | null;
  otherPayee: string | null;
  origin: { kind: string; name: string; model: string | null; location: string | null };
  stale: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

/** Not on a hidden row: an undone import keeps its rows' proposals for when they come back, and until then nobody can answer them. */
export const ANSWERABLE = "NOT EXISTS (SELECT 1 FROM transactions t WHERE t.id = proposals.transaction_id AND t.deleted = 1)";

/** Proposals newest first, with category paths and the stale flag. Read only. */
export function listProposals(ledger: Ledger, opts: { status?: string; limit?: number; /** leave out the kinds answered somewhere of their own */ inReview?: boolean } = {}): ProposalView[] {
  const db = ledger.db;
  const status = opts.status ?? "open";
  const limit = Math.max(1, Math.min(Math.trunc(opts.limit ?? 200), PROPOSAL_LIMITS.openPerHousehold + PROPOSAL_LIMITS.openPerFeature));
  const where = status === "all" ? "1" : status === "open" ? `status = 'open' AND ${ANSWERABLE}` : "status = ?";
  // In SQL, before any path or stale reason is worked out: there can be thousands of the others.
  const kinds = opts.inReview ? ` AND ${NOT_FIX_SQL} AND kind != 'categories'` : "";
  const rows = q.all(db, `SELECT * FROM proposals WHERE ${where}${kinds} ORDER BY created_at DESC, rowid DESC LIMIT ?`, ...(status === "all" || status === "open" ? [limit] : [status, limit]));
  const paths = categoryPaths(db);
  const views = (list: { category_id: string | null; amount: number; memo: string | null }[]) =>
    list.map((x) => ({ categoryId: x.category_id, categoryPath: x.category_id ? (paths.get(x.category_id) ?? null) : null, amount: x.amount, memo: x.memo ?? null }));
  const own = (p: Row) => (p.kind === "change" ? parseChangeParts(p.parts).split : waitsElsewhere(p.kind) || !p.parts ? undefined : parseParts(p.parts));
  /** A change may name a category that a set still has to create. */
  const madePath = (p: Row) => {
    const { made } = p.kind === "change" ? parseChangeParts(p.parts) : { made: undefined };
    return made ? madeNames(db, made).path : null;
  };
  return rows.map((p) => ({
    id: p.id,
    version: p.version,
    kind: p.kind,
    status: p.status,
    transactionId: p.transaction_id ?? null,
    categoryId: p.category_id ?? null,
    categoryPath: p.category_id ? (paths.get(p.category_id) ?? null) : madePath(p),
    otherTransactionId: p.other_transaction_id ?? null,
    add: p.kind === "add" ? (parseFixParts(p.parts).add ?? null) : null,
    cleared: p.kind === "cleared" ? (parseFixParts(p.parts).to ?? "cleared") : null,
    parts: own(p) ? views(own(p)!) : null,
    memo: p.kind === "change" ? (parseChangeParts(p.parts).memo ?? null) : null,
    changes: p.kind === "categories" ? describeSet(db, parseSetParts(p.parts)) : null,
    pattern: p.pattern ?? null,
    matchType: p.match_type ?? null,
    name: p.name ?? null,
    matches: p.kind === "rule" && p.status === "open" ? ruleMatches(db, p.pattern, p.match_type) : null,
    reason: p.reason ?? null,
    confidence: p.confidence ?? null,
    payeeId: p.payee_id ?? null,
    payee: p.payee_id ? ((q.get(db, "SELECT name FROM payees WHERE id = ?", p.payee_id)?.name as string | undefined) ?? p.name ?? null) : (p.name ?? null),
    otherPayeeId: p.other_payee_id ?? null,
    otherPayee: p.other_payee_id ? ((q.get(db, "SELECT name FROM payees WHERE id = ?", p.other_payee_id)?.name as string | undefined) ?? null) : null,
    origin: {
      kind: p.origin_kind,
      name: p.origin_name,
      model: p.origin_model ?? null,
      location: p.ai_call_id ? ((q.get(db, "SELECT location FROM ai_calls WHERE id = ?", p.ai_call_id)?.location as string | null | undefined) ?? null) : null,
    },
    stale: p.status === "open" ? staleReason(ledger, p) : null,
    createdAt: p.created_at,
    resolvedAt: p.resolved_at ?? null,
  }));
}
