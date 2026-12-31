import { AGAINST_CHOICES, BY_CHOICES, type ChangeReason, type WhatChanged, CHANGES_MAX, type CategoryChange, CommandError, DATE_PRESETS, DUPLICATE_PAGE, type FixItem, normalizeTransactionQuery, parseReportSettings, scopeAtLeast, type MoneyReport, type ProposalItem, type ProposalOrigin, type ProposalResult, type ReportLine, type ReportSettings, type TokenScope, TRACKING_NO_CATEGORY, GUESS_SOURCES, PROPOSAL_LIMITS } from "@gmoney/core";
import { changeItem, planSuggestions, type ChangeRequest } from "./suggest-changes.ts";
import { z } from "zod";
import { maskNumbers, projectAccount, projectBank, projectBudget, projectCategory, projectCategorySet, projectCategoryUse, projectDuplicates, projectFixAccount, projectHistory, projectPayee, projectProposal, projectReconcile, projectRecord, projectRow, projectSeries, projectStatement, projectSuggestedAccount, money } from "./project.ts";
import type { ReadLedger } from "./read.ts";
import { HELP_TOPICS, HELP_TOPIC_IDS } from "./help.ts";

export interface HouseholdInfo {
  id: string;
  name: string;
}

export const TX_PAGE_DEFAULT = 50;
export const TX_PAGE_MAX = 100;
export const DUPLICATE_PAGE_DEFAULT = 10;
export const PAYEE_DEFAULT = 25;
export const PAYEE_MAX = 50;
export const GROUP_DEFAULT = 30;
export const GROUP_MAX = 100;

const clamp = (n: number | undefined, def: number, max: number) => Math.max(1, Math.min(Math.trunc(n ?? def), max));

const date = z.string().describe("YYYY-MM-DD");
const FILTERS = {
  show: z.enum(["all", "review", "uncategorized", "transfers"]).optional().describe("Which list: all, review (waiting for the user), uncategorized or transfers"),
  accountId: z.string().optional(),
  search: z.string().optional().describe("Words to look for in payee, description, memo, category or amount"),
  dateFrom: date.optional().describe("Inclusive start date, YYYY-MM-DD"),
  dateTo: date.optional().describe("Inclusive end date, YYYY-MM-DD"),
  payeeIds: z.array(z.string()).optional(),
  categoryIds: z.array(z.string()).optional().describe('Category ids, "uncategorized", or "transfer:<accountId>"'),
  accountIds: z.array(z.string()).optional(),
  amountDirection: z.enum(["in", "out"]).optional(),
  amountMin: z.number().int().optional().describe("Smallest amount, whole cents, a magnitude"),
  amountMax: z.number().int().optional().describe("Largest amount, whole cents, a magnitude"),
  status: z.enum(["review", "approved"]).optional(),
};

/** What every tool reads through: one household's ledger, read-only, and the list of households. */
export interface ToolContext {
  ledger: ReadLedger;
  households: { list: () => HouseholdInfo[]; current: () => string };
  /** Who is calling; an absent caller is an outside MCP client, the widest view. */
  caller?: Caller;
  /** Told about each call by an outside MCP client, so it can be logged. The tools have no write access of their own. */
  log?: (entry: ToolLogEntry) => void;
  /** What the caller's token allows: a tool whose `needs` is above it is refused (read when left out, as for gmoney's own features). */
  scope?: TokenScope;
  /** The host's way to leave proposals (core's proposal command). The tools never write; they hand items to this. */
  propose?: (origin: ProposalOrigin, items: ProposalItem[], actor?: string) => ProposalResult[];
  /** Who is acting, passed to `propose` as the event actor (user:<id>/token:<tid> for a token); the host's default otherwise. */
  actor?: string;
  /** The person's local day, which date presets like this month mean; the server's day when left out. */
  today?: string;
  /** For an in-app feature: the model it runs on and the AI call row behind this call, recorded with its proposals. */
  feature?: { model?: string | null; aiCallId?: string | null };
}

export type Caller = { kind: "mcp"; client?: string } | { kind: "feature"; feature: string };

export interface ToolLogEntry {
  client: string | null;
  tool: string;
  dataClasses: string[];
  ok: boolean;
  durationMs: number;
}

/** Tools an in-app feature never gets: other households' names and ids must not reach a model. */
export const FEATURE_HIDDEN = new Set(["list_households"]);

/**
 * One read-only tool, independent of any transport: the MCP server wraps these, and gmoney's own in-app AI features
 * call the same handlers through `callTool`. `shares` is the plain-language list of what the tool returns, for a
 * "what this shares" screen; keep it in step with the projections in project.ts.
 */
export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  shares: string;
  /** The data classes this tool's output can carry: ids from @gmoney/ai's DATA_CLASSES (a test keeps the two in step). */
  dataClasses: string[];
  /** The access level a token needs to run this tool: read when left out; suggest or write for tools that propose or change things. */
  needs?: TokenScope;
  inputSchema: S;
  handler: (ctx: ToolContext, args: z.infer<z.ZodObject<S>>) => unknown;
}

const tool = <S extends z.ZodRawShape>(t: ToolDef<S>) => t as unknown as ToolDef;
const accountsRaw = (ctx: ToolContext) => ctx.ledger.listAccounts() as Record<string, any>[];
const NEVER = "never account numbers, last four digits, bank ids or connection secrets";

/**
 * The report behind an `in_and_out` answer, for the app to draw as a tile. The model never sees it: it rides in
 * `forUser`, only for gmoney's own features. `days` are what the settings' dates meant when asked.
 */
export interface ReportTileRef {
  report: "in-and-out" | "what-changed";
  settings: ReportSettings;
  days: { from: string; to: string };
  /** What changed: the range compared with, unless it was an average. */
  earlier?: { from: string; to: string };
  /** What changed: the day it was asked, which the preset's ranges are counted from again. */
  asked?: string;
  visual: "bars" | "over-time" | "changes";
}

const serverDay = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

type Category = ReturnType<ReadLedger["listCategories"]>[number];

/** The ids of a category and those under it, from the tree: a money-in line names no parent. */
function categoryAndUnder(tree: Category[], id: string): Set<string> {
  const ids = new Set([id]);
  for (const c of tree) if (c.parent_id && ids.has(c.parent_id)) ids.add(c.id);
  return ids;
}

/** How many categories that changed, and payees in each, an answer lists. The rest are counted and added up. */
const CHANGE_CATEGORIES = 8;
const CHANGE_PAYEES = 5;

const REASON_WORDS: Record<ChangeReason, string> = {
  new: "new",
  notLastTime: "not last time",
  notThisTime: "not this time",
  moreOften: "more often",
  lessOften: "less often",
  more: "more",
  less: "less",
  costsMore: "costs more",
  costsLess: "costs less",
  refund: "refund",
};

/** The largest changes, in the order given (most added first), and what is left out so the sums still add up. */
function largest<T extends { change: number }>(lines: T[], limit: number) {
  const kept = new Set(lines.filter((l) => l.change !== 0).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, limit));
  const rest = lines.filter((l) => !kept.has(l));
  return { kept: lines.filter((l) => kept.has(l)), rest: rest.length ? { count: rest.length, ...both("change", rest.reduce((sum, l) => sum + l.change, 0)) } : null };
}

