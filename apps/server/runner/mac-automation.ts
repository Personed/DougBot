import type { EventEmitter } from "node:events";
import { MAC_AUTOMATION_LIMITS, type MachineReplies } from "@talos/adapters/machine-protocol";
import { redactCommon } from "@talos/adapters/redact";
import { RunnerError } from "./errors";
import { spawn as runnerSpawn } from "./spawn";

export interface MacExecOptions {
  stdin?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface MacExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type MacExecFn = (file: string, args: string[], opts: MacExecOptions) => Promise<MacExecResult>;

export interface MacAutomationOptions {
  platform?: NodeJS.Platform;
  exec?: MacExecFn;
}

function defaultExec(file: string, args: string[], opts: MacExecOptions): Promise<MacExecResult> {
  return new Promise((resolve, reject) => {
    const child = runnerSpawn(file, args, { stdio: ["pipe", "pipe", "pipe"] });
    const events = child as unknown as EventEmitter;
    const maxBytes = MAC_AUTOMATION_LIMITS.clipboard * 2;
    let outLen = 0;
    let errLen = 0;
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let timedOut = false;
    let settled = false;

    const finish = (res: MacExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(res);
    };

    const kill = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // already exited
      }
    };

    const onAbort = () => kill();
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (outLen < maxBytes) {
        const take = chunk.subarray(0, maxBytes - outLen);
        outChunks.push(take);
        outLen += take.byteLength;
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (errLen < maxBytes) {
        const take = chunk.subarray(0, maxBytes - errLen);
        errChunks.push(take);
        errLen += take.byteLength;
      }
    });

    events.on("error", (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      reject(err);
    });

    events.on("close", (code: number | null) => {
      finish({
        exitCode: code ?? (timedOut ? 124 : 1),
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
        timedOut,
      });
    });

    if (opts.stdin !== undefined) {
      child.stdin?.end(opts.stdin, "utf8");
    } else {
      child.stdin?.end();
    }
  });
}

function cleanName(raw: unknown, field: string, max: number): string {
  if (typeof raw !== "string") throw new RunnerError("bad_request", `${field} is required`);
  const s = raw.trim();
  if (!s || s.length > max || s.includes("\0") || /[\r\n]/.test(s)) {
    throw new RunnerError("bad_request", `${field} is invalid`);
  }
  if (s.startsWith("-")) throw new RunnerError("bad_request", `${field} cannot start with '-'`);
  return s;
}

