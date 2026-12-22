import type { ComponentProps } from "react";
import { cn } from "./cn.ts";

/** A keyboard key. */
export function Kbd({ className, ...props }: ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn("tw:inline-block tw:min-w-5 tw:rounded-md tw:border tw:border-border tw:bg-card tw:px-1 tw:text-center tw:font-sans tw:text-xs tw:font-medium tw:text-foreground", className)}
      {...props}
    />
  );
}
