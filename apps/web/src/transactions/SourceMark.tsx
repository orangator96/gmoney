import type { ReactNode } from "react";
import { Box } from "./StoreOrder.tsx";


const MARKS: Record<string, { glyph: ReactNode; label: string }> = {
  history: { glyph: "↺", label: "Guessed from last time" },
  inflow: { glyph: "↓", label: "Guessed: money coming into this account" },
  rule: { glyph: "§", label: "Guessed by one of your rules" },
  similar: { glyph: "✦", label: "Guessed by Glen from rows like this one you approved. Approve to keep it, or pick another category." },
  imported: { glyph: "↧", label: "From the file's own category. Approve to keep it, or pick another category." },
  model: { glyph: "✦", label: "Guessed by Glen. Approve to keep it, or pick another category." },
  order: { glyph: <Box size={10} width={2.6} />, label: "From your order. Approve to keep it, or pick another category." },
};
/** Which mark a row's guessed category takes: an order's suggestion is stored like a model's, and says so itself. */
export const markOf = (t: { category_source?: string | null; store_order?: { suggested: boolean } | null }) =>
  t.category_source === "model" && t.store_order?.suggested ? "order" : t.category_source!;
/** The small round mark before a guessed category: where the guess came from. Gold ✦ is Glen, whatever model or client made it. */
export function SourceMark({ source, label }: { source: string; label?: string }) {
  const m = MARKS[source] ?? MARKS.history;
  return (
    <span className={`source-mark ${source}`} role="img" title={label ?? m.label} aria-label={label ?? m.label}>
      {m.glyph}
    </span>
  );
}