function projectChanges(r: WhatChanged) {
  const categories = largest(r.categories, CHANGE_CATEGORIES);
  const average = typeof r.against === "string" && r.against.startsWith("average-");
  return {
    now: r.now,
    against: r.against,
    comparedWith: r.earlier.length ? { ranges: r.earlier.length, from: r.earlier.at(-1)!.from, to: r.earlier[0]!.to } : null,
    ...(r.nothingBefore ? { nothingBefore: r.nothingBefore } : {}),
    moneyOut: {
      ...both("now", r.totals.now),
      ...(r.totals.before === null ? {} : { ...both("before", r.totals.before), ...both("change", r.totals.change!) }),
    },
    categories: categories.kept.map((c) => {
      const payees = largest(c.payees, CHANGE_PAYEES);
      return {
        category: maskNumbers(c.name),
        ...(c.kind === "tracking" ? { trackingAccount: true } : {}),
        ...both("now", c.now),
        ...both("before", c.before),
        ...both("change", c.change),
        payees: payees.kept.map((p) => ({
          payee: maskNumbers(p.name),
          ...both("change", p.change),
          timesNow: p.now.times,
          // Against an average the counts are of all its ranges together, which reads as a rise in how often.
          ...(average ? {} : { timesBefore: p.before.times }),
          reasons: Object.entries(p.reasons).map(([reason, cents]) => ({ reason: REASON_WORDS[reason as ChangeReason], ...both("amount", cents) })),
        })),
        ...(payees.rest ? { otherPayees: payees.rest } : {}),
      };
    }),
    ...(categories.rest ? { otherCategories: categories.rest } : {}),
    ...(r.unapproved.count ? { notApproved: waiting(r.unapproved) } : {}),
    ...(r.leftOut.count ? { leftOut: { count: r.leftOut.count, ...both("amount", r.leftOut.amount) } } : {}),
  };
}

/**
 * Category lines with their full path, so a parent's total (which includes its children's) reads as one. In a report
 * about one category, the lines above it hold only its money, so they are left to the path.
 */
function reportLines(lines: ReportLine[], paths: Map<string, string>, only: Set<string> | null) {
  return lines.filter((l) => !only || only.has(l.id!)).map((l) => ({ id: l.id, category: maskNumbers(paths.get(l.id!) ?? l.name), total: l.total, totalText: money(l.total) }));
}

const both = <K extends string>(key: K, cents: number) => ({ [key]: cents, [`${key}Text`]: money(cents) }) as Record<K | `${K}Text`, number | string>;

/** What waits for approval, which the totals hold as uncategorized. */
const waiting = (w: MoneyReport["unapproved"]) => ({ count: w.count, ...both("amount", w.amount) });

function projectReport(r: MoneyReport, withPeriods: boolean, tree: Category[], only: Set<string> | null) {
  const paths = new Map(tree.map((c) => [c.id, c.path.join(" > ")]));
  const side = (s: MoneyReport["out"]) => ({
    categories: reportLines(s.categories, paths, only),
    ...(s.uncategorized ? { uncategorized: both("total", s.uncategorized.total) } : {}),
    ...(s.tracking.length ? { trackingAccounts: s.tracking.map((l) => ({ account: maskNumbers(l.name), ...both("total", l.total) })) } : {}),
  });
  return {
    from: r.from,
    to: r.to,
    accounts: Array.isArray(r.accounts) ? "the ones asked for" : r.accounts,
    totals: { ...both("in", r.totals.in), ...both("out", r.totals.out), ...both("net", r.totals.net) },
    ...(withPeriods ? { interval: r.interval, periods: r.periods.map((p) => ({ from: p.from, to: p.to, ...both("in", p.in), ...both("out", p.out) })) } : {}),
    moneyIn: side(r.in),
    moneyOut: side(r.out),
    transactions: r.counted,
    notApproved: waiting(r.unapproved),
    ...(r.leftOut.count ? { possibleTransfersLeftOut: { count: r.leftOut.count, ...both("amount", r.leftOut.amount) } } : {}),
  };
}

