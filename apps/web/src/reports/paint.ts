/**
 * Draws a report at a position of its player, on the elements React drew (docs/specs/2026-12-23-reports/play.md), so
 * that nothing renders on each frame. What moves is found by its glide key.
 */
import { dollars, money } from "../api.ts";
import { arcValue, figure, restore, write } from "./glide.ts";
import { amountAt, fillAt, type PlayMode } from "./play.ts";
import type { Stream } from "./flow.ts";
import { middleLine, ribbon, type Picture } from "./FlowChart.tsx";
import { percentages, type Piece, type Slice } from "./ring.ts";

/** A frame of Money flow writes hundreds of things: found once for the whole frame, not one search each. */
let found: Map<string, Element[]> | null = null;

function index(root: Element) {
  found = new Map();
  for (const el of root.querySelectorAll("[data-glide], [data-stream], [data-dot]"))
    for (const kind of ["data-glide", "data-stream", "data-dot"]) {
      const key = el.getAttribute(kind);
      if (key === null) continue;
      const list = found.get(`${kind} ${key}`);
      if (list) list.push(el);
      else found.set(`${kind} ${key}`, [el]);
    }
}

const by = (root: Element, kind: string, key: string): Iterable<Element> => (found ? (found.get(`${kind} ${key}`) ?? []) : root.querySelectorAll(`[${kind}="${CSS.escape(key)}"]`));
const at = (root: Element, key: string) => by(root, "data-glide", key);

/** A name said while playing. React keeps the real one in `data-label`, which `paintRest` puts back. */
const relabel = (el: Element, name: string) => el.hasAttribute("data-label") && el.setAttribute("aria-label", name);

export function writeAll(root: Element, key: string, values: Record<string, string>) {
  for (const el of at(root, key)) for (const [name, value] of Object.entries(values)) write(el, name, value);
}

/** The bars: filled from pale to solid, or the one interval shown. */
export function paintBars(root: Element, n: number, p: number, mode: PlayMode) {
  const fills = fillAt(n, p, mode);
  for (const el of root.querySelectorAll<HTMLElement>("[data-col]")) {
    const fill = fills[Number(el.getAttribute("data-col"))] ?? 0;
    el.style.setProperty("--fill", mode === "add" ? `${fill * 100}%` : "100%");
    el.style.opacity = mode === "add" ? "" : String(0.25 + 0.75 * fill);
  }
}

export function paintFigures(root: Element, series: Record<string, number[]>, p: number, mode: PlayMode) {
  for (const [label, values] of Object.entries(series)) {
    const signed = label === "Difference";
    const cents = amountAt(values, p, mode);
    writeAll(root, `fig:${label}`, { text: figure(cents, signed) });
    for (const el of at(root, `fig:${label}`)) {
      const button = el.closest("button[data-label]");
      if (button) relabel(button, `${label}: ${money(cents)}`);
    }
  }
}

/** The ring and its list: the whole range's slices, order and colors, with this position's amounts. */
export function paintRing(root: Element, slices: Slice[], pieces: Map<string, Piece[]>, total: number[], p: number, mode: PlayMode) {
  const now = (periods: number[]) => amountAt(periods, p, mode);
  const amounts = slices.map((s) => now(s.periods));
  const spent = amounts.reduce((a, c) => a + Math.max(0, c), 0);
  const shown = amounts.map((c) => (c > 0 ? c : 0));
  const percent = percentages(shown);
  let turn = 0;
  slices.forEach((s, i) => {
    const from = turn;
    turn += spent ? shown[i]! / spent : 0;
    ringArc(root, `arc:${s.key}`, from, turn);
    writeRow(root, s.key, amounts[i]!, shown[i] ? `${percent[i]}%` : "");
    for (const m of s.members ?? []) writeRow(root, m.key, now(m.periods));
    let inner = from;
    const own = pieces.get(s.key) ?? [];
    const each = own.map((x) => now(x.periods));
    // A payee below zero leaves its category without a ring of payees: the slice already has the refund in it.
    const whole = each.some((c) => c < 0) ? 0 : each.reduce((a, c) => a + c, 0);
    own.forEach((x, j) => {
      const start = inner;
      inner += whole ? (each[j]! / whole) * (turn - from) : 0;
      ringArc(root, `arc:${x.key}`, start, inner);
      writeRow(root, x.key, each[j]!);
      for (const m of x.members ?? []) writeRow(root, m.key, now(m.periods));
    });
  });
  for (const el of root.querySelectorAll<SVGElement>("[data-nothing]")) el.style.display = spent ? "none" : "";
  for (const el of root.querySelectorAll('[data-glide^="ring:"]')) {
    const key = el.getAttribute("data-glide")!.slice("ring:".length);
    const every = [...slices, ...slices.flatMap((s) => s.members ?? []), ...[...pieces.values()].flat().flatMap((x) => [x, ...(x.members ?? [])])];
    const lit = every.find((x) => x.key === key);
    write(el, "text", figure(lit ? now(lit.periods) : now(total)));
  }
  for (const el of root.querySelectorAll('[data-pct^="ring:"]')) {
    const i = slices.findIndex((s) => `ring:${s.key}` === el.getAttribute("data-pct"));
    if (el.firstChild) el.firstChild.nodeValue = i >= 0 && shown[i] ? `${percent[i]}%` : "";
  }
}

