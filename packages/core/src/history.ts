import { q, type Db, type Row } from "./db.ts";
import { isPersonActor, parseActor } from "./users.ts";
import { eventStands } from "./undo.ts";
import type { Ledger } from "./ledger.ts";
import type { HistoryBody, HistoryEntry } from "./types.ts";
import { isFixKind } from "./types.ts";
import { ordersOfCharge } from "./retail-settle.ts";
import { isRetailer, RETAILERS } from "./retail-stores.ts";
import { TRANSFER_SIDE_ADDED } from "./transfers.ts";

export const HISTORY_MAX = 500;

type Entry = HistoryEntry;
type Body = HistoryBody;

/**
 * A readable name for where a record came from. Never reads `data_sources.credentials`.
 * `accountId` picks the bank's own name for the account on a SimpleFIN source; `batchId` finds a file's name.
 */
export function sourceLabel(ledger: Ledger, source: string, batchId?: string | null, accountId?: string | null): string {
  const db = ledger.db;
  if (source.startsWith("simplefin:")) {
    const id = source.slice("simplefin:".length);
    const linked = accountId ? q.get(db, "SELECT external_name FROM source_accounts WHERE data_source_id = ? AND account_id = ?", id, accountId) : null;
    if (linked?.external_name) return `SimpleFIN · ${linked.external_name}`;
    const ds = q.get(db, "SELECT name FROM data_sources WHERE id = ?", id);
    return ds?.name ? `SimpleFIN · ${ds.name}` : "SimpleFIN";
  }
  const file = /^file:([a-z0-9]+):/i.exec(source);
  if (file) {
    const base = `${file[1].toUpperCase()} file`;
    const name = batchId ? fileNameOf(ledger, batchId) : null;
    return name ? `${base} ${name}` : base;
  }
  const history = /^history:([a-z0-9-]+)/.exec(source);
  if (history) {
    const label = q.get(db, "SELECT label FROM import_category_settings WHERE key = ?", history[1])?.label as string | undefined;
    return label ?? history[1].toUpperCase();
  }
  return source;
}

const who = (e: Row) => {
  const { userId, tokenId } = parseActor(e.actor);
  return { by: isPersonActor(e.actor) ? ("you" as const) : ("gmoney" as const), userId: userId ?? null, via: tokenId ?? null };
};

/** What the batch's own record says about a file: its name and who imported it. */
function batchData(ledger: Ledger, batchId: string): { file_name?: unknown; started_by?: unknown } {
  const e = q.get(ledger.db, "SELECT data FROM events WHERE entity_id = ? AND type = 'batch.started' LIMIT 1", batchId);
  return (e?.data ? safeParse(e.data) : null) ?? {};
}

function fileNameOf(ledger: Ledger, batchId: string): string | null {
  const name = batchData(ledger, batchId).file_name;
  return typeof name === "string" && name ? name : null;
}

/**
 * "Food › Dining out › Coffee". A category that has since been deleted is read from the `row` its
 * `category.deleted` event kept, parents first, so history keeps its words.
 */
function categoryPathOf(db: Db, id: string, depth = 0): string | undefined {
  if (depth > 50) return undefined;
  let name: string | undefined;
  let parent: string | null = null;
  const c = q.get(db, "SELECT name, parent_id FROM categories WHERE id = ?", id);
  if (c) {
    name = c.name;
    parent = c.parent_id ?? null;
  } else {
    const e = q.get(db, "SELECT data FROM events WHERE type = 'category.deleted' AND entity_id = ? ORDER BY seq DESC LIMIT 1", id);
    const row = e?.data ? safeParse(e.data)?.undo?.row : null;
    if (!row?.name) return undefined;
    name = row.name;
    parent = row.parent_id ?? null;
  }
  const up = parent ? categoryPathOf(db, parent, depth + 1) : undefined;
  return up ? `${up} › ${name}` : name;
}

const BANK_FIELDS: Record<string, "date" | "amount" | "description" | "pending"> = { date: "date", amount: "amount", bank_description: "description", pending: "pending" };

