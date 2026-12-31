import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { parseActor, CATEGORY_SCHEMES, CommandError, ProviderStore, Users, pruneAiCalls, categoryUsage, findOrderTransactions, listRetailOrders, csvExport, jsonExport, writeGmoneyFile, investmentActivity, parseReportSettings, reportDay, UndoConflictError, hasReversible, isActionUndone, listAiFeatures, normalizeTransactionQuery, ConflictError, type Command, type Ledger, type Secrets, type TransactionQuery, type Role, type RetailOrderStatus, roleAtLeast } from "@gmoney/core";
import type { Context } from "hono";
import { connectSimplefin, localDay, syncSimplefin, SimplefinError, type FetchLike } from "@gmoney/simplefin";
import { randomUUID } from "node:crypto";
import { closeSync, createReadStream, fstatSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { BundleError, FileImports, ImportError, MAX_RETAIL_BYTES, RetailImports, makeDebugBundle, type Choices, type DebugBundle } from "@gmoney/fileimport";
import { bodyLimit } from "hono/body-limit";
import { AiError } from "@gmoney/ai";
import { AI_ONLY_COMMANDS, createAiRoutes, type AiRouteOptions } from "./ai.ts";
import { budgetSettingsRoutes, type BudgetSettingsStore } from "./budget-settings.ts";
import { reportSettingsRoutes, type ReportSettingsStore } from "./report-settings.ts";

/** Commands only the MCP tools and in-app features reach, through the host's propose; never over HTTP. */
const INTERNAL_COMMANDS = new Set(["proposeSuggestions"]);
/** Too destructive for an API token, whatever its scope: only someone signed in to the app can run these. */
const SESSION_ONLY_COMMANDS = new Set(["deleteAccount", "applyFixes", "applyCategoryChanges", "applySuggestions", "unlockTransaction"]);
/** Routes only a household's owner reaches, every method (a member can't fetch a bundle or test results by id either). */
export const OWNER_ONLY = [/^\/sources\/simplefin$/, /^\/ai\/(features|settings|evals)(\/|$)/, /^\/ai\/ollama\/pull$/, /^\/debug-bundle(\/|$)/, /^\/export\/file$/];
/**
 * Writes any role may make: they change what belongs to the person. Every other write needs member. Ask Glen is open to
 * any role to ask, and leaves a fix only for someone who could apply it: its route checks the role itself (ai.ts).
 */
export const PERSONAL_WRITES = [/^\/ai\/providers(\/|$)/, /^\/ai\/ask$/, /^\/today\/visit$/, /^\/reports\/settings$/, /^\/budget\/settings$/];
const SESSION_ONLY = { error: "Only you, signed in to the app, can do this; an API token can't.", code: "forbidden" } as const;

/** A hand-added row is the person's own, so approved; only applying a suggestion leaves one waiting. */
const choosesApproval = (cmd: Command) => cmd.type === "addTransaction" && "approved" in cmd;
const NOT_APPROVAL = { error: "A transaction you add is approved; there is nothing to choose.", code: "invalid" } as const;

const ORDER_STATUSES = ["open", "matched", "ignored", "cancelled"];

/** The zone the client named, if it is one; the server's own otherwise. */
function timeZoneOr(name: string | undefined): string {
  try {
    if (name) return new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    // not a zone
  }
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * The HTTP API over the ledger core. Apps read through GET routes and change data only
 * by POSTing commands. Clients stay current with /api/changes?since=<seq> plus the
 * /api/stream server-sent events, which carry new sequence numbers.
 */

export function createApi(ledger: Ledger, secrets: Secrets, opts: { fetch?: FetchLike; lookup?: (host: string) => Promise<string[]>; onRaw?: (raw: unknown) => void; refreshWaiting?: boolean; reguessDelayMs?: number; ai?: Pick<AiRouteOptions, "providers" | "householdId" | "householdName" | "serverOwnerId">; /** The category guess job's timing (tests). */ guesses?: AiRouteOptions["guesses"]; /** A person's name as `viewer` should read it, null for themselves. No id: the server's owner. */ people?: (userId: string | undefined, viewer: string) => string | null; /** The household's name, for the names of its downloads. */ name?: () => string; /** Records a signed-in person's look at Today and gives the visit before it (Users.recordVisit). */ visit?: (userId: string) => { previous: string | null }; /** Each person's report settings and pinned tiles (Users.reportSettings). */ reportSettings?: ReportSettingsStore; /** How each person looks at the budget (Users.budgetSettings). */ budgetSettings?: BudgetSettingsStore } = {}) {
  const api = new Hono();
  const syncing = new Set<string>();
  let connecting = 0;
  let exporting = 0;
  /** How to close each live stream; `restored` tells its tab first that the household was put back to an earlier state. */
  const streams = new Set<(restored: boolean) => Promise<void>>();
  // The household app puts the caller's role on the env (never a header). Without it (a bare ledger API) there are no
  // roles. Registered before every route, so a new one is covered without anyone remembering to.
  api.use("*", async (c, next) => {
    const role = (c.env as { role?: Role } | undefined)?.role;
    if (role) {
      const path = c.req.path;
      if (OWNER_ONLY.some((p) => p.test(path)) && !roleAtLeast(role, "owner")) return c.json({ error: "Only an owner of this household can do that.", code: "owner_only" }, 403);
      const reads = c.req.method === "GET" || c.req.method === "HEAD";
      if (!reads && !PERSONAL_WRITES.some((p) => p.test(path)) && !roleAtLeast(role, "member")) return c.json({ error: "You can view this household, not change it.", code: "view_only" }, 403);
    }
    await next();
  });
  const files = new FileImports(ledger);
  const orderFiles = new RetailImports(ledger);
  // Once per start: rows still waiting for review pick up anything this version guesses or names better. Skipped
  // for a debug bundle, whose rows should stay as they were when it was made; a failure here never blocks the app.
  if (opts.refreshWaiting !== false) {
    try {
      ledger.refreshWaiting();
    } catch (e) {
      console.error("Couldn't bring the rows waiting for review up to date:", e);
    }
  }

  // A category the user picks, or a guess they approve, changes that payee's history, so its other rows waiting for
  // review get a fresh guess (Ledger.reguessPayees). It runs a moment after the last one, not inside it: a bulk action
  // or a quick run of picks would otherwise change the very rows it's about to send, and their version checks would refuse them.
  const reguessDue = new Set<string>();
  let reguessTimer: ReturnType<typeof setTimeout> | null = null;
  const reguessLater = (cmd: Command, result: unknown) => {
    const payeeOf = (r: unknown) => (r as { payee_id?: string | null } | null | undefined)?.payee_id;
    // A bulk change from Ask Glen's preview reports the payees whose rows it gave a category, not those it only approved.
    const found =
      cmd.type === "applyChanges"
        ? [...((result as { categorizedPayees?: string[] } | undefined)?.categorizedPayees ?? []), ...cmd.changes.filter((c) => c.approve).map((c) => payeeOf(ledger.getTransaction(c.id)))]
        : cmd.type === "applySuggestions"
          ? ((result as { categorizedPayees?: string[] } | undefined)?.categorizedPayees ?? [])
          : (cmd.type === "categorize" && cmd.categoryId) || cmd.type === "splitByItem" || cmd.type === "approve" || cmd.type === "acceptProposal"
          ? [payeeOf(result)]
          : [];
    const ids = found.filter((x): x is string => !!x);
    if (!ids.length) return;
    for (const id of ids) reguessDue.add(id);
    if (reguessTimer) clearTimeout(reguessTimer);
    reguessTimer = setTimeout(() => {
      reguessTimer = null;
      const ids = [...reguessDue];
      reguessDue.clear();
      try {
        ledger.reguessPayees(ids);
      } catch (e) {
        console.error("Couldn't refresh the guesses waiting for review:", e);
      }
    }, opts.reguessDelayMs ?? 2000);
    reguessTimer.unref?.();
  };

  // Old request and response text in the AI call log is cleared at start and daily with the sync timer.
  try {
    pruneAiCalls(ledger);
  } catch (e) {
    console.error("Couldn't prune the AI call log:", e);
  }
  // Without the household app around it (tests, a bare ledger API) models live in a private in-memory store.
  const aiOpts = opts.ai ?? { providers: new ProviderStore(Users.memory().db), householdId: "home" };
  const { ai, guesses, askGuess } = createAiRoutes(ledger, secrets, { fetch: opts.fetch, lookup: opts.lookup, guesses: opts.guesses, ...aiOpts });
  api.route("/ai", ai);

  api.onError((err, c) => {
    if (err instanceof ConflictError) return c.json({ error: err.message, code: err.code, current: err.current }, 409);
    if (err instanceof UndoConflictError) return c.json({ error: err.message, code: err.code, changed: err.changed }, 409);
    if (err instanceof CommandError) return c.json({ error: err.message, code: err.code }, err.code === "not_found" ? 404 : err.code === "already_undone" || err.code === "not_yours" || err.code === "consent_stale" ? 409 : 400);
    if (err instanceof AiError) return c.json({ error: err.message, code: err.code }, err.code === "refused" ? 400 : err.code === "provider_unavailable" ? 409 : 502);
    if (err instanceof SimplefinError) return c.json({ error: err.message, code: "simplefin" }, 502);
    if (err instanceof BundleError) return c.json({ error: err.message, code: "bundle" }, 500);
    if (err instanceof ImportError) return c.json({ error: err.message, code: err.code }, err.code === "not_found" ? 404 : 400);
    console.error(err);
    return c.json({ error: "Something went wrong on the server." }, 500);
  });

  api.get("/health", (c) => c.json({ ok: true, seq: ledger.latestSeq() }));

  // One call that gives a client everything it needs to draw the first screen.
  api.get("/state", (c) =>
    c.json({
      seq: ledger.latestSeq(),
      accounts: ledger.listAccounts(),
      closedAccounts: ledger.listClosedAccounts(),
      categories: ledger.listCategories(),
      sources: ledger.listDataSources(),
      fileAccounts: files.reminders(),
      reviewCounts: ledger.reviewCounts(),
    }),
  );

  // Today's "New in your investment accounts". A POST because it records the visit, which only a person in the browser
  // makes: an API token, and a server without sign-in, get nothing new and record nothing.
  api.post("/today/visit", (c) => {
    const userId = (c.env as { userId?: string } | undefined)?.userId;
    const since = userId && !viaToken(c) ? (opts.visit?.(userId).previous ?? null) : null;
    return c.json({ accounts: since ? investmentActivity(ledger.db, since) : [] });
  });

  reportSettingsRoutes(api, opts.reportSettings);
  budgetSettingsRoutes(api, opts.budgetSettings);

  api.get("/accounts", (c) => c.json(ledger.listAccounts()));
  api.get("/accounts/closed", (c) => c.json(ledger.listClosedAccounts()));
  // The category changes an assistant suggested, as they would go now with some left out (`leaveOut`, numbered from 1).
  api.get("/categories/changes", (c) => {
    const leaveOut = (c.req.query("leaveOut") ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0);
    return c.json(ledger.categoryChanges(leaveOut));
  });

  // What assistants suggested (`account` for one account's), with what applying all that can be applied would come to.
  api.get("/suggestions", (c) => {
    const accountId = c.req.query("account") || undefined;
    const listed = ledger.assistantSuggestions(accountId);
    const leaveOutSteps = listed.categories?.steps.filter((s) => s.problem).map((s) => s.n) ?? [];
    return c.json({ ...listed, outcome: ledger.suggestionsOutcome({ accountId, leaveOutSteps }) });
  });
  // The figures alone, as boxes are unticked. It writes nothing; a POST because the ids can be many.
  api.post("/suggestions/outcome", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { leaveOut?: unknown; leaveOutSteps?: unknown; account?: unknown } | null;
    const { leaveOut = [], leaveOutSteps = [], account } = b ?? {};
    const listOf = (v: unknown, type: "string" | "number") => Array.isArray(v) && v.every((x) => typeof x === type);
    if (!b || !listOf(leaveOut, "string") || !listOf(leaveOutSteps, "number") || (account !== undefined && typeof account !== "string")) {
      return c.json({ error: "Send what to leave out", code: "invalid" }, 400);
    }
    return c.json(ledger.suggestionsOutcome({ leaveOut: leaveOut as string[], leaveOutSteps: leaveOutSteps as number[], accountId: account }));
  });

  // The fixes assistants suggested for an account, and what applying the chosen ones (`ids`; all without it) would do.
  api.get("/accounts/:id/fixes", (c) => {
    const ids = c.req.query("ids");
    return c.json(ledger.fixesFor(c.req.param("id"), ids === undefined ? undefined : ids.split(",").filter(Boolean)));
  });
  api.get("/accounts/:id/reconcile", (c) => c.json(ledger.reconcileReport(c.req.param("id"))));
  api.get("/accounts/:id/statement-check", (c) => {
    // `Number("")` is 0, which would answer a question nobody asked.
    const balance = c.req.query("balance") ?? "";
    if (!/^-?\d+$/.test(balance)) return c.json({ error: "balance must be a whole number of cents" }, 400);
    // Left out, the ledger picks which uncleared rows count; empty, all of them do.
    const notCounted = c.req.query("notCounted")?.split(",").filter(Boolean);
    if (notCounted && notCounted.length > 200) return c.json({ error: "notCounted takes at most 200 ids" }, 400);
    return c.json(ledger.statementCheck(c.req.param("id"), c.req.query("date") ?? "", Number(balance), notCounted));
  });
  api.get("/accounts/:id/detail", (c) => {
    const d = ledger.accountDetail(c.req.param("id"));
    return d ? c.json(d) : c.json({ error: "not found" }, 404);
  });
  api.get("/categories", (c) => {
    const list = ledger.listCategories();
    if (c.req.query("usage") !== "1") return c.json(list);
    const usage = categoryUsage(ledger.db);
    return c.json(list.map((k) => ({ ...k, usage: usage.get(k.id) ?? { transactions: 0, splits: 0, rules: 0 } })));
  });
  api.get("/category-schemes", (c) => c.json(CATEGORY_SCHEMES));
  api.get("/payees", (c) => c.json(ledger.listPayees()));
  // Before "/payees/:id", which would take "lookalikes" for an id.
  api.get("/payees/lookalikes", (c) => c.json(ledger.listLookalikes()));
  api.get("/payees/:id", (c) => {
    const payee = ledger.getPayee(c.req.param("id"));
    return payee ? c.json(payee) : c.json({ error: "Payee not found", code: "not_found" }, 404);
  });
  // One query-string encoding for the list and the facets: show, accountId, q, from, to, dir, min, max, status,
  // counted, exact, sort, order, and repeated payee, category, account.
  const queryFromParams = (c: Context): TransactionQuery =>
    normalizeTransactionQuery({
      show: c.req.query("show"),
      accountId: c.req.query("accountId"),
      search: c.req.query("q"),
      dateFrom: c.req.query("from"),
      dateTo: c.req.query("to"),
      payeeIds: c.req.queries("payee"),
      categoryIds: c.req.queries("category"),
      accountIds: c.req.queries("account"),
      amountDirection: c.req.query("dir"),
      amountMin: c.req.query("min"),
      amountMax: c.req.query("max"),
      status: c.req.query("status"),
      ids: c.req.queries("id"),
      counted: c.req.query("counted"),
      exactCategory: c.req.query("exact"),
      sort: c.req.query("sort"),
      // `dir` is taken: it is the amount's direction.
      sortDir: c.req.query("order"),
    });
  api.get("/transactions", (c) => {
    const query = queryFromParams(c);
    const limit = c.req.query("limit");
    return c.json(ledger.pageTransactions(query, { cursor: c.req.query("cursor") || undefined, through: c.req.query("through") || undefined, limit: limit ? Number(limit) : undefined }));
  });
  api.get("/transactions/facets", (c) => {
    const column = c.req.query("column");
    if (column !== "category" && column !== "account" && column !== "payee") return c.json({ error: "column must be category, account or payee" }, 400);
    return c.json({ options: ledger.transactionFacets(queryFromParams(c), column) });
  });
  // Which rows a query holds right now (minus the ones the user unchecked), with their versions, for bulk actions.
  // POST because the exceptions can be long; it reads only.
  api.post("/transactions/resolve", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { query?: Record<string, unknown>; except?: unknown; expected?: unknown } | null;
    if (!b || typeof b.query !== "object" || !b.query || Array.isArray(b.query)) return c.json({ error: "A resolve needs a query" }, 400);
    const query = normalizeTransactionQuery(b.query);
    const except = Array.isArray(b.except) ? b.except.filter((x): x is string => typeof x === "string") : [];
    // The guard compares what the user saw (the query's total) with the query's count now, before the exceptions come off.
    if (typeof b.expected === "number") {
      const count = ledger.pageTransactions(query, { limit: 1 }).total;
      if (count !== b.expected) return c.json({ error: "The matching transactions changed.", code: "selection_changed", count }, 409);
    }
    return c.json({ rows: ledger.resolveSelection(query, except) });
  });
  api.get("/transactions/counts", (c) => c.json(ledger.transactionCounts(c.req.query("accountId") || undefined)));
  api.get("/transactions/:id", (c) => {
    const t = ledger.getTransaction(c.req.param("id"));
    return t ? c.json(t) : c.json({ error: "not found" }, 404);
  });
  api.get("/transactions/:id/detail", (c) => {
    const d = ledger.transactionDetail(c.req.param("id"));
    if (!d) return c.json({ error: "not found" }, 404);
    // History says who: ids become names here, where the people are known. null is you (or nobody to name).
    const viewer = (c.env as { userId?: string } | undefined)?.userId;
    const name = (userId: string | undefined) => (viewer && opts.people ? opts.people(userId, viewer) : null);
    const history = d.history.map((e) => {
      const { userId, ...entry } = e;
      if ((entry.kind === "downloaded" || entry.kind === "history_added") && entry.startedBy) {
        const { startedBy, ...rest } = entry;
        return { ...rest, imported: true, who: name(parseActor(startedBy).userId) };
      }
      return { ...entry, who: entry.by === "you" ? name(userId ?? undefined) : null };
    });
    return c.json({ ...d, history });
  });
  // Rows that could be the other side of a transfer, for the user to pick from. It changes nothing.
  api.get("/transactions/:id/transfer-candidates", (c) => {
    const number = (name: string, most: number, otherwise: number) => {
      const n = Number(c.req.query(name) ?? otherwise);
      return Number.isInteger(n) && n >= 0 && n <= most ? n : otherwise;
    };
    const search = { days: number("days", 400, 7), within: number("within", 100_000_00, 2500), accountId: c.req.query("account") || undefined };
    return c.json({ candidates: ledger.transferCandidates(c.req.param("id"), search) });
  });
  // What each way of guessing would pick for the row, for testing the guessers. It changes nothing.
  api.get("/transactions/:id/guesses", (c) => {
    const guesses = ledger.compareGuesses(c.req.param("id"));
    if (!guesses) return c.json({ error: "not found" }, 404);
    // Whether Ask is offered on the model's line: category guesses are on and there's something to guess.
    const ask = guesses.length > 0 && listAiFeatures(ledger).some((f) => f.feature === "categorize" && !!f.enabled);
    return c.json({ guesses, ask });
  });
  api.post("/transactions/:id/ask-guess", askGuess);
  // The report's settings as its address holds them, the person's local `today`, `before=1` for the running total and
  // `detail=1` for payees, amounts per interval and the whole report's totals.
  api.get("/reports/in-and-out", (c) => {
    const settings = parseReportSettings({ dates: c.req.query("dates"), accounts: c.req.query("accounts"), by: c.req.query("by"), category: c.req.query("category"), payees: c.req.query("payees"), levels: c.req.query("levels"), chart: c.req.query("chart") });
    const today = c.req.query("today");
    return c.json(ledger.moneyReport(settings, { today: today ? reportDay(today, "today") : localDay(), before: c.req.query("before") === "1", detail: c.req.query("detail") === "1" }));
  });
  api.get("/reports/what-changed", (c) => {
    const settings = parseReportSettings({ dates: c.req.query("dates"), accounts: c.req.query("accounts"), against: c.req.query("against") });
    const today = c.req.query("today");
    return c.json(ledger.whatChanged(settings, { today: today ? reportDay(today, "today") : localDay() }));
  });
  // Envelope budgeting, read only; changes are commands. `today` is the person's own day, `from` and `to` the window.
  const budgetWindow = (c: Context) => {
    const day = (name: string) => {
      const v = c.req.query(name);
      return v ? reportDay(v, name) : undefined;
    };
    return { today: day("today") ?? localDay(), from: day("from"), to: day("to") };
  };
  api.get("/budget", (c) => c.json(ledger.budgetView(budgetWindow(c))));
  api.get("/budget/categories/:id", (c) => c.json(ledger.envelopeDetail(c.req.param("id"), budgetWindow(c))));
  api.get("/budget/suggestion", (c) => {
    const { today, to: _to, from: _from } = budgetWindow(c);
    const until = c.req.query("until");
    return c.json(ledger.suggestSplit({ today, until: until ? reportDay(until, "until") : undefined }));
  });
  api.get("/budget/cards/:accountId", (c) => c.json(ledger.cardDetail(c.req.param("accountId"), budgetWindow(c))));
  // rows=0: without the awaiting / changed / needs-review row lists (the Transactions screen has its own list).
  api.get("/review", (c) => c.json(ledger.reviewQueue({ rows: c.req.query("rows") !== "0" })));
  api.get("/batches", (c) => c.json(ledger.listBatches()));

  // The client's id for one user motion (a UUID per click or key press): every event written under it can be undone
  // together. Without the header each request is its own action.
  const ACTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const actionHeader = (c: Context): { actionId?: string } | Response => {
    const h = c.req.header("x-gmoney-action");
    if (h === undefined) return {};
    if (!ACTION_ID.test(h)) return c.json({ error: "x-gmoney-action must be a UUID", code: "invalid" }, 400);
    if (isActionUndone(ledger.db, h)) return c.json({ error: "This was already undone", code: "already_undone" }, 409);
    return { actionId: h };
  };

  // Who is acting: the signed-in user (and the API token they used, if any), which the household app passes as the request's env (never a header).
  const actorOf = (c: Context) => {
    const env = c.env as { userId?: string; tokenId?: string } | undefined;
    return env?.userId ? `user:${env.userId}${env.tokenId ? `/token:${env.tokenId}` : ""}` : "user";
  };

  const viaToken = (c: Context) => !!(c.env as { tokenId?: string } | undefined)?.tokenId;

  api.post("/commands", async (c) => {
    const header = actionHeader(c);
    if (header instanceof Response) return header;
    const cmd = (await c.req.json()) as Command;
    if (!cmd || typeof cmd.type !== "string") return c.json({ error: "A command needs a type" }, 400);
    if (AI_ONLY_COMMANDS.has(cmd.type)) return c.json({ error: "AI settings are changed through /api/ai.", code: "invalid" }, 400);
    if (INTERNAL_COMMANDS.has(cmd.type)) return c.json({ error: "Suggestions come from assistants, not from this route.", code: "invalid" }, 400);
    if (SESSION_ONLY_COMMANDS.has(cmd.type) && viaToken(c)) return c.json(SESSION_ONLY, 403);
    if (choosesApproval(cmd)) return c.json(NOT_APPROVAL, 400);
    const out = ledger.execute(cmd, actorOf(c), header.actionId);
    reguessLater(cmd, out.result);
    return c.json(out);
  });

  // Many commands in one request: each runs on its own with its own version check and event. A stale row or a
  // refused command is reported in its slot and the rest go on; anything else is a server error and stops the run.
  api.post("/commands/batch", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { commands?: Command[] } | null;
    const commands = b?.commands;
    if (!Array.isArray(commands) || commands.length < 1 || commands.length > 500) return c.json({ error: "Send between 1 and 500 commands" }, 400);
    if (commands.some((cmd) => !cmd || typeof cmd.type !== "string")) return c.json({ error: "A command needs a type" }, 400);
    if (commands.some((cmd) => AI_ONLY_COMMANDS.has(cmd.type))) return c.json({ error: "AI settings are changed through /api/ai.", code: "invalid" }, 400);
    if (commands.some((cmd) => INTERNAL_COMMANDS.has(cmd.type))) return c.json({ error: "Suggestions come from assistants, not from this route.", code: "invalid" }, 400);
    if (viaToken(c) && commands.some((cmd) => SESSION_ONLY_COMMANDS.has(cmd.type))) return c.json(SESSION_ONLY, 403);
    if (commands.some(choosesApproval)) return c.json(NOT_APPROVAL, 400);
    const header = actionHeader(c);
    if (header instanceof Response) return header;
    const actionId = header.actionId ?? randomUUID();
    const results = commands.map((cmd) => {
      try {
        const { result } = ledger.execute(cmd, actorOf(c), actionId);
        reguessLater(cmd, result);
        return { ok: true as const, result };
      } catch (e) {
        if (e instanceof ConflictError) return { ok: false as const, status: 409 as const, code: e.code, error: e.message };
        if (e instanceof CommandError) return { ok: false as const, status: 400 as const, code: e.code, error: e.message };
        throw e;
      }
    });
    return c.json({ seq: ledger.latestSeq(), results, actionId, undoable: hasReversible(ledger.db, actionId) });
  });

  // What moving rows to another account would do (the move itself is the `moveTransactions` command). Not a read for
  // roles: it is a POST, so view-only people can't ask.
  api.post("/transactions/move-preview", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { ids?: unknown; accountId?: unknown } | null;
    if (!b || !Array.isArray(b.ids)) return c.json({ error: "Send the transactions to move" }, 400);
    return c.json(ledger.previewMove(b.ids as string[], typeof b.accountId === "string" && b.accountId ? b.accountId : null));
  });

  // Which of the selected rows would link as transfers (the `linkTransfers` command). A POST for the same reason.
  api.post("/transactions/transfer-preview", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { ids?: unknown } | null;
    if (!b || !Array.isArray(b.ids)) return c.json({ error: "Send the transactions to link" }, 400);
    return c.json(ledger.planTransfers(b.ids as string[]));
  });

  api.get("/changes", (c) => {
    const since = Number(c.req.query("since") ?? 0);
    return c.json(ledger.changesSince(since, Number(c.req.query("limit") ?? 500)));
  });

  api.get("/stream", (c) =>
    streamSSE(c, async (stream) => {
      let open = true;
      const off = ledger.onCommit((seq) => {
        if (open) stream.writeSSE({ event: "seq", data: String(seq) }).catch(() => {});
      });
      const end = async (restored: boolean) => {
        open = false;
        off();
        streams.delete(end);
        if (restored) await stream.writeSSE({ event: "restored", data: "" }).catch(() => {});
        await stream.close();
      };
      streams.add(end);
      stream.onAbort(() => {
        open = false;
        off();
        streams.delete(end);
      });
      await stream.writeSSE({ event: "seq", data: String(ledger.latestSeq()) });
      while (open) {
        await stream.sleep(25_000);
        // The session may have ended while the stream was open: close it, and the next request says signed_out.
        const alive = (c.env as { alive?: () => boolean } | undefined)?.alive;
        if (alive && !alive()) break;
        if (open) await stream.writeSSE({ event: "ping", data: "" });
      }
      open = false;
      off();
      streams.delete(end);
    }),
  );

  api.get("/sources", (c) => c.json(ledger.listDataSources()));

  /** The daily budget run: once a day, and again after a sync or an import, which may have brought money. */
  const fillBudget = (today = localDay()) => {
    try {
      ledger.runBudgetFill(today);
    } catch (e) {
      console.error("Couldn't run the budget's automatic filling:", e);
    }
  };

  api.post("/sources/simplefin", async (c) => {
    const { setupToken, name } = (await c.req.json()) as { setupToken: string; name?: string };
    if (!setupToken) return c.json({ error: "Paste the setup token from SimpleFIN Bridge" }, 400);
    connecting++;
    try {
      const id = await connectSimplefin(ledger, secrets, setupToken, { name, fetch: opts.fetch });
      const first = await syncSimplefin(ledger, secrets, id, { fetch: opts.fetch, onRaw: opts.onRaw });
      return c.json({ id, firstSync: first });
    } finally {
      fillBudget();
      guesses.poke();
      connecting--;
    }
  });

  api.post("/sources/:id/sync", async (c) => {
    const id = c.req.param("id");
    if (syncing.has(id)) return c.json({ error: "A sync for this source is already running" }, 409);
    const body = (await c.req.json().catch(() => ({}))) as { dryRun?: boolean; today?: string };
    syncing.add(id);
    try {
      return c.json(await syncSimplefin(ledger, secrets, id, { fetch: opts.fetch, dryRun: body.dryRun, today: body.today, onRaw: opts.onRaw }));
    } finally {
      syncing.delete(id);
      // The end of a sync, good or not, tries the guesses again.
      if (!body.dryRun) {
        fillBudget();
        guesses.poke();
      }
    }
  });

  // ---------- file import ----------
  // Upload the file's bytes as the request body, with its name in ?name=. The answer is a preview;
  // when it says ready, commit with no choices. Otherwise send the user's answers to preview or commit.
  api.post("/import", bodyLimit({ maxSize: 20 * 1024 * 1024, onError: (c) => c.json({ error: "This file is over 20 MB, which is more than any bank export should be." }, 413) }), async (c) => {
    const name = (c.req.query("name") ?? "upload").slice(0, 200);
    const token = files.stage(new Uint8Array(await c.req.arrayBuffer()), name);
    return c.json(files.preview(token));
  });
  api.post("/import/:token/preview", async (c) => c.json(files.preview(c.req.param("token"), ((await c.req.json().catch(() => ({}))) as Choices) ?? {})));
  api.post("/import/:token/commit", async (c) => {
    const result = files.commit(c.req.param("token"), ((await c.req.json().catch(() => ({}))) as Choices) ?? {}, { actor: actorOf(c) });
    fillBudget();
    return c.json(result);
  });
  api.get("/import/profiles", (c) => c.json(files.listProfiles()));
  api.put("/import/profiles/:id", async (c) => {
    const b = (await c.req.json()) as { version: number; mapping?: any; invert?: boolean; downloadUrl?: string | null; reapply?: boolean };
    return c.json(files.updateProfile(c.req.param("id"), b.version, { mapping: b.mapping, invert: b.invert, downloadUrl: b.downloadUrl }, !!b.reapply, actorOf(c)));
  });
  api.delete("/import/profiles/:id", (c) => {
    files.deleteProfile(c.req.param("id"));
    return c.json({ ok: true });
  });
  // What each source's own categories (a file's Category column) do, with the categories its rows carry. Changing one is the setImportCategories command.
  api.get("/import/categories", (c) => c.json(ledger.listImportCategories()));
  api.get("/import/reminders", (c) => c.json(files.reminders()));

  // ---------- store orders (docs/specs/2026-12-16-retail-orders) ----------
  // Upload one order file as the request body, with its name in ?name= and the browser's time zone in ?tz=. A second
  // file of the same export goes to the same upload with ?add=<token>. The answer previews everything uploaded so far.
  api.post("/retail/import", bodyLimit({ maxSize: MAX_RETAIL_BYTES, onError: (c) => c.json({ error: "This file is over 100 MB, which is more than any order history should be." }, 413) }), async (c) => {
    const name = (c.req.query("name") ?? "upload").slice(0, 200);
    const preview = orderFiles.add(new Uint8Array(await c.req.arrayBuffer()), name, { timeZone: timeZoneOr(c.req.query("tz")), addTo: c.req.query("add") || undefined });
    return preview ? c.json(preview) : c.json({ error: "This isn't an Amazon order file.", code: "not_orders" }, 400);
  });
  api.post("/retail/import/:token/commit", (c) => c.json(orderFiles.commit(c.req.param("token"), { actor: actorOf(c) })));
  api.get("/retail/orders", (c) => {
    const status = c.req.query("status");
    if (status && !ORDER_STATUSES.includes(status)) return c.json({ error: `status must be one of ${ORDER_STATUSES.join(", ")}` }, 400);
    return c.json(listRetailOrders(ledger.db, { status: status as RetailOrderStatus | undefined }));
  });
  // The rows an order could be attached to by hand, near its date or matching ?q=.
  api.get("/retail/orders/:id/transactions", (c) => c.json(findOrderTransactions(ledger.db, c.req.param("id"), (c.req.query("q") ?? "").slice(0, 100))));

  // Debug bundle: a scrubbed copy of the database for reproducing a problem. Kept in memory for 30 minutes so it
  // can be downloaded whole, or read in base64 parts by something that can only fetch text (a browser script).
  const bundles = new Map<string, DebugBundle & { at: number }>();
  const PART = 48 * 1024;
  const liveBundle = (id: string) => {
    for (const [k, b] of bundles) if (Date.now() - b.at > 30 * 60_000) bundles.delete(k);
    const b = bundles.get(id);
    if (!b) throw new ImportError("That debug bundle has expired. Make a new one.", "not_found");
    return b;
  };
  api.post("/debug-bundle", (c) => {
    const b = makeDebugBundle(ledger, { keepAmounts: c.req.query("amounts") === "keep" });
    const id = randomUUID();
    bundles.set(id, { ...b, at: Date.now() });
    while (bundles.size > 3) bundles.delete(bundles.keys().next().value!);
    return c.json({ id, fileName: b.fileName, bytes: b.bytes.length, sha256: b.sha256, parts: Math.ceil(b.bytes.length / PART), report: b.report, download: `/api/debug-bundle/${id}` });
  });
  api.get("/debug-bundle/:id", (c) => {
    const b = liveBundle(c.req.param("id"));
    return c.body(new Uint8Array(b.bytes), 200, { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="${b.fileName}"` });
  });
  api.get("/debug-bundle/:id/part/:n", (c) => {
    const b = liveBundle(c.req.param("id"));
    const parts = Math.ceil(b.bytes.length / PART);
    const n = Number(c.req.param("n"));
    if (!Number.isInteger(n) || n < 0 || n >= parts) return c.json({ error: `Parts run from 0 to ${parts - 1}.` }, 400);
    return c.json({ n, parts, sha256: b.sha256, data: b.bytes.subarray(n * PART, (n + 1) * PART).toString("base64") });
  });

  // ---------- downloads (docs/specs/2026-12-22-backups-and-downloads, Phase B) ----------
  const householdName = () => opts.name?.() ?? "household";
  /** Letters, digits and dashes only, so it is safe as a file name and in a header. */
  const slug = (name: string) => name.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "gmoney";
  /**
   * `write` makes the file in a private folder beside the household's database; it is sent from an open file already
   * removed from the disk, so nothing is left behind however the download ends.
   */
  const download = async (c: Context, type: string, parts: string[], ext: string, write: (path: string) => unknown) => {
    const headers = {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="${["gmoney", ...parts.map(slug), localDay()].join("-")}.${ext}"`,
      "Cache-Control": "no-store",
    };
    if (c.req.method === "HEAD") return c.body(null, 200, headers);
    const location = ledger.db.location();
    const dir = mkdtempSync(join(location ? dirname(location) : tmpdir(), ".export-"));
    let fd: number;
    try {
      const path = join(dir, "file");
      await write(path);
      fd = openSync(path, "r");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    try {
      const size = fstatSync(fd).size;
      return c.body(Readable.toWeb(createReadStream("", { fd })) as ReadableStream, 200, { ...headers, "Content-Length": String(size) });
    } catch (e) {
      closeSync(fd);
      throw e;
    }
  };
  /** Written in one go, without awaiting, so it holds the household at one moment. */
  const writeAll = (path: string, chunks: Iterable<string>) => {
    const fd = openSync(path, "wx", 0o600);
    try {
      for (const chunk of chunks) writeFileSync(fd, chunk);
    } finally {
      closeSync(fd);
    }
  };
  // The same query as the list, so the file holds exactly the rows the list counts.
  api.get("/export/csv", async (c) => {
    const query = queryFromParams(c);
    const picked = [...new Set([...(query.accountId ? [query.accountId] : []), ...(query.accountIds ?? [])])];
    const accounts = picked.map((id) => ledger.getAccount(id));
    if (accounts.includes(undefined)) return c.json({ error: "There's no account with that id.", code: "not_found" }, 404);
    const parts = [householdName(), ...(accounts.length === 1 ? [String(accounts[0]!.name)] : [])];
    return download(c, "text/csv; charset=utf-8", parts, "csv", (path) => writeAll(path, csvExport(ledger.db, query)));
  });
  api.get("/export/json", (c) =>
    download(c, "application/json; charset=utf-8", [householdName()], "json", (path) =>
      writeAll(path, jsonExport(ledger.db, { household: householdName(), exportedAt: new Date().toISOString() })),
    ),
  );
  api.get("/export/file", async (c) => {
    // It holds every bank record as received and the whole history: only for someone signed in.
    if (viaToken(c)) return c.json({ error: "That needs you signed in to gmoney itself, not an API token.", code: "session_required" }, 403);
    return download(c, "application/vnd.sqlite3", [householdName()], "gmoney", async (path) => {
      const location = ledger.db.location();
      if (!location) throw new Error("There is no file to copy.");
      exporting++;
      try {
        await writeGmoneyFile(location, path);
      } finally {
        exporting--;
      }
    });
  });

  api.post("/batches/:id/undo", (c) => c.json(ledger.execute({ type: "undoBatch", batchId: c.req.param("id") }, actorOf(c))));

  return {
    api,
    /** A bank is being synced or connected, or the database is being copied, so its file mustn't be replaced now. */
    busy: () => syncing.size > 0 || connecting > 0 || exporting > 0,
    /** Ends background work for good, before this household's database is closed or removed. */
    stopJobs: () => guesses.dispose(),
    /** Closes every live stream, before this API is dropped. */
    async end(restored: boolean) {
      guesses.dispose();
      await Promise.all([...streams].map((close) => close(restored)));
    },
    fillBudget,
    /**
     * Run any source that brought no data today. Used by the scheduler. A failed sync is tried again each hour; one that
     * answered with trouble at a bank isn't, since SimpleFIN allows 24 requests a day.
     */
    async syncDue(today = localDay()) {
      const results = [];
      pruneAiCalls(ledger);
      for (const s of ledger.listDataSources()) {
        if (s.kind !== "simplefin" || syncing.has(s.id)) continue;
        if (s.last_sync_at && String(s.last_sync_at).slice(0, 10) >= today) continue;
        syncing.add(s.id);
        try {
          results.push({ id: s.id, ...(await syncSimplefin(ledger, secrets, s.id, { fetch: opts.fetch, today, onRaw: opts.onRaw })) });
        } catch (e) {
          results.push({ id: s.id, error: (e as Error).message });
        } finally {
          syncing.delete(s.id);
          fillBudget(today);
          guesses.poke();
        }
      }
      return results;
    },
  };
}
