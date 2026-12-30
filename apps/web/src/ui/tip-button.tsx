import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";

/** How long a pointer rests before the tip shows, and a finger is held. */
const HOVER_MS = 150;
const HOLD_MS = 450;
/** How long it stays after a held finger lifts. */
const LINGER_MS = 2500;

/**
 * A button with a tip for text that may be cut off, in place of `title`: the browser's own is late, comes and goes as
 * Safari pleases and never shows on a touch screen. It shows on hover, on keyboard focus and when a finger is held, and
 * a held finger doesn't press the button. Over a child with its own `title` it keeps out of the way, and while `quiet`
 * (its picker is open) there is no tip.
 */
export function TipButton({ tip, quiet, onClick, onKeyDown, ...props }: ComponentProps<"button"> & { tip: string | null; quiet?: boolean }) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const held = useRef(false);
  const box = useRef<HTMLSpanElement>(null);
  const stop = () => window.clearTimeout(timer.current);
  const hide = () => {
    stop();
    setAt(null);
  };
  const showAfter = (el: HTMLElement, ms: number, then?: () => void) => {
    stop();
    timer.current = window.setTimeout(() => {
      then?.();
      setAt(el.getBoundingClientRect());
    }, ms);
  };
  useEffect(() => stop, []);
  // Whatever opened the picker (a click, or a key with the pointer resting here), the tip must not cover it.
  useEffect(() => {
    if (quiet) hide();
  }, [quiet]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = box.current;
    if (!at || !el) return;
    // The top layer, so no scrolling table or panel clips it.
    el.showPopover?.();
    const below = at.bottom + 6;
    const top = below + el.offsetHeight > window.innerHeight - 8 ? at.top - el.offsetHeight - 6 : below;
    el.style.top = `${Math.max(8, top)}px`;
    el.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - el.offsetWidth - 8))}px`;
  }, [at, tip]);

  // It stands where the button was, so anything that moves or leaves the button takes it away.
  useEffect(() => {
    if (!at) return;
    const gone = () => setAt(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && gone();
    window.addEventListener("scroll", gone, true);
    window.addEventListener("resize", gone);
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", gone, true);
    return () => {
      window.removeEventListener("scroll", gone, true);
      window.removeEventListener("resize", gone);
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", gone, true);
    };
  }, [at]);

  return (
    <>
      <button
        type="button"
        {...props}
        className={`${props.className ?? ""} tw:select-none tw:[-webkit-touch-callout:none]`}
        aria-description={tip ?? undefined}
        onPointerLeave={(e) => e.pointerType !== "touch" && hide()}
        onPointerOver={(e) => {
          const own = (e.target as HTMLElement).closest("[title]");
          if (own && e.currentTarget.contains(own)) hide();
          else if (e.pointerType !== "touch" && !at) showAfter(e.currentTarget, HOVER_MS);
        }}
        onPointerDown={(e) => {
          held.current = false;
          if (e.pointerType === "touch") showAfter(e.currentTarget, HOLD_MS, () => (held.current = true));
        }}
        onPointerUp={() => {
          stop();
          if (held.current) timer.current = window.setTimeout(() => setAt(null), LINGER_MS);
        }}
        // A finger that starts scrolling is taken over by the browser.
        onPointerCancel={hide}
        onContextMenu={(e) => held.current && e.preventDefault()}
        onFocus={(e) => e.currentTarget.matches(":focus-visible") && showAfter(e.currentTarget, HOVER_MS)}
        onBlur={hide}
        // A held finger that sent no click mustn't swallow the next key press.
        onKeyDown={(e) => {
          held.current = false;
          onKeyDown?.(e);
        }}
        onClick={(e) => {
          if (held.current) {
            held.current = false;
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          hide();
          onClick?.(e);
        }}
      />
      {tip && at && !quiet && (
        <span
          ref={box}
          popover="manual"
          aria-hidden="true"
          data-tip
          className="tw:pointer-events-none tw:fixed tw:inset-auto tw:z-50 tw:m-0 tw:w-max tw:max-w-[min(20rem,calc(100vw-1rem))] tw:rounded-lg tw:border tw:border-border tw:bg-card tw:px-3 tw:py-2 tw:text-left tw:text-xs tw:font-normal tw:whitespace-normal tw:text-foreground tw:not-italic tw:shadow-lg"
        >
          {tip}
        </span>
      )}
    </>
  );
}