const READ_TOOLS: readonly ToolDef[] = [
  tool({
    name: "app_help",
    title: "How to use gmoney",
    description:
      "How to do something in gmoney, or where something is: returns one short help topic. Use it for every how-to or where-is question, and for whether gmoney can do something (topic not-available lists what it can't yet). export-and-backups covers exporting and downloading data.",
    shares: "gmoney's own help text; nothing of yours",
    dataClasses: [],
    inputSchema: { topic: z.enum(HELP_TOPIC_IDS as [string, ...string[]]) },
    handler: (_ctx, { topic }) => {
      const t = HELP_TOPICS[topic as keyof typeof HELP_TOPICS];
      return { title: t.title, help: t.text.join("\n") };
    },
  }),
  tool({
    name: "list_households",
    title: "List households",
    description: "The households on this server, and which one this connection reads.",
    shares: "each household's id and name, and which one is in use",
    dataClasses: [],
    inputSchema: {},
    handler: ({ households }) => households.list().map((h) => ({ id: h.id, name: h.name, current: h.id === households.current() })),
  }),
  tool({
    name: "list_accounts",
    title: "List accounts",
    description:
      "Open accounts with their balance (every row), cleared and posted balances, how many rows await approval, how each connects, the bank's last reported balance and whether gmoney agrees with it (rows typed in that the bank doesn't have yet don't count against it). syncFailed means the connection needs attention: its last sync failed, or brought data while a bank had trouble. Money is integer cents.",
    shares: `account names, types and balances, how each connects and when it last synced, the bank's last reported balance; ${NEVER}`,
    dataClasses: ["accounts", "balances", "dates"],
    inputSchema: {},
    handler: (ctx) => accountsRaw(ctx).map(projectAccount),
  }),
  tool({
    name: "list_categories",
    title: "List categories",
    description:
      "The category tree, depth first, with each category's full path. With usage: true each also says how many transactions and rules use it, when it was last used, whether it is in the budget or has a goal, and whether it is hidden itself; ask for that before suggesting category changes.",
    shares: "category names and how they nest; with usage, how many transactions and rules use each, the day it was last used, and whether it is budgeted or has a goal",
    dataClasses: ["categories", "dates"],
    inputSchema: { usage: z.boolean().optional().describe("Add what uses each category. Makes the answer much longer") },
    handler: ({ ledger, caller }, { usage }) => {
      // gmoney's own features don't suggest category changes, so their models aren't sent what uses each category.
      const uses = usage && caller?.kind !== "feature" ? new Map(ledger.categoryUses().map((u) => [u.id, u])) : null;
      return ledger.listCategories().map((c) => ({ ...projectCategory(c), ...(uses ? projectCategoryUse(c, uses.get(c.id)) : {}) }));
    },
  }),
  tool({
    name: "find_payees",
    title: "Find payees",
    description: "Payees with how many transactions each has, most used first.",
    shares: "payee names and how many transactions each has",
    dataClasses: ["payees"],
    inputSchema: { search: z.string().optional(), limit: z.number().int().optional().describe(`Default ${PAYEE_DEFAULT}, at most ${PAYEE_MAX}`) },
    handler: ({ ledger }, { search, limit }) => {
      const needle = (search ?? "").trim().toLowerCase();
      return ledger
        .listPayees()
        .filter((p) => !needle || p.name.toLowerCase().includes(needle))
        .slice(0, clamp(limit, PAYEE_DEFAULT, PAYEE_MAX))
        .map(projectPayee);
    },
  }),
  tool({
    name: "list_transactions",
    title: "List transactions",
    description:
      "Transactions newest first, filtered like the Transactions screen. Amounts are integer cents (negative is money out). Returns { total, rows, next }; pass next as cursor for the following page.",
    shares: `date, amount, payee, the bank's description (long numbers masked), category, memo, account name, cleared and review state; ${NEVER}`,
    dataClasses: ["dates", "amounts", "payees", "descriptions", "categories", "memos", "accounts"],
    inputSchema: {
      ...FILTERS,
      guessedFrom: z.array(z.enum(GUESS_SOURCES)).optional().describe("Only rows waiting for review whose category was guessed one of these ways (each row's guessedFrom). To find guesses worth correcting, ask for history, similar, imported and inflow"),
      cursor: z.string().optional(),
      limit: z.number().int().optional().describe(`Default ${TX_PAGE_DEFAULT}, at most ${TX_PAGE_MAX}`),
    },
    handler: ({ ledger }, { cursor, limit, ...filters }) => {
      const query = normalizeTransactionQuery(filters);
      const page = ledger.pageTransactions(query, { cursor, limit: clamp(limit, TX_PAGE_DEFAULT, TX_PAGE_MAX) });
      return { total: page.total, rows: page.rows.map(projectRow), next: page.next };
    },
  }),
  tool({
    name: "get_transaction",
    title: "Get a transaction",
    description: "One transaction with what each bank record said, and its history (what happened to it and when).",
    shares: `one transaction as in the list, what each bank record said (long numbers masked) and the history of changes to it; ${NEVER}`,
    dataClasses: ["dates", "amounts", "payees", "descriptions", "categories", "memos", "accounts"],
    inputSchema: { id: z.string() },
    handler: ({ ledger }, { id }) => {
      const d = ledger.transactionDetail(id);
      if (!d) throw new CommandError("There's no transaction with that id.", "not_found");
      return { transaction: projectRow(d.transaction), mergedInto: d.mergedInto, records: d.records.map(projectRecord), history: d.history.map(projectHistory), historyCut: !!d.historyCut };
    },
  }),
  tool({
    name: "spending_summary",
    title: "Spending summary",
    description:
      "Exact totals of money out and in over a date range, grouped by category, payee, account or month, with the same filters as list_transactions. In is money under Ready to Assign and the categories inside it (isIncome in list_categories) plus uncategorized money into accounts other than cards and loans; everything else is out, net of refunds (so a category's out can be below zero). Split transactions count by their split categories. Starting balances are left out, and so are transfers between accounts, including rows that look like one side of a transfer whose other side isn't linked yet, unless includeTransfers is true. A transaction not yet approved counts as uncategorized, whatever category it shows; when notApproved isn't zero, say how much is waiting. Tracking-only accounts (investments, loans) are left out unless accountId or accountIds names them; their purchases and sales never count. Amounts are integer cents. Use this, not list_transactions, whenever you need a total or a count.",
    shares: "totals of money in and out by category, payee, account or month, how many transactions each covers, and how much is not approved",
    dataClasses: ["amounts", "dates", "categories", "payees", "accounts"],
    inputSchema: { ...FILTERS, groupBy: z.enum(["category", "payee", "account", "month"]).optional().describe("Default category"), includeTransfers: z.boolean().optional(), limit: z.number().int().optional().describe(`Default ${GROUP_DEFAULT}, at most ${GROUP_MAX} groups, biggest first`) },
    handler: ({ ledger }, { groupBy, includeTransfers, limit, ...filters }) => {
      const query = normalizeTransactionQuery(filters);
      const s = ledger.summary(query, { groupBy: groupBy ?? "category", includeTransfers: !!includeTransfers });
      const cap = clamp(limit, GROUP_DEFAULT, GROUP_MAX);
      return {
        groupBy: groupBy ?? "category",
        groups: s.groups.slice(0, cap).map((g) => ({ key: g.key, label: maskNumbers(g.label), out: g.outflow, outText: money(g.outflow), in: g.inflow, inText: money(g.inflow), net: g.net, netText: money(g.net), transactions: g.count })),
        moreGroups: Math.max(0, s.groups.length - cap),
        totals: { out: s.totals.outflow, outText: money(s.totals.outflow), in: s.totals.inflow, inText: money(s.totals.inflow), net: s.totals.net, netText: money(s.totals.net), transactions: s.totals.count },
        notApproved: waiting(s.unapproved),
      };
    },
  }),
  tool({
    name: "in_and_out",
    title: "Money in and out",
    description:
      "The In and out report: money in, money out and the difference over a date range, by category, and by week, month or year when `by` is given. Use it for totals, for one category's spending and for how spending changed over time. Money in is Ready to Assign and the categories inside it (isIncome in list_categories) plus uncategorized money into accounts other than cards and loans; everything else is out, net of refunds (so it can be below zero). Starting balances, transfers between accounts and rows that look like one side of a transfer are left out. A category's total includes the categories under it, so don't add a parent to its children. A transaction not yet approved counts as uncategorized, whatever category it shows; when notApproved isn't zero, say how much is waiting. Dates are a preset (`dates`) or `dateFrom` and `dateTo`; this month when neither is given. Accounts are the ones on budget unless `accounts` or `accountIds` says otherwise. Amounts are integer cents.",
    shares: "totals of money in and out by category and by period, tracking account names with their totals, and how many transactions are counted, not approved or left out",
    dataClasses: ["amounts", "dates", "categories", "accounts"],
    inputSchema: {
      dates: z.enum(DATE_PRESETS).optional().describe("A preset; year-to-date ends today, this-year runs to December 31"),
      dateFrom: date.optional().describe("First day, YYYY-MM-DD, instead of a preset"),
      dateTo: date.optional().describe("Last day; today when left out"),
      accounts: z.enum(["on-budget", "all", "tracking"]).optional().describe("Default on-budget"),
      accountIds: z.array(z.string()).optional().describe("Only these accounts"),
      categoryId: z.string().optional().describe("Only this category and those under it (an id from list_categories)"),
      by: z.enum(BY_CHOICES).optional().describe("Give the amounts for each day, week, 2 weeks, month, quarter or year too; a range with too many gets the next longer one"),
    },
    handler: (ctx, { dates, dateFrom, dateTo, accounts, accountIds, categoryId, by }) => {
      const today = ctx.today ?? serverDay();
      if (!dateFrom && dateTo) throw new CommandError("Give dateFrom with dateTo, or a preset in dates.");
      const ids = accountIds?.length ? [...new Set(accountIds)] : undefined;
      const settings = parseReportSettings({
        dates: dateFrom ? `${dateFrom}..${dateTo ?? today}` : dates,
        accounts: ids ? ids.join(",") : accounts,
        by,
        category: categoryId,
      });
      const report = ctx.ledger.moneyReport(settings, { today });
      // The report falls back to the accounts on budget for ids it doesn't know, which would answer another question.
      if (ids && (!Array.isArray(report.accounts) || report.accounts.length !== ids.length)) throw new CommandError("There's no account with that id; use one from list_accounts.", "not_found");
      const tile: ReportTileRef = { report: "in-and-out", settings, days: { from: report.from, to: report.to }, visual: by && by !== "auto" ? "over-time" : "bars" };
      const tree = ctx.ledger.listCategories();
      const only = categoryId ? categoryAndUnder(tree, categoryId) : null;
      // Income has no tile here: one for a group holding income categories would mix money in with money out.
      const moneyIn = !!only && tree.some((c) => only.has(c.id) && c.income);
      return { ...projectReport(report, !!by, tree, only), ...(ctx.caller?.kind === "feature" && !moneyIn ? { forUser: tile } : {}) };
    },
  }),
  tool({
    name: "what_changed",
    title: "What changed in spending",
    description:
      "Why spending went up or down: money out over a date range against an earlier one, by top-level category and payee, with the reasons worked out from the transactions. Use it for \"why did I spend more this month?\" or what differs between two stretches of time. A range still running is cut off at today and compared with the same days. `against` is the range before (the default), the same range last year, or the average of the 3 or 12 ranges before; againstFrom and againstTo give any other range. A payee's reasons add up to its change, payees to their category and categories to the total. Repeat the reasons given and don't add your own. When comparedWith is null there is nothing to compare with. Only the largest changes are listed; otherCategories and otherPayees hold the rest. Money in isn't compared. Dates are a preset (`dates`) or `dateFrom` and `dateTo`; this month when neither is given. A transaction not yet approved counts as uncategorized; when notApproved is there, say how much is waiting. Amounts are integer cents, and a change above zero is more money spent.",
    shares: "money spent in two periods by category, payee names with how much and how often each was paid, tracking account names, and how many transactions are not approved or left out",
    dataClasses: ["amounts", "dates", "categories", "payees", "accounts"],
    inputSchema: {
      dates: z.enum(DATE_PRESETS).optional().describe("A preset; all-time is read as year-to-date"),
      dateFrom: date.optional().describe("First day, YYYY-MM-DD, instead of a preset"),
      dateTo: date.optional().describe("Last day; today when left out"),
      accounts: z.enum(["on-budget", "all", "tracking"]).optional().describe("Default on-budget"),
      accountIds: z.array(z.string()).optional().describe("Only these accounts"),
      against: z.enum(AGAINST_CHOICES).optional().describe("Default before"),
      againstFrom: date.optional().describe("First day of another range to compare with, instead of `against`"),
      againstTo: date.optional().describe("Its last day"),
    },
    handler: (ctx, { dates, dateFrom, dateTo, accounts, accountIds, against, againstFrom, againstTo }) => {
      const today = ctx.today ?? serverDay();
      if (!dateFrom && dateTo) throw new CommandError("Give dateFrom with dateTo, or a preset in dates.");
      if (!againstFrom !== !againstTo) throw new CommandError("Give againstFrom and againstTo together.");
      const ids = accountIds?.length ? [...new Set(accountIds)] : undefined;
      const settings = parseReportSettings({
        dates: dateFrom ? `${dateFrom}..${dateTo ?? today}` : dates,
        accounts: ids ? ids.join(",") : accounts,
        against: againstFrom ? `${againstFrom}..${againstTo}` : against,
      });
      const report = ctx.ledger.whatChanged(settings, { today });
      // As in in_and_out: the report would answer for the accounts on budget instead.
      if (ids && (!Array.isArray(report.accounts) || report.accounts.length !== ids.length)) throw new CommandError("There's no account with that id; use one from list_accounts.", "not_found");
      // An average can't be given as days, not even one of a single period: over hand-picked days it steps differently.
      const average = typeof settings.against === "string" && settings.against.startsWith("average-");
      const earlier = average ? undefined : report.earlier[0];
      const tile: ReportTileRef | null = report.now ? { report: "what-changed", settings, days: report.now, asked: today, ...(earlier ? { earlier } : {}), visual: "changes" } : null;
      return { ...projectChanges(report), ...(tile && ctx.caller?.kind === "feature" ? { forUser: tile } : {}) };
    },
  }),
  tool({
    name: "get_budget",
    title: "Budget",
    description:
      "The envelope budget as the Budget screen shows it. While `budgeting` is false nothing is allocated (budgeting wasn't started, or was stopped): `available` is the one number, and there are no envelopes. Otherwise: toDistribute is money not given to anything (below zero means over-allocated); each line has allocated (what it started the period with plus what was put in), spent and available, a group being the sum of the envelopes under it, so don't add a group to them. A line with budgeted false was never given money: its spending already came out of toDistribute, so it isn't overspent. A line with countsFrom leaves out spending before that day (a group, when any envelope under it does), so for spending over a longer time use in_and_out; null allocated and available mean the period is before the envelope was in use. toDistribute, belowZero, cardDebt, each card's balanceOwed and debt, goals, usualMonth and wentOverOnCardsThisMonth are as of today whatever the period; a card's available, what is set aside to pay it, is at the period's end. onTheWay lists one side of a payment or transfer still in flight: a negative amount left that account, a positive one arrived in it. aheadOfUsual marks an envelope spending faster this month than in its own past months, with where it is heading; don't judge pace yourself. A transaction not yet approved is in no envelope; when notApproved.count isn't zero, say how much is waiting. The period is this month unless dateFrom and dateTo say otherwise. Use this for any question about the budget, never spending totals. It only reads: nothing here can move money. Amounts are integer cents.",
    shares: "the budget: category names with what was allocated, spent and available, any goal and whether it is ahead of usual, card names with balances and debt, and totals",
    dataClasses: ["categories", "amounts", "dates", "accounts", "balances"],
    inputSchema: { dateFrom: z.iso.date().optional().describe("First day of the period, YYYY-MM-DD"), dateTo: z.iso.date().optional().describe("Last day of the period") },
    handler: (ctx, { dateFrom, dateTo }) => {
      const view = ctx.ledger.budgetView({ today: ctx.today ?? serverDay(), from: dateFrom, to: dateTo });
      const paths = new Map(ctx.ledger.listCategories().map((c) => [c.id, c.path.join(" > ")]));
      return projectBudget(view, paths);
    },
  }),
  tool({
    name: "get_account_balance_history",
    title: "Account balance history",
    description:
      "An account's running balance over a period: balance (every row), cleared and posted, plus money in and out per period. One point per period end. At most 366 days or 120 months.",
    shares: "one account's balance at each day or month end, and money in and out per period",
    dataClasses: ["accounts", "balances", "dates", "amounts"],
    inputSchema: { accountId: z.string(), dateFrom: date, dateTo: date, granularity: z.enum(["day", "month"]).optional().describe("Default day") },
    handler: ({ ledger }, { accountId, dateFrom, dateTo, granularity }) =>
      projectSeries(ledger.balanceSeries(accountId, { from: dateFrom, to: dateTo, granularity: granularity ?? "day" })),
  }),
  tool({
    name: "get_bank_balance",
    title: "Bank-reported balance",
    description: "The balance the bank last reported for each account (or one), when, whether gmoney agrees with it and, where it doesn't, how far its posted total is from it. A difference of 0 with agrees false means rows the balance already holds aren't marked cleared. Only the latest is returned.",
    shares: `account names, the bank's last reported balance and when, and the difference from gmoney's total; ${NEVER}`,
    dataClasses: ["accounts", "balances", "dates"],
    inputSchema: { accountId: z.string().optional() },
    handler: (ctx, { accountId }) => {
      const all = accountsRaw(ctx);
      if (accountId && !all.some((a) => a.id === accountId)) throw new CommandError("There's no open account with that id.", "not_found");
      return all.filter((a) => !accountId || a.id === accountId).map(projectBank);
    },
  }),
  tool({
    name: "check_account",
    title: "Check an account against its bank",
    description:
      "Why gmoney and the bank differ for one account, as the Reconcile panel works it out: the difference (gmoney's posted total less the bank's balance), the last day it matched and the first day it didn't, likely causes with their transactions, and what is still waiting for the bank. A cause is a lead to check, not a finding. Where you have a suggest tool, it can propose the fixes. For an account the bank gave no balance for, use check_statement. Amounts are integer cents. Each list holds at most 100 rows and gives the count.",
    shares: `one account's difference from the bank, when it went off, and the transactions that may explain it (date, amount, payee, bank description); ${NEVER}`,
    dataClasses: ["accounts", "balances", "dates", "amounts", "payees", "descriptions"],
    inputSchema: { accountId: z.string() },
    handler: (ctx, { accountId }) => {
      const account = (ctx.ledger.listAccounts({ closed: true }) as Record<string, any>[]).find((a) => a.id === accountId);
      if (!account) throw new CommandError("There's no account with that id.", "not_found");
      if (!account.bank_check) {
        const why = account.type === "investment" ? "An investment account's value moves with the market, so it can't be checked." : "The bank hasn't given a balance for this account. Ask the user for a statement's ending date and balance and use check_statement.";
        return { accountId, canCheck: false as const, note: why };
      }
      return { canCheck: true as const, ...projectReconcile(ctx.ledger.reconcileReport(accountId)) };
    },
  }),
  tool({
    name: "check_statement",
    title: "Check an account against a statement",
    description:
      "Whether an account's posted transactions add up to a statement's ending balance on its ending date. The balance is integer cents in gmoney's sign: money owed, as on a card or loan statement, is below zero. status is adds_up, off (difference is gmoney's total less the balance) or too_early (the date is before the account's first transaction or starting balance). notCounted lists transactions not yet cleared when it only adds up without them.",
    shares: `whether one account adds up to a statement, gmoney's total on that date, and any uncleared transactions left out; ${NEVER}`,
    dataClasses: ["accounts", "balances", "dates", "amounts", "payees", "descriptions"],
    inputSchema: { accountId: z.string(), date: z.iso.date().describe("The statement's ending date, YYYY-MM-DD"), balance: z.number().int().describe("The ending balance, whole cents; money owed is below zero") },
    handler: ({ ledger }, { accountId, date, balance }) => projectStatement(ledger.statementCheck(accountId, date, balance)),
  }),
  tool({
    name: "find_duplicates",
    title: "Find possible duplicates",
    description:
      "Pairs of transactions in one account with the same amount, at most 3 days apart, newest first: candidates, not findings. Each side has the transaction as in list_transactions, the other side when it is a linked transfer, and which import or connection brought it and when. sameImport means one import listed both, which usually means two real purchases; read both bank descriptions before calling a pair a duplicate. Pairs the user chose to keep apart are left out. 10 pairs a page unless limit says otherwise (at most 100); pass next as cursor. Nothing here changes anything. To have the user remove one, use your suggest tool if you have one; without it, tell them which transactions to delete or merge.",
    shares: `pairs of look-alike transactions in one account (date, amount, payee, bank description, category, memo), their other sides, and which import or connection brought each; ${NEVER}`,
    dataClasses: ["accounts", "dates", "amounts", "payees", "descriptions", "categories", "memos"],
    inputSchema: { accountId: z.string(), dateFrom: z.iso.date().optional().describe("Only pairs with a transaction on or after this day"), dateTo: z.iso.date().optional().describe("Only pairs with a transaction on or before this day"), cursor: z.string().optional(), limit: z.number().int().optional().describe(`Pairs a page, default ${DUPLICATE_PAGE_DEFAULT}, at most 100 (10 for gmoney's own features)`) },
    handler: (ctx, { accountId, dateFrom, dateTo, cursor, limit }) => {
      // Ask Glen cuts a long answer short, so a feature gets no more than the default.
      const size = clamp(limit, DUPLICATE_PAGE_DEFAULT, ctx.caller?.kind === "feature" ? DUPLICATE_PAGE_DEFAULT : DUPLICATE_PAGE);
      return projectDuplicates(ctx.ledger.findDuplicates({ accountId, dateFrom, dateTo, cursor, limit: size }));
    },
  }),
  tool({
    name: "list_suggestions",
    title: "List suggestions",
    description: "Suggestions waiting for the user (or settled), with what was suggested, for which transaction, by whom, and whether they are out of date. Read only.",
    shares: "each suggestion's kind, the transaction ids, the suggested payee names, memos, category names, cleared marks, category changes and amounts, the reason given, who suggested it, and its status",
    dataClasses: ["categories", "amounts", "payees", "memos", "dates"],
    inputSchema: { status: z.enum(["open", "accepted", "dismissed", "superseded", "all"]).optional().describe("Default open"), limit: z.number().int().optional().describe("Default 50, at most 200") },
    handler: ({ ledger }, { status, limit }) => ledger.listProposals({ status: status ?? "open", limit: clamp(limit, 50, 200) }).map(projectProposal),
  }),
];

