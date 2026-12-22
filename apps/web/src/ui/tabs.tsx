import { num } from "../api.ts";
import { cn } from "./cn.ts";

export interface TabItem<K extends string> {
  key: K;
  label: string;
  /** Shown after the label. */
  count?: number;
}

/** Two to four views of the same list: a bordered strip, the chosen one filled. */
export function Tabs<K extends string>(p: { label: string; items: TabItem<K>[]; value: K; onChange: (key: K) => void; className?: string }) {
  return (
    <div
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
          {t.count ? <span className="tw:font-normal tw:opacity-80"> {num(t.count)}</span> : null}
        </button>
      ))}
    </div>
  );
}
