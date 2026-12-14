import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The SHA-256 of the runner bundle this server hands out at `/runner/agentes-runner.mjs` (the Dockerfile copies the
 * same bytes to `talos-runner.mjs`), read once at boot: the runners it welcomes compare theirs with it
 * (docs/adr/doug-0164-runner-updates-itself.md). Null where there is none (development, tests).
 */
export function runnerBundleSha256(webDir: string): string | null {
  try {
    return createHash("sha256")
      .update(readFileSync(join(webDir, "runner", "agentes-runner.mjs")))
      .digest("hex");
  } catch {
    return null;
  }
}
