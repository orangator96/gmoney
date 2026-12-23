// What `runSuite` and the category test share, apart from both so they don't import each other.
import type { Ledger } from "@gmoney/core";
import type { AiRunner, Lookup } from "@gmoney/ai";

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
  /** Category guesses only: no answer, per case (not invalid). `confidentWrong` holds the wrong guesses. */
  noGuess?: number;
  /** Category guesses only: the whole run's time, scaled to a hundred rows. */
  msPer100?: number;
}

export interface EvalRun {
  id: string;
  feature: string;
  providerId: string;
  model: string;
  source: "builtin" | "history";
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
  /** Category guesses on the person's own rows: a yes for this run alone, for a cloud provider not allowed yet. */
  allowed?: { providerId: string; epoch: number };
}

export const percentile = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);
export const FATAL = new Set(["unreachable", "bad_key", "unknown_model", "refused", "rate_limited"]);
