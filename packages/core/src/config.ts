import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Backups } from "./backups.ts";
import { Households } from "./households.ts";
import { Secrets } from "./secrets.ts";
import { Users } from "./users.ts";

/**
 * The households and secrets the server uses. Opens no ledger: each household is opened (and its migrations
 * checked) on its own, so one that needs a decision doesn't stop the others.
 * GMONEY_DATA sets the data folder (default ./data); GMONEY_HOUSEHOLD picks a household by id or name.
 */
export function openHouseholdsFromEnv() {
  const dataDir = resolve(process.env.GMONEY_DATA ?? "data");
  const households = new Households(dataDir);
  const secrets = Secrets.fromEnvOrFile(join(dataDir, "secret.key"));
  return {
    secrets,
    dataDir,
    households,
    // Worked out only when asked for: the CLI needs it and stops if GMONEY_HOUSEHOLD is wrong; the server doesn't,
    // and must start even when another person has since made a household with the same name.
    get householdId() {
      return households.defaultId();
    },
  };
}

/** The users database (<data>/users.db). Separate so ledger CLI commands never open it. Throws MigrationGuardError like a household does. */
export function openUsersFromEnv(dataDir = resolve(process.env.GMONEY_DATA ?? "data")) {
  return Users.open(dataDir);
}

/** Backups of the data folder, in GMONEY_BACKUPS (default <data>/backups). */
export function openBackupsFromEnv(households: Households, users: Users) {
  const dir = resolve(process.env.GMONEY_BACKUPS || join(households.dataDir, "backups"));
  return new Backups(households, users, { dir });
}

/** For the CLI: the above plus the default household's ledger. Throws MigrationGuardError if its data needs a decision. */
export function openFromEnv() {
  const opened = openHouseholdsFromEnv();
  const ledger = opened.households.ledger(opened.householdId);
  return { ...opened, ledger };
}

/**
 * Saves each raw SimpleFIN response in <data>/simplefin-snapshots so you can later see how your banks
 * turned pending rows into posted ones (`pnpm gmoney simplefin compare`). Set SIMPLEFIN_SNAPSHOTS=0 to turn off.
 */
export function snapshotWriter(dataDir: string) {
  if (process.env.SIMPLEFIN_SNAPSHOTS === "0") return undefined;
  const dir = join(dataDir, "simplefin-snapshots");
  return (raw: unknown) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`), JSON.stringify(raw, null, 2), { mode: 0o600 });
  };
}