/**
 * The plain-language history of one transaction, only from what the event log recorded: events of the row and of
 * its current records, plus the undo of every batch they belong to. Oldest first; the newest 500 when longer.
 */
export function buildHistory(ledger: Ledger, txId: string): { entries: HistoryEntry[]; cut: boolean } {
  const db = ledger.db;
  const records = q.all(db, "SELECT id, source, account_id, batch_id FROM imported_records WHERE transaction_id = ?", txId);
  const recById = new Map<string, Row>(records.map((r) => [r.id as string, r]));
  const events: Row[] = [];
  // Assistant proposals on this row: their events are keyed by the proposal's id.
  const proposals = new Map<string, Row>(q.all(db, "SELECT * FROM proposals WHERE transaction_id = ? OR other_transaction_id = ?", txId, txId).map((p) => [p.id as string, p]));
  const charges = new Map<string, Row>(q.all(db, "SELECT * FROM retail_charges WHERE transaction_id = ?", txId).map((c) => [c.id as string, c]));
  for (const id of [txId, ...recById.keys(), ...proposals.keys(), ...charges.keys()]) events.push(...q.all(db, "SELECT * FROM events WHERE entity_id = ? ORDER BY seq", id));
  const batches = new Set<string>(events.map((e) => e.batch_id).filter(Boolean));
  for (const b of batches) events.push(...q.all(db, "SELECT * FROM events WHERE entity_id = ? AND type = 'batch.undone'", b));
  events.sort((a, b) => a.seq - b.seq);

  const tx = q.get(db, "SELECT * FROM transactions WHERE id = ?", txId);
  const names = {
    payee: (id: unknown) => {
      if (!id) return undefined;
      const live = q.get(db, "SELECT name FROM payees WHERE id = ?", id)?.name as string | undefined;
      if (live) return live;
      // A payee merged away: its name is still in the merge event's undo row.
      const gone = q.get(db, "SELECT data FROM events WHERE entity_id = ? AND type = 'payee.merged' ORDER BY seq DESC LIMIT 1", id);
      return gone?.data ? (safeParse(gone.data)?.undo?.row?.name as string | undefined) : undefined;
    },
    category: (id: unknown) => (id ? categoryPathOf(db, String(id)) : undefined),
    rule: (id: unknown) => (id ? (q.get(db, "SELECT pattern FROM rules WHERE id = ?", id)?.pattern as string | undefined) : undefined),
    account: (txid: unknown) => (txid ? (q.get(db, "SELECT a.name FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE t.id = ?", txid)?.name as string | undefined) : undefined),
  };
  // A deleted account's name is still in its deletion's undo row.
  const accountName = (id: unknown): string | undefined => {
    if (!id) return undefined;
    const live = q.get(db, "SELECT name FROM accounts WHERE id = ?", id)?.name as string | undefined;
    if (live) return live;
    const gone = q.get(db, "SELECT data FROM events WHERE entity_id = ? AND type = 'account.deleted' ORDER BY seq DESC LIMIT 1", id);
    return gone?.data ? (safeParse(gone.data)?.undo?.row?.name as string | undefined) : undefined;
  };
  const rowEvents = events.filter((e) => e.entity_id === txId);
  const touchedUndone = [...new Set(rowEvents.map((e) => e.batch_id).filter(Boolean))].some((b) => q.get(db, "SELECT undone FROM import_batches WHERE id = ?", b)?.undone);

  const out: (Entry & { batch: string | null; fold?: "pending"; action?: string })[] = [];
  // While an undo's line is being built, the entries of the changes it reversed collect here instead of in `out`.
  let capture: Body[] | null = null;
  // The changes behind each undo or redo line, kept in the order the user made them.
  const undoneAt = new Map<object, { at: number; body: Body }[]>();
  const push = (e: Row, body: Body, extra: { fold?: "pending"; by?: "you" | "gmoney" } = {}) => {
    if (capture) {
      capture.push(body);
      return;
    }
    out.push({ seq: e.seq, at: e.ts, ...who(e), ...body, batch: e.batch_id ?? null, ...extra } as Entry & { batch: string | null });
  };
  const originOf = (p: Row | undefined, data?: Row | null) => {
    const name = String(p?.origin_name ?? data?.origin_name ?? "An assistant");
    const model = p?.origin_model ?? data?.origin_model;
    // A store order's: the store is in the event that made the suggestion. Older ones are all Amazon's.
    const made = p?.origin_kind === "order" || data?.origin_kind === "order" ? q.get(db, "SELECT data FROM events WHERE entity_id = ? AND type = 'proposal.created'", p?.id ?? data?.proposal_id) : undefined;
    const retailer = made ? String(safeParse(made.data)?.retailer ?? "amazon") : undefined;
    return { name, ...(model ? { model: String(model) } : {}), ...(retailer ? { retailer } : {}) };
  };

  const payeeLine = (e: Row, payeeId: unknown, how: unknown, ruleId: unknown) => {
    const payee = names.payee(payeeId);
    if (!payee) return;
    const h = how === "rule" || how === "alias" || how === "name" || how === "learned" || how === "bank" ? how : undefined;
    const pattern = h === "rule" ? names.rule(ruleId) : undefined;
    push(e, { kind: "payee_named", payee, ...(h ? { how: h } : {}), ...(pattern ? { rulePattern: pattern } : {}) });
  };
  // What the source called the row, from the newest live record that carries it (no event data key holds it).
  const importedFrom = (() => {
    const r = q.get(db, "SELECT category_key AS k, source_category AS t FROM imported_records WHERE transaction_id = ? AND gone = 0 AND category_key IS NOT NULL AND source_category IS NOT NULL ORDER BY first_seen_at DESC, rowid DESC LIMIT 1", txId);
    const label = r ? (q.get(db, "SELECT label FROM import_category_settings WHERE key = ?", r.k)?.label as string | undefined) : undefined;
    return r && label ? { label, text: r.t as string } : undefined;
  })();
  const categoryLine = (e: Row, categoryId: unknown, source: unknown, ruleId: unknown, similarCount?: unknown) => {
    const category = names.category(categoryId);
    if (!category || (source !== "rule" && source !== "history" && source !== "inflow" && source !== "similar" && source !== "imported")) return;
    const pattern = source === "rule" ? names.rule(ruleId) : undefined;
    push(e, {
      kind: "category_guessed",
      category,
      how: source,
      ...(pattern ? { rulePattern: pattern } : {}),
      ...(source === "similar" && typeof similarCount === "number" ? { similarCount } : {}),
      ...(source === "imported" && importedFrom ? { importedFrom } : {}),
    });
  };

  const handle = (e: Row) => {
    const data = e.data ? safeParse(e.data) : null;
    const after: Row = data?.after ?? {};
    const before: Row = data?.undo?.before ?? {};
    switch (e.type) {
      case "undo.applied": {
        // One line per undo or redo of an action: what the reversed changes would read as. The reversal's own events
        // are never entries; an `action.undone` marker stays hidden on purpose, since this line already says it.
        if (e.entity_id !== txId || capture) break;
        const original = originalOf(db, e);
        if (!original) break;
        const items: Body[] = [];
        capture = items;
        try {
          handle(original);
        } finally {
          capture = null;
        }
        if (!items.length) break;
        const kind = data?.redo ? "redone" : "undone";
        let group = out.find((x) => x.kind === kind && x.action === e.action_id && e.action_id) as (Entry & { items: Body[]; action?: string }) | undefined;
        if (!group) {
          group = { seq: e.seq, at: e.ts, ...who(e), kind, items: [], action: e.action_id, batch: null } as unknown as typeof group;
          out.push(group as unknown as (typeof out)[number]);
          undoneAt.set(group!, []);
        }
        undoneAt.get(group!)!.push(...items.map((body) => ({ at: original.seq as number, body })));
        break;
      }
      case "transaction.imported":
      case "transaction.reimported": {
        const source = e.batch_id ? (q.get(db, "SELECT source FROM import_batches WHERE id = ?", e.batch_id)?.source as string | undefined) : undefined;
        const label = source ? sourceLabel(ledger, source, e.batch_id, tx?.account_id) : "Unknown source";
        let init: Row | null = null;
        if (data && "description" in data) init = data;
        else if (!touchedUndone && tx) init = rebuildInitial(tx, rowEvents.filter((x) => x.seq > e.seq));
        const started = e.batch_id ? batchData(ledger, e.batch_id).started_by : undefined;
        const startedBy = typeof started === "string" ? { startedBy: started } : {};
        if (!init) {
          push(e, { kind: "downloaded", sourceLabel: label, ...startedBy });
          break;
        }
        push(e, {
          kind: "downloaded",
          sourceLabel: label,
          ...startedBy,
          ...(init.pending != null ? { pending: !!init.pending } : {}),
          ...(init.description != null ? { description: init.description } : {}),
          ...(typeof data?.amount === "number" ? { amount: data.amount } : {}),
        });
        payeeLine(e, init.payee_id, init.payee_by, init.rule_id);
        categoryLine(e, init.category_id, init.category_source, init.rule_id, init.similar_count ?? data?.similar_count);
        break;
      }
      case "transaction.history_added": {
        const source = e.batch_id ? (q.get(db, "SELECT source FROM import_batches WHERE id = ?", e.batch_id)?.source as string | undefined) : undefined;
        const started = e.batch_id ? batchData(ledger, e.batch_id).started_by : undefined;
        push(e, { kind: "history_added", sourceLabel: source ? sourceLabel(ledger, source) : "Unknown source", ...(typeof started === "string" ? { startedBy: started } : {}) });
        break;
      }
      // What it changed is read with the record that says the row was matched (below), so it is one line.
      case "transaction.history_matched":
        break;
      case "transaction.added":
        push(e, { kind: "added_by_you" });
        break;
      case TRANSFER_SIDE_ADDED:
        push(e, { kind: "transfer_side_added", otherAccount: (data?.other_account_id ? ((q.get(db, "SELECT name FROM accounts WHERE id = ?", data.other_account_id)?.name as string | undefined) ?? null) : null) });
        break;
      case "transaction.starting_balance":
        push(e, { kind: "starting_balance", amount: data?.amount ?? tx?.amount ?? 0 });
        break;
      case "transaction.starting_balance_adjusted":
        push(e, { kind: "starting_balance_adjusted", delta: data?.delta ?? 0, date: data?.date ?? "", recomputed: !!data?.recomputed });
        break;
      case "transaction.bank_updated": {
        const wentPosted = before.pending === 1 && after.pending === 0;
        const changes: { field: "date" | "amount" | "description" | "pending"; before: unknown; after: unknown }[] = [];
        for (const [col, field] of Object.entries(BANK_FIELDS)) {
          if (!(col in after) || after[col] === before[col]) continue;
          if (wentPosted && (field === "pending" || field === "description")) continue;
          changes.push({ field, before: field === "pending" ? !!before[col] : before[col], after: field === "pending" ? !!after[col] : after[col] });
        }
        if (wentPosted) {
          push(e, { kind: "posted", ...(after.bank_description != null && after.bank_description !== before.bank_description ? { description: after.bank_description } : {}) });
          if (changes.length) push(e, { kind: "bank_changed", changes });
        } else if (changes.length) push(e, { kind: "bank_changed", changes });
        if ("payee_id" in after && after.payee_id !== before.payee_id) payeeLine(e, after.payee_id, data?.payee_by, data?.rule_id);
        if (after.category_id && after.category_id !== before.category_id) categoryLine(e, after.category_id, after.category_source, data?.rule_id, data?.similar_count);
        break;
      }
      case "transaction.suggested":
        // An assistant's category guess: shown as gmoney's doing even though the request came in under a user's name.
        if (after.category_id) {
          const category = names.category(after.category_id);
          if (category) push(e, { kind: "category_guessed", category, how: "model", suggestedBy: originOf(proposals.get(data?.proposal_id), data) }, { by: "gmoney" });
        }
        break;
      // import_categories.created/updated and import_category_map.set/category_moved (a source's category setting and
      // its map) are not a transaction's history and stay hidden on purpose: the row's own guess line says where it came from.
      // transaction.guess_cleared (a dismissal clearing its guess) and proposal.category_moved (a category merged or
      // moved) are hidden on purpose: the dismissal and the category's own history already say it.
      case "proposal.created": {
        // A category proposal already reads as its guess above; a split has no other line.
        const p = proposals.get(e.entity_id);
        if (p && p.kind !== "category") {
          const parts = p.parts ? safeParse(p.parts) : null;
          const otherPayee = p.kind === "payee_merge" ? (names.payee(p.other_payee_id ?? data?.other_payee_id) ?? "another payee") : undefined;
          push(e, { kind: "proposed", proposal: p.kind, origin: originOf(p, data), ...(p.kind === "cleared" && parts?.to === "uncleared" ? { uncleared: true as const } : {}), ...(Array.isArray(parts) ? { parts: parts.length } : {}), ...(otherPayee ? { otherPayee } : {}) }, { by: "gmoney" });
        }
        break;
      }
      case "proposal.accepted":
      case "proposal.dismissed":
      case "proposal.superseded": {
        // A kept category guess reads as the approval itself; a kept split, a dismissal and the user replacing the
        // guess (a newer assistant's replacement stays hidden) get their own short line.
        const p = proposals.get(e.entity_id);
        if (!p || !eventStands(db, p.id, e.type)) break;
        if (e.type === "proposal.accepted") {
          if (p.kind === "split" || p.kind === "change" || isFixKind(p.kind)) push(e, { kind: "proposal_accepted", proposal: p.kind, origin: originOf(p) });
        } else if (e.type === "proposal.dismissed") push(e, { kind: "proposal_dismissed", proposal: p.kind, origin: originOf(p) });
        else if (data?.by === "user") push(e, { kind: "proposal_changed", proposal: p.kind, origin: originOf(p) });
        break;
      }
      case "transaction.reguessed":
        if (after.payee_id) payeeLine(e, after.payee_id, data?.payee_by, data?.rule_id);
        if (after.category_id) categoryLine(e, after.category_id, after.category_source, data?.rule_id, data?.similar_count);
        break;
      case "transaction.bank_conflict": {
        const proposed: Row = data?.proposed ?? {};
        push(e, { kind: "bank_conflict", changes: Object.entries(proposed).map(([k, v]) => ({ field: BANK_FIELDS[k] ?? k, after: k === "pending" ? !!v : v })) });
        break;
      }
      case "transaction.conflict_resolved":
        push(e, { kind: "conflict_resolved", tookBank: !!data?.acceptBank });
        break;
      case "record.created": {
        const rec = recById.get(e.entity_id);
        const kind = String(data?.matchKind ?? "new");
        if (!rec || data?.transactionId !== txId || kind === "new") break;
        if (kind === "history") {
          push(e, { kind: "history_matched", sourceLabel: sourceLabel(ledger, rec.source, rec.batch_id, rec.account_id), fields: historyFields(rowEvents.filter((x) => x.batch_id === e.batch_id)) });
          break;
        }
        // A pending row's own posted version arriving by a looser match is the row posting, not a second source.
        push(e, { kind: "matched", sourceLabel: sourceLabel(ledger, rec.source, rec.batch_id, rec.account_id), how: kind === "fingerprint" ? "fingerprint" : "auto" }, kind === "auto:pending" ? { fold: "pending" } : {});
        break;
      }
      case "record.relinked": {
        const rec = recById.get(e.entity_id);
        const how = after.match_kind;
        if (!rec || after.transaction_id !== txId || (how !== "accepted" && how !== "pending-replaced")) break;
        push(e, { kind: "merged", sourceLabel: sourceLabel(ledger, rec.source, rec.batch_id, rec.account_id), how }, how === "pending-replaced" ? { fold: "pending" } : {});
        break;
      }
      case "record.gone": {
        const rec = recById.get(e.entity_id);
        if (rec) push(e, { kind: "record_gone", sourceLabel: sourceLabel(ledger, rec.source, rec.batch_id, rec.account_id) });
        break;
      }
      case "transaction.flagged":
        push(e, { kind: "pending_disappeared" });
        break;
      case "transaction.removed":
        push(e, { kind: "removed" });
        break;
      case "transaction.put_back":
      case "transaction.restored":
        push(e, { kind: "restored" });
        break;
      case "transaction.payee_set": {
        const payee = names.payee(after.payee_id);
        if (payee) push(e, { kind: "payee_set", payee });
        break;
      }
      case "transaction.payee_restored": {
        const payee = names.payee(after.payee_id);
        if (payee) push(e, { kind: "payee_restored", payee });
        if (after.category_id) categoryLine(e, after.category_id, after.category_source, data?.rule_id, data?.similar_count);
        break;
      }
      case "proposal.reopened":
        // The guess coming back with its proposal reads as the restored row's own lines.
        break;
      case "transaction.payee_merged": {
        const from = names.payee(data?.from_id);
        const into = names.payee(data?.into_id ?? after.payee_id);
        if (from && into) push(e, { kind: "payee_merged", from, into });
        break;
      }
      case "transaction.category_moved":
        push(e, { kind: "category_moved", from: names.category(before.category_id) ?? null, to: names.category(after.category_id) ?? null });
        break;
      case "transaction.categorized":
        push(e, { kind: "categorized", category: names.category(after.category_id) ?? null });
        break;
      case "transaction.split":
        push(e, { kind: "split", ...(typeof data?.parts === "number" ? { parts: data.parts } : {}) });
        break;
      case "transaction.memo_set":
        push(e, { kind: "memo_set", memo: after.memo ?? null });
        break;
      case "transaction.approved":
        push(e, { kind: "approved" });
        break;
      case "transaction.date_kept":
        push(e, { kind: "date_kept", date: after.date });
        break;
      case "transaction.unapproved":
        push(e, { kind: "unapproved" });
        break;
      case "transaction.transfer_set":
        push(e, { kind: "transfer_linked", otherAccount: names.account(after.transfer_peer_id) ?? null });
        break;
      case "transfer.unlinked":
        if (e.entity === "transactions") push(e, { kind: "transfer_unlinked" });
        break;
      case "transfer.expected":
        push(e, { kind: "transfer_expected" });
        break;
      case "transfer.before_history":
        push(e, { kind: "transfer_before_history" });
        break;
      case "transfer.declined":
        push(e, { kind: "not_transfer" });
        break;
      case "transaction.reconciled":
        push(e, { kind: "reconciled" });
        break;
      case "transaction.moved": {
        const from = accountName(data?.from);
        const to = accountName(data?.to);
        if (from && to) push(e, { kind: "moved", from, to });
        break;
      }
      case "transaction.unmatched":
        push(e, { kind: "split_off" });
        break;
      case "transaction.unlocked":
        push(e, { kind: "unlocked" });
        break;
      case "transaction.cleared_set":
        push(e, { kind: "cleared_set", cleared: after.cleared === "cleared" });
        break;
      case "transaction.manual_edited":
        push(e, {
          kind: "manual_edited",
          changes: (["date", "amount"] as const).filter((f) => f in after && after[f] !== before[f]).map((f) => ({ field: f, before: before[f], after: after[f] })),
        });
        break;
      case "transaction.deleted":
      case "transaction.manual_deleted":
      case "transaction.deleted_with_account": // seen only once Undo brings the account back: "Undone: deleted"
        push(e, { kind: "deleted" });
        break;
      case "retail.matched":
      case "retail.accepted":
      case "retail.dismissed": {
        const c = charges.get(e.entity_id);
        if (!c || !eventStands(db, c.id, e.type)) break;
        const rows = ordersOfCharge(db, c)
          .map((id) => q.get(db, "SELECT order_ref, date FROM retail_orders WHERE id = ?", id))
          .filter((o): o is Row => !!o);
        const receipt = (o: Row) => isRetailer(c.retailer) && RETAILERS[c.retailer].receipt(o.order_ref);
        const orders = rows.filter((o) => !receipt(o)).map((o) => o.order_ref as string);
        const receipts = rows.filter(receipt).map((o) => o.date as string);
        const kind = e.type === "retail.matched" ? "order_matched" : e.type === "retail.accepted" ? "order_accepted" : "order_dismissed";
        const byItem = typeof data?.by_item === "number" ? { byItem: data.by_item as number } : {};
        const attached = data?.attached ? { attached: true as const } : {};
        push(e, { kind, retailer: c.retailer, orders, receipts, ...byItem, ...attached }, e.type === "retail.matched" && !data?.attached ? { by: "gmoney" } : {});
        break;
      }
      case "batch.undone":
        push(e, { kind: "import_undone" });
        break;
    }
  };
  for (const e of events) handle(e);
  for (const [group, list] of undoneAt) (group as { items: Body[] }).items = list.sort((a, b) => a.at - b.at).map((x) => x.body);

  // In one batch a pending row taking its posted version shows as just "posted".
  const entries = out.filter((x, i) => !(x.fold && out.some((y, j) => j > i && y.kind === "posted" && y.batch === x.batch && x.batch)));
  const clean = entries.map(({ batch: _b, fold: _f, action: _a, ...rest }) => rest as HistoryEntry);
  const cut = clean.length > HISTORY_MAX;
  return { entries: cut ? clean.slice(clean.length - HISTORY_MAX) : clean, cut };
}

