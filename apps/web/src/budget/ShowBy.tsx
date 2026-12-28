/** The period's name with the arrows to earlier ones, and the menu of what to show by. */
import { useId, useRef } from "react";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { period, SHOW_BY, type ShowBy } from "./windows.ts";

export function PeriodPicker(p: { showBy: ShowBy; today: string; back: number; onBack: (back: number) => void; onShowBy: (showBy: ShowBy) => void }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  return (
    <div className="tw:flex tw:min-w-0 tw:items-center tw:gap-1">
      <Button variant="icon" size="icon" aria-label="Earlier" title="Earlier" onClick={() => p.onBack(p.back + 1)}>‹</Button>
      <Button
        ref={button}
        variant="ghost"
        size="control"
        className="tw:font-semibold"
        popoverTarget={id}
        onClick={() => {
          const r = button.current!.getBoundingClientRect();
          menu.current!.style.top = `${r.bottom + 4}px`;
          menu.current!.style.left = `${Math.max(8, Math.min(r.left, document.documentElement.clientWidth - 328))}px`;
        }}
      >
        {period(p.showBy, p.today, p.back).label} ▾
      </Button>
      <Button variant="icon" size="icon" aria-label="Later" title="Later" disabled={p.back === 0} onClick={() => p.onBack(p.back - 1)}>›</Button>
      <div ref={menu} id={id} popover="auto" role="dialog" aria-label="Show by" className="tw:fixed tw:inset-auto tw:m-0 tw:w-80 tw:max-w-[calc(100vw-16px)] tw:rounded-lg tw:border tw:border-solid tw:border-border tw:bg-card tw:p-1 tw:text-sm tw:text-foreground tw:shadow-lg">
        <div className="tw:px-2 tw:py-1 tw:text-xs tw:font-semibold tw:text-muted-foreground">Show by</div>
        {SHOW_BY.map((s) => (
          <Button
            key={s.id}
            variant="ghost"
            aria-pressed={s.id === p.showBy}
            className={cn("tw:min-h-8 tw:w-full tw:justify-between tw:gap-3 tw:px-2 tw:pointer-coarse:min-h-11", s.id === p.showBy && "tw:bg-sidebar-accent tw:font-semibold")}
            onClick={() => {
              menu.current?.hidePopover?.();
              p.onShowBy(s.id);
            }}
          >
            <span>{s.label}</span>
            <span className="tw:text-xs tw:text-muted-foreground">{period(s.id, p.today).label}</span>
          </Button>
        ))}
      </div>
    </div>
  );
}
