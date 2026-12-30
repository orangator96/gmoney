/**
 * The player of a report's dates (docs/specs/2026-12-23-reports/play.md): the play button, the bar to drag, the two
 * ways and the speed. The position lives outside React, which only knows whether something is playing.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { DayRange, IntervalId } from "../api.ts";
import { Card } from "../ui/card.tsx";
import { cn } from "../ui/cn.ts";
import { reducedMotion } from "./glide.ts";
import { dayName } from "./labels.ts";
import { paintRest } from "./paint.ts";
import { nextSpeed, playLabel, seconds, settle, SPEEDS, speedName, switched, type PlayMode } from "./play.ts";

const SPEED_KEY = "gmoney.playSpeed";
const SETTLE_MS = 300;
/** How much of the way to the finger a dragged position goes each frame. */
const CATCH_UP = 0.22;

function storedSpeed(): number {
  try {
    const v = Number(localStorage.getItem(SPEED_KEY));
    return SPEEDS.includes(v) ? v : 1;
  } catch {
    return 1;
  }
}

export interface Player {
  /** Whether the report is drawn at a position rather than whole. */
  active: boolean;
  playing: boolean;
  mode: PlayMode;
  speed: number;
  toggle: () => void;
  drag: (p: number) => void;
  /** A finger or mouse went down on the bar. */
  hold: () => void;
  /** The first or last interval. */
  jump: (to: "first" | "last") => void;
  stop: () => void;
  release: () => void;
  step: (by: number) => void;
  setMode: (mode: PlayMode) => void;
  faster: () => void;
  slider: RefObject<HTMLInputElement | null>;
  label: RefObject<HTMLElement | null>;
}

