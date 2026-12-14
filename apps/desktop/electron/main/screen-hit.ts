/**
 * Cross-platform screen hit-testing and cropped region screenshot capture for the floating screen pointer.
 *
 * - macOS: reads the Accessibility tree at `(x, y)` directly via `mac-native.ts` (`AXUIElementCopyElementAtPosition`).
 * - Windows: keeps a single persistent PowerShell UIAutomation worker process (stdin `x y ownPid` → stdout JSON line)
 *   so hit-testing runs in ~10-20ms without PowerShell cold-start overhead, with DIP ↔ physical pixel scaling.
 * - Linux: queries AT-SPI2 via a short-lived Python3 helper (falls back to null when unavailable).
 * - Region capture: grabs the display thumbnail via Electron's `desktopCapturer` and crops to the exact box.
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { api } from "./api";
import { isLinux, isMac, isWindows } from "./paths";

const execFileAsync = promisify(execFile);

export interface ScreenHitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenHitTarget {
  app: string;
  bundleId?: string;
  windowTitle?: string;
  role?: string;
  label?: string;
  text?: string;
  selection?: string;
  surroundingText?: string;
  rect: ScreenHitRect;
}

/** Pure crop math: maps a screen-space DIP rect onto a display's captured pixel image, clamped to image bounds. */
export function cropBoxFor(
  rect: ScreenHitRect,
  displayBounds: ScreenHitRect,
  imageSize: { width: number; height: number },
): ScreenHitRect | null {
  if (displayBounds.width <= 0 || displayBounds.height <= 0 || imageSize.width <= 0 || imageSize.height <= 0) {
    return null;
  }
  const scaleX = imageSize.width / displayBounds.width;
  const scaleY = imageSize.height / displayBounds.height;
  const relX = (rect.x - displayBounds.x) * scaleX;
  const relY = (rect.y - displayBounds.y) * scaleY;
  const relW = rect.width * scaleX;
  const relH = rect.height * scaleY;
  const x = Math.max(0, Math.min(imageSize.width - 1, Math.round(relX)));
  const y = Math.max(0, Math.min(imageSize.height - 1, Math.round(relY)));
  const width = Math.max(1, Math.min(imageSize.width - x, Math.round(relW)));
  const height = Math.max(1, Math.min(imageSize.height - y, Math.round(relH)));
  return { x, y, width, height };
}

/** Converts a Windows physical-pixel rect back to Electron DIP coordinates using `scaleFactor`. */
export function physicalRectToDip(rect: ScreenHitRect, scaleFactor: number): ScreenHitRect {
  const s = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  return {
    x: Math.round(rect.x / s),
    y: Math.round(rect.y / s),
    width: Math.max(1, Math.round(rect.width / s)),
    height: Math.max(1, Math.round(rect.height / s)),
  };
}

/** Normalizes a hit-test result into the server's `ScreenRefInput` payload shape. */
export function screenRefFromHit(hit: ScreenHitTarget): {
  app: string;
  bundleId?: string;
  windowTitle?: string;
  role?: string;
  label?: string;
  text?: string;
  selection?: string;
  surroundingText?: string;
  rect: ScreenHitRect;
} {
  return {
    app: hit.app.trim().slice(0, 120) || "Screen",
    ...(hit.bundleId ? { bundleId: hit.bundleId.slice(0, 200) } : {}),
    ...(hit.windowTitle ? { windowTitle: hit.windowTitle.slice(0, 300) } : {}),
    ...(hit.role ? { role: hit.role.slice(0, 80) } : {}),
    ...(hit.label ? { label: hit.label.slice(0, 300) } : {}),
    ...(hit.text ? { text: hit.text.slice(0, 8000) } : {}),
    ...(hit.selection ? { selection: hit.selection.slice(0, 4000) } : {}),
    ...(hit.surroundingText ? { surroundingText: hit.surroundingText.slice(0, 8000) } : {}),
    rect: hit.rect,
  };
}