const SUGGEST_NOTE = "This only proposes: the user reviews every suggestion in gmoney and decides, and nothing changes until they accept it. ";
const reasonField = z.string().optional().describe("One short sentence on why, at most 280 characters");
const fixReason = z.string().describe("One short sentence on why, at most 280 characters; items with the same reason are shown together");
const modelField = z.string().optional().describe("The model you are, if you know it (shown to the user as self-reported)");

/** Who is suggesting, from the caller: an MCP client by the name it gave, an in-app feature by its own name. */
function originOf(ctx: ToolContext, model: string | undefined): ProposalOrigin {
  const c = ctx.caller;
  if (c?.kind === "feature") return { kind: "feature", name: c.feature, model: ctx.feature?.model ?? null, aiCallId: ctx.feature?.aiCallId ?? null };
  return { kind: "mcp", name: c?.client || "An MCP client", model: model ?? null };
}

/** Hands items to the host's `propose` and reports each one's outcome next to the transaction it was for. */
function suggest(ctx: ToolContext, model: string | undefined, items: ProposalItem[]) {
  if (!ctx.propose) throw new CommandError("Suggestions aren't turned on here.");
  const results = ctx.propose(originOf(ctx, model), items, ctx.actor);
  return {
    note: "Nothing changed for the user yet: each suggestion waits for their review.",
    results: results.map((r, i) => ({ transactionId: (items[i] && "transactionId" in items[i]! ? items[i]!.transactionId : null) ?? null, ...r })),
  };
}

