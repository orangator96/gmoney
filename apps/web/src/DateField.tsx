import { useRef, type InputHTMLAttributes } from "react";
import { parseDay, showDate } from "./dates.ts";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "min" | "max"> & {
  /** What's in the box: whatever was typed, until the person leaves it. Read it with `parseDay`. */
  value: string;
  onText: (text: string) => void;
  /** The box was left holding something that isn't a date. */
  onBad?: () => void;
  /** YYYY-MM-DD limits for the calendar. Typed days are the caller's to check. */
  min?: string;
  max?: string;
};

/** The app's one date box: typed mm/dd/yyyy (or shorter, rewritten in full on leaving), with a calendar to pick from. */
export function DateField({ value, onText, onBad, onBlur, min, max, ...input }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const iso = parseDay(value);
  return (
    <span className="date-field">
      <input
        {...input}
        value={value}
        placeholder="mm/dd/yyyy"
        autoComplete="off"
        onChange={(e) => onText(e.target.value)}
        onBlur={(e) => {
          const read = parseDay(value);
          if (read) onText(showDate(read));
          else if (value.trim()) onBad?.();
          onBlur?.(e);
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        className="date-pick"
        aria-label="Pick from a calendar"
        title="Pick from a calendar"
        // Focus stays in the box, so picking a day doesn't count as leaving it.
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.preventDefault();
          try {
            picker.current?.showPicker();
          } catch {
            picker.current?.click();
          }
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M3 10h18M8 3v4M16 3v4" />
        </svg>
      </button>
      <input ref={picker} type="date" className="date-native" tabIndex={-1} aria-hidden="true" value={iso ?? ""} min={min} max={max} onChange={(e) => e.target.value && onText(showDate(e.target.value))} />
    </span>
  );
}
