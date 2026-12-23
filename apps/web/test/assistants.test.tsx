// @vitest-environment happy-dom
/** Connecting your own assistant: the block in Settings, AI in each state, and the token dialogs from both pages. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiTokensSettings } from "../src/ApiTokensSettings.tsx";
import { UserContext } from "../src/auth.ts";
import { Assistants } from "../src/settings/Assistants.tsx";

let state: { on: boolean; locked: boolean };
let households: { id: string; name: string }[];
let calls: { call: string; body: any }[];
/** The next answer to a change of the switch, when it isn't a success. */
let refuse: { status: number; code: string; error: string; then?: Partial<typeof state> } | null;

beforeEach(() => {
  state = { on: true, locked: false };
  households = [{ id: "home", name: "Home" }];
  calls = [];
  refuse = null;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${url}`;
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ call, body });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    const answer = () => json({ ...state, shares: [{ id: "payees", label: "Payee names", example: "x" }, { id: "households", label: "Household names", example: "Home" }] });
    if (call === "PUT /api/auth/assistants") {
      if (refuse) {
        Object.assign(state, refuse.then);
        return json(refuse, refuse.status);
      }
      state.on = body.on;
      return answer();
    }
    if (url === "/api/auth/assistants") return answer();
    if (url.includes("households")) return json({ current: "home", households });
    if (init?.method === "POST") return json({ token: "gm_made", info: { id: "t1", name: body.name } });
    return json({ tokens: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const block = async (serverOwner = true, notify = vi.fn()) => {
  render(
    <UserContext.Provider value={{ id: "u1", name: "Alex", serverOwner }}>
      <Assistants notify={notify} manageTokens={() => {}} />
    </UserContext.Provider>,
  );
  await screen.findByRole("heading", { name: "Connect your own assistant" });
  return notify;
};
const theSwitch = () => screen.queryByRole("switch", { name: "Let assistants connect" }) as HTMLButtonElement | null;
const button = (name: string) => screen.queryByRole("button", { name });
const manage = () => screen.queryByRole("link", { name: "Manage tokens" });
const sent = (call: string) => calls.filter((c) => c.call === call).map((c) => c.body);
const make = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Make token" }));
  return within(await screen.findByRole("dialog", { name: "Copy your token" }));
};
const command = `claude mcp add --transport http --scope user gmoney ${location.origin}/mcp --header "Authorization: Bearer gm_made"`;
const value = (el: HTMLElement) => (el as HTMLInputElement).value;

describe("the block", () => {
  it("off: the server's owner has the switch and no Connect, and switching on shows it", async () => {
    state.on = false;
    await block();
    expect(theSwitch()!.getAttribute("aria-checked")).toBe("false");
    expect(button("Connect")).toBeNull();
    expect(manage()).toBeTruthy();
    fireEvent.click(theSwitch()!);
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();
    expect(sent("PUT /api/auth/assistants")).toEqual([{ on: true }]);
  });

  it("someone else: Connect while on, a line and no links while off, never the switch", async () => {
    await block(false);
    expect(theSwitch()).toBeNull();
    expect(button("Connect")).toBeTruthy();
    expect(manage()).toBeTruthy();
    cleanup();
    state.on = false;
    await block(false);
    expect(screen.getByText("Off. Only whoever runs this server can switch it on.")).toBeTruthy();
    expect(button("Connect")).toBeNull();
    expect(manage()).toBeNull();
  });

  it("locked: the switch is disabled and the line says why", async () => {
    state = { on: false, locked: true };
    await block();
    expect(theSwitch()!.disabled).toBe(true);
    expect(screen.getByText("Kept off by GMONEY_MCP=0 on the server")).toBeTruthy();
  });

  it("lists what it shares in place", async () => {
    await block();
    fireEvent.click(screen.getByRole("button", { name: /What it shares \(2\)/ }));
    expect(screen.getByText("Household names")).toBeTruthy();
    expect(screen.getByText("Never sent: account numbers, bank links, keys.")).toBeTruthy();
  });

  it("a failed switch goes back and says why; a 409 also reloads", async () => {
    state.on = false;
    refuse = { status: 409, code: "locked", error: "Kept off by the server.", then: { locked: true } };
    const notify = await block();
    fireEvent.click(theSwitch()!);
    expect(await screen.findByText("Kept off by GMONEY_MCP=0 on the server")).toBeTruthy();
    expect(theSwitch()!.getAttribute("aria-checked")).toBe("false");
    expect(notify).toHaveBeenCalledWith("Kept off by the server.", "trouble");
  });
});

describe("Connect", () => {
  it("makes a read-only 90 day token named Claude Code, without Read and write or a household choice", async () => {
    await block();
    fireEvent.click(button("Connect")!);
    const dialog = within(await screen.findByRole("dialog", { name: "Connect an assistant" }));
    expect(value(dialog.getByRole("textbox", { name: "Name" }))).toBe("Claude Code");
    expect(dialog.queryByText("Read and write")).toBeNull();
    expect(dialog.queryByRole("combobox", { name: "Households" })).toBeNull();
    const copy = await make();
    expect(sent("POST /api/auth/tokens")).toEqual([{ name: "Claude Code", scope: "read", householdId: null, expiresInDays: 90 }]);
    expect(value(copy.getByRole("textbox", { name: "Command for Claude Code" }))).toBe(command);
    expect(copy.queryByRole("textbox", { name: "curl command" })).toBeNull();
    fireEvent.click(copy.getByRole("tab", { name: "Other" }));
    expect(value(copy.getByRole("textbox", { name: "Address" }))).toBe(`${location.origin}/mcp`);
    expect(value(copy.getByRole("textbox", { name: "Your new token" }))).toBe("gm_made");
    fireEvent.click(copy.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("offers the households when there are several", async () => {
    households = [...households, { id: "cabin", name: "Cabin" }];
    await block();
    fireEvent.click(button("Connect")!);
    expect(await screen.findByRole("combobox", { name: "Households" })).toBeTruthy();
  });
});

describe("New token in Sign-in and tokens", () => {
  const newToken = async () => {
    render(<ApiTokensSettings notify={() => {}} connectAssistant={() => {}} />);
    expect((await screen.findByRole("link", { name: "Connect an assistant" })).getAttribute("href")).toBe("/settings/ai");
    fireEvent.click(screen.getByRole("button", { name: "New token" }));
    fireEvent.change(screen.getByPlaceholderText("Claude on my laptop"), { target: { value: "Laptop" } });
    expect(screen.getByText("Read and write")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Households" })).toBeTruthy();
    await waitFor(() => expect(sent("GET /api/auth/assistants").length).toBe(1));
    return make();
  };

  it("shows the command and the curl line", async () => {
    const copy = await newToken();
    expect(value(copy.getByRole("textbox", { name: "Command for Claude Code" }))).toBe(command);
    expect(copy.getByRole("textbox", { name: "curl command" })).toBeTruthy();
  });

  it("says assistants are off in place of the command", async () => {
    state.on = false;
    const copy = await newToken();
    expect(await copy.findByText("Assistants are switched off in Settings, AI.")).toBeTruthy();
    expect(copy.queryByRole("textbox", { name: "Command for Claude Code" })).toBeNull();
    expect(copy.getByRole("textbox", { name: "curl command" })).toBeTruthy();
  });
});
