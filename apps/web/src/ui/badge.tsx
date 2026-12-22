import type { ComponentProps } from "react";
import { cn } from "./cn.ts";

/** shadcn/ui's Badge: a count in a green pill. */
export function Badge({ className, ...props }: ComponentProps<"span">) {
  return <span data-slot="badge" className={cn("tw:rounded-xl tw:bg-primary tw:px-2 tw:text-xs tw:font-semibold tw:text-primary-foreground", className)} {...props} />;
}
