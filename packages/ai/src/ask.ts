import { callTool, toolSpecs, FEATURE_SUGGESTS, PREVIEW_MAX, type Caller, type ChangePreview, type ReportTileRef, type ToolContext } from "@gmoney/mcp";
import type { Ledger } from "@gmoney/core";
import type { ChatMessage, ToolCall } from "./adapters/index.ts";
import type { DataClassId } from "./data-classes.ts";
import type { Location } from "./location.ts";
import type { AiRunner, FeatureRequest } from "./runner.ts";
import { AiError } from "./adapters/index.ts";

/** At most this many tool calls answer one question. */
export const MAX_TOOL_CALLS = 8;
/** Room for one reply. Thinking models spend part of it before writing, so 1024 cut answers off mid-word. */
export const ASK_MAX_TOKENS = 4096;
/** How many times a reply cut off by the token limit is continued. */
const CONTINUATIONS = 2;
/** A tool's answer is cut to this many characters before the model sees it. */
const RESULT_MAX = 24_000;

const CALLER: Caller = { kind: "feature", feature: "ask" };

export interface AskResult {
  text: string;
  /** Transaction ids the answer cites, each one seen in a tool result. */
  citations: string[];
  tools: { name: string; dataClasses: string[] }[];
  model: string;
  location: Location;
  /** Changes Glen proposed, for the user to apply all, some or none of. Nothing has changed yet. */
  changes?: ChangePreview;
  /** The reports Glen looked up, at most the last two, which the app draws as tiles under the answer. */
  reports?: ReportTileRef[];
  /** Accounts Glen left suggested fixes on, with how many wait there; the app links each to its suggestions. */
  fixes?: { accountId: string; count: number }[];
  /** Model round trips and tokens this answer took (for evals and cost). */
  usage: { calls: number; tokensIn: number; tokensOut: number };
}

export type AskStep = { type: "thinking" } | { type: "tool"; name: string; dataClasses: string[] };

export interface AskOptions {
  question: string;
  /** Earlier turns of this conversation (kept by the browser tab only). */
  prior?: { role: "user" | "assistant"; content: string }[];
  ctx: Pick<ToolContext, "ledger" | "households">;
  runner: AiRunner;
  /** Today's date, so "this month" means something (YYYY-MM-DD). */
  today?: string;
  onStep?: (step: AskStep) => void;
  signal?: AbortSignal;
  /** Where fixes Glen suggests are left, and as whom. Without it (someone who can't edit), Glen isn't offered the tool. */
  propose?: ToolContext["propose"];
  actor?: string;
  /** Run as a built-in test of this provider and model (made-up data only; see AiRunner.call). */
  eval?: { providerId: string; model: string };
}

export function systemPrompt(today: string, canSuggest = true): string {
  return [
    "You are Glen, a friendly bookkeeper gator helping one person understand their own money. Be brief, warm and plain.",
    `Today is ${today}.`,
    "Answer only from what your tools return. Use in_and_out or spending_summary for any total or count, never your own arithmetic; list_transactions is for showing or finding transactions.",
    "For money in, money out, one category's spending, or amounts by week, month or year, call in_and_out (with `by` when the question is by period); the app shows that report as a small chart under your answer. spending_summary is for payees and other filters.",
    "For why spending went up or down, or what differs between two periods, call what_changed. Name the largest reasons it gives and don't add any of your own.",
    "For the budget (what is available or left in a category, to distribute, overspending, card debt, goals), call get_budget. You can't move budget money; say where to do it in **Budget**.",
    "Call tools that don't depend on each other together in one turn (for example, find_payees once for each spelling or nickname).",
    "If the data isn't there, say so. No investment, tax or legal advice.",
    "For how to do something in gmoney, where something is, or whether it can do something, call app_help and answer from that topic: give the steps, say plainly when gmoney can't do it, and never make up a screen, button or setting.",
    "Amounts are dollar text like $12.50; amount filters take whole cents (1250). Negative or 'out' is money spent.",
    "Cite a transaction by its id in square brackets, like [tx:ID].",
    "When asked to change transactions (rename payees, recategorize, set memos, approve), find them first, then call propose_changes once with every change. You can't change anything yourself: the user sees a preview and applies all, some or none. Say what you proposed and how many, and never say it's done.",
    ...(canSuggest
      ? ["For an account that doesn't match its bank, call check_account, then find_duplicates. Call suggest_fixes with only what they back up, and say the fixes wait in **Suggestions** for the user to apply; never say anything is fixed."]
      : []),
    "Use short paragraphs, lists, **bold** and tables; no headings, links, images or code.",
    "Put each screen or Settings section you name in bold on its own, spelled as app_help spells it, like **Settings** → **Backups and data**.",
  ].join("\n");
}

export const EXAMPLE_QUESTION = "How much did I spend on groceries last month?";

