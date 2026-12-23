import { useEffect, useRef } from "react";
import { num } from "../api.ts";
import { cn } from "./cn.ts";

export interface TabItem<K extends string> {
  key: K;
  label: string;
  /** Shown after the label. */
  count?: number;
  /** Say the count when there's nothing, too. */
  zero?: boolean;
}

/** Two to four views of the same list: a bordered strip, the chosen one filled. */
export function Tabs<K extends string>(p: { label: string; items: TabItem<K>[]; value: K; onChange: (key: K) => void; className?: string }) {
  // Where the strip scrolls sideways (a narrow phone), the chosen tab is kept in view. Only the strip moves, never the page.
  const strip = useRef<HTMLDivElement>(null);
  // Again only when the choice or a label changes, so a strip someone has swiped isn't pulled back by an unrelated redraw.
  const shown = p.items.map((t) => `${t.label} ${t.count ?? ""}`).join("|");
  useEffect(() => {
    const box = strip.current;
    const tab = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!box || !tab) return;
    const left = tab.offsetLeft - box.offsetLeft - 4;
    const right = tab.offsetLeft - box.offsetLeft + tab.offsetWidth + 4;
    if (left < box.scrollLeft) box.scrollLeft = left;
    else if (right > box.scrollLeft + box.clientWidth) box.scrollLeft = right - box.clientWidth;
  }, [p.value, shown]);
  return (
    <div
      ref={strip}
      data-slot="tabs"
      role="tablist"
      aria-label={p.label}
      className={cn("tw:flex tw:h-8 tw:max-w-full tw:gap-1 tw:overflow-x-auto tw:rounded-lg tw:border tw:border-border tw:bg-sidebar tw:p-px tw:pointer-coarse:h-11", p.className)}
    >
      {p.items.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={p.value === t.key}
          onClick={() => p.onChange(t.key)}
          className="tw:m-0 tw:flex-none tw:cursor-pointer tw:whitespace-nowrap tw:rounded-md tw:border-0 tw:bg-transparent tw:px-3 tw:py-0 tw:text-sm tw:font-medium tw:text-muted-foreground tw:hover:bg-accent tw:hover:text-foreground tw:aria-selected:bg-primary tw:aria-selected:hover:bg-primary tw:aria-selected:hover:text-primary-foreground tw:aria-selected:font-semibold tw:aria-selected:text-primary-foreground"
        >
          {t.label}
          {t.count || t.zero ? <span className="tw:font-normal tw:opacity-80"> {num(t.count ?? 0)}</span> : null}
        </button>
      ))}
    </div>
  );
}