/** The kinds whose applying can change an account's total or difference. */
const MOVES_TOTALS = new Set(["cleared", "add", "duplicate", "delete"]);

/** `suggest_changes`: what each item became, and what that does to the accounts it can move. */
function suggestChanges(ctx: ToolContext, model: string | undefined, requests: ChangeRequest[]) {
  if (!ctx.propose) throw new CommandError("Suggestions aren't turned on here.");
  const planned = planSuggestions(ctx.ledger, requests);
  const flat = planned.flatMap((p) => p.planned);
  const made: ProposalResult[] = [];
  // An item can be several suggestions, and core takes only so many at once.
  for (let i = 0; i < flat.length; i += PROPOSAL_LIMITS.itemsPerCall) {
    made.push(...ctx.propose(originOf(ctx, model), flat.slice(i, i + PROPOSAL_LIMITS.itemsPerCall).map((x) => x.item), ctx.actor));
  }
  const touched = new Set<string>();
  let n = 0;
  const results = planned.map((p) => {
    const suggestions: object[] = p.planned.map(({ what, note }) => {
      const r = made[n++]!;
      if (r.status === "skipped") return { what, ...r };
      if (MOVES_TOTALS.has(what)) for (const id of p.accountIds) touched.add(id);
      return { what, ...r, ...(note ? { note } : {}) };
    });
    suggestions.push(...p.refused.map((r) => ({ ...(r.what ? { what: r.what } : {}), status: "skipped", code: "invalid", message: r.message })));
    return { ...p.target, suggestions };
  });
  // A dry run of what is open, so only when something here can move a total.
  const accounts = touched.size ? ctx.ledger.suggestionsOutcome({ accountId: touched.size === 1 ? [...touched][0] : null }).accounts : [];
  return {
    note: "Nothing changed for the user yet: each suggestion waits for them to apply it.",
    results,
    accounts: accounts.filter((a) => touched.has(a.accountId)).map(projectSuggestedAccount),
  };
}

