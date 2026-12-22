import { readFileSync } from "node:fs";
import { availableParallelism, cpus, totalmem } from "node:os";
import type { FetchLike } from "./adapters/types.ts";

export type ModelClass = "cloud" | "small" | "medium" | "large";

export interface HardwareInfo {
  memoryBytes: number;
  cores: number;
  /** null: unknown (no Ollama to ask); false: a model is loaded on the CPU */
  gpu: boolean | null;
  /** The processor's name as the system reports it, when it does. */
  cpuModel?: string;
}

const GB = 1024 ** 3;

/** Memory gmoney can use: the container's limit when there is one, else the machine's. */
export function memoryAvailable(read: (path: string) => string = (p) => readFileSync(p, "utf8"), total = totalmem()): number {
  for (const path of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
    try {
      const v = read(path).trim();
      const n = Number(v);
      if (v !== "max" && Number.isFinite(n) && n > 0 && n < total) return n;
    } catch {
      /* not there */
    }
  }
  return total;
}

/** Ollama reports where a loaded model runs: `size_vram` above zero means a GPU is in use. */
export async function ollamaGpu(base: string, fetchFn: FetchLike = (u, i) => fetch(u, i)): Promise<boolean | null> {
  try {
    const res = await fetchFn(`${base.replace(/\/+$/, "").replace(/\/v1$/, "")}/api/ps`, { signal: AbortSignal.timeout(3000), redirect: "error" });
    if (!res.ok) return null;
    const j: any = await res.json();
    const models: any[] = j?.models ?? [];
    if (!models.length) return null;
    return models.some((m) => Number(m.size_vram ?? 0) > 0);
  } catch {
    return null;
  }
}

export function hardwareInfo(gpu: boolean | null = null): HardwareInfo {
  const model = cpus()[0]?.model?.trim();
  return { memoryBytes: memoryAvailable(), cores: availableParallelism(), gpu, ...(model ? { cpuModel: model } : {}) };
}

/**
 * Memory decides whether a model fits; speed decides whether it is any use. Without a graphics card a model runs on the
 * processor, where memory bandwidth limits it to a few words a second: Ask Glen sends long tool lists and takes two or
 * three passes per question, so on a few cores an answer takes a minute or more. Under 6 GB: cloud. On the processor
 * alone: under 8 cores is too slow (cloud, said plainly), 8 or more gets a small model at most. With a graphics card:
 * medium, or large from 30 GB.
 */
export function recommend(info: HardwareInfo): { class: ModelClass; tooSlow: boolean; advice: string } {
  const gb = info.memoryBytes / GB;
  if (gb < 6) return { class: "cloud", tooSlow: false, advice: "This computer doesn't have the memory for a useful local model (they need at least 6 GB). A cloud model works better here, or Ollama on a bigger computer." };
  if (info.gpu) {
    return gb >= 30
      ? { class: "large", tooSlow: false, advice: "A large local model (30 billion parameters and up) runs well here, on the graphics card. The closest a local model gets to a cloud service." }
      : { class: "medium", tooSlow: false, advice: "A medium local model (about 7 to 14 billion parameters) runs well here, on the graphics card. A reasonable choice for most tasks." };
  }
  const unknown = info.gpu === null ? " If it does have a graphics card Ollama can use, try a model: gmoney checks again once one runs." : "";
  if (info.cores < 8) {
    return {
      class: "cloud",
      tooSlow: true,
      advice: `This computer is too slow for a useful local model. A small one fits in memory, but with ${info.cores} processor cores and ${info.gpu === false ? "no graphics card in use" : "no graphics card found"} it answers a few words a second, so each Ask Glen answer takes a minute or more. A cloud model works better here, or Ollama on a faster computer (a Mac with Apple silicon, or a PC with a graphics card).${unknown}`,
    };
  }
  return {
    class: "small",
    tooSlow: false,
    advice: `A small local model (about 3 to 4 billion parameters) runs here, on the processor. Good for simple tasks; Ask Glen answers will take a while. Test connection measures its real speed.${unknown}`,
  };
}

/** The class alone (kept for callers that only need the size). */
export function recommendClass(info: HardwareInfo): ModelClass {
  return recommend(info).class;
}

/** What a measured speed means for a person waiting on an answer. Tokens a second, measured on a fixed prompt; shown as words. */
export function speedVerdict(tokensPerSecond: number): { level: "fast" | "slow" | "too_slow"; message: string } {
  // A token is about three quarters of a word.
  const words = tokensPerSecond * 0.75;
  const rate = words >= 10 ? Math.round(words) : Math.max(0.1, Math.round(words * 10) / 10);
  if (tokensPerSecond >= 15) return { level: "fast", message: `About ${rate} words a second: fast enough for Ask Glen.` };
  if (tokensPerSecond >= 6) return { level: "slow", message: `About ${rate} words a second: usable, but expect Ask Glen to take half a minute or more per answer.` };
  return { level: "too_slow", message: `About ${rate} words a second: too slow to be useful here. Ask Glen would take a minute or more per answer. A cloud model, or Ollama on a faster computer, works better.` };
}
