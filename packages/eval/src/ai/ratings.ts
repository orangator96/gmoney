import { listEvalRuns, type Ledger } from "@gmoney/core";

export type Rating = "good" | "okay" | "not_recommended" | "unrated";
export type RatingSource = "your_run" | "benchmark_model" | "benchmark_class";

export interface BenchmarkResult {
  class: ModelClass;
  provider: string;
  model: string;
  feature: string;
  date: string;
  gmoneyVersion: string;
  suite: string;
  metrics: { accuracy: number; confidentWrong: number; invalid: number; p50Ms: number; p95Ms: number; tokensIn: number; tokensOut: number; costPer100: number | null; noGuess?: number; msPer100?: number };
}

export interface BenchmarkFile {
  version: number;
  results: BenchmarkResult[];
}

export type ModelClass = "small" | "medium" | "large" | "fast-cloud" | "frontier-cloud";
export const MODEL_CLASSES: ModelClass[] = ["small", "medium", "large", "fast-cloud", "frontier-cloud"];

/** Per feature: the accuracy for Good, and for Okay. Below Okay is Not recommended. One table, so a threshold moves in one place. */
export const THRESHOLDS: Record<string, { good: number; okay: number; /** the most wrong answers a Good may give */ goodWrong?: number }> = {
  ask: { good: 0.85, okay: 0.65 },
  categorize: { good: 0.75, okay: 0.55, goodWrong: 0.15 },
};

const WHY: Record<string, Record<Exclude<Rating, "unrated">, string>> = {
  categorize: {
    good: "Guesses most categories and is seldom wrong.",
    okay: "Helps, but check its guesses.",
    not_recommended: "It gets too few categories right to save you work.",
  },
  ask: {
    good: "Answers most questions correctly in the built-in test.",
    okay: "Works, but misses some questions, so check numbers that matter.",
    not_recommended: "Small models often miss tool calls, so Ask Glen answers may be incomplete or wrong.",
  },
};

export interface ModelRating {
  rating: Rating;
  /** Where the rating came from, or null when there is none. */
  source: RatingSource | null;
  accuracy: number | null;
  /** One line a person can read. */
  why: string;
  /** When the run or benchmark was done. */
  date: string | null;
}

const UNRATED: ModelRating = { rating: "unrated", source: null, accuracy: null, why: "No rating yet. The built-in test checks this model on made-up data, so it is safe on any provider.", date: null };

/** A rough size in billions of parameters from a model's name ("llama3.1:8b", "qwen3-30b-a3b"), or null. */
export function modelSizeB(model: string): number | null {
  const m = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)\s?b(?![a-z])/i.exec(model.replace(/[:_/-]/g, " "));
  return m ? Number(m[1]) : null;
}

export function classOfModel(model: string): ModelClass | null {
  const b = modelSizeB(model);
  if (b == null) return null;
  return b < 6 ? "small" : b < 25 ? "medium" : "large";
}

function rate(feature: string, m: { accuracy: number; confidentWrong?: number }, source: RatingSource, date: string | null): ModelRating {
  const t = THRESHOLDS[feature] ?? THRESHOLDS.ask!;
  const accuracy = m.accuracy;
  const fewWrong = t.goodWrong == null || (m.confidentWrong ?? 0) <= t.goodWrong;
  const rating: Exclude<Rating, "unrated"> = accuracy >= t.good && fewWrong ? "good" : accuracy >= t.okay ? "okay" : "not_recommended";
  const reasons = WHY[feature] ?? WHY.ask;
  const pct = Math.round(accuracy * 100);
  const lead = source === "your_run" ? `Your test: ${pct}% right. ` : source === "benchmark_model" ? `Benchmark for this model: ${pct}% right. ` : `Benchmark for models this size: ${pct}% right. `;
  return { rating, source, accuracy, why: lead + reasons[rating], date };
}

/**
 * How well a model suits a feature, from the best evidence there is: this household's own run of that exact model, then
 * the published benchmark for that exact model, then the benchmark for its size class. Advice only; never a block.
 */
export function rateModel(ledger: Ledger, feature: string, providerId: string | null, model: string | null, benchmarks: BenchmarkFile | null): ModelRating {
  if (!model) return UNRATED;
  const runs = listEvalRuns(ledger, { feature, limit: 200 }).filter((r) => r.model === model && (!providerId || r.provider_id === providerId) && r.metrics && typeof (r.metrics as any).accuracy === "number");
  // A run on the person's own rows says more than one on made-up ones.
  const mine = runs.find((r) => r.source === "history") ?? runs[0];
  if (mine) return rate(feature, mine.metrics as any, "your_run", mine.finished_at as string | null);
  const list = (benchmarks?.results ?? []).filter((b) => b.feature === feature);
  const exact = list.filter((b) => b.model === model).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (exact) return rate(feature, exact.metrics, "benchmark_model", exact.date);
  const cls = classOfModel(model);
  const inClass = cls ? list.filter((b) => b.class === cls).sort((a, b) => b.date.localeCompare(a.date)) : [];
  if (inClass.length) return rate(feature, inClass[0]!.metrics, "benchmark_class", inClass[0]!.date);
  return UNRATED;
}
