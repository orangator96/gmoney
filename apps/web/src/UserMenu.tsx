import { useContext, useEffect, useRef, useState } from "react";
import { UserContext, auth } from "./auth.ts";
import { forgetConversation } from "./askConversation.ts";
import { restartAtHome } from "./route.ts";

/** The signed-in user at the right of the top bar: name with initial, and a menu with Sign-in settings and Sign out. */
export function UserMenu({ openSettings }: { /** Left out where there is no Settings page to open (no household yet). */ openSettings?: () => void }) {
  const user = useContext(UserContext);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault(); // the phone's menu around it stays open
      setOpen(false);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  if (!user) return null;
  return (
    <div className="user-menu" ref={ref}>
      <button className="topbar-pill user-pill" aria-haspopup="menu" aria-expanded={open} title={user.name} onClick={() => setOpen((o) => !o)}>
        <span className="avatar" aria-hidden="true">
          {[...user.name][0]?.toUpperCase()}
        </span>
        <span className="label">{user.name}</span>
        <span className="caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="menu" role="menu">
          {openSettings && (
            <button role="menuitem" onClick={() => { setOpen(false); openSettings(); }}>
              Sign-in settings
            </button>
          )}
          <button
            role="menuitem"
            onClick={async () => {
              await auth.signOut().catch(() => {});
              forgetConversation();
              restartAtHome();
            }}
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
