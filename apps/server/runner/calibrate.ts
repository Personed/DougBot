import { createHash } from "node:crypto";
import type { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CALIBRATION_RESULT_MAX,
  type CalibrationArea,
  type CalibrationLimits,
  type CalibrationMode,
  type CalibrationRun,
  isCalibrationArea,
  isCalibrationMode,
} from "@talos/adapters/machine-protocol";
import AREAS from "./calibrate/dados/areas.json" with { type: "text" };
import CALIBRATION from "./calibrate/dados/calibracao.json" with { type: "text" };
import REFERENCES from "./calibrate/dados/referencias.json" with { type: "text" };
import PANEL from "./calibrate/modelo/painel.html" with { type: "text" };
import APPLY_PY from "./calibrate/scripts/aplicar.py" with { type: "text" };
import CALIBRATE_PY from "./calibrate/scripts/calibrar.py" with { type: "text" };
import ESTIMATE_PY from "./calibrate/scripts/estimar.py" with { type: "text" };
import GPU_M from "./calibrate/scripts/gpu_metal.m" with { type: "text" };
import LOCAL_AI_PY from "./calibrate/scripts/ia_local.py" with { type: "text" };
import MEASURE_PY from "./calibrate/scripts/medir.py" with { type: "text" };
import CORE_C from "./calibrate/scripts/nucleo.c" with { type: "text" };
import PANEL_PY from "./calibrate/scripts/painel.py" with { type: "text" };
import RECOMMEND_PY from "./calibrate/scripts/recomendar.py" with { type: "text" };
import { killTree } from "./exec";
import { type ChildProcess, spawn, spawnSync } from "./spawn";

/**
 * Measuring this Mac (`machine.calibrate`, docs/adr/doug-0076-computer-calibration.md): the measuring scripts in
 * `calibrate/` (Python's standard library only, two small C and Objective-C programs they compile with the system's
 * clang), written once per version into the runner's home and run as the person the runner runs as. Nothing in a
 * request reaches a shell: it names an area and a length from fixed lists. One measurement at a time; it outlives the
 * request that started it and ends with the runner. The scripts never use `sudo`, close a program or install anything:
 * what needs that, they only describe.
 */

/** The files the scripts read, at the paths they read them from. */
const FILES: Record<string, string> = {
  "scripts/calibrar.py": CALIBRATE_PY,
  "scripts/medir.py": MEASURE_PY,
  "scripts/estimar.py": ESTIMATE_PY,
  "scripts/recomendar.py": RECOMMEND_PY,
  "scripts/ia_local.py": LOCAL_AI_PY,
  "scripts/painel.py": PANEL_PY,
  "scripts/aplicar.py": APPLY_PY,
  "scripts/nucleo.c": CORE_C,
  "scripts/gpu_metal.m": GPU_M,
  "dados/areas.json": String(AREAS),
  "dados/calibracao.json": String(CALIBRATION),
  "dados/referencias.json": String(REFERENCES),
  // Bun types an `.html` import as a page bundle; `type: "text"` makes it the file's text.
  "modelo/painel.html": String(PANEL as unknown),
};

/** How long each length may run before it is stopped: twice its longest expected time, and some. */
export const CALIBRATION_RUN_MS: Record<CalibrationMode, number> = {
  rapido: 5 * 60_000,
  padrao: 10 * 60_000,
  completo: 15 * 60_000,
};

/** Writes the scripts under `root` (one folder per version of them) and answers that folder. */
export function writeScripts(root: string, files: Record<string, string> = FILES): string {
  const hash = createHash("sha256");
  for (const [name, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))
    hash.update(name).update("\0").update(text).update("\0");
  const dir = path.join(root, `scripts-${hash.digest("hex").slice(0, 12)}`);
  const done = path.join(dir, ".complete");
  if (existsSync(done)) return dir;
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, text, { mode: 0o600 });
  }
  writeFileSync(done, "");
  return dir;
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * The Python to run, or null. macOS's `/usr/bin/python3` is a stub until Apple's command line tools are there, and
 * calling it then opens the system's install window: it is used only when `xcode-select -p` names a folder that exists.
 * Any other `python3` on the PATH (Homebrew's, python.org's) comes first.
 */
