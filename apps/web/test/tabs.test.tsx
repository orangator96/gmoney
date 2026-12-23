// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Tabs } from "../src/ui/tabs.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// jsdom has no layout: a 300px strip whose three tabs are each 140px wide.
it("scrolls a narrow strip so that the chosen tab is in view", () => {
  const items = ["one", "two", "three"].map((key) => ({ key, label: key }));
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
    return this.getAttribute("role") === "tab" ? [...this.parentElement!.children].indexOf(this) * 140 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(140);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
  const view = render(<Tabs label="Which" items={items} value="three" onChange={() => {}} />);
  const strip = screen.getByRole("tablist");
  expect(strip.scrollLeft).toBe(3 * 140 + 4 - 300);
  // A redraw with the same choice leaves a swiped strip where it is.
  strip.scrollLeft = 10;
  view.rerender(<Tabs label="Which" items={[...items]} value="three" onChange={() => {}} />);
  expect(strip.scrollLeft).toBe(10);
  view.rerender(<Tabs label="Which" items={items} value="one" onChange={() => {}} />);
  expect(strip.scrollLeft).toBeLessThanOrEqual(0);
});
