import type { Platform } from "@talos/client/lib/machines";

// Doug: apart from guide.tsx, so the `/download` route's search check doesn't load the guide and its drawings with the
// first screen (guide.tsx re-exports these).

/** The systems as the `/download` page's address names them (`?system=`). */
export type InstallSystem = Platform;
export const INSTALL_SYSTEMS: InstallSystem[] = ["mac", "windows", "linux"];

export function systemOfParam(value: unknown): InstallSystem | undefined {
  return INSTALL_SYSTEMS.find((s) => s === value);
}

/** `/download` search parameters identifying a system and non-default CPU architecture (`x64` on Mac, `arm64` elsewhere). */
export function downloadSearch(system: InstallSystem, arm: boolean): { system: InstallSystem; arch?: "arm64" | "x64" } {
  const arch = system === "mac" ? (!arm ? ("x64" as const) : undefined) : arm ? ("arm64" as const) : undefined;
  return arch ? { system, arch } : { system };
}
