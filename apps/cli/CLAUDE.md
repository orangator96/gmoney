# apps/cli: terminal commands

`gmoney <command>`, one file (`src/index.ts`), using any package except corpus. No tests yet: add one for what you change, and try the
command (`pnpm gmoney <command>`). Keep logic in the packages; this only reads arguments and prints.

- `GMONEY_HOUSEHOLD` picks the household and `GMONEY_DATA` the data folder. Where the server blocks a household that needs a migration
  decision, the CLI throws.
- `gmoney mcp` serves the assistant tools over stdio, read-only; `--suggest` adds the suggest tools.
- Never print a key, token or bank link, except a one-time code the user asked for (`users reset-owner`).
- People run it inside the container (`docs/agents/images-and-deploy.md`), so a changed command changes the README's "Command line".
