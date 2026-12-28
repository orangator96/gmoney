import { useEffect, useState } from "react";

/**
 * The app's layouts by window width (docs/agents/ui.md). Every limit is here, so that the sidebar, the screens and the
 * stylesheet (through the `.phone` class on the shell) can't disagree about one.
 */
/** The phone's bar, menu and list. */
export const PHONE = "(max-width: 1023px)";
/** Where the Transactions table has room for the Account column and the add row; narrower, adding takes a form. */
export const MID = "(min-width: 1280px)";
/** Where the details panel fits beside the table; below this it floats over the list. */
export const WIDE = "(min-width: 1400px)";
/** Narrower than WIDE, the panel can be pinned beside a tighter table from here up. */
export const PINNABLE = "(min-width: 1200px)";

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatches(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return matches;
}
