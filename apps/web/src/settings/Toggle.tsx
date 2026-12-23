/** An on/off switch: reads as the state it is in, not as an action. */
export function Toggle({ on, onChange, disabled, label, title }: { on: boolean; onChange: (on: boolean) => void; disabled?: boolean; label: string; title?: string }) {
  return (
    <span className="switch-wrap" title={title}>
      <button type="button" role="switch" aria-checked={on} aria-label={label} className={on ? "switch on" : "switch"} disabled={disabled} onClick={() => onChange(!on)}>
        <i />
      </button>
    </span>
  );
}
