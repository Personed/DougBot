import { readFileSync } from "node:fs";
import { BOX_ENV } from "./box-plan";

const ENFORCE = "/sys/fs/selinux/enforce";

function enforceFile(): string | null {
  try {
    return readFileSync(ENFORCE, "utf8");
  } catch {
    return null;
  }
}

export const selinuxEnforcing = (enforce: string | null = enforceFile()) => enforce?.trim() === "1";

/**
 * The environment the box is decided in (docs/adr/doug-0108-contained-runner-everywhere.md). Under SELinux enforcing
 * (Fedora's and AlmaLinux's default) the runner inside the box reads the end of its launcher's channel as `stop` and
 * ends at once. So no box there, and the log says why.
 */
export function boxEnv(
  log: (line: string) => void,
  env: NodeJS.ProcessEnv = process.env,
  enforce: string | null = enforceFile(),
): NodeJS.ProcessEnv {
  if (!selinuxEnforcing(enforce)) return env;
  log("box: SELinux is enforcing here, and under it the runner in the box stops as soon as it starts");
  return { ...env, [BOX_ENV]: "off" };
}
