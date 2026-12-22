import type { ComponentProps } from "react";
import { cn } from "./cn.ts";

/** A state in words (Pending, Uncleared): outlined, or filled when it's pending. */
export function StatusWord({ filled, className, ...props }: ComponentProps<"span"> & { filled?: boolean }) {
  return (
    <span
      data-slot="status-word"
      className={cn(
        "tw:inline-block tw:rounded-md tw:border tw:px-2 tw:py-px tw:text-xs tw:font-semibold tw:whitespace-nowrap tw:shadow-none",
        filled ? "tw:border-transparent tw:bg-warning-soft tw:text-warning" : "tw:border-input tw:text-secondary-foreground",
        className,
      )}
      {...props}
    />
  );
}
