import type { Ledger } from "@gmoney/core";
import type { Scenario } from "@gmoney/corpus";

export interface Score {
  /** truth transactions that should exist at the end */
  expected: number;
  /** each represented by exactly one live ledger transaction */
  correct: number;
  missing: string[];
  duplicated: string[];
  wronglyMerged: number;
  wrongAmount: string[];
  wrongPending: string[];
  /** live transactions that should have been removed (declined pending rows) */
  leftovers: string[];
  duplicateSuggestions: { right: number; wrong: number };
  transfers: {
    expected: number;
    linked: number;
    suggested: number;
    missed: string[];
    wrongLinks: number;
    wrongSuggestions: number;
  };
  oneSided: { expected: number; awaiting: number; wronglyPaired: number };
  /** store order matches: charges whose items are known, those matched to exactly them, and matches that are wrong */
  orders: { expected: number; linked: number; wrong: string[] };
  /** accounts whose posted ledger balance differs from the bank's reported balance */
  balanceMismatches: string[];
}

/** Which of the bank's accounts became which ledger account. */
export function sourceAccounts(ledger: Ledger) {
  return ledger.db.prepare("SELECT external_account_id, account_id FROM source_accounts").all() as { external_account_id: string; account_id: string }[];
}

export function truthMap(ledger: Ledger, scenario: Scenario) {
  const rowToTruth = new Map(scenario.rows.map((r) => [r.id, r.truthId]));
  const txToTruth = new Map<string, string>();
  const truthToTx = new Map<string, string[]>();
  const merged = new Set<string>();
  const live = ledger.db.prepare("SELECT id FROM transactions WHERE deleted = 0").all() as { id: string }[];
  for (const { id } of live) {
    const recs = ledger.db.prepare("SELECT external_id, raw FROM imported_records WHERE transaction_id = ?").all(id) as { external_id: string | null; raw: string | null }[];
    // A file's row isn't among the feed's: it says its own truth.
    const truths = new Set(recs.map((r) => ((r.external_id ? rowToTruth.get(r.external_id) : undefined) ?? (r.raw && JSON.parse(r.raw).truth))).filter(Boolean) as string[]);
    if (truths.size > 1) merged.add(id);
    // A transaction carrying a posted row belongs to that row's truth.
    const t = [...truths][0];
    if (!t) continue;
    txToTruth.set(id, t);
    truthToTx.set(t, [...(truthToTx.get(t) ?? []), id]);
  }
  return { txToTruth, truthToTx, merged };
}

