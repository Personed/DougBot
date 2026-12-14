import type { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  type AgentScope,
  DESKTOP_LIMITS,
  type DesktopAction,
  type DesktopLookReply,
  type DesktopPoint,
  type DesktopRegion,
  type MachineReplies,
  type RunnerDesktopUseInfo,
} from "@talos/adapters/machine-protocol";
import { RunnerError } from "./errors";
import { type ChildProcessWithoutNullStreams, spawn as runnerSpawn, spawnSync as runnerSpawnSync } from "./spawn";

export interface MacAxNode {
  role: string;
  name: string;
  value?: string;
  depth: number;
  enabled?: boolean;
  focused?: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
}

export interface MacLookRaw {
  app: string;
  title: string;
  isDialog?: boolean;
  screen: { width: number; height: number };
  nodes: MacAxNode[];
  idleSeconds?: number;
}

export interface MacDesktopHelper {
  check(): Promise<{ accessibility: boolean; screen: boolean; screenSize: { width: number; height: number } }>;
  idleSeconds(): Promise<number>;
  look(): Promise<MacLookRaw>;
  act(cmd: Record<string, unknown>): Promise<void>;
  capture(region?: DesktopRegion): Promise<{ data: string; width: number; height: number }>;
  apps(): Promise<{ id: string; name: string }[]>;
  close(): void;
}

export interface MacDesktopSession {
  active: boolean;
  agentId: string;
  agentName: string;
  startedAt: string;
}

export interface MacDesktopOptions {
  platform?: NodeJS.Platform;
  /** Override helper (used in unit tests without macOS / Swift). */
  helper?: MacDesktopHelper;
  /** Override availability probe (tests). */
  available?: () => RunnerDesktopUseInfo;
  /** Clock override (tests). */
  now?: () => number;
  /** Idle timeout after which an unused session automatically releases the screen lock (default 5 min). */
  sessionIdleMs?: number;
  /** Called when the active macOS desktop session starts or stops (drives Notch indicator). */
  onSessionChange?: (session: MacDesktopSession | null) => void;
  log?: (line: string) => void;
}

/** Normalized AX role → ScreenSurface role compatible with `packages/engine/src/screen/observation.ts`. */
const AX_ROLES: Record<string, string> = {
  AXButton: "button",
  AXCheckBox: "checkbox",
  AXRadioButton: "radio",
  AXTextField: "textbox",
  AXTextArea: "textbox",
  AXSearchField: "searchbox",
  AXStaticText: "text",
  AXLink: "link",
  AXMenuItem: "menuitem",
  AXMenuButton: "button",
  AXPopUpButton: "combobox",
  AXComboBox: "combobox",
  AXTab: "tab",
  AXWindow: "window",
  AXSheet: "dialog",
  AXRow: "row",
  AXCell: "cell",
  AXOutline: "tree",
  AXList: "list",
  AXSlider: "slider",
};

const INTERACTIVE_ROLES = new Set([
  "button",
  "checkbox",
  "radio",
  "textbox",
  "searchbox",
  "link",
  "menuitem",
  "combobox",
  "tab",
  "slider",
  "row",
  "cell",
]);

/** Session-ending targets refused even during an approved Mac Computer Use session. */
const SESSION_ENDING = new Set([
  "log out",
  "logout",
  "shut down",
  "shutdown",
  "restart",
  "reboot",
  "sleep",
  "lock screen",
  "switch user",
  "sair",
  "encerrar sessao",
  "desligar",
  "reiniciar",
  "repouso",
  "bloquear tela",
  "trocar usuario",
]);

const SESSION_KEYS = new Set(["ctrl+cmd+q", "cmd+ctrl+q", "cmd+opt+eject", "ctrl+shift+eject", "ctrl+opt+cmd+eject"]);

const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.…]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

const mapRole = (axRole: string) => AX_ROLES[axRole] ?? axRole.replace(/^AX/i, "").toLowerCase();

