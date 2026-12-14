/**
 * Windows-only checks for the console-window e2e (`console-e2e.ts`): a probe a program runs to say whether it has a
 * console window and whether that window shows, and a watch over every visible top-level window on the desktop.
 */
import { readFileSync } from "node:fs";
import { win32 } from "node:path";

export const POWERSHELL = win32.join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

/** A PowerShell script as `-EncodedCommand` takes it (UTF-16LE, base64): no quoting to get wrong on any line. */
export const encoded = (script: string) => Buffer.from(script, "utf16le").toString("base64");

const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;

/**
 * The probe: writes `{pid, hwnd, visible}` to `out`, where `hwnd` is its console's window (`GetConsoleWindow`; 0 when
 * its console has none, as `CREATE_NO_WINDOW` gives) and `visible` whether that window shows. It stays a second so a
 * window it got is up long enough for the watch to see it.
 */
export function probeScript(out: string): string {
  return [
    '$sig = \'[DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow(); [DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);\'',
    "$w = Add-Type -MemberDefinition $sig -Name ConsoleProbe -Namespace TALOSE2E -PassThru",
    "$h = $w::GetConsoleWindow()",
    "$v = ($h -ne [IntPtr]::Zero) -and $w::IsWindowVisible($h)",
    `@{ pid = $PID; hwnd = [int64]$h; visible = [bool]$v } | ConvertTo-Json -Compress | Set-Content -LiteralPath ${lit(out)} -Encoding ASCII`,
    "Start-Sleep -Milliseconds 1000",
  ].join("; ");
}

/** The probe as a PowerShell argv (`-NoProfile -NonInteractive`, as every PowerShell the runner starts). */
export const probeArgs = (out: string) => [
  "-NoProfile",
  "-NonInteractive",
  "-EncodedCommand",
  encoded(probeScript(out)),
];

export interface Probe {
  pid: number;
  hwnd: number;
  visible: boolean;
}

export function readProbe(file: string): Probe | null {
  try {
    return JSON.parse(readFileSync(file, "utf8").trim()) as Probe;
  } catch {
    return null;
  }
}

/**
 * The watch: every 50 ms, each visible top-level window (`EnumWindows` + `IsWindowVisible`) not there when it started
 * goes to `log` as `hwnd<TAB>pid<TAB>class<TAB>title`, until `stop` exists. `ready` says its first look is done.
 */
export function watchScript(log: string, ready: string, stop: string): string {
  return `
Add-Type -TypeDefinition @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class TALOSWindows {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public static List<string> Visible() {
    var r = new List<string>();
    EnumWindows((h, l) => {
      if (IsWindowVisible(h)) {
        uint pid; GetWindowThreadProcessId(h, out pid);
        var c = new StringBuilder(256); GetClassName(h, c, 256);
        var t = new StringBuilder(256); GetWindowText(h, t, 256);
        r.Add(h.ToInt64() + "\\t" + pid + "\\t" + c + "\\t" + t);
      }
      return true;
    }, IntPtr.Zero);
    return r;
  }
}
"@
$seen = @{}
foreach ($w in [TALOSWindows]::Visible()) { $seen[$w.Split("\`t")[0]] = 1 }
Set-Content -LiteralPath ${lit(ready)} -Value 'ready'
while (-not (Test-Path -LiteralPath ${lit(stop)})) {
  foreach ($w in [TALOSWindows]::Visible()) {
    $k = $w.Split("\`t")[0]
    if (-not $seen[$k]) { $seen[$k] = 1; Add-Content -LiteralPath ${lit(log)} -Value $w -Encoding UTF8 }
  }
  Start-Sleep -Milliseconds 50
}
`;
}

export interface NewWindow {
  hwnd: string;
  pid: number;
  className: string;
  title: string;
}

export function readWatch(log: string): NewWindow[] {
  let text = "";
  try {
    text = readFileSync(log, "utf8");
  } catch {
    return [];
  }
  return text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hwnd = "", pid = "0", className = "", ...title] = line.split("\t");
      return { hwnd, pid: Number(pid), className, title: title.join("\t") };
    });
}

/** `env` with its PATH set to `value`, whatever case it was in (Windows spells it `Path`; two keys would be ambiguous). */
export function withPath(env: NodeJS.ProcessEnv, value: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (k.toUpperCase() !== "PATH") out[k] = v;
  out.PATH = value;
  return out;
}

/** The PATH of `env`, whatever case it is in. */
export const pathOf = (env: NodeJS.ProcessEnv) =>
  Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
