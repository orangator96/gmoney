/**
 * The web app keeps its own copies of what the server sends, since it imports no other module. Each line stops
 * type-checking when something the server can send no longer fits the web's copy (the web may leave fields out),
 * so the check is `pnpm typecheck`, not the test run.
 *
 * Only the types listed are checked. Not yet checkable: Tx, TxPage and TransactionDetail, because core types a
 * transaction loosely (`Row & {…}`), without fields the web declares.
 */
import { describe, it } from "vitest";
import type * as web from "../apps/web/src/api.ts";
import type * as core from "../packages/core/src/index.ts";
import type * as files from "../packages/fileimport/src/index.ts";
import type * as auth from "../apps/web/src/auth.ts";

const fits = <Web, _Core extends Web>() => {};
type ApiLess<T> = T extends unknown ? Omit<T, "who"> : never;

describe("web types match the core's", () => {
  it("(checked by the type checker)", () => {
    fits<web.HistoryBody, core.HistoryBody>();
    // The server turns core's ids into `who` (and `startedBy` into `imported`).
    fits<ApiLess<web.HistoryEntry>, core.HistoryEntry>();
    fits<web.DetailRecord, core.DetailRecord>();
    fits<web.WayResult, core.WayResult>();
    fits<web.FacetColumn, core.FacetColumn>();
    fits<web.FacetOption, core.FacetOption>();
    fits<web.SelectionRow, core.SelectionRow>();
    fits<web.BulkResult, core.BulkResult>();
    fits<web.BudgetLine, core.BudgetLine>();
    fits<web.BudgetView, core.BudgetView>();
    fits<web.BudgetSuggestion, core.Suggestion>();
    fits<web.EnvelopeDetail, core.EnvelopeDetail>();
    fits<web.CardDetail, core.CardDetail>();
    fits<web.SchemeNode, core.SchemeNode>();
    fits<web.CategoryScheme, core.CategoryScheme>();
    fits<web.PayeeInfo, core.Payee>();
    fits<web.LookalikePair, core.LookalikePair>();
    fits<web.Household, core.Household>();
    fits<web.MemberRole, core.Role>();
    fits<Omit<web.Member, "you">, core.Member>();
    fits<auth.Role, core.Role>();
    fits<auth.PendingInvite, core.InviteInfo>();
    fits<auth.Removal["shared"][number], core.NeedsOwner>();
    fits<web.ImportCategoryItem, core.ImportCategoryItem>();
    fits<web.ImportCategorySetting, core.ImportCategorySetting>();
    fits<web.Category, core.CategoryNode>();
    fits<web.CategorySetView, core.CategorySetView>();
    fits<web.InvestmentNews, core.InvestmentActivity>();
    fits<web.TxList, core.TransactionList>();
    fits<web.MoneyReport, core.MoneyReport>();
    // Both ways, so the pickers offer every preset and interval the core takes.
    fits<web.DatePresetId, core.DatePresetId>();
    fits<core.DatePresetId, web.DatePresetId>();
    fits<web.IntervalId, core.IntervalId>();
    fits<core.IntervalId, web.IntervalId>();
    fits<web.ReportSettings, core.ReportSettings>();
    fits<web.WhatChanged, core.WhatChanged>();
    fits<web.AgainstId, core.AgainstId>();
    fits<core.AgainstId, web.AgainstId>();
    fits<web.TxQuery, core.TransactionQuery>();
    fits<web.ReviewProposal, core.ProposalView>();
    fits<web.MigrationIssue, core.MigrationIssue>();
    fits<auth.TokenScope, core.TokenScope>();
    fits<web.DateFormat, files.DateFormat>();
    fits<web.AmountMapping, files.AmountMapping>();
    fits<web.CsvMapping, files.CsvMapping>();
    fits<web.StatementChoice, files.StatementChoice>();
    fits<web.CategoriesPreview, files.CategoriesPreview>();
    fits<web.StatementPreview, files.StatementPreview>();
    fits<web.ImportPreview, files.Preview>();
    fits<web.ImportProfile, files.ImportProfile>();
    fits<web.RetailPreview, files.RetailPreview>();
    fits<web.RetailImported, files.RetailImported>();
    fits<web.TransactionOrder, core.TransactionOrder>();
    fits<web.OrderItem, core.RetailOrderItem>();
    fits<web.OrderListing, core.RetailOrderListing>();
    fits<web.OrderCharge, core.RetailOrderCharge>();
    fits<web.OrderTransaction, core.OrderTransaction>();
    fits<web.ReconcileReport, core.ReconcileReport>();
    fits<web.StatementCheck, core.StatementCheck>();
    fits<web.ReconcileRow, core.ReconcileRow>();
    fits<web.ReconcileCause, core.ReconcileCause>();
    fits<web.TypedPair, core.TypedPair>();
    fits<web.MovePreview, core.MovePreview>();
    fits<core.MovePreview, web.MovePreview>();
    fits<NonNullable<web.Account["bank_check"]>, core.BankCheck>();
    fits<web.AccountOutcome, core.AccountOutcome>();
    fits<web.AssistantSuggestions, core.AssistantSuggestions>();
    fits<web.SuggestionsOutcome, core.SuggestionsOutcome>();
    fits<web.ApplySuggestionsResult, Omit<core.ApplySuggestionsResult, "categorizedPayees">>();
  });
});
