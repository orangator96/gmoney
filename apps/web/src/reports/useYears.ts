import { useEffect, useState } from "react";
import { api, type ReportAccounts } from "../api.ts";
import { localToday } from "../dates.ts";
import { yearsToTell } from "./yearCards.ts";

/** The last answer, so the tab doesn't blink as the reports' tabs are switched. */
const seen = new Map<string, number[]>();

/** The years Year in review can tell for these accounts, the latest first; undefined until known. */
export function useYears(accounts: ReportAccounts | undefined, seq?: number) {
  const key = JSON.stringify(accounts ?? "on-budget");
  const [state, setState] = useState<{ key: string; years?: number[]; failed?: string }>();
  useEffect(() => {
    let live = true;
    // The running total's limit on points allows many years by month.
    api.inAndOut({ accounts: JSON.parse(key) as ReportAccounts, dates: "all-time", by: "month" }, localToday(), true).then(
      (report) => {
        const years = yearsToTell(report);
        seen.set(key, years);
        if (live) setState({ key, years });
      },
      (e) => live && setState({ key, failed: (e as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [key, seq]);
  const mine = state?.key === key ? state : undefined;
  return { years: mine?.years ?? seen.get(key), failed: mine?.failed };
}
