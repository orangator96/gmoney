import { useEffect, type ReactNode } from "react";

/** The app's modal: a titled box over a shade. Escape or a click outside closes it, unless it's busy or can't be. */
export function Dialog({ title, onClose, busy, dismiss = true, children }: { title: string; onClose: () => void; busy?: boolean; /** False where closing by accident loses something shown only once. */ dismiss?: boolean; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy && dismiss) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, dismiss, onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && dismiss && onClose()}>
      <div className="modal people-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <h1>{title}</h1>
        </header>
        {children}
      </div>
    </div>
  );
}
