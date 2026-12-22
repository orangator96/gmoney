/**
 * Removes anything shaped like an account or card number from text that is about to leave: runs of six or more
 * digits (spaces and dashes allowed inside) become "#". Applied to every outgoing string, whatever the feature.
 * (Switch to the MCP server's helper once it merges, so both share one rule.)
 */

// Ids are UUIDs; a run of digits inside one is not a card number, and scrubbing it would break every id a tool returns.
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SCAN = new RegExp(`${UUID}|\\d(?:[ -]?(?!${UUID})\\d){5,}`, "gi");

const UUID_SHAPE = new RegExp(`^${UUID}$`, "i");
const DATE_SHAPE = /^(?:\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4})$/;

export function scrubText(s: string): string {
  // A date written with dashes is also a run of digits; it stays.
  return s.replace(SCAN, (m) => (DATE_SHAPE.test(m) || (UUID_SHAPE.test(m) && /[a-f]/i.test(m)) ? m : "#"));
}

/** Scrubs every string inside a value (request messages, tool results). */
export function scrubDeep<T>(v: T): T {
  if (typeof v === "string") return scrubText(v) as T;
  if (Array.isArray(v)) return v.map(scrubDeep) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x)])) as T;
  return v;
}
