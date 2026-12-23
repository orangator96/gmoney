# Connect your own assistant

## Goal

Letting an outside assistant (Claude Code, any MCP client) connect is a switch in Settings, AI, next to a button that makes its token and shows what
to copy. Today it takes `GMONEY_MCP=1` on the server, which is easy to miss, and the token is made on another page.

Board: `docs/mockups/ConnectAssistant.dc.html`, approved. It is drawn on the AI page of `GuessModel.dc.html`.

## The switch and `GMONEY_MCP`

The switch is one setting for the whole server, off on a new install.

| `GMONEY_MCP` | Switch never used | Switch used |
| --- | --- | --- |
| not set (or anything but `0` and `1`) | off | what the switch says |
| `1` | on | what the switch says |
| `0` | off, switch locked | off, switch locked |

- `1` is a starting value. A server that has it today keeps working after the update, with nothing to do, and its owner can still switch it off in the
  app. Off then stays off after a restart.
- `0` is for whoever runs the server and wants no switch at all. The switch is disabled and the line reads "Kept off by GMONEY_MCP=0 on the server". The
  stored choice isn't changed: it counts again once the variable goes.
- It takes effect on the next request, with no restart. Off means what it means today: 404 for every method.
- Off revokes nothing. Tokens go on working for `/api`, and for `/mcp` once it's on again. To cut off one assistant, revoke its token.
- `GMONEY_MCP_TOKEN` stays as it is: read-only, and only while the switch is on.
- `gmoney mcp` (stdio) doesn't look at the switch. Whoever can start it can already read the data folder.
- With `users.db` blocked the switch can't be read: `/mcp` answers 503 when `GMONEY_MCP=1`, as today, else 404.

### Where it's kept

`users.db`, since it belongs to the server and not to a household: a new table `server_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`
with the row `mcp` = `on` or `off`, in the next free migration. No row means never used. `auth_log` gets `assistants_on` and `assistants_off` with who did
it. `users.db` is never in a debug bundle and is already in every server backup.

### Routes

Under `/api/auth`, so a Bearer token can never reach them (403 `session_required`).

- `GET /api/auth/assistants`: anyone signed in. `{ on, locked, shares: [{ id, label, example }] }`. `shares` is worked out from the tools an outside assistant with
  "Read and suggest" gets, plus "Household names", so a new tool can't be left off the list.
  "Household names" (id `households`, example "Home") is added in this route, not to `DATA_CLASSES`, which is for gmoney's own features.
- `PUT /api/auth/assistants` `{ on }`: only whoever runs the server, else 403 `forbidden`. 409 `locked` when `GMONEY_MCP=0`. It says the state wanted, so two pages can't
  flip it back and forth, and needs no version. `on` must be a real boolean, else 400. Setting the state it already has stores the choice but logs nothing.

`mcpEnabled()` takes `users` and is the only place that decides. The start log says whether it's on and why.

## The block

After Features, before Test results and Activity, which lists assistants' calls as it does now. It shows even with no model connected: it doesn't need one.

- **The switch** is only shown to whoever runs the server. It asks nothing: only an assistant that someone gave a token can read anything. Switching back on
  lets earlier tokens in again at once.
- **Connect** shows while it's on, for everyone signed in, since tokens are personal.
- **Manage tokens** goes to Sign-in and tokens. The full list stays there, because scripts use tokens too.
- **What it shares** opens in place, as for the features. "Never sent" here is account numbers, bank links and keys: unlike gmoney's own features, an
  assistant does get household names and ids.
- Off, for someone who doesn't run the server: "Off. Only whoever runs this server can switch it on.", in place of Manage tokens.

### Connect

The New token dialog, opened for an assistant: titled "Connect an assistant", named "Claude Code" to start with, and without Read and write, which gives an
assistant nothing more than Read and suggest but would let its token change everything through the REST API. Read only is chosen, 90 days, as now.
Households is left out when there is only one; the token then covers all the person's households, new ones too, as the first choice does today.

Then "Copy it now", as tabs: **Claude Code** has the command, **Other** the address and the token. No curl line here. The address is the one the
page was opened on. The dialog closes only with Done, as today, so the token isn't lost by a stray click.

### Sign-in and tokens

- The API tokens block gets a link, "Connect an assistant", to the AI page.
- New token there keeps all three access levels and shows the command and the curl line, as now. "MCP needs GMONEY_MCP=1 on the server." goes. While the switch is
  off, "Assistants are switched off in Settings, AI." takes the place of the command. It's plain text, because following a link would lose the token.

### Phone

As on the board: Connect takes the full width under the name; the dialogs fill the screen.

### States

Nothing shows until the first answer arrives, or if it fails, like the token list. If the switch fails, it goes back and the reason is in a toast. The 409 also reloads the block.

## Decided against

- **`GMONEY_MCP=1` locking the switch on.** Everyone who has it today would get a switch that does nothing until they edit the server's settings.
- **Dropping the variable.** An install set up from a file, with nobody clicking, still needs a way to start with it on or keep it off.
- **A switch per household.** `/mcp` is one address for the server, and a token is already limited to its person's households or one of them.
- **Moving the token list to the AI page.** It would hide scripts' tokens on a page about AI.
- **Revoking tokens when switched off.** It can't be undone, and the switch should be.

## Later

Assistants that connect from the internet and sign in through a browser instead of taking a token (OAuth). It needs a public HTTPS address and its own spec.

## Tests

1. Every cell of the table above, with a restart in between; `1` with the switch off stays off.
2. On and off take effect on the next request. Off is 404 for every method, also with a good token and with `GMONEY_MCP_TOKEN`; the same token still reads `/api`.
3. `PUT`: refused to someone who doesn't run the server, to a write token, from another origin, and when locked. Nothing is stored or logged then. A change is in `auth_log`.
4. `GET` lists the data class of every tool an assistant can call.
5. The migration on a filled `users.db`; `users.db` blocked with and without `GMONEY_MCP=1`.
6. Web: each state on the board; a dialog from each page; one household and several; the token dialog while off.