/**
 * Tools that leave proposals. Never listed or callable unless the host turns suggesting on (`ctx.scope`), and they
 * write nothing themselves: the host's `propose` does, into the proposals table and the row's guess, for the user to
 * accept or dismiss in the app.
 */
export const SUGGEST_TOOLS: readonly ToolDef[] = [
  tool({
    name: "suggest_changes",
    title: "Suggest changes to transactions",
    needs: "suggest",
    description:
      SUGGEST_NOTE +
      `Suggest changes to up to ${PROPOSAL_LIMITS.itemsPerCall} transactions at once, waiting for review or approved. The user sees them on the Suggestions screen, unticks what they don't want and applies the rest together. Applying never approves a transaction. ` +
      "Each item has a reason and is one of: a transactionId with any of categoryId, split, payee, memo, cleared, transferWith and unlinkTransfer (split excludes categoryId; a transfer takes neither); a transactionId with delete: true, or with duplicateOf, the copy that stays; or add, a missing transaction or a plain row for an unexplained difference (take it from check_statement, after the duplicates you also suggest). " +
      "Send one item per transaction with everything for it: a newer suggestion replaces your earlier one. " +
      "A category may replace one gmoney only guessed (guessedFrom in list_transactions), never one a person or one of their rules set on a transaction waiting for review. " +
      "A category that doesn't exist yet can be used at once: call suggest_category_changes first, then give the ref of its create (new:pets) as categoryId. The user applies both together. " +
      "Before fixing an account that doesn't match its bank, check with check_account and find_duplicates, and suggest only what they back up. " +
      "Returns, for each item in order, what was created, already_suggested or skipped with a reason, and each affected account's difference from its bank now and with every open suggestion applied.",
    shares: "only ids and statuses (why a part was skipped or a memo cut), and each affected account's name, total and difference from its bank now and with the open suggestions applied",
    dataClasses: ["accounts", "amounts", "balances"],
    inputSchema: {
      items: z.array(changeItem).min(1).max(PROPOSAL_LIMITS.itemsPerCall),
      model: modelField,
    },
    handler: (ctx, { items, model }) => suggestChanges(ctx, model as string | undefined, items as ChangeRequest[]),
  }),
  tool({
    name: "suggest_fixes",
    title: "Suggest fixes to an account",
    needs: "suggest",
    description:
      SUGGEST_NOTE +
      "Suggest fixes for an account that doesn't match its bank. The user sees them on the Suggestions screen and applies them together. " +
      "duplicate: keepId is the transaction that stays, removeId the copy to remove; when both are linked transfers the two other sides are removed and kept with them. " +
      "cleared: mark one transaction cleared. add: add a missing transaction, or a plain row for an unexplained difference (amount in whole cents, negative is money out; take it from check_statement, after the duplicates you also suggest). " +
      "Check with check_account and find_duplicates first, and suggest only what they back up. A transaction with no copy can't be removed: tell the user. " +
      "Each item comes back created, already_suggested or skipped with a reason, and accounts gives each affected account's difference now and with every open fix applied.",
    shares: "only ids and statuses, and each affected account's total and difference from its bank now and with the open fixes applied",
    dataClasses: ["accounts", "amounts", "balances"],
    inputSchema: {
      items: z
        .array(
          z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("duplicate"), keepId: z.string(), removeId: z.string(), reason: fixReason }),
            z.object({ kind: z.literal("cleared"), transactionId: z.string(), reason: fixReason }),
            z.object({ kind: z.literal("add"), accountId: z.string(), date: z.iso.date(), amount: z.number().int(), payee: z.string(), categoryId: z.string().optional(), memo: z.string().optional(), reason: fixReason }),
          ]),
        )
        .min(1)
        .max(50),
      model: modelField,
    },
    handler: (ctx, { items, model }) => {
      if (!ctx.propose) throw new CommandError("Suggestions aren't turned on here.");
      const results = ctx.propose(originOf(ctx, model as string | undefined), items as FixItem[], ctx.actor);
      const mine = new Set(results.flatMap((r) => (r.status === "skipped" ? [] : [r.id])));
      const open = ctx.ledger.fixesFor(null);
      const touched = new Set(open.fixes.filter((f) => mine.has(f.id)).flatMap((f) => f.accountIds));
      // For the app's button under the answer: how many wait in each account this call left fixes on.
      const forUser = { fixes: [...touched].map((accountId) => ({ accountId, count: open.fixes.filter((f) => f.accountIds.includes(accountId)).length })) };
      return {
        note: "Nothing changed for the user yet: each fix waits for them on the Suggestions screen.",
        results,
        accounts: open.accounts.filter((a) => touched.has(a.accountId)).map(projectFixAccount),
        ...(ctx.caller?.kind === "feature" && touched.size ? { forUser } : {}),
      };
    },
  }),
  tool({
    name: "suggest_category_changes",
    title: "Suggest category changes",
    needs: "suggest",
    description:
      SUGGEST_NOTE +
      `Tidy up the category tree: create, rename, move, merge, delete, hide or show categories, ${CHANGES_MAX} changes at most, run in the order given. The person sees them together on the Suggestions screen, unticks what they don't want and applies the rest with one undo. ` +
      "Call list_categories with usage first. Send the whole set at once: it replaces your last one. A category is named by its id, or by the ref (starting new:) of an earlier create in the same set; a parent of null is the top level. " +
      "Merging moves a category's transactions, splits and rules into another, and takes the categories inside it along, so move out first any that should stay. Delete only works on an unused one. A group is just a category with others under it. " +
      "To file transactions in a category the set creates, then call suggest_changes with the create's ref as categoryId. If any change can't be made, nothing is suggested and every problem is listed.",
    shares: "each change with the category paths, how many transactions and rules it touches, its warnings, and what is left to distribute now and after",
    dataClasses: ["categories", "amounts"],
    inputSchema: {
      changes: z
        .array(
          z.object({
            action: z.enum(["create", "rename", "move", "merge", "delete", "hide", "show"]),
            ref: z.string().optional().describe("create: your own name for the new category, starting new:"),
            category: z.string().optional().describe("All but create: the category's id, or the ref of an earlier create"),
            name: z.string().optional().describe("create and rename: the new name"),
            parent: z.string().nullable().optional().describe("create and move: the id or ref of the category it goes under; null for the top level"),
            into: z.string().optional().describe("merge: the id or ref of the category that takes it in"),
            reason: reasonField,
          }),
        )
        .min(1)
        .max(CHANGES_MAX),
      summary: z.string().optional().describe("One short sentence on what the whole set does, at most 280 characters"),
      model: modelField,
    },
    handler: (ctx, { changes, summary, model }) => {
      if (!ctx.propose) throw new CommandError("Suggestions aren't turned on here.");
      const items: ProposalItem[] = [{ kind: "categories", changes: changes as CategoryChange[], summary: summary as string | undefined }];
      const [result] = ctx.propose(originOf(ctx, model as string | undefined), items, ctx.actor);
      if (result!.status === "skipped") {
        return { note: "Nothing was suggested.", status: result!.status, code: result!.code, message: result!.message, ...(result!.problems ? { problems: result!.problems.map((p) => ({ change: p.change, message: maskNumbers(p.message) })) } : {}) };
      }
      const set = ctx.ledger.categoryChanges();
      return { note: "Nothing changed for the user yet: the set waits for their review on the Suggestions screen.", status: result!.status, ...(set ? projectCategorySet(set) : {}) };
    },
  }),
  tool({
    name: "suggest_rule",
    title: "Suggest a rule",
    needs: "suggest",
    description:
      SUGGEST_NOTE +
      "Suggest a rule that files transactions whose bank description matches a pattern under a category and/or names their payee. The pattern is 3 to 100 characters, matched as contains (default) or equals; give a category, a payee name, or both. It shows to the user as a rule idea above To review. Skipped when an equal rule exists or the user dismissed an idea for this pattern. Returns created, already_suggested or skipped with a reason.",
    shares: "only ids and statuses: whether the suggestion was kept, already there, or skipped and why (the suggestion itself waits for the user in gmoney)",
    dataClasses: [],
    inputSchema: {
      pattern: z.string().describe("Text the bank description contains (or equals), 3 to 100 characters"),
      matchType: z.enum(["contains", "equals"]).optional().describe("Default contains"),
      categoryId: z.string().optional(),
      payee: z.string().optional().describe("The payee name the rule sets"),
      reason: reasonField,
      model: modelField,
    },
    handler: (ctx, { pattern, matchType, categoryId, payee, reason, model }) =>
      suggest(ctx, model as string | undefined, [
        { kind: "rule", pattern: pattern as string, matchType: matchType as "contains" | "equals" | undefined, categoryId: categoryId as string | undefined, payee: payee as string | undefined, reason: reason as string | undefined },
      ]),
  }),
];

