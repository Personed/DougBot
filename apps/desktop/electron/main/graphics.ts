/**
 * How this computer draws the app's windows: for the site (`renderer` and `system` in `window.__agentesDesktop`, which
 * calm its styles on the CPU and tag its error reports) and for the person to copy (Preferences › Updates, `app_info`).
 * Anonymous facts only: never a host name, a user or a path.
 *
 * On Linux the person chooses it (Compatibility mode in Preferences › General, on unless turned off): on, Chromium
 * draws without the graphics card (`app.disableHardwareAcceleration()`); off, with it. The choice is read before
 * anything starts (`choose`, before the app is ready: Chromium reads it once). An opening with the graphics card whose
 * page arrived from its server and never painted turns it back on for the next one, so a black window is never more
 * than one opening away from a window. Without painting anything, `--compatibility-mode` turns it on too (and reopens an
 * app already running). A server older than the site's `page_ready` never clears the opening's marker: with the switch
 * off, every other opening there falls back.
 *
 * The same decision as the Tauri shell's (`graphics.rs`), the person's own variable included: `TALOS_DISABLE_GPU`
 * ("0" draws with the graphics card, anything else without) beats everything else.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { api } from "./api";
import { setSystemFacts } from "./boot-info";
import { appConfigDir, isLinux, osName } from "./paths";
import { appVersion } from "./version";

/** The person's own switch, which always wins. */
export const OWN_VAR = "TALOS_DISABLE_GPU";
/** The Compatibility mode switch, in the app's config folder: "off", or anything else (none at all too) for on. */
export const COMPAT_FILE = "compatibility-mode";
/** Turns Compatibility mode on from a terminal, for a window too black to reach Preferences. */
export const COMPAT_ARG = "--compatibility-mode";
/** Set once `COMPAT_ARG` was taken: a reopened app keeps its arguments, and must not undo a later switch off. */
export const ARG_TAKEN_VAR = "AGENTES_DESKTOP_COMPAT_ARG_TAKEN";
/** The opening's marker (cover.ts `PENDING_FILE`) on the graphics card until its page arrives from its server, then `GPU_LOADED`: only that one falls back when it never painted. */
export const PENDING_FILE = "page-pending";
export const GPU_LOADING = "gpu-loading";
export const GPU_LOADED = "gpu";

/** Why this opening draws the way it does. */
export type Why = "chosen" | "fallback" | "own variable";

/** What `decide` answers: without the graphics card (`cpu`), and why. */
export interface Decision {
  cpu: boolean;
  why: Why;
}

let decided: Decision = { cpu: false, why: "chosen" };
/** The fallback is said once, by the first Preferences that asks (`compat_get`). */
let fellBackUnsaid = false;

/** This opening fell back to drawing without the graphics card (`choose`). */
export const fellBack = (): boolean => decided.why === "fallback";

/**
 * The switch's state from its file's text: only "off" is off. On by default, since a graphics card's driver that
 * leaves the window blank (NVIDIA's, virtual machines, many AppImage setups) is the one thing a person can't see why
 * is wrong.
 */
export const compatOn = (text: string | null | undefined): boolean => (text?.trim() ?? null) !== "off";

/**
 * How this opening draws (`cpu`: without the graphics card), and why. `own`: the person's own variable, which always
 * wins. `lastUnpainted`: what the last opening that never painted wrote in its marker: only one whose page arrived on
 * the graphics card counts, never one that was offline, found its server down or quit first.
 */
export function decide(own: string | null, compat: boolean, lastUnpainted: string | null): Decision {
  if (own !== null) return { cpu: own !== "0", why: "own variable" };
  if (compat) return { cpu: true, why: "chosen" };
  if (lastUnpainted?.trim() === GPU_LOADED) return { cpu: true, why: "fallback" };
  return { cpu: false, why: "chosen" };
}

/** The opening's marker as it starts (cover.ts `opening`): "cpu", or `GPU_LOADING`; empty outside Linux. */
export function marker(): string {
  if (!isLinux()) return "";
  return renderer() === "cpu" ? "cpu" : GPU_LOADING;
}

