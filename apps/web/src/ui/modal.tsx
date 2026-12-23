import { useLayoutEffect, useRef, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "./cn.ts";

/** The open dialogs, the one on top last. */
let open: HTMLDialogElement[] = [];
const watchers = new Set<() => void>();
const changed = (next: HTMLDialogElement[]) => {
  open = next;
  watchers.forEach((w) => w());
};
const watch = (w: () => void) => {
  watchers.add(w);
  return () => void watchers.delete(w);
};

/**
 * The dialog on top, or null. Everything outside a modal dialog is inert, so what must stay clickable over one (the
 * toast) is rendered into it.
 */
export const useTopModal = () => useSyncExternalStore(watch, () => open.at(-1) ?? null);

/**
 * The one kind of dialog: the browser's own `<dialog>`, opened as a modal. The element itself is the shade behind
 * (`.modal-backdrop` in styles.css) and its child is the box, so a click outside the box is a click on the element.
 * It's open for as long as it's rendered. Escape and a click outside call `onClose`, unless `locked`.
 */
export function Modal(p: { label: string; onClose: () => void; locked?: boolean; className?: string; onKeyDown?: (e: KeyboardEvent) => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  // A layout effect, so it closes while it's still in the page: only then does the browser give focus back.
  useLayoutEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    changed([...open, d]);
    return () => {
      changed(open.filter((x) => x !== d));
      d.close();
    };
  }, []);
  const close = () => !p.locked && p.onClose();
  return (
    <dialog
      ref={ref}
      // The role is implied, and said anyway: the keyboard handlers look for it to leave a dialog's keys alone.
      role="dialog"
      aria-modal="true"
      aria-label={p.label}
      className={cn("modal-backdrop", p.className)}
      // Escape. A field or picker inside that has its own use for the key stops the browser from getting this far.
      onCancel={(e) => {
        // A dialog opened over this one is its child here: its Escape is its own.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        close();
      }}
      // The browser may close it anyway (a second Escape): follow it, or open it again when it must stay.
      onClose={(e) => {
        if (e.target !== e.currentTarget || e.currentTarget.open) return;
        if (p.locked) e.currentTarget.showModal();
        else p.onClose();
      }}
      onMouseDown={(e) => e.target === e.currentTarget && close()}
      onKeyDown={p.onKeyDown}
    >
      {p.children}
    </dialog>
  );
}
