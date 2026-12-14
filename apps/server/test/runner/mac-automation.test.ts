import { describe, expect, test } from "bun:test";
import { RunnerError } from "../../runner/errors";
import { MacAutomationRunner, type MacExecFn } from "../../runner/mac-automation";
import { AcCaffeinate, type AcCaffeinateChild, isOnAcPower } from "../../runner/power";
import { DESKTOP_LAUNCHD_PREFIX, desktopLaunchAgentLabel, desktopLaunchAgentPlist } from "../../runner/service";

describe("MacAutomationRunner", () => {
  test("refuses all ops on non-darwin platforms", async () => {
    const runner = new MacAutomationRunner({ platform: "linux" });
    await expect(runner.openApp({ app: "Notes" })).rejects.toMatchObject({ code: "unsupported" });
    await expect(runner.runShortcut({ name: "Daily" })).rejects.toMatchObject({ code: "unsupported" });
    await expect(runner.applescript({ app: "Notes", script: 'return "ok"' })).rejects.toMatchObject({
      code: "unsupported",
    });
    await expect(runner.clipboardRead()).rejects.toMatchObject({ code: "unsupported" });
    await expect(runner.clipboardWrite({ text: "hello" })).rejects.toMatchObject({ code: "unsupported" });
  });

  test("openApp uses /usr/bin/open with -a and rejects option-injection names", async () => {
    const calls: { file: string; args: string[] }[] = [];
    const exec: MacExecFn = async (file, args) => {
      calls.push({ file, args });
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
    };
    const runner = new MacAutomationRunner({ platform: "darwin", exec });

    const res = await runner.openApp({ app: "Calendar", urlOrFile: "https://talos.app" });
    expect(res).toEqual({ opened: true, app: "Calendar" });
    expect(calls).toEqual([{ file: "/usr/bin/open", args: ["-a", "Calendar", "https://talos.app"] }]);

    await expect(runner.openApp({ app: "-e" })).rejects.toBeInstanceOf(RunnerError);
    await expect(runner.openApp({ app: "Notes\0bad" })).rejects.toMatchObject({ code: "bad_request" });
    await expect(runner.openApp({ app: "Notes", urlOrFile: "--flag" })).rejects.toMatchObject({ code: "bad_request" });
  });

  test("runShortcut pipes input via stdin and returns bounded output", async () => {
    let seenStdin: string | undefined;
    let seenArgs: string[] = [];
    const exec: MacExecFn = async (_file, args, opts) => {
      seenArgs = args;
      seenStdin = opts.stdin;
      return { exitCode: 0, stdout: "shortcut output\n", stderr: "", timedOut: false };
    };
    const runner = new MacAutomationRunner({ platform: "darwin", exec });
    const res = await runner.runShortcut({ name: "Summarize Notes", input: "hello world" });
    expect(seenArgs).toEqual(["run", "Summarize Notes"]);
    expect(seenStdin).toBe("hello world");
    expect(res.output).toBe("shortcut output\n");
  });

  test("applescript pipes script via stdin (`-`) and maps TCC -1743 to not_allowed", async () => {
    let seenFile = "";
    let seenArgs: string[] = [];
    let seenStdin: string | undefined;
    const exec: MacExecFn = async (file, args, opts) => {
      seenFile = file;
      seenArgs = args;
      seenStdin = opts.stdin;
      if (opts.stdin?.includes("FAIL_TCC")) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "execution error: Not authorized to send Apple events to Mail. (-1743)",
          timedOut: false,
        };
      }
      return { exitCode: 0, stdout: "3 messages\n", stderr: "", timedOut: false };
    };
    const runner = new MacAutomationRunner({ platform: "darwin", exec });

    const ok = await runner.applescript({ app: "Notes", script: 'tell application "Notes" to count notes' });
    expect(seenFile).toBe("/usr/bin/osascript");
    expect(seenArgs).toEqual(["-"]);
    expect(seenStdin).toContain('tell application "Notes"');
    expect(ok.output).toBe("3 messages\n");

    await expect(runner.applescript({ app: "Mail", script: "FAIL_TCC" })).rejects.toMatchObject({
      code: "not_allowed",
    });
  });

  test("clipboardRead and clipboardWrite use pbpaste/pbcopy with bounds", async () => {
    let clipboard = "initial clipboard text";
    const exec: MacExecFn = async (file, _args, opts) => {
      if (file === "/usr/bin/pbpaste") return { exitCode: 0, stdout: clipboard, stderr: "", timedOut: false };
      if (file === "/usr/bin/pbcopy") {
        clipboard = opts.stdin ?? "";
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected", timedOut: false };
    };
    const runner = new MacAutomationRunner({ platform: "darwin", exec });

    expect(await runner.clipboardRead()).toEqual({ text: "initial clipboard text" });
    const written = await runner.clipboardWrite({ text: "updated text" });
    expect(written).toEqual({ bytes: Buffer.byteLength("updated text", "utf8") });
    expect(await runner.clipboardRead()).toEqual({ text: "updated text" });
  });
});

