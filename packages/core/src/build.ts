// What kind of build this is, baked in by scripts/bundle.mjs from GMONEY_CHANNEL / GMONEY_COMMIT.
// Only CI builds of the default branch are "release"; local builds, branch builds and running from source are "dev".
declare const __GMONEY_CHANNEL__: string | undefined;
declare const __GMONEY_COMMIT__: string | undefined;

export type Channel = "release" | "dev";

export const BUILD: { channel: Channel; commit: string } = {
  channel: typeof __GMONEY_CHANNEL__ !== "undefined" && __GMONEY_CHANNEL__ === "release" ? "release" : "dev",
  commit: typeof __GMONEY_COMMIT__ !== "undefined" && __GMONEY_COMMIT__ ? __GMONEY_COMMIT__.slice(0, 7) : "local",
};
