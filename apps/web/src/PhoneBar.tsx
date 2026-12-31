import { useSyncExternalStore, type ReactNode } from "react";
import { Icon } from "./Icons.tsx";
import { Button } from "./ui/button.tsx";
import { cn } from "./ui/cn.ts";
import { Modal } from "./ui/modal.tsx";
import { peekStacks, stacksVersion, subscribeStacks } from "./undo.ts";

/**
 * The bar on a phone and up to 1023px (docs/mockups/TransactionsNewPhone): the menu button, Back, the page's title and undo,
 * with room for the screen's own buttons (phoneBar.ts). The menu is the sidebar, with what the desktop's top bar holds
 * at its end, opened as a dialog. `open` is the caller's, so that choosing a place in the menu can close it.
 */
export function PhoneBar(p: {
  title: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  undo: () => void;
  /** Goes to the page before; absent on the first one. */
  back?: () => void;
  /** The household's name, when you can only look at it. */
  viewOnly?: string;
  /** Take the two elements a screen renders into. State setters: a ref that changed every render would loop. */
  titleSlot: (el: HTMLElement | null) => void;
  actionsSlot: (el: HTMLElement | null) => void;
  /** What the menu holds. */
  menu: ReactNode;
}) {
  useSyncExternalStore(subscribeStacks, stacksVersion);
  const next = peekStacks();
  return (
    <div className={cn("phone-bar tw:sticky tw:top-0 tw:z-10 tw:flex tw:h-14 tw:flex-none tw:items-center tw:border-b tw:border-border tw:bg-sidebar tw:px-1", p.back ? "tw:gap-0" : "tw:gap-1 tw:max-[374px]:gap-0")} role="banner">
      <Button variant="icon" size="icon" className={cn("tw:size-11", p.back && "tw:w-10")} aria-label="Menu" aria-haspopup="dialog" aria-expanded={p.open} onClick={() => p.setOpen(true)}>
        <Icon name="menu" size={20} />
      </Button>
      {p.back && (
        <Button variant="icon" size="icon" className="tw:size-11 tw:w-10" aria-label="Back" title="Back" onClick={p.back}>
          <Icon name="back" size={20} />
        </Button>
      )}
      {/* A screen's own box takes the title's place while there is something in this slot. */}
      <div ref={p.titleSlot} className="tw:peer tw:min-w-0 tw:flex-1 tw:empty:hidden" />
      <h1 className="tw:m-0 tw:min-w-0 tw:flex-1 tw:truncate tw:text-xl tw:font-bold tw:peer-[:not(:empty)]:hidden">{p.title}</h1>
      {p.viewOnly !== undefined ? (
        <span className="view-only" title={`You can view ${p.viewOnly}, not change it. An owner can change that.`}>
          View only
        </span>
      ) : p.back && !next.undo ? null : (
        // Beside Back the title needs the room, so Undo waits until there is something to undo.
        <Button variant="icon" size="icon" className="tw:size-11 tw:disabled:opacity-35" disabled={!next.undo} onClick={p.undo} aria-label={next.undo ? `Undo: ${next.undo.label}` : "Nothing to undo"}>
          <Icon name="undo" size={20} />
        </Button>
      )}
      <div ref={p.actionsSlot} className="tw:flex tw:items-center tw:gap-1 tw:max-[374px]:gap-0" />
      {p.open && (
        <Modal label="Menu" className="phone-menu" onClose={() => p.setOpen(false)}>
          {p.menu}
        </Modal>
      )}
    </div>
  );
}
