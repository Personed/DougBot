import type { Config } from "@talos/config";
import pkg from "../package.json" with { type: "json" };

/** Server version, taken from apps/server/package.json. */
export const version: string = pkg.version;

type Build = Pick<Config, "APP_VERSION" | "DOUG_COMMIT" | "DOUG_BUILT_AT">;

/**
 * An image's name from its commit and that commit's date, as TALOS's releases are named (`2026.12.04-132086b`), so a
 * self-hosted server's version reads like the newer one it is told of. Null where the image doesn't say both.
 */
export const buildName = ({ DOUG_COMMIT, DOUG_BUILT_AT }: Build) =>
  DOUG_COMMIT && DOUG_BUILT_AT ? `${DOUG_BUILT_AT.slice(0, 10).replaceAll("-", ".")}-${DOUG_COMMIT.slice(0, 7)}` : null;

/** This deploy's version: `APP_VERSION` when the deploy set one, else the image's name, else the package's. */
export const releaseOf = (config: Build, own: string = version) => config.APP_VERSION ?? buildName(config) ?? own;
