// @vitest-environment happy-dom
/** The one dialog (ui/modal.tsx): what closes it, what can't, and where the toast goes to stay clickable. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "../src/Dialog.tsx";
import { useTopModal } from "../src/ui/modal.tsx";

afterEach(cleanup);

const escape = () => fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
const clickOutside = () => fireEvent.mouseDown(screen.getByRole("dialog"));

describe("a dialog", () => {
  it("closes on Escape and on a click outside the box, not inside it", () => {
    const close = vi.fn();
    render(<Dialog title="Invite" onClose={close}>Body</Dialog>);
    fireEvent.mouseDown(screen.getByText("Body"));
    expect(close).not.toHaveBeenCalled();
    escape();
    clickOutside();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it.each([{ busy: true }, { dismiss: false }])("stays open with %o", (how) => {
    const close = vi.fn();
    render(<Dialog title="Invite" onClose={close} {...how}>Body</Dialog>);
    escape();
    clickOutside();
    expect(close).not.toHaveBeenCalled();
  });

  it("is known as the one on top while it's open", () => {
    function Top() {
      return <span data-testid="top">{useTopModal()?.getAttribute("aria-label") ?? "none"}</span>;
    }
    const view = render(<><Top /><Dialog title="First" onClose={() => {}}>1</Dialog></>);
    view.rerender(<><Top /><Dialog title="First" onClose={() => {}}>1</Dialog><Dialog title="Second" onClose={() => {}}>2</Dialog></>);
    expect(screen.getByTestId("top").textContent).toBe("Second");
    view.rerender(<><Top /></>);
    expect(screen.getByTestId("top").textContent).toBe("none");
  });
});
