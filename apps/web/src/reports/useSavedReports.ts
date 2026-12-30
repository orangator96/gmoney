/** The report settings and pinned tiles a person keeps, which every device shows. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ReportName, type ReportSettings, type ReportTile, type SavedReports, type TileVisual } from "../api.ts";
import { newActionId } from "../undo.ts";
import { BUDGET_TILE, DEFAULT_TILES, REPORTS } from "./registry.ts";

/** How many report tiles Today holds, besides the budget's card, which can be there unseen. The server refuses more. */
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
  /**
   * Loads and saves go one at a time, in the order asked for, so a load answers for every save before it and a tile pinned
   * and undone arrives in that order. A save asked for after a load makes its answer out of date.
   */
  const line = useRef({ saves: 0, queue: Promise.resolve() });
  const load = useCallback(() => {
    const l = line.current;
    const before = l.saves;
    l.queue = l.queue.then(async () => {
      try {
        const next = await api.reportSettings();
        if (l.saves === before) set(next);
      } catch (e) {
        // Without an answer there are no tiles, and nothing is written over what's there.
        if (!current.current) setFailed((e as Error).message);
      }
    });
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
      const l = line.current;
      l.saves++;
      l.queue = l.queue.then(async () => {
        try {
          await api.saveReportSettings({ for: before.for, ...patch });
        } catch (e) {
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
    (shown: ReportSettings) => {
      // The sidebar's Reports never opens inside a category.
      const { categoryId: _, ...last } = shown;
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
    pin(report: ReportName, settings: ReportSettings, visual?: TileVisual) {
      if (now().filter((t) => t.report !== "budget").length >= MAX_TILES) return notify(`Today holds ${MAX_TILES} tiles. Remove one first.`, "trouble");
      const pinned = REPORTS[report].pinned;
      // A tile has no room for payees or every level, and its visual says how it's drawn.
      const { payees: _, levels: __, chart: ___, against, ...kept } = settings;
      // What changed is about two ranges of every category: it has no interval, and nothing chosen.
      if (report === "what-changed") {
        delete kept.by;
        delete kept.categoryId;
        if (against) Object.assign(kept, { against });
      }
      const tile: ReportTile = { ...pinned, visual: visual ?? (report === "in-and-out" && settings.chart === "spending" ? "stacked" : pinned.visual), id: newActionId(), report, settings: kept };
      write({ tiles: [...now(), tile] });
      notify("Pinned to Today", "done", () => write({ tiles: now().filter((t) => t.id !== tile.id) }));
    },
    pinBudget() {
      // First, where the card starts out.
      write({ tiles: [BUDGET_TILE, ...now()] });
      notify("Pinned to Today", "done", () => write({ tiles: now().filter((t) => t.id !== BUDGET_TILE.id) }));
    },
    change(tile: ReportTile) {
      write({ tiles: now().map((t) => (t.id === tile.id ? tile : t)) });
    },
    remove(id: string) {
      const at = now().findIndex((t) => t.id === id);
      const tile = now()[at];
      if (!tile) return;
      write({ tiles: now().filter((t) => t.id !== id) });
      notify("Tile removed", "done", () => write({ tiles: [...now().slice(0, at), tile, ...now().slice(at)].slice(0, MAX_TILES + 1) }));
    },
  };
}