/** Formats raw AX nodes into `[ref=eN]` lines compatible with `observeSnapshot` (`packages/engine/src/screen/observation.ts`). */
export function formatMacLook(
  raw: MacLookRaw,
  nextRef: () => string,
): {
  reply: DesktopLookReply;
  boxes: Map<string, { role: string; name: string; x: number; y: number; width: number; height: number }>;
} {
  const refs: Record<string, { role: string; name: string }> = {};
  const boxes = new Map<string, { role: string; name: string; x: number; y: number; width: number; height: number }>();
  const lines: string[] = [];

  for (const node of raw.nodes) {
    const role = mapRole(node.role);
    const name = node.name.replace(/\s+/g, " ").trim();
    const value = node.value?.replace(/\s+/g, " ").trim() ?? "";
    const interactive = INTERACTIVE_ROLES.has(role);
    if (!interactive && !name && !value) continue;
    const indent = "  ".repeat(Math.min(6, Math.max(0, node.depth)));
    let refTag = "";
    if (interactive && node.bounds && node.bounds.width > 0 && node.bounds.height > 0) {
      const ref = nextRef();
      refs[ref] = { role, name };
      boxes.set(ref, { role, name, ...node.bounds });
      refTag = ` [ref=${ref}]`;
    }
    const label = name ? ` "${name.replace(/"/g, '\\"')}"` : "";
    const attrs: string[] = [];
    if (node.focused) attrs.push("focused");
    if (node.enabled === false) attrs.push("disabled");
    const attrText = attrs.length ? ` (${attrs.join(", ")})` : "";
    const valText = value && value !== name ? `: ${value}` : "";
    lines.push(`${indent}- ${role}${label}${refTag}${attrText}${valText}`);
  }

  const appSlug = raw.app.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "desktop";
  return {
    reply: {
      snapshot: lines.join("\n"),
      refs,
      address: `desktop://${appSlug}/${raw.isDialog ? "dialog" : "main"}`,
      title: raw.title,
      screen: raw.screen,
    },
    boxes,
  };
}

/** Spawns `swift mac-desktop-helper.swift` on macOS as a long-lived JSON-lines helper. */
class SwiftMacHelper implements MacDesktopHelper {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private waiters: ((line: string) => void)[] = [];

  constructor(private readonly scriptPath: string) {}

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.proc && !this.proc.killed) return this.proc;
    const proc = runnerSpawn("/usr/bin/swift", [this.scriptPath], { stdio: ["pipe", "pipe", "pipe"] });
    const rl = createInterface({ input: proc.stdout });
    (rl as unknown as EventEmitter).on("line", (line: string) => {
      const next = this.waiters.shift();
      next?.(line);
    });
    (proc as unknown as EventEmitter).on("exit", () => {
      if (this.proc === proc) this.proc = null;
      while (this.waiters.length > 0) {
        this.waiters.shift()?.(
          JSON.stringify({ ok: false, error: "macOS helper exited", code: "desktop_unavailable" }),
        );
      }
    });
    this.proc = proc;
    return proc;
  }

  private call<T>(payload: Record<string, unknown>, timeoutMs = 20_000): Promise<T> {
    const run = async (): Promise<T> => {
      const proc = this.ensure();
      const line = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new RunnerError("internal", "macOS desktop helper timed out."));
        }, timeoutMs);
        this.waiters.push((raw) => {
          clearTimeout(timer);
          resolve(raw);
        });
        proc.stdin.write(`${JSON.stringify(payload)}\n`);
      });
      const parsed = JSON.parse(line) as { ok: boolean; data?: T; error?: string; code?: string };
      if (!parsed.ok) {
        const code =
          parsed.code === "not_allowed" || parsed.code === "bad_request" || parsed.code === "desktop_unavailable"
            ? parsed.code
            : "desktop_unavailable";
        throw new RunnerError(code, parsed.error || "macOS desktop helper failed.");
      }
      return parsed.data as T;
    };
    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  check() {
    return this.call<{ accessibility: boolean; screen: boolean; screenSize: { width: number; height: number } }>({
      cmd: "check",
    });
  }

  async idleSeconds() {
    const r = await this.call<{ idleSeconds: number }>({ cmd: "idle" }, 5000);
    return typeof r.idleSeconds === "number" ? r.idleSeconds : 9999;
  }

  look() {
    return this.call<MacLookRaw>({ cmd: "look" });
  }

  async act(cmd: Record<string, unknown>) {
    await this.call({ cmd: "act", ...cmd });
  }

  capture(region?: DesktopRegion) {
    return this.call<{ data: string; width: number; height: number }>({
      cmd: "capture",
      ...(region ? { region } : {}),
    });
  }

  async apps() {
    const r = await this.call<{ apps: { id: string; name: string }[] }>({ cmd: "apps" });
    return r.apps ?? [];
  }

  close() {
    if (this.proc) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.proc = null;
    }
  }
}

