/**
 * The glide between two states of a report (docs/specs/2026-12-23-reports/play.md). A shape or figure says where it is
 * with `data-glide` (its key, one per thing on the page) and `data-to`; React draws it there, and `useGlide` moves it
 * from where it was, by changing the DOM, so nothing renders on each frame. At rest it holds exactly what React drew.
 */
import { useCallback, useRef } from "react";
import { dollars } from "../api.ts";
import { sector } from "./sector.ts";

export const GLIDE_MS = 400;

export const reducedMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What a thing is at: attributes or styles by name, `text` for a figure in cents, or a ring's `arc`. */
export type Values = Record<string, string>;

/**
 * The attributes that make an element glide. `from` is where a new one starts; without it, it is just there. `within`
 * names the arc a new arc was part of, so going into a category splits its slice.
 */
export const glide = (key: string, to: Values, more: { from?: Values; within?: string } = {}) => ({
  "data-glide": key,
  "data-to": JSON.stringify(to),
  ...(more.from ? { "data-from": JSON.stringify(more.from) } : {}),
  ...(more.within ? { "data-within": more.within } : {}),
});

/** An arc's numbers: outer and inner radius, and its ends in turns clockwise from the top. */
export const arcValue = (outer: number, inner: number, from: number, to: number) => `${outer} ${inner} ${from} ${to}`;

/** A figure's cents, and whether a plus is written before money in the black. */
export const figure = (cents: number, signed = false) => `${cents} ${signed ? 1 : 0}`;
export const figureText = (cents: number, signed = false) => (signed && cents > 0 ? "+" : "") + dollars(cents);

const NUMBER = /-?\d+(?:\.\d+)?/g;

/** A string part of the way between two that differ only in their numbers; the second one where they differ in more. */
export function between(a: string, b: string, t: number): string {
  if (a === b || t >= 1) return b;
  const from = a.match(NUMBER) ?? [];
  const to = b.match(NUMBER) ?? [];
  if (from.length !== to.length || a.replace(NUMBER, "#") !== b.replace(NUMBER, "#")) return b;
  let i = 0;
  return b.replace(NUMBER, () => String(Math.round((Number(from[i]) + (Number(to[i]) - Number(from[i++]!)) * t) * 1000) / 1000));
}

