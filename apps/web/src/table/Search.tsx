import { useEffect, type RefObject } from "react";
import { Icon } from "../Icons.tsx";
import { Button } from "../ui/button.tsx";
import { Kbd } from "../ui/kbd.tsx";

/** The search box in a table's header: `/` reaches it; its × or Escape clears it at once. */
export function SearchBox(p: { label: string; searchBox: RefObject<HTMLInputElement | null>; text: string; setText: (text: string) => void; onSearch: (text: string) => void }) {
  return (
    <label className="tw:flex tw:h-8 tw:w-72 tw:min-w-0 tw:items-center tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:bg-card tw:px-3 tw:text-muted-foreground tw:focus-within:border-primary tw:pointer-coarse:h-11">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="tw:flex-none">
        <circle cx="11" cy="11" r="7" />
        <path d="M20 20l-3.5-3.5" />
      </svg>
      <input
        ref={p.searchBox}
        aria-label={p.label}
        placeholder="Search"
        className="tw:w-full tw:min-w-0 tw:border-0 tw:bg-transparent tw:p-0 tw:text-sm tw:text-foreground tw:outline-none"
        value={p.text}
        onChange={(e) => p.setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            p.setText("");
            p.onSearch("");
            e.currentTarget.blur();
            e.stopPropagation();
          }
        }}
      />
      {p.text ? (
        <Button
          variant="icon"
          size="icon"
          className="tw:-mr-2 tw:size-6 tw:flex-none tw:p-0 tw:pointer-coarse:size-10"
          aria-label="Clear search"
          onClick={() => {
            p.setText("");
            p.onSearch("");
            p.searchBox.current?.focus();
          }}
        >
          <Icon name="close" size={16} />
        </Button>
      ) : (
        <Kbd aria-hidden="true">/</Kbd>
      )}
    </label>
  );
}

/** Search, in the bar: a button that puts the box in the title's place. `into` says which of the two to draw. */
export function PhoneSearch(p: { label: string; into: "title" | "actions"; searchBox: RefObject<HTMLInputElement | null>; open: boolean; setOpen: (open: boolean) => void; text: string; setText: (text: string) => void; onSearch: (text: string) => void }) {
  // Asked for by the button or the / key: the box takes the cursor once it's there.
  useEffect(() => {
    if (p.into === "title" && p.open) p.searchBox.current?.focus();
  }, [p.into, p.open, p.searchBox]);
  const close = () => {
    p.setText("");
    p.onSearch("");
    p.setOpen(false);
  };
  if (p.into === "actions")
    return (
      <Button variant="icon" size="icon" className="tw:size-11" aria-label="Search" aria-expanded={p.open} onClick={() => (p.open ? p.searchBox.current?.focus() : p.setOpen(true))}>
        <Icon name="search" size={20} />
      </Button>
    );
  if (!p.open) return null;
  return (
    <label className="tw:flex tw:h-11 tw:items-center tw:gap-2 tw:rounded-lg tw:border tw:border-border tw:bg-card tw:pl-3 tw:focus-within:border-primary">
      <input
        ref={p.searchBox}
        aria-label={p.label}
        placeholder="Search"
        enterKeyHint="search"
        className="tw:w-full tw:min-w-0 tw:border-0 tw:bg-transparent tw:p-0 tw:outline-none"
        value={p.text}
        onChange={(e) => p.setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            close();
          }
        }}
      />
      <Button variant="icon" size="icon" className="tw:size-10 tw:flex-none" aria-label="Close search" onClick={close}>
        <Icon name="close" size={16} />
      </Button>
    </label>
  );
}