/**
 * Native macOS Computer Use manager (docs/adr/doug-0100-vps-to-mac-direct-bridge.md, ADR 0031 §7).
 * Implements `desktop.look`, `desktop.act`, `desktop.capture`, `desktop.apps` over native macOS
 * Accessibility + CoreGraphics + screencapture without Xvnc/XFCE.
 *
 * Guardrails:
 * - Single controller lock (`desktop_busy` for competing agents).
 * - Immediate pause on physical user input (`user_interrupted`).
 * - Instant stop via Desktop App Notch (`stopSession`).
 * - Refuses session-ending UI actions and shortcuts.
 */
export class MacDesktopManager {
  private readonly platform: NodeJS.Platform;
  private readonly now: () => number;
  private readonly sessionIdleMs: number;
  private readonly onSessionChange?: (session: MacDesktopSession | null) => void;
  private readonly log?: (line: string) => void;
  private helper: MacDesktopHelper | null;
  private readonly availableOverride?: () => RunnerDesktopUseInfo;
  private refCounter = 0;
  private lastBoxes = new Map<
    string,
    { role: string; name: string; x: number; y: number; width: number; height: number }
  >();
  private session: {
    agentId: string;
    agentName: string;
    startedAt: string;
    lastActiveAt: number;
    lastInputAt: number | null;
  } | null = null;
  private stoppedByUser = false;

  constructor(opts: MacDesktopOptions = {}) {
    this.platform = opts.platform ?? process.platform;
    this.now = opts.now ?? Date.now;
    this.sessionIdleMs = opts.sessionIdleMs ?? 5 * 60_000;
    this.onSessionChange = opts.onSessionChange;
    this.log = opts.log;
    this.helper = opts.helper ?? null;
    this.availableOverride = opts.available;
  }

  get activeSession(): MacDesktopSession | null {
    if (!this.session) return null;
    if (this.now() - this.session.lastActiveAt > this.sessionIdleMs) {
      this.clearSession();
      return null;
    }
    return {
      active: true,
      agentId: this.session.agentId,
      agentName: this.session.agentName,
      startedAt: this.session.startedAt,
    };
  }

  info(): RunnerDesktopUseInfo {
    if (this.availableOverride) return this.availableOverride();
    if (this.platform !== "darwin") {
      return { available: false, reason: "Native macOS Computer Use is only available on macOS." };
    }
    if (this.helper) return { available: true };
    const helperPath = path.join(import.meta.dir, "mac-desktop-helper.swift");
    if (!existsSync(helperPath)) {
      return { available: false, reason: "macOS desktop helper script is missing." };
    }
    const probe = runnerSpawnSync("/usr/bin/swift", ["--version"], { timeout: 3000 });
    if (probe.error || probe.status !== 0) {
      return {
        available: false,
        reason: "Install Xcode Command Line Tools (`xcode-select --install`) for macOS screen control.",
      };
    }
    return { available: true };
  }

  private getHelper(): MacDesktopHelper {
    if (this.platform !== "darwin") {
      throw new RunnerError("desktop_unavailable", "Native macOS Computer Use is only available on macOS.");
    }
    if (this.helper) return this.helper;
    const availability = this.info();
    if (!availability.available) {
      throw new RunnerError("desktop_unavailable", availability.reason ?? "macOS screen control is unavailable.");
    }
    const helperPath = path.join(import.meta.dir, "mac-desktop-helper.swift");
    this.helper = new SwiftMacHelper(helperPath);
    return this.helper;
  }

