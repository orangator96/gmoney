import { useLayoutEffect, useRef, useState } from "react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";

/** The part of the list that is drawn: only the rows near the viewport, with padding standing in for the rest. */
export function useRowWindow<E extends HTMLElement = HTMLTableSectionElement>(rows: { id: string }[], rowHeight: number) {
  const topRef = useRef<E>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    const top = topRef.current ? topRef.current.getBoundingClientRect().top + window.scrollY : 0;
    setScrollMargin((m) => (Math.abs(m - top) > 1 ? top : m));
  });
  const virt = useWindowVirtualizer({
    count: rows.length,
    estimateSize: () => rowHeight,
    overscan: 10,
    scrollMargin,
    getItemKey: (i) => rows[i]?.id ?? i,
  });
  const items = virt.getVirtualItems();
  const padTop = items.length ? items[0].start - scrollMargin : 0;
  const padBottom = items.length ? virt.getTotalSize() - (items[items.length - 1].end - scrollMargin) : 0;
  return { virt, items, topRef, padTop, padBottom };
}
