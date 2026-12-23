import { useEffect, useState } from "react";
import { api, type IntervalId, type MoneyReport, type ReportSettings } from "../api.ts";
import { localToday } from "../dates.ts";

/** The report for these settings, asked for again when the ledger changes. The last one stays up meanwhile. */
export function useReport(settings: ReportSettings | null, seq: number, before = false, detail = false) {
  const key = settings && JSON.stringify([settings, before, detail]);
  const [state, setState] = useState<{ key: string; report?: MoneyReport; failed?: string }>();
  useEffect(() => {
    if (!key) return;
    let live = true;
    const [asked, running, detailed] = JSON.parse(key) as [ReportSettings, boolean, boolean];
    api.inAndOut(asked, localToday(), running, detailed).then(
      (report) => live && setState({ key, report }),
      (e) => live && setState({ key, failed: (e as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [key, seq]);
  // An error is the request's it came from: one for other settings isn't told under these.
  return { report: state?.report, failed: state?.key === key ? state?.failed : undefined, current: state?.key === key };
}

/** The narrowest an interval of the chart gets: an 8px pair of bars and its padding. */
const SLOT = 10;
/** How many intervals fit in the element; null until it has a width. */
export function useRoom(axis: number) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [room, setRoom] = useState<number | null>(null);
  useEffect(() => {
    if (!el) return;
    const measure = () => setRoom(el.offsetWidth > axis ? Math.floor((el.offsetWidth - axis) / SLOT) : null);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [el, axis]);
  return [setEl, room] as const;
}

/**
 * The report, with a longer interval where the chart is too narrow for the one asked for. The settings keep the person's
 * choice; the report says which interval it drew.
 */
export function useFittingReport(settings: ReportSettings, seq: number, room: number | null, before = false, detail = false) {
  const own = `${JSON.stringify(settings)}:${room}:${before}`;
  const [longer, setLonger] = useState<{ own: string; by: IntervalId } | null>(null);
  const state = useReport(longer?.own === own ? { ...settings, by: longer.by } : settings, seq, before, detail);
  const { report, current } = state;
  useEffect(() => {
    if (!report || !current || room === null || report.periods.length <= room) return;
    const drawn = report.intervals.findIndex((x) => x.id === report.interval);
    const next = report.intervals.slice(drawn + 1).find((x) => x.allowed);
    if (next) setLonger({ own, by: next.id });
  }, [report, current, room, own]);
  return state;
}