/** What a history import took into a row it matched, from the changes it wrote there. */
function historyFields(events: Row[]): ("payee" | "category" | "split" | "memo" | "approved")[] {
  const fields = new Set<"payee" | "category" | "split" | "memo" | "approved">();
  for (const e of events) {
    if (e.type !== "transaction.history_matched") continue;
    const after: Row = safeParse(e.data)?.after ?? {};
    if (after.payee_id) fields.add("payee");
    if (after.category_id) fields.add("category");
    // A category chosen with none named on the row itself: a split.
    else if (after.category_source === "user") fields.add("split");
    if (after.memo) fields.add("memo");
    if (after.approved) fields.add("approved");
  }
  return [...fields];
}

/**
 * The values the row had when it was imported, from recorded data only: today's row with the `undo.before` of
 * each later change of it applied, newest first.
 */
function rebuildInitial(current: Row, later: Row[]): Row {
  const state: Row = { ...current };
  for (const e of [...later].sort((a, b) => b.seq - a.seq)) {
    const u = e.data ? safeParse(e.data)?.undo : null;
    if (u?.op === "update" && u.before) Object.assign(state, u.before);
  }
  const source = state.category_source;
  return {
    description: state.bank_description ?? null,
    pending: state.pending,
    payee_id: state.payee_id,
    category_id: state.category_id,
    category_source: source === "rule" || source === "history" || source === "inflow" || source === "similar" || source === "imported" ? source : null,
  };
}

/** The event an undo or redo goes back to: through any chain of undos to the change the user made. */
function originalOf(db: Ledger["db"], e: Row): Row | undefined {
  let cur: Row | undefined = e;
  for (let i = 0; i < 1000 && cur?.type === "undo.applied"; i++) {
    const undoes: unknown = (safeParse(cur.data) ?? {}).undoes;
    cur = typeof undoes === "number" ? q.get(db, "SELECT * FROM events WHERE seq = ?", undoes) : undefined;
  }
  return cur && cur.type !== "undo.applied" ? cur : undefined;
}

function safeParse(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
