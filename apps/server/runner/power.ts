import { type ChildProcess, execFile as runnerExecFile, spawn as runnerSpawn } from "./spawn";

/** True when `pmset -g batt` reports AC power ("Now drawing from 'AC Power'"). */
export function isOnAcPower(pmsetOutput: string): boolean {
  return /AC Power/i.test(pmsetOutput);
}

export interface AcCaffeinateChild {
  killed?: boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
  unref?: () => void;
  on?: (event: "exit" | "error", listener: (...args: unknown[]) => void) => unknown;
}

export interface AcCaffeinateOptions {
  platform?: NodeJS.Platform;
  /** False (tests): never spawns `caffeinate`. */
  allowed?: boolean;
  /** Reads current power source (default: `pmset -g batt`). */
  readPower?: () => Promise<boolean>;
  /** Spawns `caffeinate -i -w <pid>`. */
  spawn?: (pid: number) => AcCaffeinateChild | null;
  pollMs?: number;
  log?: (line: string) => void;
}

function defaultReadPower(): Promise<boolean> {
  return new Promise((resolve) => {
    runnerExecFile("pmset", ["-g", "batt"], { timeout: 3000 }, (err, stdout) => {
      if (err) return resolve(false);
      resolve(isOnAcPower(String(stdout)));
    });
  });
}

function defaultSpawn(pid: number): ChildProcess | null {
  try {
    const child = runnerSpawn("caffeinate", ["-i", "-w", String(pid)], {
      stdio: "ignore",
      detached: false,
    });
    child.unref();
    return child;
  } catch {
    return null;
  }
}

/**
 * Optional macOS idle-sleep prevention while on AC power (docs/adr/doug-0100-vps-to-mac-direct-bridge.md).
 * Keeps `caffeinate -i -w <pid>` alive only while enabled and drawing from AC power; releases it
 * immediately when switched to battery or disabled, so battery life is never drained unexpectedly.
 */
export class AcCaffeinate {
  private readonly platform: NodeJS.Platform;
  private readonly allowed: boolean;
  private readonly readPower: () => Promise<boolean>;
  private readonly spawnCaffeinate: (pid: number) => AcCaffeinateChild | null;
  private readonly pollMs: number;
  private readonly log: ((line: string) => void) | undefined;
  private enabled = false;
  private child: AcCaffeinateChild | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inflight: Promise<boolean> | null = null;

  constructor(opts: AcCaffeinateOptions = {}) {
    this.platform = opts.platform ?? process.platform;
    this.allowed = opts.allowed !== false;
    this.readPower = opts.readPower ?? defaultReadPower;
    this.spawnCaffeinate = opts.spawn ?? defaultSpawn;
    this.pollMs = opts.pollMs ?? 30_000;
    this.log = opts.log;
  }

  get active(): boolean {
    return this.child !== null;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(on: boolean): void {
    if (this.enabled === on) return;
    this.enabled = on;
    if (!on) {
      this.clearTimer();
      this.release();
      return;
    }
    if (this.platform !== "darwin" || !this.allowed) return;
    void this.checkNow();
    if (!this.timer) {
      this.timer = setInterval(() => void this.checkNow(), this.pollMs);
      this.timer.unref?.();
    }
  }

  async checkNow(): Promise<boolean> {
    if (!this.enabled || this.platform !== "darwin" || !this.allowed) {
      this.release();
      return false;
    }
    if (this.inflight) return this.inflight;
    const run = (async () => {
      try {
        const onAc = await this.readPower().catch(() => false);
        if (!this.enabled) {
          this.release();
          return false;
        }
        if (onAc) this.hold();
        else this.release();
        return this.active;
      } finally {
        this.inflight = null;
      }
    })();
    this.inflight = run;
    return run;
  }

  stop(): void {
    this.enabled = false;
    this.clearTimer();
    this.release();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private hold(): void {
    if (this.child) return;
    const proc = this.spawnCaffeinate(process.pid);
    if (!proc) return;
    this.child = proc;
    proc.on?.("exit", () => {
      if (this.child === proc) this.child = null;
    });
    proc.on?.("error", () => {
      if (this.child === proc) this.child = null;
    });
    this.log?.("keep-awake on AC power active (caffeinate -i)");
  }

  private release(): void {
    const proc = this.child;
    if (!proc) return;
    this.child = null;
    try {
      proc.kill("SIGTERM");
    } catch {
      // already exited
    }
    this.log?.("keep-awake on AC power released");
  }
}
