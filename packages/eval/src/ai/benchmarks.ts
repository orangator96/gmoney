import { readFileSync, writeFileSync } from "node:fs";
import type { Ledger } from "@gmoney/core";
import type { AiRunner } from "@gmoney/ai";
import shipped from "../../ai-benchmarks.json" with { type: "json" };
import { MODEL_CLASSES, type BenchmarkFile, type BenchmarkResult, type ModelClass } from "./ratings.ts";
import { runSuite } from "./run.ts";

/** The results the app ships with: a maintainer's dated runs of the built-in suites. Empty until one is run. */
export const SHIPPED_BENCHMARKS = shipped as BenchmarkFile;

export function readBenchmarks(path: string): BenchmarkFile {
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    return { version: 1, results: Array.isArray(j.results) ? j.results : [] };
  } catch {
    return { version: 1, results: [] };
  }
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const CLASS_LABEL: Record<ModelClass, string> = {
  small: "Small local (about 3 to 4 billion)",
  medium: "Medium local (about 7 to 14 billion)",
  large: "Large local (30 billion and up)",
  "fast-cloud": "Fast cloud",
  "frontier-cloud": "Frontier cloud",
};

/** A readable table of the results, one section per class, every row dated. */
export function benchmarksMarkdown(f: BenchmarkFile): string {
  const lines = [
    "# AI benchmarks",
    "",
    "Results of gmoney's built-in suites (made-up data only) for a model in each class. Run by a maintainer with `gmoney ai benchmark`; every row says when. Specific models appear only here, never as a recommendation, since models change every few months.",
    "",
  ];
  if (!f.results.length) lines.push("No results yet.", "");
  for (const cls of MODEL_CLASSES) {
    const rows = f.results.filter((r) => r.class === cls);
    if (!rows.length) continue;
    lines.push(`## ${CLASS_LABEL[cls]}`, "", "| Feature | Model | Run | Right | Confidently wrong | Invalid | Median | Slow end | Tokens in / out | Cost per 100 |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const r of rows) {
      const m = r.metrics;
      lines.push(`| ${r.feature} | ${r.model} | ${r.date.slice(0, 10)} (gmoney ${r.gmoneyVersion}) | ${pct(m.accuracy)} | ${pct(m.confidentWrong)} | ${pct(m.invalid)} | ${(m.p50Ms / 1000).toFixed(1)} s | ${(m.p95Ms / 1000).toFixed(1)} s | ${m.tokensIn} / ${m.tokensOut} | ${m.costPer100 == null ? "free or unpriced" : `$${m.costPer100.toFixed(2)}`} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

export interface BenchmarkOptions {
  ledger: Ledger;
  runner: AiRunner;
  /** Names of saved providers. */
  providers: string[];
  klass: ModelClass;
  /** A model to run on every provider; default each provider's first saved model. */
  model?: string;
  feature?: string;
  jsonPath: string;
  mdPath: string;
  version: string;
  now?: () => Date;
  onProgress?: (provider: string, model: string, done: number, total: number) => void;
}

/** Runs the built-in suite on each provider and merges the results into the benchmark file (one row per class, model and feature). */
export async function runBenchmark(o: BenchmarkOptions): Promise<BenchmarkFile> {
  if (!MODEL_CLASSES.includes(o.klass)) throw new Error(`The class must be one of ${MODEL_CLASSES.join(", ")}.`);
  const file = readBenchmarks(o.jsonPath);
  const features = o.feature ? [o.feature] : ["ask", "categorize"];
  for (const [name, feature] of o.providers.flatMap((n) => features.map((f) => [n, f] as const))) {
    const p = o.runner.findProvider(name);
    if (!p) throw new Error(`There's no saved provider called ${name}.`);
    const model = o.model ?? (p.models as string[] | null)?.[0];
    if (!model) throw new Error(`${name} has no saved model; pass --model.`);
    const run = await runSuite({ ledger: o.ledger, runner: o.runner, feature, providerId: p.id as string, model, version: o.version, now: o.now, onProgress: (d, t) => o.onProgress?.(name, model, d, t) });
    const m = run.metrics;
    const row: BenchmarkResult = {
      class: o.klass, provider: p.name as string, model, feature, date: (o.now ?? (() => new Date()))().toISOString(), gmoneyVersion: o.version, suite: `${feature}-builtin-v1`,
      metrics: { accuracy: m.accuracy, confidentWrong: m.confidentWrong, invalid: m.invalid, p50Ms: m.p50Ms, p95Ms: m.p95Ms, tokensIn: m.tokensIn, tokensOut: m.tokensOut, costPer100: m.costPer100, noGuess: m.noGuess, msPer100: m.msPer100 },
    };
    file.results = [...file.results.filter((r) => !(r.class === row.class && r.model === row.model && r.feature === row.feature)), row];
  }
  writeFileSync(o.jsonPath, JSON.stringify(file, null, 2) + "\n");
  writeFileSync(o.mdPath, benchmarksMarkdown(file));
  return file;
}
