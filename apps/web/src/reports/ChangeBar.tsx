import { cn } from "../ui/cn.ts";

/** A change from a middle line: to the right for more spent, to the left for less. `largest` fills half the width. */
export function ChangeBar({ cents, largest }: { cents: number; largest: number }) {
  const width = largest ? (Math.abs(cents) / largest) * 50 : 0;
  return (
    <span aria-hidden="true" className="tw:relative tw:block tw:h-4 tw:w-full">
      <span className="tw:absolute tw:inset-y-0 tw:left-1/2 tw:border-l tw:border-input" />
      {cents !== 0 && <span className={cn("tw:absolute tw:top-0.5 tw:h-3", cents > 0 ? "tw:left-1/2 tw:rounded-r-[3px] tw:bg-spend" : "tw:right-1/2 tw:rounded-l-[3px] tw:bg-success")} style={{ width: `${width}%` }} />}
    </span>
  );
}
