# Images, deploying and a running server

How people run gmoney is in the README ("Run it with Portainer", "Image tags", "Try a branch before it merges"). This is
what matters when changing it.

- **Container:** bundled with esbuild (`dist/*.mjs`, no node_modules at runtime), distroless Node base, uid 1000. Node
  25+ ships without Corepack.
- **CI** (`.github/workflows/docker.yml`) runs on a merge to `main`: it tests first, then publishes `ghcr.io/orangator96/gmoney`: `:latest` (distroless) and
  `:debug` (adds a BusyBox shell) from `main`; `:<branch>` and `sha-<commit>-debug`, debug variant only, from another branch when someone runs the workflow on it by hand.
  Pull requests run nothing.
- **Minutes and storage** count against the plan while the repo is private, and are free on standard runners once it is
  public. Branches and pull requests run nothing; the checks before a merge are run locally (`pull-requests.md`).
- **No automatic image cleanup:** multi-arch images have untagged child manifests that deleting by age would break.
- **A preview stack** uses a copy of the data folder, never the real one.
- **Dev and release data:** builds carry a channel baked in at bundle time; the migration guard uses it
  (`packages/core/design/migrations.md`).
- **Settings:** people without a terminal should never have to edit a stack, so every setting passed as an environment
  variable should one day also be in the app, with the variable as the override. `GMONEY_SECRET_KEY` is the exception: the key
  that encrypts stored secrets can't live in the database it protects.

## Debugging a running server

- Deployed through Portainer from ghcr.io. The CLI there:
  `docker exec -it <container> /nodejs/bin/node /app/gmoney.mjs <command>`.
- To debug it: open the app in the built-in browser through the owner's computer. The debug-bundle routes need a session, so ask the owner to sign in; never ask for their password. Make a
  bundle, fetch it in parts, reproduce the problem here, fix the general rule and add a test.
- Which banks, how each connects and the owner's next steps are private and stay out of this repo. Ask the
  owner when a task depends on them, and never copy them here.
