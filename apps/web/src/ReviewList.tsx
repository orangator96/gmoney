// A list of suggested changes to approve: sections of rows with a tick each, then Apply and Dismiss. It knows nothing
// about what a row changes; the caller says what each one reads, which are ticked, and what applying does.
import { useState, type ReactNode } from "react";
import { PHONE, useMedia } from "./layout.ts";
import { Button } from "./ui/button.tsx";
import { Modal } from "./ui/modal.tsx";

export interface ReviewRow {
  id: string;
  /** The change in one line. */
  text: string;
  /** How much it touches, such as "3 transactions". */
  count?: string;
  reason?: string | null;
  /** What applying it would do beyond what `text` says. */
  flags?: string[];
  /** Why it can't be applied; such a row is dimmed and its box is off. */
  problem?: string | null;
  ticked: boolean;
}

export function ReviewList(p: {
  title: string;
  summary?: string | null;
  error?: string | null;
  sections: { title: string; rows: ReviewRow[] }[];
  /** False for someone who can only view: the list with no ticks or buttons. */
  canEdit: boolean;
  onToggle: (id: string) => void;
  /** Shown above the buttons, such as a total that applying changes. */
  footer?: ReactNode;
  apply: { label: string; disabled: boolean; onClick: () => void };
  dismiss: { disabled: boolean; onClick: () => void };
  onClose: () => void;
}) {
  const phone = useMedia(PHONE);
  return (
    <Modal label={p.title} className={phone ? "side-panel" : undefined} onClose={p.onClose}>
      <div className={`tw:flex tw:flex-col tw:overflow-hidden tw:bg-background ${phone ? "tw:h-dvh tw:w-screen" : "tw:max-h-[85dvh] tw:w-[min(720px,100%)] tw:rounded-xl"}`}>
        <div className={`tw:flex tw:min-h-0 tw:flex-1 tw:flex-col tw:gap-4 tw:overflow-y-auto ${phone ? "tw:p-4" : "tw:p-6"}`}>
          <div className="tw:flex tw:items-start tw:justify-between tw:gap-3">
            <h1 className="tw:m-0 tw:text-xl tw:font-bold">{p.title}</h1>
            <Button variant="ghost" size="control" onClick={p.onClose}>
              Close
            </Button>
          </div>
          {p.summary && <p className="tw:-mt-2 tw:mb-0 tw:text-sm">{p.summary}</p>}
          {p.error && (
            <p role="alert" className="tw:m-0 tw:text-sm tw:text-destructive">
              {p.error}
            </p>
          )}
          {p.sections.map((g) => (
            <section key={g.title} aria-label={g.title} className="tw:flex tw:flex-col tw:gap-1">
              <h2 className="tw:m-0 tw:flex tw:justify-between tw:text-xs tw:font-semibold">
                <span>{g.title}</span>
                <span className="tw:text-muted-foreground">{g.rows.length}</span>
              </h2>
              <ul className="tw:m-0 tw:shrink-0 tw:list-none tw:overflow-hidden tw:rounded-xl tw:border tw:border-border tw:bg-card tw:p-0">
                {g.rows.map((r) => (
                  <Row key={r.id} row={r} canEdit={p.canEdit} phone={phone} onToggle={() => p.onToggle(r.id)} />
                ))}
              </ul>
            </section>
          ))}
        </div>
        {p.canEdit && (
          <div className={`tw:flex tw:flex-col tw:gap-3 tw:border-t tw:border-border tw:bg-card tw:pt-3 tw:pb-4 ${phone ? "tw:px-4" : "tw:px-6"}`}>
            {p.footer}
            <div className="tw:flex tw:gap-2">
              <Button variant="primary" size="control" className="tw:pointer-coarse:h-11" disabled={p.apply.disabled} onClick={p.apply.onClick}>
                {p.apply.label}
              </Button>
              <Button variant="ghost" size="control" className="tw:pointer-coarse:h-11" disabled={p.dismiss.disabled} onClick={p.dismiss.onClick}>
                Dismiss
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

function Row({ row: r, canEdit, phone, onToggle }: { row: ReviewRow; canEdit: boolean; phone: boolean; onToggle: () => void }) {
  const [whole, setWhole] = useState(false);
  const small = "tw:text-xs tw:text-muted-foreground";
  return (
    <li className="tw:flex tw:items-start tw:gap-2 tw:border-t tw:border-border tw:px-3 tw:py-2 tw:first:border-t-0 tw:pointer-coarse:min-h-11">
      {canEdit && (
        <label className="tw:flex tw:flex-none tw:pt-0.5 tw:pointer-coarse:-my-2 tw:pointer-coarse:-ml-3 tw:pointer-coarse:size-11 tw:pointer-coarse:items-start tw:pointer-coarse:justify-center tw:pointer-coarse:pt-2.5">
          <input type="checkbox" className="tw:m-0 tw:size-4 tw:accent-primary" checked={r.ticked} disabled={!!r.problem} onChange={onToggle} aria-label={r.text} />
        </label>
      )}
      <span className={`tw:flex tw:min-w-0 tw:flex-1 tw:flex-col tw:text-sm ${r.problem ? "tw:opacity-60" : ""}`}>
        <span className="tw:flex tw:justify-between tw:gap-3">
          <span className="tw:min-w-0 tw:break-words">{r.text}</span>
          {!phone && r.count && <span className={`tw:flex-none tw:tabular-nums ${small}`}>{r.count}</span>}
        </span>
        {phone && r.count && <span className={`tw:tabular-nums ${small}`}>{r.count}</span>}
        {r.reason && (
          <button type="button" aria-expanded={whole} className={`tw:cursor-pointer tw:border-0 tw:bg-transparent tw:p-0 tw:text-left ${small} ${whole ? "tw:break-words" : "tw:truncate"}`} onClick={() => setWhole(!whole)}>
            {r.reason}
          </button>
        )}
        {r.flags?.map((f) => (
          <span key={f} className="tw:text-xs tw:font-semibold tw:text-warning">
            {f}
          </span>
        ))}
        {r.problem && <span className={small}>{r.problem}</span>}
      </span>
    </li>
  );
}