export const LINUX_HIT_SCRIPT = `
import json, sys
x, y, own_pid = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
except Exception:
    sys.exit(0)

desktop = Atspi.get_desktop(0)
best = None
best_area = 10**12

def walk(node, app_name, win_title, depth):
    global best, best_area
    if depth > 14 or node is None:
        return
    try:
        comp = node.get_component_iface()
        if comp:
            ext = comp.get_extents(Atspi.CoordType.SCREEN)
            if ext.width > 0 and ext.height > 0:
                if x < ext.x or x > ext.x + ext.width or y < ext.y or y > ext.y + ext.height:
                    return
                area = ext.width * ext.height
                if area < best_area:
                    text = ""
                    try:
                        ti = node.get_text_iface()
                        if ti:
                            n = min(ti.get_character_count(), 4000)
                            if n > 0:
                                text = ti.get_text(0, n) or ""
                    except Exception:
                        pass
                    name = (node.get_name() or "").strip()
                    role = (node.get_role_name() or "").strip()
                    if text.strip() or name:
                        best_area = area
                        best = {
                            "app": app_name,
                            "windowTitle": win_title or None,
                            "role": role or None,
                            "label": name or None,
                            "text": (text.strip() or name) or None,
                            "rect": {"x": ext.x, "y": ext.y, "width": ext.width, "height": ext.height},
                        }
        count = node.get_child_count()
        limit = 80
        if comp and count > limit:
            try:
                target = comp.get_accessible_at_point(x, y, Atspi.CoordType.SCREEN)
            except Exception:
                target = None
            if target and target != node:
                previous = best_area
                walk(target, app_name, win_title, depth + 1)
                if best_area < previous:
                    return
        for index in range(min(count, limit)):
            walk(node.get_child_at_index(index), app_name, win_title, depth + 1)
    except Exception:
        return

for i in range(desktop.get_child_count()):
    app = desktop.get_child_at_index(i)
    if not app:
        continue
    try:
        if app.get_process_id() == own_pid:
            continue
        app_name = (app.get_name() or "").strip()
        if not app_name or any(own in app_name.lower() for own in ("talos", "dougbot")):
            continue
        for j in range(min(app.get_child_count(), 20)):
            win = app.get_child_at_index(j)
            if not win:
                continue
            walk(win, app_name, (win.get_name() or "").strip(), 0)
    except Exception:
        continue

if best:
    print(json.dumps(best))
`;

