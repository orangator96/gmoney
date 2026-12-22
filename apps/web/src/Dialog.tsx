import type { ReactNode } from "react";
import { Modal } from "./ui/modal.tsx";

/** The app's modal: a titled box over a shade. Escape or a click outside closes it, unless it's busy or can't be. */
export function Dialog({ title, onClose, busy, dismiss = true, children }: { title: string; onClose: () => void; busy?: boolean; /** False where closing by accident loses something shown only once. */ dismiss?: boolean; children: ReactNode }) {
  return (
    <Modal label={title} onClose={onClose} locked={busy || !dismiss}>
      <div className="modal people-dialog">
        <header>
          <h1>{title}</h1>
        </header>
        {children}
      </div>
    </Modal>
  );
}
