// How AI settings write places, ratings, shares, times and costs.
import type { AiBenchmark, AiProvider, AiRating } from "../api.ts";

export const where = (loc: string | null) => (loc === "network" ? "On your network" : loc === "cloud" ? "Cloud" : "");
export const WhereBadge = ({ loc }: { loc: string | null }) => (loc ? <span className={`ai-badge ${loc}`}>{where(loc)}</span> : null);
export const RATING_LABEL: Record<AiRating["rating"], string> = { good: "Good", okay: "Okay", not_recommended: "Not recommended", unrated: "Not tested" };
export const RatingBadge = ({ r }: { r: AiRating }) => <span className={`ai-badge rating-${r.rating}`}>{RATING_LABEL[r.rating]}</span>;
export const pct = (n: number) => `${Math.round(n * 100)}%`;
export const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
export const CLASS_NAME: Record<AiBenchmark["class"], string> = { small: "Small local class", medium: "Medium local class", large: "Large local class", "fast-cloud": "Fast cloud class", "frontier-cloud": "Frontier cloud class" };
export const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)} GB`;
/** A logged request or response, indented when it is JSON (it nearly always is), as-is otherwise. */
export const pretty = (body: string | null | undefined) => {
  if (!body) return "";
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
};
export const isOllama = (p: AiProvider) => p.adapter === "openai" && /:11434\b/.test(p.base_url);
/** Ollama's implied `:latest` tag counts as the same model. */
/** Cost of a hundred test questions: unknown for a cloud model without prices, free for one on your own computer or network. */
export const costLabel = (cost: number | null | undefined, location: string | null | undefined) => (cost != null ? `$${cost.toFixed(2)}` : location === "cloud" ? "–" : "free");
export const sameModel = (a: string, b: string) => (a.includes(":") ? a : `${a}:latest`) === (b.includes(":") ? b : `${b}:latest`);
export const duration = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ""}`.trim();
};