/** `pasted`: the orders came from pasted pages, where a charge for part of an order may rightly name no items. */
export function score(ledger: Ledger, scenario: Scenario, asOf: string, { pasted = false } = {}): Score {
  const { txToTruth, truthToTx, merged } = truthMap(ledger, scenario);
  const get = (id: string) => ledger.db.prepare("SELECT * FROM transactions WHERE id = ?").get(id) as any;
  const out: Score = {
    expected: 0,
    correct: 0,
    missing: [],
    duplicated: [],
    wronglyMerged: merged.size,
    wrongAmount: [],
    wrongPending: [],
    leftovers: [],
    duplicateSuggestions: { right: 0, wrong: 0 },
    transfers: { expected: 0, linked: 0, suggested: 0, missed: [], wrongLinks: 0, wrongSuggestions: 0 },
    oneSided: { expected: 0, awaiting: 0, wronglyPaired: 0 },
    orders: { expected: 0, linked: 0, wrong: [] },
    balanceMismatches: [],
  };
  for (const a of ledger.db.prepare("SELECT id, name, bank_balance FROM accounts").all() as any[]) {
    const posted = (ledger.db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE account_id = ? AND deleted = 0 AND pending = 0").get(a.id) as any).s;
    if (a.bank_balance != null && posted !== a.bank_balance) out.balanceMismatches.push(`${a.name}: ledger ${posted} vs bank ${a.bank_balance}`);
  }

  for (const t of scenario.truth) {
    const rows = scenario.rows.filter((r) => r.truthId === t.id && r.visibleFrom <= asOf);
    const visibleNow = rows.some((r) => r.visibleUntil === null || r.visibleUntil > asOf);
    const txs = truthToTx.get(t.id) ?? [];
    if (t.kind === "declined") {
      if (!visibleNow && txs.length) out.leftovers.push(t.id);
      continue;
    }
    if (rows.length === 0) continue; // not reported yet
    out.expected++;
    if (txs.length === 0) out.missing.push(t.id);
    else if (txs.length > 1) out.duplicated.push(t.id);
    else {
      out.correct++;
      const tx = get(txs[0]);
      const posted = t.postDate !== null && t.postDate <= asOf;
      if (posted && tx.amount !== t.amount) out.wrongAmount.push(t.id);
      if (!!tx.pending !== !posted) out.wrongPending.push(t.id);
    }
  }

  const sugg = ledger.db.prepare("SELECT * FROM match_suggestions").all() as any[];
  for (const s of sugg) {
    const a = txToTruth.get(s.transaction_id);
    const b = txToTruth.get(s.other_transaction_id);
    if (s.kind === "duplicate" && s.status === "open") {
      if (a && a === b) out.duplicateSuggestions.right++;
      else out.duplicateSuggestions.wrong++;
    }
  }

  const truthById = new Map(scenario.truth.map((t) => [t.id, t]));
  const done = new Set<string>();
  for (const t of scenario.truth) {
    if (t.kind === "one-sided-transfer" && t.postDate && t.postDate <= asOf) {
      out.oneSided.expected++;
      const tx = (truthToTx.get(t.id) ?? []).map(get)[0];
      if (tx?.transfer_state === "awaiting") out.oneSided.awaiting++;
      if (tx?.transfer_peer_id) out.oneSided.wronglyPaired++;
    }
    if (!t.transferPeer || done.has(t.id)) continue;
    const peer = truthById.get(t.transferPeer)!;
    done.add(t.id);
    done.add(peer.id);
    if (!t.postDate || !peer.postDate || t.postDate > asOf || peer.postDate > asOf) continue;
    out.transfers.expected++;
    const a = truthToTx.get(t.id)?.[0];
    const b = truthToTx.get(peer.id)?.[0];
    const ta = a ? get(a) : null;
    if (ta && ta.transfer_peer_id === b) out.transfers.linked++;
    else if (a && b && sugg.some((s) => s.kind === "transfer" && s.status === "open" && ((s.transaction_id === a && s.other_transaction_id === b) || (s.transaction_id === b && s.other_transaction_id === a)))) out.transfers.suggested++;
    else out.transfers.missed.push(`${t.id}<->${peer.id}`);
  }
  // Links and open suggestions between transactions that are not truly a pair.
  const live = ledger.db.prepare("SELECT id, transfer_peer_id FROM transactions WHERE deleted = 0 AND transfer_peer_id IS NOT NULL").all() as any[];
  for (const l of live) {
    const a = txToTruth.get(l.id);
    const b = txToTruth.get(l.transfer_peer_id);
    if (!a || !b || truthById.get(a)?.transferPeer !== b) out.transfers.wrongLinks += 0.5; // counted from both sides
  }
  for (const s of sugg.filter((x) => x.kind === "transfer" && x.status === "open")) {
    const a = txToTruth.get(s.transaction_id);
    const b = txToTruth.get(s.other_transaction_id);
    if (!a || !b || truthById.get(a)?.transferPeer !== b) out.transfers.wrongSuggestions++;
  }
  // A match, suggested or accepted, pays exactly what the charge really paid, or it is wrong.
  const paid = ledger.db
    .prepare("SELECT c.transaction_id AS tx, i.name FROM retail_charges c LEFT JOIN retail_charge_items x ON x.charge_id = c.id LEFT JOIN retail_items i ON i.id = x.item_id WHERE c.transaction_id IS NOT NULL AND c.state IN ('suggested', 'accepted')")
    .all() as { tx: string; name: string | null }[];
  const itemsByTx = new Map<string, string[]>();
  for (const p of paid) itemsByTx.set(p.tx, [...(itemsByTx.get(p.tx) ?? []), p.name ?? ""]);
  const names = (list: string[]) => [...list].sort().join("|");
  // A charge for part of an order may name no items: then its order must be the one that holds what was paid for.
  const ofOrder = ledger.db.prepare("SELECT i.name FROM retail_charges c JOIN retail_items i ON i.order_id = c.order_id WHERE c.transaction_id = ? AND c.state IN ('suggested', 'accepted')");
  for (const [txId, items] of itemsByTx) {
    const t = truthById.get(txToTruth.get(txId) ?? "");
    const partial = pasted && items.every((i) => !i);
    const inOrder = partial ? new Set((ofOrder.all(txId) as { name: string }[]).map((r) => r.name)) : null;
    const right = !!t?.orderItems && (inOrder ? t.orderItems.every((i) => inOrder.has(i)) : names(t.orderItems) === names(items));
    if (!right) out.orders.wrong.push(`${t?.id ?? txId}: ${names(items)}`);
    else out.orders.linked++;
  }
  if (scenario.orderFiles) out.orders.expected = scenario.truth.filter((t) => t.orderItems && t.postDate && t.postDate <= asOf).length;
  return out;
}

export function headline(s: Score) {
  const accuracy = s.expected ? s.correct / s.expected : 1;
  return {
    accuracy: Math.round(accuracy * 1000) / 10,
    missing: s.missing.length,
    duplicated: s.duplicated.length,
    merged: s.wronglyMerged,
    wrongAmount: s.wrongAmount.length,
    wrongPending: s.wrongPending.length,
    leftovers: s.leftovers.length,
    dupSuggest: `${s.duplicateSuggestions.right}/${s.duplicateSuggestions.wrong}`,
    transfers: `${s.transfers.linked}L+${s.transfers.suggested}S/${s.transfers.expected}`,
    transferMissed: s.transfers.missed.length,
    transferWrong: s.transfers.wrongLinks + s.transfers.wrongSuggestions,
    oneSidedAwaiting: `${s.oneSided.awaiting}/${s.oneSided.expected}`,
    balanceOff: s.balanceMismatches.length,
    orders: `${s.orders.linked}/${s.orders.expected}`,
    orderMissed: s.orders.expected - s.orders.linked,
    orderWrong: s.orders.wrong.length,
  };
}
