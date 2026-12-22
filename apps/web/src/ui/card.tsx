import type { ComponentProps } from "react";
import { cn } from "./cn.ts";

/** shadcn/ui's Card, as the Today board draws it: one border, no shadow, 8px between its parts. */
export function Card({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="card"
      className={cn("tw:flex tw:min-w-0 tw:flex-col tw:gap-2 tw:rounded-2xl tw:border tw:border-border tw:bg-card tw:px-6 tw:py-4", className)}
      {...props}
    />
  );
}
