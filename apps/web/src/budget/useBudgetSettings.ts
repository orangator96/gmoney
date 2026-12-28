/** How this person looks at the budget, which every device shows. Nothing is written before the saved ones arrived. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type BudgetSettings } from "../api.ts";

const DEFAULTS: BudgetSettings = { showBy: "month", toggled: [], seen: {} };

export function useBudgetSettings() {
  const [settings, setSettings] = useState<BudgetSettings | null>(null);
  const current = useRef<{ for: string; settings: BudgetSettings } | null>(null);
  // Saves go one at a time, so the last change is the one that stays.
  const queue = useRef(Promise.resolve<unknown>(undefined));
  useEffect(() => {
    api.budgetSettings().then(
      (saved) => {
        current.current = saved;
        setSettings(saved.settings);
      },
      // Without them the screen still works, and nothing is written over what's there.
      () => setSettings(DEFAULTS),
    );
  }, []);
  const change = useCallback((patch: Partial<BudgetSettings>) => {
    setSettings((s) => ({ ...(s ?? DEFAULTS), ...patch }));
    const c = current.current;
    if (!c) return;
    c.settings = { ...c.settings, ...patch };
    const sent = { for: c.for, settings: c.settings };
    queue.current = queue.current.then(() => api.saveBudgetSettings(sent)).catch(() => {});
  }, []);
  return { settings, change };
}
