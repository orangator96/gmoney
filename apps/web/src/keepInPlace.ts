/**
 * The list as the server sent it, with the kept rows it no longer holds put back where they were shown before:
 * each after the row it followed (or at the top). A kept row that was deleted (fetched as null) goes.
 */
export function keepInPlace<T extends { id: string }>(server: T[], before: T[], kept: Set<string>, fresh: Map<string, T | null>): T[] {
  if (!kept.size) return server;
  const here = new Set(server.map((t) => t.id));
  const after = new Map<string | null, T[]>();
  let anchor: string | null = null;
  let any = false;
  for (const t of before) {
    if (here.has(t.id)) anchor = t.id;
    else if (kept.has(t.id)) {
      const now = fresh.has(t.id) ? fresh.get(t.id) : t;
      if (!now) continue;
      after.set(anchor, [...(after.get(anchor) ?? []), now]);
      any = true;
    }
  }
  if (!any) return server;
  const out = [...(after.get(null) ?? [])];
  for (const t of server) out.push(t, ...(after.get(t.id) ?? []));
  return out;
}
