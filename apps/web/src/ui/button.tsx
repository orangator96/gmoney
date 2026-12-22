import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "./cn.ts";

/**
 * shadcn/ui's Button, in gmoney's colors. The base also undoes the old stylesheet's button look (border, panel
 * background, padding), which there's no preflight to do.
 */
const buttonVariants = cva(
  "tw:m-0 tw:flex tw:cursor-pointer tw:items-center tw:gap-2 tw:border-0 tw:bg-transparent tw:p-0 tw:text-left tw:disabled:cursor-default",
  {
    variants: {
      variant: {
        /** A sidebar row: highlighted on hover, green when it's the current page. */
        ghost:
          "tw:rounded-lg tw:text-sm tw:text-sidebar-foreground tw:not-disabled:hover:bg-accent tw:aria-[current=page]:bg-sidebar-accent tw:aria-[current=page]:not-disabled:hover:bg-sidebar-accent tw:aria-[current=page]:font-semibold tw:aria-[current=page]:text-sidebar-accent-foreground",
        link: "tw:text-xs tw:font-semibold tw:text-primary tw:pointer-coarse:min-h-11",
        outline: "tw:justify-center tw:rounded-md tw:border tw:border-border tw:bg-background tw:text-xs tw:enabled:hover:bg-accent tw:disabled:opacity-35",
        icon: "tw:justify-center tw:rounded-lg tw:text-muted-foreground tw:enabled:hover:bg-accent",
      },
      size: {
        none: "",
        /** 32px, and 44px under a finger. */
        row: "tw:min-h-8 tw:w-full tw:px-2 tw:pointer-coarse:min-h-11",
        xs: "tw:px-2 tw:py-px tw:pointer-coarse:min-h-11 tw:pointer-coarse:min-w-11",
        icon: "tw:p-2 tw:pointer-coarse:size-11",
        rail: "tw:relative tw:size-[52px] tw:flex-none tw:justify-center tw:rounded-xl tw:text-muted-foreground",
      },
    },
    defaultVariants: { variant: "ghost", size: "none" },
  },
);

type Props = VariantProps<typeof buttonVariants> & ({ href?: undefined } & ComponentProps<"button"> | { href: string } & ComponentProps<"a">);

/** With an `href` it is a link that looks the same, so the browser can open it in a new tab. */
export function Button({ className, variant, size, ...props }: Props) {
  const classes = cn(buttonVariants({ variant, size }), className);
  if (props.href !== undefined) return <a data-slot="button" className={cn(classes, "tw:box-border tw:no-underline")} {...props} />;
  return <button data-slot="button" className={classes} {...(props as ComponentProps<"button">)} />;
}