export function findPython(
  env: NodeJS.ProcessEnv,
  exists: (file: string) => boolean = existsSync,
  toolsFolder: () => string | null = commandLineTools,
): string | null {
  for (const dir of (env.PATH ?? "").split(":")) {
    if (!dir) continue;
    const file = path.join(dir, "python3");
    if (file === "/usr/bin/python3" || !exists(file)) continue;
    return file;
  }
  const tools = toolsFolder();
  return tools && exists("/usr/bin/python3") ? "/usr/bin/python3" : null;
}

function commandLineTools(): string | null {
  const r = spawnSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8", timeout: 10_000 });
  const dir = r.status === 0 ? r.stdout.trim() : "";
  return dir && isDir(dir) ? dir : null;
}

/**
 * The scripts' recommendation, as they wrote it, kept under `CALIBRATION_RESULT_MAX`: the published sources' list and
 * the local check go first when it is larger. Null: it isn't there, isn't JSON, or is still too large.
 */
export function readResult(file: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const result = parsed as Record<string, unknown>;
  for (const drop of [null, "fontes", "conferencia_local"] as const) {
    if (drop) delete result[drop];
    if (Buffer.byteLength(JSON.stringify(result)) <= CALIBRATION_RESULT_MAX) return result;
  }
  return null;
}

export interface CalibratorOptions {
  /** The runner's home: the scripts and the measurements stay under `<home>/calibrate`. */
  home: string;
  log: (line: string) => void;
  /** Sets the runner's limits and answers what they were (`configSet`). */
  applyLimits: (limits: CalibrationLimits) => CalibrationLimits;
  platform?: NodeJS.Platform;
  uid?: number;
  env?: NodeJS.ProcessEnv;
  /** Tests: the program and arguments to run in place of Python and the scripts. */
  command?: (scriptsDir: string, area: CalibrationArea, mode: CalibrationMode) => { file: string; args: string[] };
  python?: (env: NodeJS.ProcessEnv) => string | null;
  runMs?: (mode: CalibrationMode) => number;
  now?: () => Date;
}

