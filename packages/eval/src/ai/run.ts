import { randomUUID } from "node:crypto";
import { addEvalResult, discardEvalRun, finishEvalRun, proposer, startEvalRun, type Ledger } from "@gmoney/core";
import { AiError, ask, RateLimits, classify, type AiRunner, type Lookup } from "@gmoney/ai";
import { buildDoubled, buildSynthetic } from "./household.ts";
import { askCases, grade, gradeFixes, type Case } from "./suite.ts";
import { runGuessSuite } from "./run-guesses.ts";
import { FATAL, percentile, type EvalMetrics, type EvalRun, type RunSuiteOptions } from "./run-shared.ts";

export type { EvalMetrics, EvalRun, RunSuiteOptions };

/**
 * Runs a feature's built-in question suite against one provider and model, stores the run and every result in the
 * household's database, and returns the metrics. Built-in means made-up data only, so it is safe on any provider;
 * only category guesses can also be tested on the user's own rows (run-guesses.ts). A model that can't be reached stops
 * the run with its message.
 */
export async function runSuite(o: RunSuiteOptions): Promise<EvalRun> {
  if (o.feature === "categorize") return runGuessSuite(o);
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
  const limits = new RateLimits({ sleep: o.sleep, signal: o.signal, onWait: o.onWait, what: "test" });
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
    await limits.space();
    let t0 = Date.now();
    let answer = "";
    let usage = { tokensIn: 0, tokensOut: 0 };
    let bad = false;
    // A question about fixing gets a household of its own, where Glen may leave suggestions.
    const own = c.kind === "fixes" ? buildDoubled() : null;
    const asked = own ?? household;
    try {
      const askOnce = () => ask({ question: c.question, ctx: { ledger: asked.ledger, households: { list: () => [], current: () => "" } }, runner: o.runner, today: asked.today, propose: own ? proposer(own.ledger) : undefined, eval: { providerId: o.providerId, model: o.model }, signal: o.signal });
      const r = await limits.run(askOnce, () => (t0 = Date.now())); // the wait isn't the model's time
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
    const g = bad ? { passed: false, confident: false } : c.kind === "fixes" ? gradeFixes(own!) : grade(c, answer);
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
