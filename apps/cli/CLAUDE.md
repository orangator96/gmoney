# apps/cli: terminal commands

`gmoney <command>`, in `src/index.ts` (`users reset-owner` is in `src/reset-owner.ts`), using any package except corpus. Few
tests: add one for what you change, and try the command (`pnpm gmoney <command>`). Keep logic in the packages; this only reads arguments and prints.

What this module is and why: [DESIGN.md](DESIGN.md).

- `GMONEY_HOUSEHOLD` picks the household and `GMONEY_DATA` the data folder. Where the server blocks a household that needs a migration
  decision, the CLI throws.
- `gmoney mcp` serves the assistant tools over stdio, read-only; `--suggest` adds the suggest tools.
- Never print a key, token or bank link, except a one-time code the user asked for (`users reset-owner`).
- A password is only typed at the hidden prompt: never an argument, an environment variable, or anything printed or logged.
- People run it inside the container (`docs/agents/images-and-deploy.md`), so a changed command changes the README's "Command line".