async function hitTestLinux(x: number, y: number, ownPid: number): Promise<ScreenHitTarget | null> {
  try {
    const { stdout } = await execFileAsync(
      "python3",
      ["-I", "-c", LINUX_HIT_SCRIPT, String(Math.round(x)), String(Math.round(y)), String(ownPid)],
      { timeout: 350, maxBuffer: 512 * 1024 },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return null;
    const parsed = JSON.parse(trimmed) as Partial<ScreenHitTarget>;
    if (!parsed.app || !parsed.rect) return null;
    return parsed as ScreenHitTarget;
  } catch {
    return null;
  }
}

/**
 * Persistent PowerShell UIAutomation worker script: loads UIAutomationClient once at startup, then reads
 * `"<physX> <physY> <ownPid>"` lines on stdin and writes one compact JSON line (or `"null"`) per request.
 */
export const WINDOWS_WORKER_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DougWinHit {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  public static IntPtr TopWindowBehind(int x, int y, int ownPid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hwnd, _) => {
      if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return true;
      uint pid = 0;
      GetWindowThreadProcessId(hwnd, out pid);
      if (pid == 0 || (int)pid == ownPid) return true;
      RECT r;
      if (!GetWindowRect(hwnd, out r)) return true;
      if (r.Right - r.Left <= 1 || r.Bottom - r.Top <= 1) return true;
      if (x >= r.Left && x <= r.Right && y >= r.Top && y <= r.Bottom) {
        found = hwnd;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

function Read-ElText($node) {
  if ($null -eq $node) { return $null }
  $vp = $null
  if ($node.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
    if ($vp.Current.Value) { return $vp.Current.Value }
  }
  $tp = $null
  if ($node.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp)) {
    $t = $tp.DocumentRange.GetText(4000)
    if ($t) { return $t }
  }
  if ($node.Current.Name) { return $node.Current.Name }
  return $null
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $trimmed = $line.Trim()
  $parts = $trimmed.Split(' ')
  if ($parts.Length -lt 3) { [Console]::Out.WriteLine('null'); continue }
  $px = [int]$parts[0]; $py = [int]$parts[1]; $ownPid = [int]$parts[2]
  try {
    $el = [System.Windows.Automation.AutomationElement]::FromPoint((New-Object System.Windows.Point($px, $py)))
    if ($null -eq $el -or $el.Current.ProcessId -eq $ownPid -or $el.Current.ProcessId -le 0) {
      $hwnd = [DougWinHit]::TopWindowBehind($px, $py, $ownPid)
      if ($hwnd -eq [IntPtr]::Zero) { [Console]::Out.WriteLine('null'); continue }
      $el = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
      if ($null -eq $el) { [Console]::Out.WriteLine('null'); continue }
      $child = $walker.GetFirstChild($el)
      for ($visited = 0; $null -ne $child -and $visited -lt 128; $visited++) {
        $bounds = $child.Current.BoundingRectangle
        if (!$bounds.IsEmpty -and $bounds.Contains([double]$px, [double]$py)) {
          $el = $child
          $child = $walker.GetFirstChild($el)
        } else {
          $child = $walker.GetNextSibling($child)
        }
      }
    }
    $text = Read-ElText $el
    for ($d = 0; $d -lt 3 -and -not $text; $d++) {
      $p = $walker.GetParent($el)
      if ($null -eq $p) { break }
      $pr = $p.Current.BoundingRectangle
      if ($pr.IsEmpty -or $pr.Width -gt 1400 -or $pr.Height -gt 700) { break }
      $el = $p
      $text = Read-ElText $el
    }
    $cur = $el.Current
    if ($cur.ProcessId -eq $ownPid -or $cur.ProcessId -le 0) { [Console]::Out.WriteLine('null'); continue }
    $rect = $cur.BoundingRectangle
    if ($rect.IsEmpty -or [double]::IsInfinity($rect.Width) -or $rect.Width -le 0 -or $rect.Height -le 0) {
      [Console]::Out.WriteLine('null'); continue
    }
    $proc = Get-Process -Id $cur.ProcessId -ErrorAction SilentlyContinue
    $appName = if ($proc -and $proc.ProcessName) { $proc.ProcessName } else { 'Windows' }
    $parentEl = $walker.GetParent($el)
    $surrounding = if ($parentEl) { Read-ElText $parentEl } else { $null }
    if ($surrounding -eq $text) { $surrounding = $null }
    $obj = @{
      app = $appName
      windowTitle = if ($proc) { $proc.MainWindowTitle } else { $null }
      role = $cur.ControlType.ProgrammaticName
      label = $cur.Name
      text = if ($text) { $text } else { $cur.Name }
      surroundingText = $surrounding
      rect = @{ x = [int]$rect.X; y = [int]$rect.Y; width = [int]$rect.Width; height = [int]$rect.Height }
    }
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
  } catch {
    [Console]::Out.WriteLine('null')
  }
}
`;

let winWorker: ChildProcess | null = null;
let winStdoutBuf = "";
let winPending: ((line: string | null) => void) | null = null;

function ensureWindowsWorker(): ChildProcess | null {
  if (winWorker && !winWorker.killed && winWorker.exitCode === null) return winWorker;
  try {
    const encoded = Buffer.from(WINDOWS_WORKER_SCRIPT, "utf16le").toString("base64");
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    winStdoutBuf = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      if (winWorker !== child) return;
      winStdoutBuf += chunk.toString("utf8");
      const nl = winStdoutBuf.indexOf("\n");
      if (nl >= 0) {
        const line = winStdoutBuf.slice(0, nl).trim();
        winStdoutBuf = winStdoutBuf.slice(nl + 1);
        const resolve = winPending;
        winPending = null;
        resolve?.(line);
      }
    });
    const stop = () => {
      if (winWorker === child) disposeScreenHitWorkers();
    };
    child.once("exit", stop);
    child.once("error", stop);
    child.stdin?.on("error", stop);
    winWorker = child;
    return child;
  } catch {
    return null;
  }
}

export function prepareScreenHitWorker(): void {
  if (isWindows()) ensureWindowsWorker();
}

/** Stops the persistent Windows UIAutomation helper cleanly (on app quit). */
export function disposeScreenHitWorkers(): void {
  if (winWorker) {
    try {
      winWorker.kill();
    } catch {
      // Ignore cleanup errors.
    }
    winWorker = null;
  }
  const pending = winPending;
  winPending = null;
  winStdoutBuf = "";
  pending?.(null);
}

async function hitTestWindows(x: number, y: number, ownPid: number, scaleFactor = 1): Promise<ScreenHitTarget | null> {
  const child = ensureWindowsWorker();
  if (!child?.stdin || winPending) return null;
  const s = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  const physX = Math.round(x * s);
  const physY = Math.round(y * s);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 350);
    const stalled = setTimeout(() => {
      if (winPending === finish) disposeScreenHitWorkers();
    }, 5000);
    const finish = (line: string | null) => {
      clearTimeout(timer);
      clearTimeout(stalled);
      if (!line || line === "null") {
        resolve(null);
        return;
      }
      try {
        const parsed = JSON.parse(line) as Partial<ScreenHitTarget>;
        if (!parsed.app || !parsed.rect) {
          resolve(null);
          return;
        }
        resolve({
          ...(parsed as ScreenHitTarget),
          rect: physicalRectToDip(parsed.rect, s),
        });
      } catch {
        resolve(null);
      }
    };
    winPending = finish;
    child.stdin?.write(`${physX} ${physY} ${ownPid}\n`);
  });
}

const requireModule = createRequire(import.meta.url);
type KeyState = (virtualKey: number) => number;
let getKeyState: KeyState | null | undefined;

export function rightAltDown(readKey: KeyState): boolean {
  return (readKey(0xa5) & 0x8000) !== 0;
}

export function windowsRightAltPressed(): boolean {
  if (!isWindows()) return false;
  if (getKeyState === undefined) {
    try {
      const koffi = requireModule("koffi") as typeof import("koffi");
      getKeyState = koffi.load("user32.dll").func("short GetAsyncKeyState(int vKey)") as KeyState;
    } catch {
      getKeyState = null;
    }
  }
  return getKeyState !== null && rightAltDown(getKeyState);
}

/**
 * Cross-platform hold-to-point modifier check:
 * - macOS: Right Option (`kVK_RightOption = 61`) via `CGEventSourceKeyState`.
 * - Windows: Right Alt (`VK_RMENU = 0xA5`) via `GetAsyncKeyState`.
 */
export async function isHoldTriggerPressed(): Promise<boolean> {
  if (isMac()) {
    const mac = await import("./mac-native");
    return mac.rightOptionPressed();
  }
  if (isWindows()) return windowsRightAltPressed();
  return false;
}

/**
 * Hit-tests the UI element under screen DIP coordinates `(x, y)` on the current OS, ignoring TALOS's own process.
 * Returns null if no element is readable (the overlay then allows dragging a custom region).
 */
export async function hitTestScreen(
  x: number,
  y: number,
  ownPid: number = process.pid,
  scaleFactor = 1,
): Promise<ScreenHitTarget | null> {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (isMac()) {
    const mac = await import("./mac-native");
    return mac.elementAtPoint(x, y, ownPid);
  }
  if (isWindows()) return hitTestWindows(x, y, ownPid, scaleFactor);
  if (isLinux()) return hitTestLinux(x, y, ownPid);
  return null;
}

/**
 * Captures a cropped PNG of `rect` from the screen containing it, using Electron's `desktopCapturer`.
 * Returns null if Screen Recording is unavailable or capture fails.
 */
export async function captureRegionPng(rect: ScreenHitRect): Promise<Buffer | null> {
  if (rect.width < 2 || rect.height < 2) return null;
  try {
    const { desktopCapturer, screen } = api();
    const display = screen.getDisplayMatching(rect);
    const scale = Math.min(2, Math.max(1, display.scaleFactor || 1));
    const thumbW = Math.round(display.bounds.width * scale);
    const thumbH = Math.round(display.bounds.height * scale);
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: thumbW, height: thumbH },
    });
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    if (!source) return null;
    const size = source.thumbnail.getSize();
    const crop = cropBoxFor(rect, display.bounds, size);
    if (!crop) return null;
    const png = source.thumbnail.crop(crop).toPNG();
    return png.length > 0 ? png : null;
  } catch {
    return null;
  }
}
