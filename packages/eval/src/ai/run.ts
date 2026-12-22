import { randomUUID } from "node:crypto";
import { addEvalResult, discardEvalRun, finishEvalRun, startEvalRun, type Ledger } from "@gmoney/core";
import { AiError, ask, classify, type AiRunner, type Lookup } from "@gmoney/ai";
import { buildSynthetic } from "./household.ts";
import { askCases, grade, type Case } from "./suite.ts";

export interface EvalMetrics {
  cases: number;
  passed: number;
  /** passed / cases */
  accuracy: number;
  /** Wrong answers given without any hedge, per case. */
  confidentWrong: number;
  /** No usable output at all (empty, or the call failed), per case. Includes timed out ones. */
  invalid: number;
  /** Questions the model didn't answer in time, per case (part of invalid). Absent on runs from before it was counted. */
  timedOut?: number;
  p50Ms: number;
  p95Ms: number;
  /** Average tokens per question. */
  tokensIn: number;
  tokensOut: number;
  /** Estimated dollars for a hundred questions, from the provider's prices; null without prices. */
  costPer100: number | null;
}

export interface EvalRun {
  id: string;
  feature: string;
  providerId: string;
  model: string;
  source: "builtin";
  metrics: EvalMetrics;
}

export interface RunSuiteOptions {
  ledger: Ledger;
  runner: AiRunner;
  feature: string;
  providerId: string;
  model: string;
  source?: "builtin" | "history";
  version?: string;
  lookup?: Lookup;
  /** After each question: how far along, and the metrics so far (for a live row while it runs). */
  onProgress?: (done: number, total: number, sofar?: EvalMetrics) => void;
  /** The provider is rate limiting: waiting this long before trying the question again. */
  onWait?: (ms: number) => void;
  signal?: AbortSignal;
  /** Dollars per million tokens when the provider has none saved, from its live model list (OpenRouter reports them). */
  prices?: { input?: number; output?: number } | null;
  /** Tests: how waiting is done (default a timer that the signal cancels). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Tests: a smaller suite. */
  limit?: number;
  now?: () => Date;
}

const percentile = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);
const FATAL = new Set(["unreachable", "bad_key", "unknown_model", "refused", "rate_limited"]);
/** A rate limit is waited out, not fatal: this many tries per question, waiting at most this long in all. */
const RATE_TRIES = 6;
const RATE_WAIT_MAX_MS = 5 * 60_000;
const sleepFor = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

/**
 * Runs a feature's built-in question suite against one provider and model, stores the run and every result in the
 * household's database, and returns the metrics. Built-in means made-up data only, so it is safe on any provider;
 * the user's own history as a source isn't built yet. A model that can't be reached stops the run with its message.
 */
