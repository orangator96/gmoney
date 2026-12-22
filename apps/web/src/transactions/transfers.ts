import type { Account } from "../api.ts";

/** The accounts a row in `accountId` can be a transfer with: every other open one. */
export const transferAccounts = (accounts: Account[], accountId: string) => accounts.filter((a) => a.id !== accountId && !a.closed).map((a) => ({ id: a.id, name: a.name }));

/** What marking a transfer did, for the notice. */
export const transferDone = (amount: number, account: string, added: boolean) =>
  added
    ? `Marked as a transfer ${amount < 0 ? "to" : "from"} ${account}. Added its other side there; your bank's copy will match it.`
    : `Linked as a transfer with ${account}.`;
