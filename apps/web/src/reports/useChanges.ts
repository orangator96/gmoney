import { useEffect, useState } from "react";
import { api, type ReportSettings, type WhatChanged } from "../api.ts";
import { localToday } from "../dates.ts";

/** What changed for these settings, asked for again when the ledger changes. The last one stays up meanwhile. */
export function useChanges(settings: ReportSettings | null, seq: number) {
  // Neither applies to this report, so another tab's choice of them asks for nothing new.
  const key = settings && JSON.stringify({ dates: settings.dates, accounts: settings.accounts, against: settings.against });
  const [state, setState] = useState<{ key: string; result?: WhatChanged; failed?: string }>();
  useEffect(() => {
    if (!key) return;
    let live = true;
    api.whatChanged(JSON.parse(key) as ReportSettings, localToday()).then(
      (result) => live && setState({ key, result }),
      (e) => live && setState({ key, failed: (e as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [key, seq]);
  return { result: state?.result, failed: state?.key === key ? state?.failed : undefined, current: state?.key === key };
}
