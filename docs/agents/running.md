# Running the app to look at it

## Node in a Claude cloud session

gmoney needs Node 26 (`package.json`, `mise.toml`). Cloud containers ship Node 22, where the server tests and password
sign-in fail because `crypto.argon2` is missing. CI uses Node 26. Put it first on `PATH` once per container:

```bash
npm install --prefix /tmp/node26 node@26
export PATH=/tmp/node26/node_modules/node/bin:$PATH
node -v
pnpm install
```

`export` doesn't carry over between tool calls, so repeat that line in each command.

## Sample data for screenshots

The mock SimpleFIN server replays made-up banks, so never use real data. Use a throwaway data folder, set the mock to the
last day of the `household-2026` scenario, connect it, and build. In the first terminal:

```bash
pnpm mock
```

In a second one:

```bash
export GMONEY_DATA=/tmp/gmoney-sample GMONEY_ALLOW_DEV_MIGRATION=1
curl -X POST localhost:8787/admin/household-2026/day -H 'content-type: application/json' -d '{"day":"2026-11-22"}'
pnpm gmoney simplefin connect "$(printf http://localhost:8787/claim/household-2026 | base64 -w0)"
pnpm build
pnpm start:prod
```

Without a shell that keeps running (a cloud session),
start the mock and the server in the background and stop them when done. On macOS, `base64` takes no `-w0`.

Open http://localhost:3000. A new data folder with no `GMONEY_CLAIM_CODE` offers **Get started** without a code. Passkeys
don't work in a headless browser, so choose **Use a password**, then tick **I've saved these codes** and **Continue**.

The first sync (`simplefin connect`) asks for the 90 days before the real date, which may hold little or nothing of the
made-up bank. Open http://localhost:3000/settings?testing (the box is hidden without `?testing`), type `2026-11-22` in **Simulated day (testing)** and press **Sync now**.
That fills all four accounts.

A cloud session already has Chromium and Playwright: `require('playwright')` and `chromium.launch()` work as they are.
Take desktop and phone widths. To see plain HTTP (no passkeys), launch with
`--host-resolver-rules=MAP gmoney.lan 127.0.0.1` and `--no-proxy-server`, then open http://gmoney.lan:3000.
