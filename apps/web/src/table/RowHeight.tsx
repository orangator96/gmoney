import { useState } from "react";
import { Button } from "../ui/button.tsx";

// One choice for every table. The key is older than the second table.
const KEY = "gmoney.transactions.density";

export function useRowHeight() {
  const [compact, setCompact] = useState(() => localStorage.getItem(KEY) === "compact");
  const choose = (c: boolean) => {
    setCompact(c);
    localStorage.setItem(KEY, c ? "compact" : "comfortable");
  };
  return [compact, choose] as const;
}

/** Comfortable or compact rows: the pair of icon buttons at the right above a table. */
export function RowHeight(p: { compact: boolean; onDensity: (compact: boolean) => void; comfortableTitle: string; compactTitle: string }) {
  const density = (compact: boolean, label: string, title: string, lines: string) => (
    <Button
      variant="icon"
      size="control"
      aria-label={label}
      aria-pressed={p.compact === compact}
      title={title}
      className="tw:aria-pressed:bg-sidebar-accent tw:aria-pressed:text-sidebar-accent-foreground"
      onClick={() => p.onDensity(compact)}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={lines} />
      </svg>
    </Button>
  );
  return (
    <div className="tw:flex tw:gap-1" role="group" aria-label="Row height">
      {density(false, "Comfortable", p.comfortableTitle, "M4 5h16v5H4zM4 14h16v5H4z")}
      {density(true, "Compact", p.compactTitle, "M4 6h16M4 12h16M4 18h16")}
    </div>
  );
}
