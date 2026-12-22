import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The prefix must match tailwind.css, or later classes stop overriding earlier ones.
const merge = extendTailwindMerge({ prefix: "tw" });

/** shadcn/ui's class joiner: conditions from clsx, and the last of two conflicting utilities wins. */
export const cn = (...inputs: ClassValue[]) => merge(clsx(inputs));
