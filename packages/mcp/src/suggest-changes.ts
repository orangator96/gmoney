// What `suggest_changes` asks for, turned into the suggestions core stores (docs/specs/2026-12-31-assistant-suggestions).
// An assistant says what should be different about a row; how that is kept depends on the row, which it needn't know.
import { cleanProposalText, normalizeTransactionQuery, PROPOSAL_LIMITS, type ProposalItem } from "@gmoney/core";
import { z } from "zod";
import type { ReadLedger } from "./read.ts";

const splitPart = z.object({ categoryId: z.string(), amount: z.number().int().describe("Whole cents, same sign as the transaction"), memo: z.string().optional() });

export const changeItem = z.object({
  transactionId: z.string().optional().describe("The transaction to change; left out only with add"),
  categoryId: z.string().min(1).optional().describe("A category id from list_categories, or the ref (starting new:) of a create in your open suggest_category_changes set"),
  split: z.array(splitPart).min(PROPOSAL_LIMITS.partsMin).max(PROPOSAL_LIMITS.partsMax).optional().describe("Parts that add up to the transaction's amount exactly; not with categoryId"),
  payee: z.string().min(1).optional().describe("Another payee name"),
  memo: z.string().optional().describe(`Another memo, at most ${PROPOSAL_LIMITS.memoMax} characters; empty clears it`),
  cleared: z.enum(["cleared", "uncleared"]).optional().describe("Mark it cleared or not"),
  transferWith: z.string().optional().describe("The id of the transaction that is the other side: link the two as a transfer"),
  unlinkTransfer: z.literal(true).optional().describe("It isn't a transfer: unlink it from its other side"),
  delete: z.literal(true).optional().describe("Remove the transaction; goes with nothing else"),
  duplicateOf: z.string().optional().describe("The id of the copy that stays: remove this one as its duplicate; goes with nothing else"),
  add: z
    .object({ accountId: z.string(), date: z.iso.date(), amount: z.number().int().describe("Whole cents, negative is money out"), payee: z.string(), categoryId: z.string().optional(), memo: z.string().optional() })
    .optional()
    .describe("A transaction that is missing; goes with nothing else"),
  reason: z.string().describe(`One short sentence on why, at most ${PROPOSAL_LIMITS.reasonMax} characters; items with the same reason are shown together`),
});

export type ChangeRequest = z.infer<typeof changeItem>;

/** One suggestion to store for an item, or why the item can't become one. */
export interface Planned {
  what: ProposalItem["kind"];
  item: ProposalItem;
  /** Said with the result when core will keep less than was sent. */
  note?: string;
}

export interface PlannedItem {
  target: { transactionId: string } | { accountId: string } | { transactionId: null };
  planned: Planned[];
  /** The accounts whose totals it can change. */
  accountIds: string[];
  /** Why none of the item is suggested, or why one part of it isn't. */
  refused: { what?: ProposalItem["kind"]; message: string }[];
}

type Row = { id: string; account_id: string; approved: unknown; transfer_peer_id?: string | null };

function readRows(ledger: ReadLedger, ids: string[]): Map<string, Row> {
  const rows = new Map<string, Row>();
  for (let i = 0; i < ids.length; i += 50) {
    for (const r of ledger.pageTransactions(normalizeTransactionQuery({ ids: ids.slice(i, i + 50) }), { limit: 50 }).rows) rows.set(r.id, r as unknown as Row);
  }
  return rows;
}

const cut = (memo: string | undefined) => memo !== undefined && cleanProposalText(memo, Number.MAX_SAFE_INTEGER).length > PROPOSAL_LIMITS.memoMax;
const cutNote = (...memos: (string | undefined)[]) => (memos.some(cut) ? { note: `The memo was cut to ${PROPOSAL_LIMITS.memoMax} characters.` } : {});

const FIELDS = ["categoryId", "split", "payee", "memo", "cleared", "transferWith", "unlinkTransfer", "delete", "duplicateOf"] as const;

