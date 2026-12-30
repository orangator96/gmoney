const point = (radius: number, turn: number) => `${(100 + radius * Math.sin(turn * 2 * Math.PI)).toFixed(2)} ${(100 - radius * Math.cos(turn * 2 * Math.PI)).toFixed(2)}`;

/** A piece of a ring between two radii, from and to in turns clockwise from the top. */
export function sector(outer: number, inner: number, from: number, to: number): string {
  // A whole circle's ends meet, which draws nothing, so it is two halves.
  if (to - from > 0.9999) return `${sector(outer, inner, 0, 0.5)} ${sector(outer, inner, 0.5, 0.99999)}`;
  const large = to - from > 0.5 ? 1 : 0;
  return `M${point(outer, from)} A${outer} ${outer} 0 ${large} 1 ${point(outer, to)} L${point(inner, to)} A${inner} ${inner} 0 ${large} 0 ${point(inner, from)} Z`;
}
