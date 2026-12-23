import { MATCH } from "./match.ts";

/**
 * The states of a transfer side whose other side hasn't turned up. `awaiting` is gmoney's own; `expected` (the other
 * account isn't in gmoney yet) and `before_history` (the other side is older than that account's history) are what the
 * user said, and nothing gmoney works out replaces them. All three pair like any other.
 */
export const WAITING_STATES = ["awaiting", "expected", "before_history"] as const;
export const isWaiting = (state: unknown) => (WAITING_STATES as readonly string[]).includes(state as string);
export const WAITING_SQL = `(${WAITING_STATES.map((s) => `'${s}'`).join(", ")})`;

/**
 * A bank account paying a card, from its wording: the only other side such a row can have is a card. Case doesn't
 * matter to LIKE.
 */
const PAYS_A_CARD = `ta.type != 'credit' AND t.amount < 0
  AND (t.bank_description LIKE '%CARD%' OR t.bank_description LIKE '%CRD%')
  AND (t.bank_description LIKE '%PAYMENT%' OR t.bank_description LIKE '%PMT%' OR t.bank_description LIKE '%PYMT%'
    OR t.bank_description LIKE '%EPAY%' OR t.bank_description LIKE '%AUTOPAY%')`;

/** Money sent to a person reads like a transfer too, and is often spending, so it is never marked on its own. */
const TO_A_PERSON = `(COALESCE(t.bank_description, '') LIKE '%VENMO%' OR COALESCE(t.bank_description, '') LIKE '%ZELLE%')`;

/**
 * The accounts `t` could pair with whose rows pass `row`: a card's payment comes from a bank account, and a payment to a
 * card lands on one. One index lookup per account, so it costs the same however much history there is.
 */
const otherAccounts = (row: string) => `SELECT 1 FROM accounts ta JOIN accounts oa ON oa.id != ta.id
  WHERE ta.id = t.account_id
    AND CASE WHEN ta.type = 'credit' AND t.amount > 0 THEN oa.type IN ('checking', 'savings', 'cash')
             WHEN ${PAYS_A_CARD} THEN oa.type = 'credit'
             ELSE 1 END
    AND EXISTS (SELECT 1 FROM transactions o WHERE o.account_id = oa.id AND o.deleted = 0 AND o.is_starting_balance = 0 ${row})`;

/**
 * Over `transactions t`: the other side is older than gmoney's history, so the row counts as a transfer with no
 * category and isn't waiting. Either the user said so, or gmoney is waiting and every account it could pair with starts
 * too late for even its first row to be inside the pairing window. The automatic case is worked out on each read, never
 * stored, so older history, an undone import or a changed account can't leave it stale. A row that has a category or
 * splits after all is neither: it shows them and counts.
 */
export const BEFORE_HISTORY = `(t.transfer_state IN ('awaiting', 'before_history') AND t.category_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM splits s WHERE s.transaction_id = t.id)
  AND (t.transfer_state = 'before_history' OR (NOT ${TO_A_PERSON}
    AND EXISTS (${otherAccounts("")})
    AND NOT EXISTS (${otherAccounts(`AND o.date <= date(t.date, '+${MATCH.transferWindow} days')`)}))))`;
