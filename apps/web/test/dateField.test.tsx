// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DateField } from "../src/DateField.tsx";

afterEach(() => cleanup());

function Box({ onBad }: { onBad: () => void }) {
  const [text, setText] = useState("");
  return <DateField aria-label="Date" value={text} onText={setText} onBad={onBad} />;
}

it("rewrites a date in full on leaving, and leaves what isn't one as typed", () => {
  const onBad = vi.fn();
  render(<Box onBad={onBad} />);
  const box = screen.getByRole("textbox", { name: "Date" }) as HTMLInputElement;
  expect(box.placeholder).toBe("mm/dd/yyyy");
  fireEvent.change(box, { target: { value: "12212026" } });
  fireEvent.blur(box);
  expect(box.value).toBe("12/21/2026");
  fireEvent.change(box, { target: { value: "2/30/2026" } });
  fireEvent.blur(box);
  expect(box.value).toBe("2/30/2026");
  expect(onBad).toHaveBeenCalledOnce();
  fireEvent.change(document.querySelector('input[type="date"]')!, { target: { value: "2028-02-29" } });
  expect(box.value).toBe("02/29/2028");
});
