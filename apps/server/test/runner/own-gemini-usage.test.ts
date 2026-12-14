import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { OWN_USAGE_ID } from "@talos/adapters";
import { AccountManager } from "../../runner/accounts";
import { removeDirs, tempDir, waitFor } from "./helpers";

/**
 * ADR doug-0003, addendum 2026-12-11: the computer's own Gemini sign-in has its usage read like an account's. Before,
 * the runner never asked it, so a reading of it at its limit stayed until a turn said more.
 */

const dirs: string[] = [];
const managers: AccountManager[] = [];
afterEach(async () => {
  for (const m of managers.splice(0)) await m.close();
  removeDirs(dirs.splice(0));
});

const posix = process.platform !== "win32";

/** An `agy` that has no `usage --json` (an older CLI) and answers `-p /usage` with its tab-separated rows. */
function fakeAgy(dir: string) {
  const file = path.join(dir, "agy.mjs");
  writeFileSync(
    file,
    [
      "const args = process.argv.slice(2);",
      'if (args[0] === "usage") { process.stderr.write("unknown command"); process.exit(1); }',
      'if (args[0] === "-p" && args[1] === "/usage") {',
      '  process.stdout.write("Gemini Models\\tFive Hour Limit Remaining\\t75%\\t2030-01-01T15:00:00Z\\n");',
      '  process.stdout.write("Gemini Models\\tWeekly Limit Remaining\\t40%\\t2030-01-05T00:00:00Z\\n");',
      "  process.exit(0);",
      "}",
      "process.exit(2);",
    ].join("\n"),
  );
  return file;
}

test.if(posix)(
  "the computer's own Gemini sign-in: its usage is looked up, through `-p /usage` when needed",
  async () => {
    const home = tempDir("own-gemini-");
    dirs.push(home);
    let changes = 0;
    const m = new AccountManager({
      root: path.join(home, "accounts"),
      orgId: () => "0193eeee-0000-7000-8000-000000000001",
      commands: { antigravity: [process.execPath, fakeAgy(home)] },
      onChange: () => {
        changes++;
      },
    });
    managers.push(m);
    m.probeUsage([OWN_USAGE_ID.antigravity]);
    await waitFor(() => m.ownUsage().antigravity !== undefined, 8000);
    const usage = m.ownUsage().antigravity;
    expect(usage?.source).toBe("probe");
    expect(usage?.limited).toBeUndefined();
    expect(usage?.windows.map((w) => [w.kind, Math.round(w.usedPercent)])).toEqual([
      ["five_hour", 25],
      ["seven_day", 60],
    ]);
    expect(changes).toBeGreaterThan(0);
  },
);