/** At most this many transactions in one preview. */
export const PREVIEW_MAX = 200;

/** One transaction in a preview of changes, as the user sees it: what it is now and what it would become. */
export interface PreviewRow {
  id: string;
  date: string;
  amount: number;
  account: string;
  description: string | null;
  /** The payee it has now, so every row says which transaction it is. */
  currentPayee: string | null;
  payee?: { from: string | null; to: string };
  category?: { from: string | null; to: string | null; fromName: string | null; toName: string | null };
  memo?: { from: string | null; to: string | null };
  approve?: boolean;
}

/** A preview for the user, beside what the model is told. The model never sees `forUser`; the app shows it. */
export interface ChangePreview {
  summary: string;
  rows: PreviewRow[];
}

const norm = (v: unknown) => (v == null ? null : String(v).trim() || null);

/**
 * Tools that plan changes for the user to approve. They change nothing: the result carries a preview (`forUser`) that
 * the app shows with a checkbox per row, and only the user's Apply sends the change (core's `applyChanges`). For
 * gmoney's own features only; an outside MCP client has no screen to show a preview on.
 */
export const PLAN_TOOLS: readonly ToolDef[] = [
  tool({
    name: "propose_changes",
    title: "Propose changes",
    description:
      `Propose changes to transactions for the user to review: a new payee name, category (an id from list_categories, or null to clear it), memo (null clears it), or approving it. Nothing changes now: the user sees a preview with a checkbox per transaction and applies all, some or none. Check numbers already show beside a "Check" payee, so don't rename checks just to add their number. Send every change for one request in one call, at most ${PREVIEW_MAX} transactions; a later call in the same answer adds to the preview. Returns how many are in the preview and which were left out and why.`,
    shares: "only how many changes are in the preview, and which transactions were left out and why (the preview itself is shown to the user, not sent to the model)",
    dataClasses: [],
    inputSchema: {
      summary: z.string().max(200).describe("One short line on what these changes do, shown above the preview"),
      changes: z
        .array(
          z.object({
            transactionId: z.string(),
            payee: z.string().optional().describe("The new payee name"),
            categoryId: z.string().nullable().optional().describe("Category id; null to clear"),
            memo: z.string().nullable().optional().describe("The new memo; null or empty to clear"),
            approve: z.boolean().optional().describe("true to approve it"),
          }),
        )
        .min(1)
        .max(PREVIEW_MAX),
    },
    handler: ({ ledger }, { summary, changes }) => {
      const list = changes as { transactionId: string; payee?: string; categoryId?: string | null; memo?: string | null; approve?: boolean }[];
      const cats = new Map(ledger.listCategories().map((c) => [c.id, c.path.join(" > ")]));
      const found = new Map<string, Record<string, any>>();
      const ids = [...new Set(list.map((c) => c.transactionId))];
      for (let i = 0; i < ids.length; i += 50) {
        for (const r of ledger.pageTransactions(normalizeTransactionQuery({ ids: ids.slice(i, i + 50) }), { limit: 50 }).rows) found.set(r.id, r);
      }
      const rows: PreviewRow[] = [];
      const skipped: { transactionId: string; reason: string }[] = [];
      const seen = new Set<string>();
      for (const c of list) {
        const t = found.get(c.transactionId);
        const skip = (reason: string) => skipped.push({ transactionId: c.transactionId, reason });
        if (!t) {
          skip("There's no transaction with that id.");
          continue;
        }
        if (seen.has(t.id)) {
          skip("Listed twice; the first one is kept.");
          continue;
        }
        const row: PreviewRow = { id: t.id, date: t.date, amount: t.amount, account: t.account, description: t.bank_description ?? null, currentPayee: norm(t.payee) };
        if (c.payee !== undefined) {
          const to = c.payee.trim();
          if (!to) {
            skip("A payee can't be empty.");
            continue;
          }
          if (to !== norm(t.payee)) row.payee = { from: norm(t.payee), to };
        }
        if (c.categoryId !== undefined) {
          const to = c.categoryId || null;
          const from = t.tracking ? null : (t.category_id ?? null);
          if (to && t.tracking) {
            skip(TRACKING_NO_CATEGORY);
            continue;
          }
          if (to && !cats.has(to)) {
            skip("There's no category with that id; use one from list_categories.");
            continue;
          }
          if (to !== from) {
            if (t.transfer_peer_id) {
              skip("It's a transfer between the user's accounts, which takes no category.");
              continue;
            }
            if (t.splits?.length) {
              skip("It's split; its parts are changed in its details.");
              continue;
            }
            row.category = { from, to, fromName: from ? (cats.get(from) ?? null) : null, toName: to ? cats.get(to)! : null };
          }
        }
        if (c.memo !== undefined) {
          const to = norm(c.memo);
          if (to && to.length > 500) {
            skip("Memos are at most 500 characters.");
            continue;
          }
          if (to !== norm(t.memo)) row.memo = { from: norm(t.memo), to };
        }
        if (c.approve && !t.approved) row.approve = true;
        if (!row.payee && !row.category && !row.memo && !row.approve) {
          skip("It's already that way.");
          continue;
        }
        seen.add(t.id);
        rows.push(row);
      }
      return {
        inPreview: rows.length,
        skipped,
        note: rows.length
          ? "Nothing has changed yet. The user sees these as a preview and applies all, some or none. Tell them briefly what you proposed; don't say it's done."
          : "Nothing to preview.",
        forUser: { summary: String(summary).trim(), rows } satisfies ChangePreview,
      };
    },
  }),
];