/** The request a first question would send, for the settings preview (nothing in it is the user's own data). */
export function askPreview(today = new Date().toISOString().slice(0, 10)): FeatureRequest {
  return {
    system: systemPrompt(today),
    messages: [{ role: "user", content: EXAMPLE_QUESTION }],
    tools: toolSpecs(CALLER).map(({ name, description, parameters }) => ({ name, description, parameters })),
    dataClasses: [],
  };
}

const dollars = (cents: number) => `${cents < 0 ? "-" : ""}$${Math.floor(Math.abs(cents) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

/**
 * What a model sees of a tool result: a number that has a `...Text` twin is dropped in favor of the text, and any other
 * large whole number (cents) becomes dollar text. A run of six digits would be scrubbed as an account number on the way
 * out, and models read "$12,345.67" better than 1234567 anyway.
 */
export function forModel(v: unknown, key = ""): unknown {
  if (Array.isArray(v)) return v.map((x) => forModel(x, key));
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(o)) {
      if (typeof x === "number" && typeof o[`${k}Text`] === "string") continue;
      out[k] = forModel(x, k);
    }
    return out;
  }
  if (typeof v === "number" && Number.isInteger(v) && Math.abs(v) >= 100_000 && !/^(total|transactions|count|n)$/i.test(key)) return dollars(v);
  return v;
}

/** Transaction ids a tool result carries (rows of a list, or one transaction). */
function transactionIds(value: unknown, into: Set<string>) {
  const v = value as any;
  for (const r of v?.rows ?? []) if (typeof r?.id === "string") into.add(r.id);
  if (typeof v?.transaction?.id === "string") into.add(v.transaction.id);
}

/** Keeps paragraphs, lists, bold and tables; drops links, images, HTML, heading marks and code. */
export function cleanAnswer(text: string): string {
  return text
    .replace(/<[^>]*>/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "")
    .replace(/```[a-z]*\n?/gi, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+(.*)$/gm, "**$1**")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const stripCitations = (t: string) => cleanAnswer(t.replace(/\s*\[tx:[^\]]*\]/g, ""));
const readable = (t: string) => stripCitations(t).length > 0;