/** Why the fields of one item don't go together, or null. */
function misfit(r: ChangeRequest): string | null {
  const given = FIELDS.filter((f) => r[f] !== undefined);
  if (r.add) return r.transactionId !== undefined || given.length ? "add goes by itself, with a reason." : null;
  if (!r.transactionId) return "Give a transactionId, or add.";
  if ((r.delete || r.duplicateOf !== undefined) && given.length > 1) return "delete and duplicateOf go by themselves.";
  if (r.categoryId !== undefined && r.split) return "A split has its own categories: send split or categoryId.";
  if (r.transferWith !== undefined && r.unlinkTransfer) return "Send transferWith or unlinkTransfer, not both.";
  if ((r.transferWith !== undefined || r.unlinkTransfer) && (r.categoryId !== undefined || r.split)) return "A transfer takes no category or split.";
  return given.length ? null : "Say what to change.";
}

/** The suggestions for one item, by what the row is now. */
function plan(r: ChangeRequest, row: Row | undefined): Planned[] {
  const reason = r.reason;
  if (r.add) return [{ what: "add", item: { kind: "add", ...r.add, reason }, ...cutNote(r.add.memo) }];
  const transactionId = r.transactionId!;
  if (r.delete) return [{ what: "delete", item: { kind: "delete", transactionId, reason } }];
  if (r.duplicateOf !== undefined) return [{ what: "duplicate", item: { kind: "duplicate", keepId: r.duplicateOf, removeId: transactionId, reason } }];
  const out: Planned[] = [];
  const { payee, memo, categoryId, split } = r;
  const splitNote = cutNote(...(split ?? []).map((p) => p.memo));
  // A waiting row holds its category or split as Glen's guess; on an approved one they wait as a change. A row that
  // isn't there is sent on for core to say so.
  const waiting = !!row && !row.approved;
  // A category that is only suggested isn't there to put on the row, so it waits as a change whatever the row is.
  const asGuess = waiting && categoryId !== undefined && !categoryId.startsWith("new:");
  if (asGuess) out.push({ what: "category", item: { kind: "category", transactionId, categoryId, reason } });
  if (waiting && split) out.push({ what: "split", item: { kind: "split", transactionId, parts: split, reason }, ...splitNote });
  const change = { ...(payee !== undefined ? { payee } : {}), ...(memo !== undefined ? { memo } : {}), ...(!asGuess && categoryId !== undefined ? { categoryId } : {}), ...(!waiting && split ? { split } : {}) };
  if (Object.keys(change).length) out.push({ what: "change", item: { kind: "change", transactionId, ...change, reason }, ...cutNote(memo, ...(waiting ? [] : (split ?? []).map((p) => p.memo))) });
  if (r.cleared) out.push({ what: "cleared", item: { kind: "cleared", transactionId, to: r.cleared, reason } });
  if (r.transferWith !== undefined) out.push({ what: "link", item: { kind: "link", transactionId, otherId: r.transferWith, reason } });
  if (r.unlinkTransfer) out.push({ what: "unlink", item: { kind: "unlink", transactionId, reason } });
  return out;
}

export function planSuggestions(ledger: ReadLedger, requests: ChangeRequest[]): PlannedItem[] {
  const rows = readRows(ledger, [...new Set(requests.flatMap((r) => (r.transactionId ? [r.transactionId] : [])))]);
  // Removing one side of a duplicate pair of transfers removes the other sides too, so their accounts change as well.
  const peers = readRows(ledger, [...new Set(requests.flatMap((r) => (r.duplicateOf === undefined ? [] : ([rows.get(r.transactionId ?? "")?.transfer_peer_id ?? []].flat() as string[]))))]);
  const taken = new Set<string>();
  return requests.map((r) => {
    const target = r.add && !r.transactionId ? { accountId: r.add.accountId } : { transactionId: r.transactionId ?? null };
    const why = misfit(r);
    if (why) return { target, planned: [], accountIds: [], refused: [{ message: why }] };
    const row = rows.get(r.transactionId ?? "");
    const refused: PlannedItem["refused"] = [];
    const planned = plan(r, row).filter(({ what }) => {
      if (what === "add") return true;
      // Core lets a newer suggestion take the older one's place, which inside one call would lose it without a word.
      const key = `${r.transactionId}\n${what}`;
      if (!taken.has(key)) return !!taken.add(key);
      refused.push({ what, message: "Another item in this call already does this for the transaction. Send one item per transaction." });
      return false;
    });
    const accountIds = [r.add?.accountId, row?.account_id, peers.get(row?.transfer_peer_id ?? "")?.account_id].filter((id): id is string => !!id);
    return { target, planned, accountIds, refused };
  });
}
