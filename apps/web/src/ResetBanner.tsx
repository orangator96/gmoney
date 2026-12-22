import { useContext, useEffect, useState } from "react";
import { SIGNED_IN_EVENT, UserContext, auth } from "./auth.ts";

/**
 * Said on every screen while a link to reset this person's sign-in is waiting; it can't be dismissed. Looked at again
 * on a move to another page, on coming back to the window and after signing in again, never on a timer: that would keep an idle session alive.
 */
export function ResetBanner({ page }: { page: string }) {
  const [link, setLink] = useState(useContext(UserContext)?.resetLink);
  useEffect(() => {
    let gone = false;
    const look = () => {
      auth.status().then(
        (s) => !gone && s.user && setLink(s.user.resetLink),
        () => {},
      );
    };
    look();
    // Also after signing in again over the open app, where this stays mounted.
    const events = ["focus", SIGNED_IN_EVENT];
    events.forEach((e) => window.addEventListener(e, look));
    return () => {
      gone = true;
      events.forEach((e) => window.removeEventListener(e, look));
    };
  }, [page]);
  if (!link) return null;
  return (
    <div className="http-banner reset-banner" role="alert">
      <b>{link.by} made a link to reset your sign-in.</b> If you didn't ask for it, talk to {link.by}.
    </div>
  );
}