export function usePlayer(o: {
  /** The page, painted on. */
  root: RefObject<HTMLElement | null>;
  periods: DayRange[];
  interval: IntervalId;
  /** Ends playing when it changes: the dates, accounts or category. */
  what: string;
  paint: (p: number, mode: PlayMode) => void;
}): Player {
  const n = o.periods.length;
  const [active, setActive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [mode, setModeState] = useState<PlayMode>("add");
  const [speed, setSpeed] = useState(storedSpeed);
  const position = useRef(0);
  const frame = useRef(0);
  const slider = useRef<HTMLInputElement>(null);
  const label = useRef<HTMLElement>(null);
  // The latest of everything, for the frames.
  const now = useRef({ mode, speed, paint: o.paint, n, periods: o.periods, interval: o.interval });
  now.current = { mode, speed, paint: o.paint, n, periods: o.periods, interval: o.interval };
  const held = useRef(false);
  // While a finger or mouse is on the bar, its thumb is theirs: only the charts follow.
  const dragging = useRef(false);
  const isActive = useRef(false);
  isActive.current = active;

  const cancel = () => cancelAnimationFrame(frame.current);
  /** Draws the position: the bar and every chart read the same number. */
  const draw = () => {
    const { n, periods, interval, mode, paint } = now.current;
    if (!n || !o.root.current) return;
    const p = Math.min(n, position.current);
    const text = playLabel(periods, interval, p, mode);
    if (slider.current) {
      if (!dragging.current) slider.current.value = String(p);
      slider.current.setAttribute("aria-valuetext", text);
    }
    if (label.current) label.current.textContent = text;
    paint(p, mode);
  };
  // React drew the whole report again: put the position back over it.
  useLayoutEffect(() => {
    if (active) draw();
  });

  const stop = () => {
    cancel();
    setPlaying(false);
    setActive(false);
    position.current = 0;
  };
  useLayoutEffect(() => {
    const root = o.root.current;
    if (!root) return;
    if (active) root.setAttribute("data-playing", "");
    else if (root.hasAttribute("data-playing")) {
      paintRest(root);
      root.removeAttribute("data-playing");
    }
    root.toggleAttribute("data-running", playing);
  }, [active, playing]);
  useEffect(() => {
    stop();
  }, [o.what]);
  useEffect(() => cancel, []);

  /** The bar at rest reads the whole range. */
  useLayoutEffect(() => {
    if (active || !n) return;
    const whole = mode === "add" ? n : n - 1;
    const text = playLabel(o.periods, o.interval, whole, mode);
    if (slider.current) {
      slider.current.value = String(whole);
      slider.current.setAttribute("aria-valuetext", text);
    }
    if (label.current) label.current.textContent = text;
  });

  const run = () => {
    let last = performance.now();
    let held = 0;
    const tick = (time: number) => {
      const { n, mode, speed } = now.current;
      const passed = Math.min(0.1, Math.max(0, (time - last) / 1000));
      last = time;
      if (reducedMotion()) {
        // One interval a second, without gliding.
        held += passed * speed;
        if (held >= 1) {
          held = 0;
          position.current = Math.min(n, Math.floor(position.current + 1e-6) + 1);
        }
      } else position.current = Math.min(n, position.current + (passed * speed * n) / seconds(n, mode));
      // At the end the report is back as it was.
      if (position.current >= n) return stop();
      draw();
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  /** Goes to a whole interval in a short glide. */
  const rest = (to: number) => {
    cancel();
    const from = position.current;
    const start = performance.now();
    if (reducedMotion()) {
      position.current = to;
      return draw();
    }
    const tick = (time: number) => {
      const t = Math.min(1, Math.max(0, (time - start) / SETTLE_MS));
      position.current = from + (to - from) * t * t * (3 - 2 * t);
      draw();
      if (t < 1) frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  const pause = () => {
    cancel();
    setPlaying(false);
    rest(settle(position.current, now.current.mode, now.current.n));
  };
  /** Takes up the position: from where the report stands, or from the start. */
  const take = (from: number) => {
    if (!isActive.current) position.current = from;
    isActive.current = true;
    setActive(true);
  };

  const target = useRef(0);
  return {
    active,
    playing,
    mode,
    speed,
    slider,
    label,
    toggle: () => {
      if (playing) return pause();
      cancel();
      const end = mode === "add" ? n : n - 1;
      if (!active || position.current >= end - 1e-6) position.current = 0;
      take(position.current);
      setPlaying(true);
      run();
    },
    hold: () => {
      held.current = true;
    },
    jump: (to) => {
      cancel();
      setPlaying(false);
      const [first, last] = mode === "add" ? [1, n] : [0, n - 1];
      take(isActive.current ? position.current : last);
      rest(to === "first" ? first : last);
    },
    stop,
    drag: (p) => {
      cancel();
      setPlaying(false);
      take(p);
      target.current = p;
      // Moved by something that neither holds nor lets go, as a screen reader does: straight to a whole interval.
      if (!held.current) return rest(settle(p, mode, n));
      dragging.current = true;
      const tick = () => {
        const away = target.current - position.current;
        position.current = reducedMotion() || Math.abs(away) < n * 0.0005 ? target.current : position.current + away * CATCH_UP;
        draw();
        if (position.current !== target.current) frame.current = requestAnimationFrame(tick);
      };
      tick();
    },
    release: () => {
      held.current = false;
      if (!dragging.current) return;
      dragging.current = false;
      cancel();
      rest(settle(target.current, mode, n));
    },
    step: (by) => {
      cancel();
      setPlaying(false);
      const from = isActive.current ? position.current : mode === "add" ? n : n - 1;
      take(from);
      position.current = from;
      const next = settle(from, mode, n) + by;
      rest(Math.min(mode === "add" ? n : n - 1, Math.max(mode === "add" ? 1 : 0, next)));
    },
    setMode: (to) => {
      if (to === mode) return;
      cancel();
      setPlaying(false);
      if (active) position.current = switched(position.current, to, n);
      setModeState(to);
    },
    faster: () => {
      const next = nextSpeed(speed);
      try {
        localStorage.setItem(SPEED_KEY, String(next));
      } catch {
        // Kept for this page only.
      }
      setSpeed(next);
    },
  };
}

const SEG = "tw:m-0 tw:h-7 tw:cursor-pointer tw:rounded-md tw:border-0 tw:px-3 tw:text-sm tw:whitespace-nowrap tw:pointer-coarse:h-10";

export function PlayerBar({ player, periods }: { player: Player; periods: DayRange[] }) {
  const range = { from: periods[0]!.from, to: periods[periods.length - 1]!.to };
  const max = player.mode === "add" ? periods.length : periods.length - 1;
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      return player.jump(e.key === "Home" ? "first" : "last");
    }
    if (e.key === "PageUp" || e.key === "PageDown") {
      e.preventDefault();
      return player.step(e.key === "PageUp" ? 1 : -1);
    }
    const by = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    player.step(by);
  };
  return (
    <Card className="tw:flex tw:flex-row tw:flex-wrap tw:items-center tw:gap-3 tw:px-3 tw:py-2">
      <button type="button" aria-label={player.playing ? "Pause" : "Play"} onClick={player.toggle} className="tw:m-0 tw:flex tw:size-11 tw:flex-none tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-full tw:border-0 tw:bg-primary tw:p-0 tw:text-primary-foreground">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
          {player.playing ? <path d="M7 5h4v14H7zM13 5h4v14h-4z" /> : <path d="M8 5v14l11-7z" />}
        </svg>
      </button>
      <div className="tw:min-w-0 tw:flex-[1_1_200px]">
        <input
          ref={player.slider}
          type="range"
          min={0}
          max={max}
          step="any"
          defaultValue={max}
          aria-label="Position in the dates"
          className="tw:m-0 tw:block tw:h-6 tw:w-full tw:accent-primary tw:pointer-coarse:h-10"
          onChange={(e) => player.drag(Number(e.currentTarget.value))}
          onPointerDown={player.hold}
          onPointerUp={player.release}
          onPointerCancel={player.release}
          onKeyDown={keys}
          onBlur={player.release}
        />
        <div className="tw:flex tw:justify-between tw:gap-2 tw:text-xs tw:text-muted-foreground">
          <span>{dayName(range.from, range)}</span>
          <b ref={player.label} className="tw:text-foreground" />
          <span>{dayName(range.to, range)}</span>
        </div>
      </div>
      <div className="tw:flex tw:items-center tw:gap-2">
        <div role="group" aria-label="Way of playing" className="tw:flex tw:rounded-lg tw:border tw:border-border tw:p-px">
          {(["add", "one"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={player.mode === m} onClick={() => player.setMode(m)} className={cn(SEG, player.mode === m ? "tw:bg-primary tw:font-semibold tw:text-primary-foreground" : "tw:bg-transparent tw:text-secondary-foreground")}>
              {m === "add" ? "Adding up" : "One at a time"}
            </button>
          ))}
        </div>
        <button type="button" aria-label={`Speed, ${speedName(player.speed)}`} title="Speed" onClick={player.faster} className="tw:m-0 tw:h-9 tw:w-12 tw:flex-none tw:cursor-pointer tw:rounded-lg tw:border tw:border-border tw:bg-transparent tw:p-0 tw:text-sm tw:font-semibold tw:text-foreground tw:pointer-coarse:h-11">
          {speedName(player.speed)}
        </button>
      </div>
    </Card>
  );
}
