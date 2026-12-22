import { createContext } from "react";

/** Where a screen puts its own things in the phone's bar (PhoneBar.tsx): one spot in the title's place, one after Undo. */
export const PhoneBarContext = createContext<{ title: HTMLElement | null; actions: HTMLElement | null }>({ title: null, actions: null });
