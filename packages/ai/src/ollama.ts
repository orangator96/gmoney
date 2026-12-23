import type { FetchLike } from "./adapters/types.ts";
import models from "./models.json" with { type: "json" };
import type { ModelClass } from "./hardware.ts";

export const OLLAMA_CANDIDATES = ["http://ollama:11434", "http://localhost:11434", "http://host.docker.internal:11434"];

export function suggestedModel(c: ModelClass): { name: string; approxBytes: number } | null {
  return c === "cloud" ? null : (models as any)[c];
}

export interface ModelSuggestion {
  model: string;
  why: string;
}

/** Cloud models worth trying for a provider, found by its address's host. Empty for anything else. */
export function cloudSuggestions(baseUrl: string): ModelSuggestion[] {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return [];
  }
  return ((models as any).cloud?.[host] ?? []) as ModelSuggestion[];
}

/** The models Ollama already has (`GET /api/tags`), or null when it doesn't answer. */
export async function ollamaModels(base: string, fetchFn: FetchLike = (u, i) => fetch(u, i)): Promise<string[] | null> {
  try {
    const res = await fetchFn(`${base.replace(/\/+$/, "").replace(/\/v1$/, "")}/api/tags`, { signal: AbortSignal.timeout(3000), redirect: "error" });
    if (!res.ok) return null;
    const j: any = await res.json();
    return ((j?.models ?? []) as any[]).map((m) => String(m.name ?? m.model ?? "")).filter(Boolean);
  } catch {
    return null;
  }
}

/** True when `name` is among `installed`, counting Ollama's implied `:latest` tag. */
export function hasModel(installed: string[], name: string): boolean {
  const norm = (n: string) => (n.includes(":") ? n : `${n}:latest`);
  return installed.some((m) => norm(m) === norm(name));
}

/**
 * The first of the candidates that answers `GET /api/version`, or null. All are asked at once, so addresses that don't
 * answer cost one wait, not one each; the order still says which wins.
 */
export async function detectOllama(fetchFn: FetchLike = (u, i) => fetch(u, i), candidates = OLLAMA_CANDIDATES): Promise<{ baseUrl: string; version: string } | null> {
  const asked = candidates.map(async (base) => {
    try {
      const res = await fetchFn(`${base}/api/version`, { signal: AbortSignal.timeout(1500), redirect: "error" });
      if (!res.ok) return null;
      const j: any = await res.json();
      return j?.version ? { baseUrl: base, version: String(j.version) } : null;
    } catch {
      return null;
    }
  });
  for (const answer of asked) {
    const found = await answer;
    if (found) return found;
  }
  return null;
}

export interface PullProgress {
  status: string;
  total?: number;
  completed?: number;
}

/** Downloads a model through Ollama's pull API, reporting progress as it streams. Only ever called after a click. */
export async function pullModel(base: string, model: string, onProgress: (p: PullProgress) => void, fetchFn: FetchLike = (u, i) => fetch(u, i), signal?: AbortSignal): Promise<void> {
  const res = await fetchFn(`${base.replace(/\/+$/, "").replace(/\/v1$/, "")}/api/pull`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: true }),
    signal,
    redirect: "error",
  });
  if (!res.ok || !res.body) throw new Error(`Ollama refused the download (${res.status}).`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const j: any = JSON.parse(line);
      if (j.error) throw new Error(String(j.error));
      onProgress({ status: String(j.status ?? ""), total: j.total, completed: j.completed });
    }
  }
}
