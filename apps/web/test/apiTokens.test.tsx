// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiTokensSettings } from "../src/ApiTokensSettings.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("gives a Claude Code command that adds gmoney for every folder", async () => {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const made = { token: "gm_made", info: { id: "t1", name: "Laptop" } };
    const body = url.includes("households") ? { current: "home", households: [] } : init?.method === "POST" ? made : { tokens: [] };
    return new Response(JSON.stringify(body));
  });
  render(<ApiTokensSettings notify={() => {}} connectAssistant={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "New token" }));
  fireEvent.change(screen.getByPlaceholderText("Claude on my laptop"), { target: { value: "Laptop" } });
  fireEvent.click(screen.getByRole("button", { name: "Make token" }));
  const command = (await screen.findByRole("textbox", { name: "Command for Claude Code" })) as HTMLInputElement;
  expect(command.value).toBe(`claude mcp add --transport http --scope user gmoney ${location.origin}/mcp --header "Authorization: Bearer gm_made"`);
});
