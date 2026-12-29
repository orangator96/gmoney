/** How this person looks at the budget, which every device shows. Nothing is written before the saved ones arrived. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type BudgetSettings } from "../api.ts";

const DEFAULTS: BudgetSettings = { showBy: "month", toggled: [], seen: {} };

/**
 * Loads and saves go one at a time, whichever screen asks: the last change is the one that stays, and a screen opened
 * right after another's answer reads it.
 */
let queue = Promise.resolve<unknown>(undefined);

export function useBudgetSettings() {
  const [settings, setSettings] = useState<BudgetSettings | null>(null);
  const [loaded, setLoaded] = useState(false);
  const current = useRef<{ for: string; settings: BudgetSettings } | null>(null);
  useEffect(() => {
    queue = queue.then(() =>
      api.budgetSettings().then(
        (saved) => {
          current.current = saved;
          setSettings(saved.settings);
          setLoaded(true);
        },
        // Without them the screen still works, and nothing is written over what's there.
        () => setSettings(DEFAULTS),
      ),
    );
  }, []);
  const change = useCallback((patch: Partial<BudgetSettings>) => {
    setSettings((s) => ({ ...(s ?? DEFAULTS), ...patch }));
    const c = current.current;
    if (!c) return;
    c.settings = { ...c.settings, ...patch };
    const sent = { for: c.for, settings: c.settings };
    queue = queue.then(() => api.saveBudgetSettings(sent)).catch(() => {});
  }, []);
  return { settings, change, /** Whether these are the saved ones, not the defaults shown without them. */ loaded };
}
