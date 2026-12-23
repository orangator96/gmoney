/** A row's "more" button and its menu, in the browser's popover so it closes on Escape and on a click elsewhere. */
import { useId, useRef } from "react";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Glyph } from "./icons.tsx";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
}

export function RowMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  if (!items.length) return null;
  return (
    <>
      <Button
        ref={button}
        variant="icon"
        size="icon"
        aria-label={label}
        title={label}
        popoverTarget={id}
        onClick={() => {
          // The popover is drawn in the top layer, so it's placed by hand: under the button, right edges together.
          const r = button.current!.getBoundingClientRect();
          const m = menu.current!;
          m.style.top = `${r.bottom + 4}px`;
          m.style.right = `${document.documentElement.clientWidth - r.right}px`;
        }}
      >
        <Glyph name="dots" />
      </Button>
      <div ref={menu} id={id} popover="auto" className="tw:fixed tw:inset-auto tw:m-0 tw:min-w-40 tw:rounded-lg tw:border tw:border-solid tw:border-border tw:bg-card tw:p-1 tw:text-sm tw:text-foreground tw:shadow-lg">
        {items.map((i) => (
          <Button
            key={i.label}
            variant="ghost"
            disabled={i.disabled}
            className={cn("tw:min-h-8 tw:w-full tw:justify-start tw:px-2 tw:pointer-coarse:min-h-11", i.danger && "tw:text-destructive")}
            onClick={() => {
              menu.current?.hidePopover?.();
              i.onSelect();
            }}
          >
            {i.label}
          </Button>
        ))}
      </div>
    </>
  );
}