  private claimSession(agent: AgentScope, allowResume = false) {
    if (this.stoppedByUser && !allowResume) {
      throw new RunnerError(
        "user_interrupted",
        "Paused immediately because the person at this Mac stopped screen control.",
      );
    }
    const active = this.activeSession;
    if (active && active.agentId !== agent.id) {
      throw new RunnerError(
        "desktop_busy",
        `This Mac's screen is currently in use by ${active.agentName || active.agentId}. Try again once they finish.`,
      );
    }
    const nowMs = this.now();
    if (!this.session) {
      this.stoppedByUser = false;
      this.session = {
        agentId: agent.id,
        agentName: agent.name || agent.handle || "Agent",
        startedAt: new Date(nowMs).toISOString(),
        lastActiveAt: nowMs,
        lastInputAt: null,
      };
      this.onSessionChange?.(this.activeSession);
    } else {
      this.session.lastActiveAt = nowMs;
    }
  }

  private clearSession() {
    if (!this.session) return;
    this.session = null;
    this.onSessionChange?.(null);
  }

  /** Stops the active session immediately (called from Desktop App Notch "Parar"). */
  stopSession(): boolean {
    if (!this.session) return false;
    this.stoppedByUser = true;
    this.clearSession();
    this.log?.("macOS Computer Use session stopped by user");
    return true;
  }

  /**
   * The tray's Stop on one agent (`COMPUTER_USE_STOP_PROTOCOL`): this Mac's screen is let go if that agent holds it,
   * and nobody else is held back (unlike `stopSession`, which stops screen control for every agent). Refusing that
   * agent's next commands is the runner's (`ComputerUseStops`).
   */
  release(agentId: string): boolean {
    if (this.session?.agentId !== agentId) return false;
    this.clearSession();
    this.log?.("macOS Computer Use released for one agent by the person");
    return true;
  }

  stopInput(_agentId: string) {
    this.stopSession();
  }

  stopAll() {
    this.clearSession();
    this.helper?.close();
  }

  private async checkPhysicalInterruption(helper: MacDesktopHelper) {
    if (this.stoppedByUser) {
      throw new RunnerError(
        "user_interrupted",
        "Paused immediately because the person at this Mac stopped screen control.",
      );
    }
    if (!this.session || this.session.lastInputAt === null) return;
    const elapsedSec = (this.now() - this.session.lastInputAt) / 1000;
    // Wait a small grace margin (0.3s) beyond our own synthetic CGEvent before checking physical idle time.
    if (elapsedSec <= 0.3) return;
    const idleSec = await helper.idleSeconds().catch(() => 9999);
    // If physical HID idle time is strictly shorter than time since our last synthetic input, the human touched mouse/keyboard!
    if (idleSec < elapsedSec - 0.15) {
      this.stoppedByUser = true;
      this.clearSession();
      this.log?.(
        `macOS Computer Use paused: physical input detected (idle ${idleSec.toFixed(2)}s < elapsed ${elapsedSec.toFixed(2)}s)`,
      );
      throw new RunnerError(
        "user_interrupted",
        "Paused immediately because physical mouse or keyboard input was detected on this Mac.",
      );
    }
  }

  private resolvePoint(at: DesktopPoint): { x: number; y: number; name?: string } {
    if ("x" in at) return { x: Math.round(at.x), y: Math.round(at.y) };
    const box = this.lastBoxes.get(at.ref);
    if (!box) {
      throw new RunnerError("not_found", `Element ${at.ref} is not on the current screen. Read the screen again.`);
    }
    return {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
      name: box.name,
    };
  }

  private checkSessionEnding(action: DesktopAction, targetName?: string) {
    if (targetName && SESSION_ENDING.has(plain(targetName))) {
      throw new RunnerError(
        "not_allowed",
        `Refused "${targetName}": agents may not log out, lock, sleep, or shut down this Mac.`,
      );
    }
    if (action.kind === "press" && SESSION_KEYS.has(action.key.trim().toLowerCase())) {
      throw new RunnerError("not_allowed", `Refused key "${action.key}": agents may not lock or shut down this Mac.`);
    }
  }