/** "cpu" when the window paints every frame in software, "gpu" otherwise. */
export const renderer = (): "gpu" | "cpu" => (decided.cpu ? "cpu" : "gpu");

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/**
 * Before the app is ready (start.ts): reads the switch and the last opening's marker, decides, and tells Chromium.
 * Always honors `DOUGBOT_DISABLE_GPU` on every platform (including Windows/macOS VMs & RDP); automatic Compatibility
 * Mode and blank-paint fallback apply on Linux.
 */
export function choose(args: readonly string[] = process.argv, env: NodeJS.ProcessEnv = process.env): Decision {
  const own = env[OWN_VAR] ?? null;
  if (!isLinux()) {
    if (own !== null) {
      decided = decide(own, false, null);
      if (decided.cpu) api().app.disableHardwareAcceleration();
    }
    return decided;
  }
  const dir = appConfigDir();
  const asked = env[ARG_TAKEN_VAR] === undefined && args.includes(COMPAT_ARG);
  if (asked) {
    try {
      writeCompat(dir, true);
    } catch {
      // The switch can't be written: this opening draws as asked all the same.
    }
    env[ARG_TAKEN_VAR] = "1";
  }
  const compat = asked || compatOn(readText(join(dir, COMPAT_FILE)));
  decided = decide(own, compat, readText(join(dir, PENDING_FILE)));
  if (decided.cpu) api().app.disableHardwareAcceleration();
  return decided;
}

/**
 * Once the app is up, never in a second launch on its way to the running one: an opening that fell back keeps
 * Compatibility mode on, and Preferences says so once. True when it did; a switch that couldn't be written back on is
 * not claimed to be.
 */
export function fallBack(): boolean {
  let written = false;
  if (fellBack()) {
    try {
      writeCompat(appConfigDir(), true);
      written = true;
    } catch {
      written = false;
    }
  }
  if (written) fellBackUnsaid = true;
  return written;
}

export function writeCompat(dir: string, on: boolean): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, COMPAT_FILE), on ? "on" : "off");
}

export interface Compat {
  on: boolean;
  /** This opening fell back, not said yet: true for the first ask only. */
  fellBack: boolean;
  /** The person's own variable was there when the app started: it decides, `on` says what it does, and the switch can't change it. */
  own: boolean;
}

/** Preferences › General: Compatibility mode as it will be at the next opening. */
export function compatGet(env: NodeJS.ProcessEnv = process.env): Compat {
  const said = fellBackUnsaid;
  fellBackUnsaid = false;
  if (decided.why === "own variable") {
    const own = env[OWN_VAR];
    return { on: own !== undefined && own !== "0", fellBack: said, own: true };
  }
  return { on: compatOn(readText(join(appConfigDir(), COMPAT_FILE))), fellBack: said, own: false };
}

/** Preferences › General: Compatibility mode for the next opening (Chromium reads it only when the app starts). */
export function compatSet(on: boolean): void {
  writeCompat(appConfigDir(), on);
}

// ───────────────────────────── the line people copy ─────────────────────────────

/** What a Linux computer says about how it draws. */
export interface System {
  distro: string;
  /** "wayland (GNOME)", "x11 (KDE)". */
  session: string;
  /** The engine: "Chromium 140.0.7339.0". */
  chromium: string;
  /** Each graphics card by maker, with its kernel driver: "Intel (i915)", "AMD (amdgpu) + NVIDIA (nvidia)". */
  gpu: string;
  renderer: "gpu" | "cpu";
  /** Why it draws that way: "chosen", "fallback" or "own variable". */
  renderer_why: Why;
  /** "AppImage", or "package" (a deb, or anything else that put the app on this computer). */
  bundle: "AppImage" | "package";
}

/** "Ubuntu 26.04 LTS · wayland (GNOME) · Chromium 140.0 · Intel (i915) · CPU (chosen) · AppImage". */
export function systemLine(system: System): string {
  const renderer = `${system.renderer.toUpperCase()} (${system.renderer_why})`;
  const chromium = system.chromium ? `Chromium ${system.chromium}` : "";
  return [system.distro, system.session, chromium, system.gpu, renderer, system.bundle]
    .filter((part) => part !== "")
    .join(" · ");
}

