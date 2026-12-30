// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TipButton } from "../src/ui/tip-button.tsx";

const PATH = "Bills › Subscriptions › Television";
const onClick = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  onClick.mockReset();
  render(
    <TipButton tip={PATH} onClick={onClick}>
      <span title="Guessed from last time">mark</span>
      Bills › Sub…
    </TipButton>,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const button = () => screen.getByRole("button");
const tip = () => document.querySelector("[data-tip]")?.textContent ?? null;
const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
/** happy-dom drops `pointerType` from the event's init, so it is put on by hand. */
const pointer = async (type: "pointerover" | "pointerdown" | "pointerup" | "pointerout", pointerType: string, on: Element = button()) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, "pointerType", { value: pointerType });
  await act(async () => void on.dispatchEvent(e));
};

describe("a button's tip", () => {
  it("shows the whole text on hover, and goes when the pointer leaves or clicks", async () => {
    await pointer("pointerover", "mouse");
    await pass(200);
    expect(tip()).toBe(PATH);
    await pointer("pointerout", "mouse");
    expect(tip()).toBeNull();
    await pointer("pointerover", "mouse");
    await pass(200);
    fireEvent.click(button());
    expect(tip()).toBeNull();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("shows while a finger is held, without pressing the button", async () => {
    await pointer("pointerdown", "touch");
    await pass(500);
    await pointer("pointerup", "touch");
    fireEvent.click(button());
    expect(tip()).toBe(PATH);
    expect(onClick).not.toHaveBeenCalled();
    await pass(3000);
    expect(tip()).toBeNull();
  });

  it("presses the button on a tap, and keeps out of the way of a child's own title", async () => {
    await pointer("pointerdown", "touch");
    await pointer("pointerup", "touch");
    fireEvent.click(button());
    await pass(1000);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(tip()).toBeNull();
    await pointer("pointerover", "mouse", screen.getByTitle("Guessed from last time"));
    await pass(1000);
    expect(tip()).toBeNull();
  });

  it("goes and stays away while its picker is open", async () => {
    const view = (quiet: boolean) => (
      <TipButton tip={PATH} quiet={quiet}>
        Bills › Sub…
      </TipButton>
    );
    cleanup();
    const { rerender } = render(view(false));
    await pointer("pointerover", "mouse");
    await pass(200);
    expect(tip()).toBe(PATH);
    rerender(view(true));
    expect(tip()).toBeNull();
    await pointer("pointerover", "mouse");
    await pass(200);
    expect(tip()).toBeNull();
  });
});
