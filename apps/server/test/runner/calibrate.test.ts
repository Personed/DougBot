import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CALIBRATION_RESULT_MAX, type CalibrationLimits } from "@talos/adapters/machine-protocol";
import { Calibrator, type CalibratorOptions, findPython, readResult, writeScripts } from "../../runner/calibrate";
import { handleRequest } from "../../runner/handlers";
import { removeDirs, tempDir, waitFor } from "./helpers";

const dirs: string[] = [];
const calibrators: Calibrator[] = [];
afterEach(() => {
  for (const c of calibrators.splice(0)) c.stop();
  removeDirs(dirs);
});

const NOW = new Date("2026-11-27T12:00:00Z");

/** A measurement that runs `script` with /bin/sh in place of Python and the scripts. */
function make(script: string, over: Partial<CalibratorOptions> = {}) {
  const home = tempDir("calibrate-");
  dirs.push(home);
  const file = path.join(home, "measure.sh");
  writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const applied: CalibrationLimits[] = [];
  const calibrator = new Calibrator({
    home,
    log: () => {},
    applyLimits: (limits) => {
      applied.push(limits);
      return { maxConcurrentTasks: 3, brainMaxProcesses: 1 };
    },
    platform: "darwin",
    uid: 501,
    env: { PATH: "/usr/bin:/bin", HOME: home },
    command: (scripts, area, mode) => ({ file: "/bin/sh", args: [file, scripts, area, mode] }),
    now: () => NOW,
    ...over,
  });
  calibrators.push(calibrator);
  return { calibrator, home, applied };
}

const WRITES_RESULT = `printf '{"esquema":1,"area":"%s","areas":{},"fontes":[1,2]}' "$2" > "$CALIBRAR_MAC_HOME/recomendacao.json"`;

test("a measurement runs the scripts with the area and length asked, then answers their recommendation", async () => {
  const { calibrator, home } = make(`test -f "$1/scripts/calibrar.py" || exit 9\n${WRITES_RESULT}`);
  const started = calibrator.handle({
    action: "start",
    calibrationId: "c1",
    area: "video",
    mode: "rapido",
  }).calibration;
  expect(started).toEqual({ id: "c1", state: "running", area: "video", mode: "rapido", startedAt: NOW.toISOString() });
  // One at a time: a second start answers the one under way.
  expect(calibrator.handle({ action: "start", calibrationId: "c2", area: "audio" }).calibration?.area).toBe("video");
  await waitFor(() => calibrator.state()?.state === "done");
  expect(calibrator.state()?.result).toEqual({ esquema: 1, area: "video", areas: {}, fontes: [1, 2] });
  // The measurements stay in the runner's home, where the scripts find the last one again.
  expect(existsSync(path.join(home, "calibrate", "data", "recomendacao.json"))).toBe(true);
});

test("a request names an area and a length from the lists: anything else starts nothing", () => {
  const { calibrator } = make("exit 0");
  expect(calibrator.handle({ action: "start", calibrationId: "c1", area: "; rm -rf ~" }).calibration).toBeNull();
  expect(calibrator.handle({ action: "start", calibrationId: "$(id)", area: "video" }).calibration).toBeNull();
  // An unknown length is the standard one.
  expect(
    calibrator.handle({ action: "start", calibrationId: "c1", area: "codigo", mode: "--sem-rede" }).calibration?.mode,
  ).toBe("padrao");
});

test("a failing measurement ends failed with its last line; one that leaves nothing, failed too", async () => {
  // One pipe: stdout and stderr's arrival order is the scheduler's, while lines in either pipe keep their own order.
  const bad = make("echo 'medindo'; echo 'Esta skill só mede computadores com macOS.'; exit 1");
  bad.calibrator.start("c1", "video", "padrao");
  await waitFor(() => bad.calibrator.state()?.state === "failed");
  expect(bad.calibrator.state()?.message).toBe("Esta skill só mede computadores com macOS.");

  const empty = make("exit 0");
  empty.calibrator.start("c1", "video", "padrao");
  await waitFor(() => empty.calibrator.state()?.state === "failed");
  expect(empty.calibrator.state()?.message).toBe("The measurement left no recommendation");
});

