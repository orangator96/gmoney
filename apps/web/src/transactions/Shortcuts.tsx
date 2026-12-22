import { useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useCanEdit } from "../access.ts";
import { Button } from "../ui/button.tsx";
import { Kbd } from "../ui/kbd.tsx";

/** What `?` and Escape need from the popover. */
export interface ShortcutsHandle {
  toggle: () => void;
  isOpen: () => boolean;
}

/** [keys, what they do, whether only someone who can edit has it]. */
const SHORTCUTS: [string[], string, boolean][] = [
  [["J", "K"], "Move", false],
  [["N"], "Add a transaction", true],
  [["C"], "Category", true],
  [["A"], "Approve", true],
  [["Enter"], "Pick and approve", true],
  [["S"], "Split", true],
  [["X"], "Select", true],
  [["D"], "Details", false],
  [["E"], "Edit", true],
  [["/"], "Search", false],
  [["?"], "Shortcuts", false],
];

/** The keyboard icon at the end of the tabs row, and the list of keys it opens. */
export function Shortcuts({ ref }: { ref?: Ref<ShortcutsHandle> }) {
  const canEdit = useCanEdit();
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const open = useRef(false);
  const [at, setAt] = useState({ top: 0, right: 0 });
  useImperativeHandle(ref, () => ({ toggle: () => panel.current?.togglePopover?.(), isOpen: () => open.current }), []);
  /** A popover sits in the middle of the window unless placed: under its button, right edges level. */
  const place = () => {
    const r = button.current!.getBoundingClientRect();
    setAt({ top: r.bottom + 4, right: document.documentElement.clientWidth - r.right });
  };
  return (
    <>
      <Button ref={button} variant="icon" size="control" popoverTarget={id} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2" y="6" width="20" height="12" rx="2" />
          <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
        </svg>
      </Button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        role="dialog"
        aria-label="Keyboard shortcuts"
        style={at}
        onBeforeToggle={(e) => e.newState === "open" && place()}
        onToggle={(e) => (open.current = e.newState === "open")}
        className="tw:fixed tw:bottom-auto tw:left-auto tw:m-0 tw:rounded-2xl tw:border tw:border-border tw:bg-card tw:p-3 tw:text-foreground tw:shadow-lg"
      >
        <dl className="tw:m-0 tw:grid tw:grid-cols-[auto_1fr] tw:items-center tw:gap-x-4 tw:gap-y-2 tw:text-sm">
          {SHORTCUTS.filter(([, , edits]) => canEdit || !edits).map(([keys, what]) => (
            <div key={what} className="tw:contents">
              <dt className="tw:flex tw:gap-1">
                {keys.map((k) => (
                  <Kbd key={k}>{k}</Kbd>
                ))}
              </dt>
              <dd className="tw:m-0">{what}</dd>
            </div>
          ))}
        </dl>
      </div>
    </>
  );
}
