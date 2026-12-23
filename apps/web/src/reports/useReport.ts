import { useEffect, useState } from "react";
import { api, type MoneyReport, type ReportSettings } from "../api.ts";
import { localToday } from "../dates.ts";

/** The report for these settings, asked for again when the ledger changes. The last one stays up meanwhile. */
export function useReport(settings: ReportSettings | null, seq: number) {
  const key = settings && JSON.stringify(settings);
  const [state, setState] = useState<{ key: string; report?: MoneyReport; failed?: string }>();
  useEffect(() => {
    if (!key) return;
    let live = true;
    api.inAndOut(JSON.parse(key), localToday()).then(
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