export class Calibrator {
  private run: CalibrationRun | null = null;
  private child: ChildProcess | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: CalibratorOptions) {}

  state(): CalibrationRun | null {
    return this.run ? { ...this.run } : null;
  }

  /** The machine op: start (or the one already under way), where it stands, stop it, or apply a level's limits. */
  handle(req: { action?: unknown; calibrationId?: unknown; area?: unknown; mode?: unknown; limits?: unknown }) {
    const id =
      typeof req.calibrationId === "string" && /^[\w-]{1,64}$/.test(req.calibrationId) ? req.calibrationId : null;
    if (req.action === "start" && id && isCalibrationArea(req.area))
      return { calibration: this.start(id, req.area, isCalibrationMode(req.mode) ? req.mode : "padrao") };
    if (req.action === "cancel") return { calibration: this.cancel() };
    if (req.action === "apply") {
      const limits = limitsOf(req.limits);
      if (!limits) return { calibration: this.state() };
      const before = this.opts.applyLimits(limits);
      return { calibration: this.state(), limits: { before, after: limits } };
    }
    return { calibration: this.state() };
  }

  start(id: string, area: CalibrationArea, mode: CalibrationMode): CalibrationRun {
    if (this.run?.state === "running") return { ...this.run };
    const startedAt = (this.opts.now?.() ?? new Date()).toISOString();
    const platform = this.opts.platform ?? process.platform;
    const uid = this.opts.uid ?? process.getuid?.() ?? -1;
    if (platform !== "darwin" || uid === 0) {
      this.run = { id, state: "unsupported", area, mode, startedAt };
      return { ...this.run };
    }
    const env = this.opts.env ?? process.env;
    const root = path.join(this.opts.home, "calibrate");
    const data = path.join(root, "data");
    let program: { file: string; args: string[] };
    try {
      mkdirSync(data, { recursive: true, mode: 0o700 });
      const scripts = writeScripts(root);
      if (this.opts.command) program = this.opts.command(scripts, area, mode);
      else {
        const python = (this.opts.python ?? findPython)(env);
        if (!python) {
          this.run = { id, state: "failed", area, mode, startedAt, cause: "tools_missing" };
          return { ...this.run };
        }
        program = {
          file: python,
          args: [
            "-I",
            path.join(scripts, "scripts", "calibrar.py"),
            "analisar",
            "--area",
            area,
            "--modo",
            mode,
            "--quieto",
          ],
        };
      }
    } catch (err) {
      this.run = {
        id,
        state: "failed",
        area,
        mode,
        startedAt,
        message: err instanceof Error ? err.message : String(err),
      };
      return { ...this.run };
    }
    this.run = { id, state: "running", area, mode, startedAt };
    let child: ChildProcess;
    try {
      child = spawn(program.file, program.args, {
        cwd: data,
        env: { ...env, CALIBRAR_MAC_HOME: data },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
    } catch (err) {
      this.run = {
        id,
        state: "failed",
        area,
        mode,
        startedAt,
        message: err instanceof Error ? err.message : String(err),
      };
      return { ...this.run };
    }
    this.child = child;
    const ran = this.run;
    let said = "";
    const keep = (chunk: Buffer) => {
      said = `${said}${chunk.toString("utf8")}`.slice(-4000);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    this.timer = setTimeout(
      () => {
        if (this.child !== child) return;
        this.run = { ...ran, state: "failed", cause: "too_long" };
        this.end();
        killTree(child, "SIGTERM");
      },
      (this.opts.runMs ?? ((m) => CALIBRATION_RUN_MS[m]))(mode),
    );
    this.timer.unref?.();
    const finish = (code: number | null) => {
      if (this.child !== child) return;
      this.end();
      if (code !== 0) {
        const last =
          said
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .at(-1)
            ?.slice(0, 300) ?? "";
        this.run = { ...ran, state: "failed", message: last || `exit code ${code}` };
        this.opts.log(`calibrate: failed: ${this.run.message}`);
        return;
      }
      const result = readResult(path.join(data, "recomendacao.json"));
      this.run = result
        ? { ...ran, state: "done", result }
        : { ...ran, state: "failed", message: "The measurement left no recommendation" };
      this.opts.log(`calibrate: ${this.run.state}`);
    };
    const events = child as unknown as EventEmitter;
    events.on("error", (err: Error) => {
      said = err.message;
      finish(null);
    });
    events.on("close", finish);
    this.opts.log(`calibrate: ${area} ${mode} started`);
    return { ...this.run };
  }

  cancel(): CalibrationRun | null {
    const child = this.child;
    if (child && this.run?.state === "running") {
      this.run = { ...this.run, state: "canceled" };
      this.end();
      killTree(child, "SIGTERM");
    }
    return this.state();
  }

  private end() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.child = null;
  }

  stop() {
    const child = this.child;
    this.end();
    if (child) killTree(child, "SIGTERM");
  }
}

/** A level's limits from the server, checked: whole numbers within the bounds the app's Preferences take. */
function limitsOf(v: unknown): CalibrationLimits | null {
  if (!v || typeof v !== "object") return null;
  const { maxConcurrentTasks: tasks, brainMaxProcesses: brains } = v as Record<string, unknown>;
  const whole = (n: unknown, max: number): n is number =>
    typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= max;
  return whole(tasks, 20) && whole(brains, 10) ? { maxConcurrentTasks: tasks, brainMaxProcesses: brains } : null;
}
