/**
 * The list as the server sent it, with the kept rows it no longer holds put back where they were shown before:
 * each after the row it followed (or at the top). A kept row that was deleted (fetched as null) goes. With `hold`,
 * a kept row the server still lists also stays where it was: sorted by what was just edited, it would jump.
 */
export function keepInPlace<T extends { id: string }>(list: T[], before: T[], kept: Set<string>, fresh: Map<string, T | null>, hold = false): T[] {
  if (!kept.size) return list;
  const shown = hold ? new Set(before.map((t) => t.id)) : null;
  const held = new Map(shown ? list.filter((t) => kept.has(t.id) && shown.has(t.id)).map((t) => [t.id, t]) : []);
  const server = held.size ? list.filter((t) => !held.has(t.id)) : list;
  const here = new Set(server.map((t) => t.id));
  const after = new Map<string | null, T[]>();
  let anchor: string | null = null;
  let any = false;
  for (const t of before) {
    if (here.has(t.id)) anchor = t.id;
    else if (kept.has(t.id)) {
      const now = held.get(t.id) ?? (fresh.has(t.id) ? fresh.get(t.id) : t);
      if (!now) continue;
      after.set(anchor, [...(after.get(anchor) ?? []), now]);
      any = true;
    }
  }
  if (!any) return list;
  const out = [...(after.get(null) ?? [])];
  for (const t of server) out.push(t, ...(after.get(t.id) ?? []));
  return out;
}
