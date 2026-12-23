/**
 * The parts every Settings section is made of (boards Settings*.dc.html): a block is a small heading with its actions at
 * the right, over one bordered box of rows. No card inside a card.
 */
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../ui/cn.ts";

/** `flush` leaves the box out, for content that brings its own (a data table). */
export function Block({ title, hint, extra, actions, flush, className, children, ...props }: Omit<ComponentProps<"section">, "title"> & { title: ReactNode; /** Shown on hover over the heading. */ hint?: string; /** Beside the title, such as an "Open now" badge. */ extra?: ReactNode; actions?: ReactNode; flush?: boolean }) {
  return (
    <section className={cn("tw:flex tw:min-w-0 tw:flex-col tw:gap-2 tw:text-sm", className)} {...props}>
      <div className="tw:flex tw:min-h-8 tw:flex-wrap tw:items-center tw:justify-between tw:gap-2">
        <div className="tw:flex tw:min-w-0 tw:flex-1 tw:items-center tw:gap-2">
          <h2 className="tw:m-0 tw:min-w-0 tw:text-sm tw:font-semibold" title={hint}>
            {title}
          </h2>
          {extra}
        </div>
        {actions && <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-2">{actions}</div>}
      </div>
      {flush ? children : <Box>{children}</Box>}
    </section>
  );
}

export function Box({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("tw:min-w-0 tw:rounded-2xl tw:border tw:border-border tw:bg-card", className)} {...props} />;
}

/** The line between one row of a box and the next. */
export const ROW_LINE = "tw:border-0 tw:border-b tw:border-solid tw:border-border tw:last:border-b-0";

export function Row({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("tw:flex tw:min-h-[52px] tw:min-w-0 tw:flex-wrap tw:items-center tw:gap-2 tw:py-1 tw:pr-2 tw:pl-4", ROW_LINE, className)} {...props} />;
}

/** A row's name with its quiet second line. It takes the space the row's buttons leave. */
export function RowName({ name, sub, tone, className, children }: { name?: ReactNode; sub?: ReactNode; tone?: "warn" | "bad"; className?: string; children?: ReactNode }) {
  return (
    <div className={cn("tw:min-w-0 tw:flex-1 tw:basis-40 tw:break-words", className)}>
      {name !== undefined && <div>{name}</div>}
      {sub && <div className={cn("tw:text-xs tw:text-muted-foreground", tone === "warn" && "tw:text-warning", tone === "bad" && "tw:text-destructive")}>{sub}</div>}
      {children}
    </div>
  );
}

/** A quiet line under a box, such as who can see a household. */
export function Note({ className, ...props }: ComponentProps<"p">) {
  return <p className={cn("tw:m-0 tw:text-xs tw:text-muted-foreground", className)} {...props} />;
}

/** A small round initial. */
export function Avatar({ name, you }: { name: string; you: boolean }) {
  return (
    <span aria-hidden="true" className={cn("tw:flex tw:size-7 tw:flex-none tw:items-center tw:justify-center tw:rounded-full tw:text-xs tw:font-semibold", you ? "tw:bg-primary tw:text-primary-foreground" : "tw:bg-sidebar-accent tw:text-sidebar-accent-foreground")}>
      {[...name][0]?.toUpperCase()}
    </span>
  );
}

/** A native select or input inside a row or a form, 32px (44px under a finger). */
export const FIELD = "tw:box-border tw:h-8 tw:min-w-0 tw:rounded-md tw:border tw:border-solid tw:border-input tw:bg-card tw:px-2 tw:text-sm tw:text-foreground tw:pointer-coarse:h-11";

/** A short word about a row or a block: soft green, or outlined when `plain`. */
export function Tag({ plain, tone, className, ...props }: ComponentProps<"span"> & { plain?: boolean; tone?: "warn" | "good" }) {
  return (
    <span
      className={cn(
        "tw:inline-block tw:flex-none tw:rounded-md tw:border tw:border-solid tw:border-transparent tw:px-2 tw:text-xs tw:font-semibold tw:whitespace-nowrap",
        plain ? "tw:border-border tw:text-secondary-foreground" : "tw:bg-sidebar-accent tw:text-sidebar-accent-foreground",
        tone === "warn" && "tw:bg-warning-soft tw:text-warning",
        tone === "good" && "tw:text-success",
        className,
      )}
      {...props}
    />
  );
}