/** Where a new arc starts when its ring's level changed: inside the slice it was, or around the slice now back. */
export function startArc(to: string, within: string | undefined, around: string | undefined): string {
  const [outer, inner, a, b] = to.split(" ").map(Number) as [number, number, number, number];
  if (within) {
    const [, , from, end] = within.split(" ").map(Number) as [number, number, number, number];
    return arcValue(outer, inner, from + a * (end - from), from + b * (end - from));
  }
  if (around) {
    // The slice now back was the whole ring; the others come out of its ends.
    const [, , from, end] = around.split(" ").map(Number) as [number, number, number, number];
    const at = (turn: number) => Math.min(1, Math.max(0, (turn - from) / (end - from || 1)));
    return arcValue(outer, inner, at(a), at(b));
  }
  return arcValue(outer, inner, a, a);
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** Writes one value on an element. */
export function write(el: Element, name: string, value: string) {
  if (name === "text") {
    const [cents, signed] = value.split(" ").map(Number) as [number, number];
    // The node React made is the one changed, so React can still write to it.
    if (el.firstChild) el.firstChild.nodeValue = figureText(Math.round(cents), !!signed);
  } else if (name === "arc") {
    const [outer, inner, from, to] = value.split(" ").map(Number) as [number, number, number, number];
    el.setAttribute("d", sector(outer, inner, from, to));
  } else if (el instanceof HTMLElement && (name === "height" || name === "bottom" || name === "left" || name === "width")) el.style[name] = value;
  else el.setAttribute(name, value);
}

interface Thing {
  to: string;
  from: Values;
  now: Values;
  target: Values;
  start: number;
  /** A ring slice's own color, and the one it glides in from. */
  color?: string;
  fill?: string;
}

/** Writes every gliding thing under an element as React last drew it. */
export function restore(root: Element) {
  for (const el of root.querySelectorAll("[data-glide]")) for (const [name, value] of Object.entries(JSON.parse(el.getAttribute("data-to")!) as Values)) write(el, name, value);
}

/**
 * Moves what glides under an element. Returns the ref to put on it. A change starts from where things are, and nothing
 * waits for it: what is drawn is clickable throughout, and a screen reader reads names that are already the new ones.
 */
export function useGlide() {
  const things = useRef(new Map<string, Thing>());
  const present = useRef(new Set<string>());
  const level = useRef<string | null>(null);
  const stop = useRef<() => void>(undefined);
  return useCallback((root: HTMLElement | null) => {
    stop.current?.();
    stop.current = undefined;
    if (!root || typeof MutationObserver === "undefined") return;
    let frame = 0;
    let moving = new Map<string, Element>();

    const step = (time: number) => {
      let more = false;
      for (const [key, el] of moving) {
        const thing = things.current.get(key)!;
        const t = Math.min(1, Math.max(0, (time - thing.start) / GLIDE_MS));
        const at = ease(t);
        thing.now = {};
        for (const [name, to] of Object.entries(thing.target)) {
          thing.now[name] = between(thing.from[name] ?? to, to, at);
          write(el, name, thing.now[name]!);
        }
        if (thing.fill) {
          const own = el.getAttribute("data-fill")!;
          el.setAttribute("fill", t < 1 ? `color-mix(in srgb, ${own} ${Math.round(at * 100)}%, ${thing.fill})` : own);
        }
        if (t < 1) more = true;
        else moving.delete(key);
      }
      frame = more ? requestAnimationFrame(step) : 0;
    };

    const scan = () => {
      const found = [...root.querySelectorAll("[data-glide]")];
      // While a report loads there is nothing: what was there is still where things come from.
      // While it plays, the player draws.
      if (!found.length || reducedMotion() || root.hasAttribute("data-playing")) return;
      const ring = root.querySelector("[data-level]")?.getAttribute("data-level") ?? null;
      const turned = ring !== null && level.current !== null && ring !== level.current;
      const around = turned ? found.find((el) => el.getAttribute("data-glide") === `arc:${level.current}`) : undefined;
      const aroundArc = around && (JSON.parse(around.getAttribute("data-to")!) as Values).arc;
      const next = new Map<string, Element>();
      const seen = new Set<string>();
      const now = performance.now();
      for (const el of found) {
        const key = el.getAttribute("data-glide")!;
        const to = el.getAttribute("data-to")!;
        seen.add(key);
        const old = things.current.get(key);
        const fresh = !old || !present.current.has(key) || (turned && key.startsWith("arc:"));
        if (!fresh && old.to === to) {
          if (moving.has(key)) next.set(key, el);
          continue;
        }
        const target = JSON.parse(to) as Values;
        let from = fresh ? (JSON.parse(el.getAttribute("data-from") ?? "null") as Values | null) : old.now;
        let fill: string | undefined;
        if (fresh && target.arc) {
          const within = el.getAttribute("data-within");
          const parent = turned && within ? things.current.get(`arc:${within}`) : undefined;
          if (parent) fill = parent.color;
          from = { arc: startArc(target.arc, parent?.now.arc, aroundArc) };
        }
        const color = el.getAttribute("data-fill") ?? undefined;
        things.current.set(key, { to, target, from: from ?? target, now: from ?? target, start: now, color, fill });
        // Written even with nowhere to come from: React leaves alone what it last wrote, and this may have changed it.
        for (const [name, value] of Object.entries(from ?? target)) write(el, name, value);
        if (color) el.setAttribute("fill", fill ?? color);
        if (from) next.set(key, el);
      }
      present.current = seen;
      if (ring !== null) level.current = ring;
      moving = next;
      if (moving.size && !frame) frame = requestAnimationFrame(step);
    };

    scan();
    const watch = new MutationObserver(scan);
    watch.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-glide", "data-to", "data-level"] });
    stop.current = () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
}