  async look(agent: AgentScope): Promise<DesktopLookReply> {
    const helper = this.getHelper();
    this.claimSession(agent, true);
    const raw = await helper.look();
    const { reply, boxes } = formatMacLook(raw, () => `e${++this.refCounter}`);
    this.lastBoxes = boxes;
    return reply;
  }

  async act(agent: AgentScope, action: DesktopAction, settle = true): Promise<MachineReplies["desktop.act"]> {
    const helper = this.getHelper();
    this.claimSession(agent);
    await this.checkPhysicalInterruption(helper);

    let cmd: Record<string, unknown>;
    switch (action.kind) {
      case "click":
      case "double_click":
      case "right_click":
      case "hover":
      case "focus":
      case "check":
      case "uncheck": {
        const pt = this.resolvePoint(action.at);
        this.checkSessionEnding(action, pt.name);
        cmd = {
          kind: action.kind === "focus" || action.kind === "check" || action.kind === "uncheck" ? "click" : action.kind,
          x: pt.x,
          y: pt.y,
        };
        break;
      }
      case "drag": {
        const from = this.resolvePoint(action.from);
        const to = this.resolvePoint(action.to);
        this.checkSessionEnding(action, from.name);
        cmd = { kind: "drag", fromX: from.x, fromY: from.y, toX: to.x, toY: to.y };
        break;
      }
      case "fill":
      case "type": {
        if (action.text.length > DESKTOP_LIMITS.text) {
          throw new RunnerError("bad_request", `Text exceeds ${DESKTOP_LIMITS.text} characters.`);
        }
        const pt = action.at ? this.resolvePoint(action.at) : null;
        this.checkSessionEnding(action, pt?.name);
        cmd = { kind: action.kind, text: action.text, ...(pt ? { x: pt.x, y: pt.y } : {}) };
        break;
      }
      case "press": {
        this.checkSessionEnding(action);
        cmd = { kind: "press", key: action.key };
        break;
      }
      case "scroll": {
        const delta = Math.max(50, Math.min(2000, Math.round(action.pixels)));
        const dy = action.direction === "up" ? delta : action.direction === "down" ? -delta : 0;
        const dx = action.direction === "left" ? delta : action.direction === "right" ? -delta : 0;
        cmd = { kind: "scroll", dx, dy };
        break;
      }
      case "pause":
        cmd = { kind: "pause", ms: Math.min(DESKTOP_LIMITS.pauseMs, Math.max(0, Math.round(action.ms))) };
        break;
      case "launch":
      case "open_file":
        cmd = { kind: action.kind, target: action.kind === "launch" ? action.app : action.path };
        break;
      case "select": {
        const pt = this.resolvePoint(action.at);
        this.checkSessionEnding(action, pt.name);
        cmd = { kind: "click", x: pt.x, y: pt.y, value: action.value };
        break;
      }
    }

    await helper.act(cmd);
    if (this.session) {
      const t = this.now();
      this.session.lastInputAt = t;
      this.session.lastActiveAt = t;
    }

    if (!settle) return {};
    const raw = await helper.look();
    const { reply, boxes } = formatMacLook(raw, () => `e${++this.refCounter}`);
    this.lastBoxes = boxes;
    return { look: reply };
  }

  async capture(agent: AgentScope, region?: DesktopRegion): Promise<MachineReplies["desktop.capture"]> {
    const helper = this.getHelper();
    this.claimSession(agent);
    const shot = await helper.capture(region);
    return {
      data: shot.data,
      width: shot.width,
      height: shot.height,
      screen: { width: shot.width, height: shot.height },
      region: region ?? null,
      marks: [],
    };
  }

  async apps(agent: AgentScope): Promise<MachineReplies["desktop.apps"]> {
    const helper = this.getHelper();
    this.claimSession(agent);
    return { apps: await helper.apps() };
  }
}
