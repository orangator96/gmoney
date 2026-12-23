/** The report settings and pinned tiles a person keeps, which every device shows. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ReportSettings, type ReportTile, type SavedReports } from "../api.ts";
import { newActionId } from "../undo.ts";
import { DEFAULT_TILES, REPORTS } from "./registry.ts";

/** How many tiles Today holds. The server refuses more. */
const MAX_TILES = 12;

type Notify = (text: string, kind?: "info" | "done" | "error" | "trouble", undo?: () => void) => void;

/** `look` asks again each time it turns true, for what another device saved since. */
export function useSavedReports(look: boolean, notify: Notify) {
  const [saved, setSaved] = useState<SavedReports | null>(null);
  const [failed, setFailed] = useState("");
  const current = useRef(saved);
  const set = useCallback((next: SavedReports) => {
    current.current = next;
    setSaved(next);
    setFailed("");
  }, []);
  /** Writes started and writes still going: an answer asked for before one of them is out of date. */
  const writes = useRef({ started: 0, pending: 0, queue: Promise.resolve() });
  const load = useCallback(() => {
    const before = writes.current.started;
    const stale = () => writes.current.started !== before || writes.current.pending > 0;
    api.reportSettings().then(
      (next) => void (stale() || set(next)),
      // Without an answer there are no tiles, and nothing is written over what's there.
      (e) => current.current || setFailed((e as Error).message),
    );
  }, [set]);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current && !look) return;
    asked.current = true;
    load();
  }, [look, load]);

  const write = useCallback(
    (patch: { last?: ReportSettings; tiles?: ReportTile[] }) => {
      const before = current.current;
      if (!before) return;
      set({ ...before, ...patch });
      const w = writes.current;
      w.started++;
      w.pending++;
      // One at a time, so a tile pinned and undone arrives in that order.
      w.queue = w.queue.then(async () => {
        try {
          await api.saveReportSettings({ for: before.for, ...patch });
          w.pending--;
        } catch (e) {
          w.pending--;
          notify((e as Error).message, "error");
          load();
        }
      });
    },
    [load, notify, set],
  );
  const now = () => current.current?.tiles ?? DEFAULT_TILES;

  const known = !!saved;
  const rememberLast = useCallback(
    (last: ReportSettings) => {
      if (current.current && JSON.stringify(current.current.last ?? {}) !== JSON.stringify(last)) write({ last });
    },
    // `known` asks again once the saved settings arrive.
    [write, known],
  );

  return {
    failed: saved ? "" : failed,
    retry: load,
    last: saved?.last ?? undefined,
    tiles: saved ? (saved.tiles ?? DEFAULT_TILES) : undefined,
    rememberLast,
    pin(report: ReportTile["report"], settings: ReportSettings) {
      if (now().length >= MAX_TILES) return notify(`Today holds ${MAX_TILES} tiles. Remove one first.`, "trouble");
      const tile: ReportTile = { ...REPORTS[report].pinned, id: newActionId(), report, settings };
      write({ tiles: [...now(), tile] });
      notify("Pinned to Today", "done", () => write({ tiles: now().filter((t) => t.id !== tile.id) }));
    },
    change(tile: ReportTile) {
      write({ tiles: now().map((t) => (t.id === tile.id ? tile : t)) });
    },
    remove(id: string) {
      const at = now().findIndex((t) => t.id === id);
      const tile = now()[at];
      if (!tile) return;
      write({ tiles: now().filter((t) => t.id !== id) });
      notify("Tile removed", "done", () => write({ tiles: [...now().slice(0, at), tile, ...now().slice(at)].slice(0, MAX_TILES) }));
    },
  };
}