/** Every tool, read and suggest; what a token's scope allows is decided by `needs` in `toolsFor` and `callTool`. */
export const TOOLS: readonly ToolDef[] = [...READ_TOOLS, ...SUGGEST_TOOLS, ...PLAN_TOOLS];

/** Tools only gmoney's own features get: their results need the app to show them. */
export const FEATURE_ONLY = new Set(PLAN_TOOLS.map((t) => t.name));

export type ToolResult = { ok: true; value: unknown } | { ok: false; error: string };

/**
 * The suggest tools a feature of gmoney's own is let into, whatever its scope: a feature otherwise only reads. Both
 * `toolsFor` and `callTool` check this list, so no other feature or suggest tool gets in with it. What is suggested
 * still needs the host's `propose`.
 */
export const FEATURE_SUGGESTS: Readonly<Record<string, ReadonlySet<string>>> = { ask: new Set(["suggest_fixes"]) };
/** Those are the features' alone: an outside client suggests the same things with `suggest_changes`. */
const NOT_OUTSIDE = new Set(Object.values(FEATURE_SUGGESTS).flatMap((s) => [...s]));
const letIn = (caller: Caller | undefined, name: string) => caller?.kind === "feature" && !!FEATURE_SUGGESTS[caller.feature]?.has(name);

/** The tools a caller may use. In-app features don't get the household list; with a `scope`, only tools it allows. */
export function toolsFor(caller: Caller | undefined, scope?: TokenScope): readonly ToolDef[] {
  let list = TOOLS;
  list =
    caller?.kind === "feature"
      ? list.filter((t) => !FEATURE_HIDDEN.has(t.name) && ((t.needs ?? "read") === "read" || letIn(caller, t.name)))
      : list.filter((t) => !FEATURE_ONLY.has(t.name) && !NOT_OUTSIDE.has(t.name));
  return scope ? list.filter((t) => letIn(caller, t.name) || scopeAtLeast(scope, t.needs ?? "read")) : list;
}

/** The tools a caller may use, as JSON Schema, for a model's tool-calling. */
export function toolSpecs(caller: Caller | undefined, scope: TokenScope = "read"): { name: string; description: string; dataClasses: string[]; parameters: Record<string, unknown> }[] {
  return toolsFor(caller, scope).map((t) => {
    const { $schema, ...parameters } = z.toJSONSchema(z.object(t.inputSchema)) as Record<string, unknown>;
    return { name: t.name, description: t.description, dataClasses: t.dataClasses, parameters };
  });
}

/**
 * Runs one tool by name with validated arguments. A CommandError becomes its plain-language message; anything else a
 * generic one. The one place that checks who may call what, and that tells the logger about outside MCP calls.
 */
export function callTool(name: string, args: unknown, ctx: ToolContext): ToolResult {
  const t = TOOLS.find((x) => x.name === name);
  if (!t || !toolsFor(ctx.caller).includes(t)) return { ok: false, error: `There's no tool called ${name}.` };
  if (!letIn(ctx.caller, t.name) && !scopeAtLeast(ctx.scope ?? "read", t.needs ?? "read")) return { ok: false, error: `This token can't use ${name}: it needs ${t.needs} access.` };
  const t0 = Date.now();
  const finish = (r: ToolResult): ToolResult => {
    if (ctx.caller?.kind !== "feature" && ctx.log) {
      try {
        ctx.log({ client: ctx.caller?.client ?? null, tool: t.name, dataClasses: t.dataClasses, ok: r.ok, durationMs: Date.now() - t0 });
      } catch (e) {
        console.error("[mcp] log failed", e);
      }
    }
    return r;
  };
  const parsed = z.object(t.inputSchema).safeParse(args ?? {});
  if (!parsed.success) return finish({ ok: false, error: `Those arguments don't fit ${name}: ${parsed.error.issues.map((i) => i.message).join("; ")}` });
  try {
    return finish({ ok: true, value: t.handler(ctx, parsed.data) });
  } catch (e) {
    if (e instanceof CommandError) return finish({ ok: false, error: e.message });
    console.error("[mcp]", e);
    return finish({ ok: false, error: "Something went wrong reading the ledger." });
  }
}