function clampTimeoutMs(raw: unknown, fallbackSeconds = 30): number {
  const s = typeof raw === "number" && Number.isFinite(raw) ? raw : fallbackSeconds;
  return Math.max(1, Math.min(MAC_AUTOMATION_LIMITS.maxTimeoutSeconds, Math.round(s))) * 1000;
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n[... truncated ...]` : text;
}

/**
 * Native macOS automation ops (docs/adr/doug-0100-vps-to-mac-direct-bridge.md):
 * `mac.open_app`, `mac.run_shortcut`, `mac.applescript`, `mac.clipboard_read`, `mac.clipboard_write`.
 * Strictly darwin-only, zero shell interpolation (`spawn` with argv array), bounded inputs/outputs.
 */
export class MacAutomationRunner {
  private readonly platform: NodeJS.Platform;
  private readonly exec: MacExecFn;

  constructor(opts: MacAutomationOptions = {}) {
    this.platform = opts.platform ?? process.platform;
    this.exec = opts.exec ?? defaultExec;
  }

  private assertDarwin() {
    if (this.platform !== "darwin") {
      throw new RunnerError("unsupported", "macOS automation is only available on macOS.");
    }
  }

  async openApp(
    req: { app: string; urlOrFile?: string },
    signal?: AbortSignal,
  ): Promise<MachineReplies["mac.open_app"]> {
    this.assertDarwin();
    const app = cleanName(req.app, "app", MAC_AUTOMATION_LIMITS.app);
    const args = ["-a", app];
    if (req.urlOrFile !== undefined && req.urlOrFile !== "") {
      const target = cleanName(req.urlOrFile, "urlOrFile", MAC_AUTOMATION_LIMITS.urlOrFile);
      args.push(target);
    }
    const r = await this.exec("/usr/bin/open", args, { timeoutMs: 15_000, signal });
    if (r.timedOut) throw new RunnerError("internal", `Opening ${app} timed out.`);
    if (r.exitCode !== 0) {
      throw new RunnerError("not_found", redactCommon(r.stderr.trim() || `Could not open app "${app}".`));
    }
    return { opened: true, app };
  }

  async runShortcut(
    req: { name: string; input?: string; timeoutSeconds?: number },
    signal?: AbortSignal,
  ): Promise<MachineReplies["mac.run_shortcut"]> {
    this.assertDarwin();
    const name = cleanName(req.name, "name", MAC_AUTOMATION_LIMITS.shortcut);
    if (req.input !== undefined && typeof req.input !== "string") {
      throw new RunnerError("bad_request", "input must be a string");
    }
    if (typeof req.input === "string" && req.input.length > MAC_AUTOMATION_LIMITS.input) {
      throw new RunnerError("too_large", `Shortcut input exceeds ${MAC_AUTOMATION_LIMITS.input} characters.`);
    }
    const timeoutMs = clampTimeoutMs(req.timeoutSeconds, 30);
    const r = await this.exec("/usr/bin/shortcuts", ["run", name], {
      ...(req.input !== undefined ? { stdin: req.input } : {}),
      timeoutMs,
      signal,
    });
    if (r.timedOut) throw new RunnerError("internal", `Shortcut "${name}" timed out.`);
    if (r.exitCode !== 0) {
      throw new RunnerError(
        "internal",
        redactCommon(r.stderr.trim() || `Shortcut "${name}" failed (exit ${r.exitCode}).`),
      );
    }
    return { output: cut(redactCommon(r.stdout), MAC_AUTOMATION_LIMITS.output) };
  }

  async applescript(
    req: { app: string; script: string; timeoutSeconds?: number },
    signal?: AbortSignal,
  ): Promise<MachineReplies["mac.applescript"]> {
    this.assertDarwin();
    cleanName(req.app, "app", MAC_AUTOMATION_LIMITS.app);
    if (typeof req.script !== "string" || !req.script.trim()) {
      throw new RunnerError("bad_request", "script is required");
    }
    if (req.script.includes("\0")) {
      throw new RunnerError("bad_request", "script contains NUL bytes");
    }
    if (req.script.length > MAC_AUTOMATION_LIMITS.script) {
      throw new RunnerError("too_large", `AppleScript exceeds ${MAC_AUTOMATION_LIMITS.script} characters.`);
    }
    const timeoutMs = clampTimeoutMs(req.timeoutSeconds, 30);
    // Piped via stdin (`-`) so script contents never appear in process arguments.
    const r = await this.exec("/usr/bin/osascript", ["-"], {
      stdin: req.script,
      timeoutMs,
      signal,
    });
    if (r.timedOut) throw new RunnerError("internal", "AppleScript execution timed out.");
    if (r.exitCode !== 0) {
      const msg = redactCommon(r.stderr.trim() || `osascript failed (exit ${r.exitCode}).`);
      const denied = /not authorized|(-1743)|AppleEvent/i.test(msg);
      throw new RunnerError(
        denied ? "not_allowed" : "internal",
        denied ? `${msg} Allow Automation in System Settings › Privacy & Security › Automation.` : msg,
      );
    }
    const stderr = redactCommon(r.stderr.trim());
    return {
      output: cut(redactCommon(r.stdout), MAC_AUTOMATION_LIMITS.output),
      ...(stderr ? { stderr: cut(stderr, 4000) } : {}),
    };
  }

  async clipboardRead(signal?: AbortSignal): Promise<MachineReplies["mac.clipboard_read"]> {
    this.assertDarwin();
    const r = await this.exec("/usr/bin/pbpaste", [], { timeoutMs: 5_000, signal });
    if (r.timedOut) throw new RunnerError("internal", "Reading clipboard timed out.");
    if (r.exitCode !== 0) {
      throw new RunnerError("internal", redactCommon(r.stderr.trim() || "Could not read clipboard."));
    }
    const truncated = r.stdout.length > MAC_AUTOMATION_LIMITS.clipboard;
    return {
      text: truncated ? r.stdout.slice(0, MAC_AUTOMATION_LIMITS.clipboard) : r.stdout,
      ...(truncated ? { truncated: true } : {}),
    };
  }

  async clipboardWrite(req: { text: string }, signal?: AbortSignal): Promise<MachineReplies["mac.clipboard_write"]> {
    this.assertDarwin();
    if (typeof req.text !== "string") throw new RunnerError("bad_request", "text must be a string");
    if (req.text.length > MAC_AUTOMATION_LIMITS.clipboard) {
      throw new RunnerError("too_large", `Clipboard text exceeds ${MAC_AUTOMATION_LIMITS.clipboard} characters.`);
    }
    const r = await this.exec("/usr/bin/pbcopy", [], { stdin: req.text, timeoutMs: 5_000, signal });
    if (r.timedOut) throw new RunnerError("internal", "Writing clipboard timed out.");
    if (r.exitCode !== 0) {
      throw new RunnerError("internal", redactCommon(r.stderr.trim() || "Could not write clipboard."));
    }
    return { bytes: Buffer.byteLength(req.text, "utf8") };
  }
}