/** The line people copy on every system: the app's version and the system's, and on Linux how it draws. "TALOS 0.8.9 · macOS 15.1". */
export function detailsLine(version: string, os: string, systemVersion: string | null, linux: System | null): string {
  const name = os === "macos" ? "macOS" : os === "windows" ? "Windows" : os === "linux" ? "Linux" : os;
  const system = systemVersion ? `${name} ${systemVersion}` : name;
  let line = `TALOS ${version} · ${system}`;
  const extra = linux ? systemLine(linux) : "";
  if (extra) line += ` · ${extra}`;
  return line;
}

export function distroOf(osRelease: string): string {
  for (const line of osRelease.split("\n")) {
    if (line.startsWith("PRETTY_NAME="))
      return line
        .slice("PRETTY_NAME=".length)
        .trim()
        .replace(/^"+|"+$/g, "");
  }
  return "";
}

export function sessionOf(kind: string, desktop: string): string {
  if (kind && desktop) return `${kind} (${desktop})`;
  return kind || desktop;
}

export function gpuOf(vendor: string, driver: string): string {
  const v = vendor.trim();
  const maker = v === "0x8086" ? "Intel" : v === "0x1002" ? "AMD" : v === "0x10de" ? "NVIDIA" : v;
  if (maker && driver) return `${maker} (${driver})`;
  return maker || driver;
}

/** The graphics cards the kernel shows (`/sys/class/drm/cardN`, never its connectors `cardN-HDMI-A-1`). */
export function gpus(root = "/sys/class/drm"): string {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return "";
  }
  const cards = names
    .filter((name) => /^card\d+$/.test(name))
    .sort()
    .map((name) => {
      const device = join(root, name, "device");
      const vendor = readText(join(device, "vendor")) ?? "";
      let driver = "";
      try {
        driver = basename(readlinkSync(join(device, "driver")));
      } catch {
        driver = "";
      }
      return gpuOf(vendor, driver);
    });
  return cards.filter((gpu) => gpu !== "").join(" + ");
}

/** Linux's anonymous facts for the page's error reports and the line people copy; null elsewhere. */
export function system(env: NodeJS.ProcessEnv = process.env): System | null {
  if (!isLinux()) return null;
  return {
    distro: existsSync("/etc/os-release") ? distroOf(readText("/etc/os-release") ?? "") : "",
    session: sessionOf(env.XDG_SESSION_TYPE ?? "", env.XDG_CURRENT_DESKTOP ?? ""),
    chromium: process.versions.chrome ?? "",
    gpu: gpus(),
    renderer: renderer(),
    renderer_why: decided.why,
    bundle: env.APPIMAGE ? "AppImage" : "package",
  };
}

/** The Mac's version, read once when first asked (`15.1`): the page's window and Copy details name it. */
let macVersion: { value: string | null } | null = null;

/** Keeps a version some other caller already read (`app_info` asks for it too), so the details line names it without a second read. The first one read stays. */
export function rememberMacVersion(value: string | null): void {
  if (macVersion?.value) return;
  macVersion = { value };
}

async function systemVersionOnce(): Promise<string | null> {
  if (macVersion) return macVersion.value;
  const { systemVersion } = await import("./mac-native");
  const read = systemVersion();
  rememberMacVersion(read);
  return read;
}

/** This app's details line, as `detailsLine` says it (the system's version is read once, off the start's path). */
export function details(): string {
  return detailsLine(appVersion(), osName(), macVersion?.value ?? null, system());
}

/** Reads what the details line needs that costs a call (the Mac's version), and tells the boot facts about Linux. Off the critical path. */
export async function warmDetails(): Promise<void> {
  await systemVersionOnce().catch(() => null);
}

/** The facts the main window's page reads at once: Linux's, kept in memory (`boot-info.ts`). */
export function publishFacts(): void {
  const facts = system();
  setSystemFacts(facts ? (facts as unknown as Record<string, string>) : null, renderer());
}

/** For tests: forgets what was decided. */
export function resetGraphics(): void {
  decided = { cpu: false, why: "chosen" };
  fellBackUnsaid = false;
  macVersion = null;
}

/** For tests: sets what was decided. */
export function setDecision(next: Decision): void {
  decided = next;
}