describe("AcCaffeinate & LaunchAgent persistence", () => {
  test("isOnAcPower parses pmset -g batt output", () => {
    expect(isOnAcPower("Now drawing from 'AC Power'\n -InternalBattery-0 100%; charged")).toBe(true);
    expect(isOnAcPower("Now drawing from 'Battery Power'\n -InternalBattery-0 82%; discharging")).toBe(false);
  });

  test("AcCaffeinate spawns on AC power, kills on battery, and cleans up on stop()", async () => {
    let onAc = true;
    const spawned: { pid: number; killed: boolean }[] = [];
    const ac = new AcCaffeinate({
      platform: "darwin",
      allowed: true,
      readPower: async () => onAc,
      spawn: (pid) => {
        const entry = { pid, killed: false };
        spawned.push(entry);
        const child: AcCaffeinateChild = {
          get killed() {
            return entry.killed;
          },
          kill() {
            entry.killed = true;
            return true;
          },
        };
        return child;
      },
      pollMs: 60_000,
    });

    ac.setEnabled(true);
    await ac.checkNow();
    expect(ac.active).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.killed).toBe(false);

    // Switching to battery immediately terminates caffeinate.
    onAc = false;
    await ac.checkNow();
    expect(ac.active).toBe(false);
    expect(spawned[0]?.killed).toBe(true);

    // Back on AC spawns again, and stop() kills it.
    onAc = true;
    await ac.checkNow();
    expect(ac.active).toBe(true);
    expect(spawned).toHaveLength(2);
    ac.stop();
    expect(ac.active).toBe(false);
    expect(spawned[1]?.killed).toBe(true);
  });

  test("AcCaffeinate is a no-op on non-darwin", async () => {
    let called = false;
    const ac = new AcCaffeinate({
      platform: "linux",
      allowed: true,
      readPower: async () => {
        called = true;
        return true;
      },
    });
    ac.setEnabled(true);
    await ac.checkNow();
    expect(called).toBe(false);
    expect(ac.active).toBe(false);
    ac.stop();
  });

  test("desktopLaunchAgentLabel and desktopLaunchAgentPlist format valid LaunchAgent XML", () => {
    const label = desktopLaunchAgentLabel("home-123");
    expect(label).toBe(`${DESKTOP_LAUNCHD_PREFIX}home-123`);
    const plist = desktopLaunchAgentPlist(
      {
        runtime: "/Applications/TALOS.app/Contents/MacOS/agentes-runner",
        home: "/Users/alice/Library/Application Support/TALOS/homes/home-123",
      },
      "home-123",
    );
    expect(plist).toContain(`<string>${DESKTOP_LAUNCHD_PREFIX}home-123</string>`);
    expect(plist).toContain("<string>start</string>");
    expect(plist).toContain("<key>AGENTES_RUNNER_HOME</key>");
    expect(plist).toContain("<key>KeepAlive</key>");
    expect(plist).toContain("<key>RunAtLoad</key>");
  });
});
