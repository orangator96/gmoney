import type { AiModelInfo } from "./api.ts";

const dollars = (n: number) => (n === 0 ? "free" : `$${n < 0.1 ? Number(n.toPrecision(2)) : n.toFixed(2).replace(/\.00$/, "")}`);

/** "$0.25 in · $2 out" per million tokens; "free" when both are zero; null when the provider doesn't say. */
export function priceLabel(m: AiModelInfo | undefined): string | null {
  if (!m || (m.inPerM == null && m.outPerM == null)) return null;
  if (m.inPerM === 0 && m.outPerM === 0) return "free";
  return `${m.inPerM != null ? dollars(m.inPerM) : "?"} in · ${m.outPerM != null ? dollars(m.outPerM) : "?"} out`;
}
