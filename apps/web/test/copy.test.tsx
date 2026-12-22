// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyButton } from "../src/CopyButton.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

/** A page on plain HTTP: no clipboard API, and `execCommand` answers as told. */
function plainHttp(works: boolean) {
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  const copied: string[] = [];
  document.execCommand = vi.fn(() => {
    if (works) copied.push((document.activeElement as HTMLTextAreaElement).value);
    return works;
  });
  return copied;
}

const show = (text = "secret-token") => {
  const input = document.createElement("input");
  input.value = text;
  document.body.appendChild(input);
  render(<CopyButton text={text} shown={() => input} />);
  return input;
};

describe("CopyButton", () => {
  it("uses the clipboard API where the page has it", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { platform: "MacIntel", clipboard: { writeText } });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith("secret-token");
  });

  it("still copies on plain HTTP", async () => {
    const copied = plainHttp(true);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(copied).toEqual(["secret-token"]);
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("selects the text and says which keys when nothing can copy, without claiming it did", async () => {
    plainHttp(false);
    const input = show();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("button", { name: "Press ⌘C to copy" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, "secret-token".length]);
  });
});