/** Glen's answer to one question: a model that may call the read-only tools, up to MAX_TOOL_CALLS times. */
export async function ask(o: AskOptions): Promise<AskResult> {
  const today = o.today ?? new Date().toISOString().slice(0, 10);
  const suggests = FEATURE_SUGGESTS.ask!;
  const specs = toolSpecs(CALLER).filter((s) => o.propose || !suggests.has(s.name));
  const toolList = specs.map(({ name, description, parameters }) => ({ name, description, parameters }));
  const classOf = new Map(specs.map((s) => [s.name, s.dataClasses]));
  const messages: ChatMessage[] = [...(o.prior ?? []).slice(-12).map((m) => ({ role: m.role, content: m.content }) as ChatMessage), { role: "user", content: o.question }];
  const sent = new Set<DataClassId>();
  const ran: { name: string; dataClasses: string[] }[] = [];
  const seen = new Set<string>();
  const ctx: ToolContext = { ...o.ctx, caller: CALLER, today, propose: o.propose, actor: o.actor };
  const fixes = new Map<string, number>();
  let used = 0;
  const usage = { calls: 0, tokensIn: 0, tokensOut: 0 };
  const last: { model?: string; location?: Location; callId?: string } = {};
  const preview = new Map<string, NonNullable<ChangePreview["rows"]>[number]>();
  const summaries: string[] = [];
  const reports: ReportTileRef[] = [];
  const evalOpts = o.eval ? { eval: { ...o.eval, data: o.ctx.ledger as Ledger } } : {};

  // Tools stay declared even when the model may not use them: a conversation with tool results needs them (Anthropic).
  const call = async (tools: boolean, maxTokens = ASK_MAX_TOKENS) => {
    const r = await o.runner.call("ask", { system: systemPrompt(today, !!o.propose), messages, tools: toolList, toolChoice: tools ? undefined : "none", maxTokens, dataClasses: [...sent], signal: o.signal }, evalOpts);
    usage.calls++;
    usage.tokensIn += r.usage.input;
    usage.tokensOut += r.usage.output;
    last.model = r.model;
    last.location = r.location;
    last.callId = r.callId;
    return r;
  };
  /** One reply. Cut off by the token limit: retried with more room when nothing usable came back, else continued. */
  const reply = async (tools: boolean): Promise<{ text: string; toolCalls: ToolCall[] }> => {
    let r = await call(tools);
    if (r.stopReason === "length" && (!r.text.trim() || r.toolCalls.length)) {
      // Some models can't write that much and refuse the request outright; then keep what came back.
      r = await call(tools, ASK_MAX_TOKENS * 2).catch((e) => {
        if (e instanceof AiError && e.code === "failed" && !o.signal?.aborted) return r;
        throw e;
      });
    }
    if (r.toolCalls.length) return r;
    let text = r.text;
    for (let i = 0; i < CONTINUATIONS && r.stopReason === "length" && text.trim(); i++) {
      messages.push({ role: "assistant", content: text }, { role: "user", content: "You were cut off. Continue exactly where you stopped, without repeating anything." });
      try {
        r = await call(false);
      } finally {
        messages.splice(-2);
      }
      text += r.text;
    }
    if (r.stopReason === "length" && text.trim()) text += " …\n\n(The answer was cut off here.)";
    return { text, toolCalls: [] };
  };

  o.onStep?.({ type: "thinking" });
  let answer = "";
  for (let round = 0; round < MAX_TOOL_CALLS; round++) {
    const r = await reply(true);
    if (!r.toolCalls.length) {
      answer = r.text;
      break;
    }
    messages.push({ role: "assistant", content: r.text, toolCalls: r.toolCalls });
    for (const call of r.toolCalls) {
      if (used >= MAX_TOOL_CALLS) {
        messages.push({ role: "tool", toolCallId: call.id, content: "No more lookups are allowed for this question." });
        continue;
      }
      used++;
      // What a suggestion is recorded as coming from: the model and the call that asked for it.
      ctx.feature = { model: last.model, aiCallId: last.callId };
      const res = callTool(call.name, call.arguments, ctx);
      const classes = classOf.get(call.name) ?? [];
      let value = res.ok ? res.value : undefined;
      if (res.ok) {
        for (const c of classes) sent.add(c as DataClassId);
        transactionIds(res.value, seen);
        // A preview is for the user's eyes only: the model is told how many, never handed the rows back.
        const v = res.value as { forUser?: ChangePreview | ReportTileRef } | null;
        if (v && typeof v === "object" && v.forUser && "fixes" in v.forUser) {
          const { forUser, ...rest } = v as unknown as { forUser: { fixes: { accountId: string; count: number }[] } };
          for (const f of forUser.fixes) fixes.set(f.accountId, f.count);
          value = rest;
        } else if (v && typeof v === "object" && v.forUser && "report" in v.forUser) {
          // The tile is the app's to draw; the model has the numbers already.
          const { forUser, ...rest } = v as { forUser: ReportTileRef };
          const same = reports.findIndex((r) => JSON.stringify(r) === JSON.stringify(forUser));
          if (same >= 0) reports.splice(same, 1);
          reports.push(forUser);
          value = rest;
        } else if (v && typeof v === "object" && v.forUser) {
          const { forUser, ...rest } = v as { forUser: ChangePreview };
          // A second call for the same transaction adds its fields to the first rather than dropping them.
          for (const r of forUser.rows) if (preview.size < PREVIEW_MAX || preview.has(r.id)) preview.set(r.id, { ...preview.get(r.id), ...r });
          if (forUser.rows.length && forUser.summary && !summaries.includes(forUser.summary)) summaries.push(forUser.summary);
          value = { ...rest, inPreview: preview.size };
        }
      }
      ran.push({ name: call.name, dataClasses: classes });
      o.onStep?.({ type: "tool", name: call.name, dataClasses: classes });
      const body = res.ok ? JSON.stringify(forModel(value)) : `Error: ${res.error}`;
      messages.push({ role: "tool", toolCallId: call.id, content: body.length > RESULT_MAX ? `${body.slice(0, RESULT_MAX)} ... (cut: ask for less)` : body });
    }
    if (used >= MAX_TOOL_CALLS) break;
  }
  // Lookups used up, or the model stopped without writing anything: one more turn, tools off, to answer from what it found.
  if (!readable(answer) && ran.length) {
    messages.push({ role: "user", content: used >= MAX_TOOL_CALLS ? "That's all the lookups you get. Answer now from what you have, and say what's missing." : "Answer the question now from what the tools returned, and say what's missing." });
    answer = (await reply(false)).text;
  }
  const raw = answer;
  const citations = [...new Set([...raw.matchAll(/\[tx:([^\]\s]+)\]/g)].map((m) => m[1]))].filter((id) => seen.has(id));
  const text = stripCitations(raw);
  const changes = preview.size ? { summary: summaries.join(" ") || "Proposed changes", rows: [...preview.values()] } : undefined;
  const fallback = changes ? "Here's what I'd change. Nothing has changed yet: pick the ones you want and apply them." : "I couldn't put an answer together from that. Try asking another way.";
  return { text: text || fallback, citations, tools: ran, model: last.model!, location: last.location!, usage, ...(changes ? { changes } : {}), ...(reports.length ? { reports: reports.slice(-2) } : {}), ...(fixes.size ? { fixes: [...fixes].map(([accountId, count]) => ({ accountId, count })) } : {}) };
}
