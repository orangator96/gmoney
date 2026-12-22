

const MARKS: Record<string, { glyph: string; label: string }> = {
  history: { glyph: "↺", label: "Guessed from last time" },
  inflow: { glyph: "↓", label: "Guessed: money coming into this account" },
  rule: { glyph: "§", label: "Guessed by one of your rules" },
  similar: { glyph: "✦", label: "Guessed by Glen from rows like this one you approved. Approve to keep it, or pick another category." },
  imported: { glyph: "↧", label: "From the file's own category. Approve to keep it, or pick another category." },
  model: { glyph: "✦", label: "Guessed by Glen. Approve to keep it, or pick another category." },
};
/** The small round mark before a guessed category: where the guess came from. Gold ✦ is Glen, whatever model or client made it. */
export function SourceMark({ source, label }: { source: string; label?: string }) {
  const m = MARKS[source] ?? MARKS.history;
  return (
    <span className={`source-mark ${source}`} role="img" title={label ?? m.label} aria-label={label ?? m.label}>
      {m.glyph}
    </span>
  );
}
