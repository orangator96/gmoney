# gmoney: one image, SQLite in /data.
#
# Two variants come from this file:
#   default                         distroless: Node and the app, nothing else (no shell)
#   --build-arg VARIANT=debug       the same, plus a BusyBox shell for troubleshooting
# Both run the same files as the same user, so you can switch tags on the same data volume.

ARG VARIANT=latest

# ---- build: install everything, build the web UI, bundle server + CLI ----
# Runs on the build machine's own platform: the output is plain JavaScript and static files that run on any CPU,
# so arm64 images need no emulation (QEMU used to crash here now and then with "Illegal instruction").
FROM --platform=$BUILDPLATFORM node:26-alpine AS build
# Node 25+ no longer bundles Corepack, so install the pinned pnpm (keep in step with package.json's packageManager).
RUN npm install -g pnpm@12.29.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts
RUN pnpm install --frozen-lockfile
# "release" only for CI builds of the default branch; anything else is a dev build, which asks before it upgrades
# data a release created (see packages/core/src/migrate.ts). Declared after the install so that layer stays cached.
ARG GMONEY_CHANNEL=dev
ARG GMONEY_COMMIT=
RUN GMONEY_CHANNEL=$GMONEY_CHANNEL GMONEY_COMMIT=$GMONEY_COMMIT pnpm build \
  && mkdir -p /out/data /out/app \
  && cp dist/*.mjs dist/*.map /out/app/ \
  && cp -r apps/web/dist /out/app/web \
  && node scripts/notices.ts /out/app/THIRD_PARTY_NOTICES.txt

# ---- runtime: distroless Node, no node_modules, non-root ----
FROM gcr.io/distroless/nodejs26-debian13:${VARIANT}
WORKDIR /app
ENV NODE_ENV=production GMONEY_DATA=/data GMONEY_WEB_DIST=/app/web PORT=3000
COPY --from=build /out/app /app
COPY LICENSE /app/LICENSE
# uid 1000 matches the earlier node:alpine image, so existing data volumes keep working.
COPY --from=build --chown=1000:1000 /out/data /data
USER 1000:1000
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s --retries=3 \
  CMD ["/nodejs/bin/node", "/app/healthcheck.mjs"]
# The base image's entrypoint is node, so CMD is just the script.
CMD ["--enable-source-maps", "/app/server.mjs"]
