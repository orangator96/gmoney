import type { Ledger } from "@gmoney/core";

/** What a tool may touch: reads only (`fixesFor` and `categoryChanges` roll back the dry run they make). `execute`, `db`, the row writers and `getAccount` (every column, last four digits included) aren't on this type. */
export type ReadLedger = Pick<Ledger, "listAccounts" | "listCategories" | "listPayees" | "pageTransactions" | "transactionDetail" | "balanceSeries" | "summary" | "moneyReport" | "whatChanged" | "listProposals" | "budgetView" | "reconcileReport" | "statementCheck" | "findDuplicates" | "fixesFor" | "categoryChanges" | "categoryUses">;