function ringArc(root: Element, key: string, from: number, to: number) {
  for (const el of at(root, key) as Iterable<SVGElement>) {
    const [outer, inner] = (JSON.parse(el.getAttribute("data-to")!) as { arc: string }).arc.split(" ").map(Number) as [number, number];
    el.style.display = to > from ? "" : "none";
    if (to > from) write(el, "arc", arcValue(outer, inner, from, to));
  }
}

function writeRow(root: Element, key: string, cents: number, percent?: string) {
  writeAll(root, `row:${key}`, { text: figure(cents) });
  // A phone's names under the Spending bars.
  writeAll(root, `listed:${key}`, { text: figure(cents) });
  for (const el of at(root, `row:${key}`)) {
    const button = el.closest("button[data-label]");
    if (button) relabel(button, [button.getAttribute("data-name"), dollars(cents), percent].filter(Boolean).join(" "));
  }
  if (percent === undefined) return;
  for (const el of root.querySelectorAll(`[data-pct="${CSS.escape(key)}"]`)) if (el.firstChild) el.firstChild.nodeValue = percent;
}

/** Back to what React drew. */
export function paintRest(root: Element) {
  for (const el of root.querySelectorAll<HTMLElement>("[data-col]")) {
    el.style.removeProperty("--fill");
    el.style.opacity = "";
  }
  for (const el of root.querySelectorAll<SVGElement>("[data-nothing]")) el.style.display = "none";
  for (const el of root.querySelectorAll<SVGElement>("path[data-glide], [data-stream]")) {
    el.style.display = "";
    el.style.opacity = "";
  }
  for (const el of root.querySelectorAll("[data-label]")) el.setAttribute("aria-label", el.getAttribute("data-label")!);
  for (const el of root.querySelectorAll<HTMLElement>("[data-said]")) el.style.display = "";
  for (const el of root.querySelectorAll("[data-stream] title")) {
    if (el.firstChild) el.firstChild.nodeValue = el.parentElement!.getAttribute("data-title");
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-pct]")) if (el.firstChild) el.firstChild.nodeValue = el.getAttribute("data-rest") ?? "";
  restore(root);
}

/** Money flow at a position: the picture of its streams then, written over the one drawn. */
export function paintFlow(root: Element, picture: Picture, says: Map<string, number>) {
  index(root);
  writeAll(root, "middle", { x: String(picture.middle.x), y: String(picture.middle.y), height: String(picture.middle.h) });
  for (const d of picture.drawn) {
    const { key, cents } = d.stream;
    const said = says.get(key) ?? cents;
    const [, , , , h] = d.ends;
    writeAll(root, `ribbon:${key}`, { d: ribbon(...d.ends) });
    writeAll(root, `bar:${key}`, { x: String(d.bar.x), y: String(d.bar.y), height: String(d.bar.h) });
    writeAll(root, `name:${key}`, { x: String(d.label.x), y: String(d.bar.y + d.bar.h / 2 + 4.5) });
    writeAll(root, `amount:${key}`, { text: figure(said) });
    for (const el of at(root, `ribbon:${key}`) as Iterable<SVGElement>) el.style.display = cents > 0 ? "" : "none";
    // With nothing and nothing to say, a stream goes; a category below zero keeps its name and minus amount.
    for (const el of by(root, "data-stream", key) as Iterable<SVGElement>) {
      el.style.opacity = cents > 0 || said < 0 ? "" : "0";
      const name = `${d.stream.label}, ${money(said)}`;
      const title = el.querySelector("title")?.firstChild;
      if (title) title.nodeValue = name;
      relabel(el, name);
    }
    for (const el of by(root, "data-dot", key) as Iterable<SVGElement>) {
      el.setAttribute("d", middleLine(d.ends));
      el.setAttribute("stroke-width", String(cents > 0 && h >= 2 ? Math.min(7, h / 2) : 0));
    }
  }
  found = null;
}

/** What is said in words under or over the chart: a phone's left side, and the opened lists. */
export function paintSaid(root: Element, streams: Stream[], says: Map<string, number>) {
  index(root);
  said(root, streams, says);
  found = null;
}

function said(root: Element, streams: Stream[], says: Map<string, number>) {
  for (const s of streams) {
    const cents = says.get(s.key) ?? s.cents;
    writeAll(root, `said:${s.key}`, { text: figure(cents) });
    // "More out than in" comes and goes.
    if (s.kind === "gap") for (const el of root.querySelectorAll<HTMLElement>(`[data-said="${CSS.escape(s.key)}"]`)) el.style.display = cents ? "" : "none";
    said(root, s.members ?? [], says);
  }
}
