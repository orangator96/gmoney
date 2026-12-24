// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AccountDetailsDialog } from "../src/AccountDetailsDialog.tsx";
import { AddAccountDialog } from "../src/AddAccountDialog.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// A real <dialog>: the browser keeps the keyboard inside it, and Escape arrives as `cancel`.
const escapes = (name: string, closed: () => void) => {
  const dialog = screen.getByRole("dialog", { name });
  expect(dialog.tagName).toBe("DIALOG");
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(closed).toHaveBeenCalled();
};

it("adds an account in a modal dialog", () => {
  const close = vi.fn();
  render(<AddAccountDialog onClose={close} onAdded={() => {}} />);
  escapes("Add an account", close);
});

it("shows account details in a modal dialog", () => {
  // Never answers, so this is the dialog while it loads.
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const close = vi.fn();
  render(<AccountDetailsDialog accountId="chk" onClose={close} onSaved={() => {}} onDeleted={() => {}} />);
  escapes("Account details", close);
});
