import { useCanEdit } from "../access.ts";
import type { Tx } from "../api.ts";
import { StatusWord } from "../ui/status-word.tsx";
import type { Run } from "./types.ts";

/**
 * The Bank column. Uncleared and cleared are buttons; pending (not posted yet) and reconciled (locked) can't be changed
 * here. A cleared row looks blank until it's pointed at, focused or selected, and its button stays in place.
 */
export function ClearedMark({ t, run }: { t: Tx; run: Run }) {
  const canEdit = useCanEdit();
  if (t.cleared === "reconciled")
    return (
      <span className="clr-mark" role="img" title="Reconciled" aria-label="Reconciled">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="5" y="11" width="14" height="10" rx="2" fill="currentColor" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" />
        </svg>
      </span>
    );
  if (t.pending)
    return (
      <span className="clr-mark" role="img" title="Pending at the bank: not posted yet, and the amount may change" aria-label="Pending at the bank">
        <StatusWord filled>Pending</StatusWord>
      </span>
    );
  const on = t.cleared === "cleared";
  const word = <StatusWord className="bank-word tw:in-[button:hover]:border-secondary-foreground">{on ? "Cleared" : "Uncleared"}</StatusWord>;
  if (!canEdit) return <span className={`clr-mark ${on ? "is-cleared" : ""}`}>{word}</span>;
  const title = on ? "Cleared: click to mark uncleared" : "Uncleared: click to mark cleared";
  return (
    <button
      type="button"
      className={`clr-mark ${on ? "is-cleared" : ""}`}
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation();
        run({ type: "setCleared", id: t.id, version: t.version, cleared: on ? "uncleared" : "cleared" });
      }}
    >
      {word}
    </button>
  );
}
