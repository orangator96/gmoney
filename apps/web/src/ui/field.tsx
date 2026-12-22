import type { ReactNode } from "react";

/** A label with its value on one line, both left-aligned: an 88px label, then the value. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div data-slot="field" className="tw:flex tw:min-h-8 tw:items-center tw:gap-2">
      <span className="tw:w-[88px] tw:flex-none tw:text-muted-foreground">{label}</span>
      <span className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-wrap tw:items-center tw:gap-2">{children}</span>
    </div>
  );
}
