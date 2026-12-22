import { anthropicAdapter } from "./anthropic.ts";
import { openaiAdapter } from "./openai.ts";
import type { Adapter, AdapterOptions } from "./types.ts";

export * from "./types.ts";
export { openaiAdapter, anthropicAdapter };

export function makeAdapter(kind: string, opts: AdapterOptions): Adapter {
  if (kind === "anthropic") return anthropicAdapter(opts);
  if (kind === "openai") return openaiAdapter(opts);
  throw new Error(`unknown adapter ${kind}`);
}