export async function runSuite(o: RunSuiteOptions): Promise<EvalRun> {
  if (o.feature !== "ask") throw new AiError(`There's no built-in test for ${o.feature} yet.`, "refused");
  if ((o.source ?? "builtin") !== "builtin") throw new AiError("Only the built-in test is available so far.", "refused");
  const provider = o.runner.provider(o.providerId);
  if (!provider) throw new AiError("Provider not found.", "refused");
  const now = o.now ?? (() => new Date());
  const location = await classify(provider.base_url, o.lookup);
  const household = buildSynthetic();
  let cases: Case[] = askCases(household);
  if (o.limit) cases = cases.slice(0, o.limit);
  const id = randomUUID();
  startEvalRun(o.ledger, { id, feature: o.feature, provider_id: o.providerId, model: o.model, location, suite: `${o.feature}-builtin-v1`, source: "builtin", started_at: now().toISOString(), gmoney_version: o.version ?? null });

  let passed = 0, confidentWrong = 0, invalid = 0, timedOut = 0, tin = 0, tout = 0;
  const times: number[] = [];
  let done = 0;
  let gap = 0; // ms between questions, grown after a rate limit
  let waited = 0; // ms spent waiting out rate limits, over the whole run
  const sleep = o.sleep ?? sleepFor;
  const saved = provider.prices as { input?: number; output?: number } | null;
  const pr = saved && (saved.input != null || saved.output != null) ? saved : (o.prices ?? null);
  // Over the questions answered so far (n), or all of them at the end.
  const summarize = (cases: number, n = cases || 1): EvalMetrics => {
    const sorted = [...times].sort((a, b) => a - b);
    return {
      cases,
      passed,
      accuracy: passed / n,
      confidentWrong: confidentWrong / n,
      invalid: invalid / n,
      timedOut: timedOut / n,
      p50Ms: percentile(sorted, 0.5),
      p95Ms: percentile(sorted, 0.95),
      tokensIn: Math.round(tin / n),
      tokensOut: Math.round(tout / n),
      costPer100: pr && (pr.input != null || pr.output != null) ? (((pr.input ?? 0) * tin + (pr.output ?? 0) * tout) / 1_000_000 / n) * 100 : null,
    };
  };
  // Say how many questions there are before the first one, which on a slow model can take a minute.
  o.onProgress?.(0, cases.length);
  for (const c of cases) {
    if (o.signal?.aborted) {
      discardEvalRun(o.ledger, id);
      throw new AiError("The built-in test was stopped.", "failed");
    }
    // After a rate limit, space the questions out so the next ones don't hit it too.
    if (gap) await sleep(gap, o.signal);
    let t0 = Date.now();
    let answer = "";
    let usage = { tokensIn: 0, tokensOut: 0 };
    let bad = false;
    try {
      const askOnce = () => ask({ question: c.question, ctx: { ledger: household.ledger, households: { list: () => [], current: () => "" } }, runner: o.runner, today: household.today, eval: { providerId: o.providerId, model: o.model }, signal: o.signal });
      let r: Awaited<ReturnType<typeof askOnce>> | undefined;
      for (let attempt = 1; !r; attempt++) {
        try {
          r = await askOnce();
        } catch (e) {
          if (!(e instanceof AiError && e.code === "rate_limited") || o.signal?.aborted) throw e;
          gap = Math.min(Math.max(gap * 2, 2000), 15_000);
          // The provider's Retry-After when it gives one, else 5 s, 10 s, 20 s... up to a minute.
          const wait = Math.min(e.retryAfterMs ?? 5000 * 2 ** (attempt - 1), 60_000);
          if (attempt >= RATE_TRIES || waited + wait > RATE_WAIT_MAX_MS) {
            const err = new AiError(`The provider kept rate limiting the test${waited ? ` after waiting ${Math.round(waited / 1000)} seconds` : ""}, so it stopped. Free and new accounts often have low limits; try again later or with another model.`, "rate_limited");
            throw err;
          }
          o.onWait?.(wait);
          await sleep(wait, o.signal);
          waited += wait;
          if (o.signal?.aborted) throw e;
          t0 = Date.now(); // the wait isn't the model's time
        }
      }
      answer = r.text;
      usage = r.usage;
      if (answer.startsWith("I couldn't put an answer together")) bad = true;
    } catch (e) {
      // Stopped by the person (or the page closed): a half-run must not become a rating.
      if (o.signal?.aborted || (e instanceof AiError && FATAL.has(e.code))) {
        discardEvalRun(o.ledger, id);
        throw e;
      }
      if (e instanceof AiError && e.code === "timeout") {
        timedOut++;
        // Every question so far ran out of time: the rest will too, two minutes each, so stop and say why.
        if (timedOut === done + 1 && timedOut >= 3) {
          discardEvalRun(o.ledger, id);
          throw new AiError(`The first ${timedOut} questions each ran out of time without an answer, so the test stopped. ${o.model} is too slow to be useful here.`, "timeout");
        }
      }
      bad = true;
    }
    const ms = Date.now() - t0;
    const g = bad ? { passed: false, confident: false } : grade(c, answer);
    if (g.passed) passed++;
    if (g.confident) confidentWrong++;
    if (bad) invalid++;
    tin += usage.tokensIn;
    tout += usage.tokensOut;
    times.push(ms);
    addEvalResult(o.ledger, id, { case_id: c.id, passed: g.passed, confident: g.confident, invalid: bad, latency_ms: ms, tokens_in: usage.tokensIn, tokens_out: usage.tokensOut, output: { answer } }, true);
    done++;
    o.onProgress?.(done, cases.length, summarize(cases.length, done));
  }
  const metrics = summarize(cases.length);
  finishEvalRun(o.ledger, id, metrics, now().toISOString());
  return { id, feature: o.feature, providerId: o.providerId, model: o.model, source: "builtin", metrics };
}