test("a measurement past its time is stopped as too_long; a canceled one stops", async () => {
  const slow = make("sleep 30", { runMs: () => 100 });
  slow.calibrator.start("c1", "video", "completo");
  await waitFor(() => slow.calibrator.state()?.state === "failed");
  expect(slow.calibrator.state()?.cause).toBe("too_long");

  const stopped = make("sleep 30");
  stopped.calibrator.start("c1", "video", "padrao");
  expect(stopped.calibrator.handle({ action: "cancel" }).calibration?.state).toBe("canceled");
});

test("only a Mac measures, and never as root; without a Python it says tools_missing", () => {
  expect(make("exit 0", { platform: "linux" }).calibrator.start("c1", "video", "padrao").state).toBe("unsupported");
  expect(make("exit 0", { uid: 0 }).calibrator.start("c1", "video", "padrao").state).toBe("unsupported");
  const none = make("exit 0", { command: undefined, python: () => null });
  expect(none.calibrator.start("c1", "video", "padrao")).toMatchObject({ state: "failed", cause: "tools_missing" });
});

test("apply sets a level's limits and answers what they were; limits out of bounds set nothing", () => {
  const { calibrator, applied } = make("exit 0");
  const limits = { maxConcurrentTasks: 4, brainMaxProcesses: 2 };
  expect(calibrator.handle({ action: "apply", limits }).limits).toEqual({
    before: { maxConcurrentTasks: 3, brainMaxProcesses: 1 },
    after: limits,
  });
  expect(calibrator.handle({ action: "apply", limits: { maxConcurrentTasks: 50, brainMaxProcesses: 2 } }).limits).toBe(
    undefined,
  );
  expect(calibrator.handle({ action: "apply", limits: { maxConcurrentTasks: 2.5, brainMaxProcesses: 1 } }).limits).toBe(
    undefined,
  );
  expect(applied).toEqual([limits]);
});

test("the scripts are written once per version, with their data and programs where they read them", () => {
  const root = tempDir("calibrate-files-");
  dirs.push(root);
  const dir = writeScripts(root);
  expect(writeScripts(root)).toBe(dir);
  for (const name of [
    "scripts/calibrar.py",
    "scripts/nucleo.c",
    "scripts/gpu_metal.m",
    "dados/areas.json",
    "modelo/painel.html",
  ])
    expect(existsSync(path.join(dir, name))).toBe(true);
  // The areas the server names are the scripts' own.
  const areas = JSON.parse(readFileSync(path.join(dir, "dados/areas.json"), "utf8")).areas.map(
    (a: { id: string }) => a.id,
  );
  expect(areas).toEqual(["video", "design", "audio", "texto", "codigo", "ia_local", "pesquisa"]);
  expect(writeScripts(root, { "scripts/x.py": "print(1)" })).not.toBe(dir);
});

test("macOS's python3 stub is used only with Apple's command line tools; another python3 on the PATH first", () => {
  const exists = (f: string) => f === "/usr/bin/python3" || f === "/opt/homebrew/bin/python3";
  expect(findPython({ PATH: "/usr/bin:/opt/homebrew/bin" }, exists, () => null)).toBe("/opt/homebrew/bin/python3");
  expect(findPython({ PATH: "/usr/bin:/bin" }, exists, () => null)).toBeNull();
  expect(findPython({ PATH: "/usr/bin:/bin" }, exists, () => "/Library/Developer/CommandLineTools")).toBe(
    "/usr/bin/python3",
  );
});

test("a recommendation too large drops the published sources first", () => {
  const root = tempDir("calibrate-result-");
  dirs.push(root);
  const file = path.join(root, "r.json");
  writeFileSync(file, JSON.stringify({ areas: {}, fontes: "x".repeat(CALIBRATION_RESULT_MAX) }));
  expect(readResult(file)).toEqual({ areas: {} });
  writeFileSync(file, JSON.stringify({ areas: "x".repeat(CALIBRATION_RESULT_MAX) }));
  expect(readResult(file)).toBeNull();
  writeFileSync(file, "not json");
  expect(readResult(file)).toBeNull();
});

test("in system mode root answers unsupported: it measures nobody's work", async () => {
  const reply = await handleRequest(
    // biome-ignore lint/suspicious/noExplicitAny: only the fields this op reads
    { systemMode: () => true, calibrate: () => ({ calibration: null }) } as any,
    { op: "machine.calibrate", action: "start", calibrationId: "c1", area: "video", mode: "padrao" },
    { signal: new AbortController().signal, output: () => {} },
  );
  expect(reply).toMatchObject({ calibration: { state: "unsupported", area: "video" } });
});
