import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The Chrome the server's own browsers start (docs/adr/doug-0062-doug-server-browser.md, docs/adr/doug-0113-firecrawl-local.md)
 * on every system the server runs on: the image (Linux), the desktop app's server on macOS and Windows, and the native
 * build on any of them. One order for both, so the Doug's browser and Firecrawl Local find the same one.
 */

export interface FindChromeOptions {
  /** A path the operator set: first, when it exists. */
  override?: string | undefined;
  /** Firecrawl Local's own first: `FIRECRAWL_CHROME_PATH`, then the image's wrapper. */
  preferFirecrawlWrapper?: boolean;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  exists?: (file: string) => boolean;
  /** A program on the PATH, or null. */
  which?: (name: string) => string | null;
}

/** The image's Chromium wrapper for Firecrawl Local (Dockerfile). */
export const FIRECRAWL_CHROMIUM_WRAPPER = "/usr/local/bin/firecrawl-chromium";

/** Linux names on the PATH, in the order looked at. */
const LINUX_NAMES = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "microsoft-edge",
  "brave-browser",
];
const LINUX_PLACES = ["/usr/bin/chromium", "/usr/bin/google-chrome"];

/** The runner's folders, where a Chrome for Testing it downloaded may be. */
const RUNNER_HOMES = [".dougbot-runner", ".agentes-runner"];

function macPlaces(home: string): string[] {
  const app = (bundle: string, exe: string) => path.posix.join(`${bundle}.app`, "Contents", "MacOS", exe);
  const chrome = app("Google Chrome", "Google Chrome");
  const testing = (folder: string) =>
    path.posix.join(folder, app("Google Chrome for Testing", "Google Chrome for Testing"));
  const cached = RUNNER_HOMES.flatMap((runner) =>
    ["", "chrome"].flatMap((sub) =>
      ["chrome-mac-arm64", "chrome-mac-x64"].map((folder) => path.posix.join(home, runner, sub, testing(folder))),
    ),
  );
  return [
    path.posix.join("/Applications", chrome),
    path.posix.join(home, "Applications", chrome),
    path.posix.join("/Applications", app("Chromium", "Chromium")),
    path.posix.join("/Applications", app("Brave Browser", "Brave Browser")),
    path.posix.join("/Applications", app("Microsoft Edge", "Microsoft Edge")),
    ...cached,
  ];
}

function windowsPlaces(env: NodeJS.ProcessEnv): string[] {
  const at = (dir: string | undefined, ...rest: string[]) => (dir ? [path.win32.join(dir, ...rest)] : []);
  const files = env.PROGRAMFILES ?? env.ProgramFiles;
  const filesX86 = env["PROGRAMFILES(X86)"] ?? env["ProgramFiles(x86)"];
  const local = env.LOCALAPPDATA;
  return [
    ...at(files, "Google", "Chrome", "Application", "chrome.exe"),
    ...at(filesX86, "Google", "Chrome", "Application", "chrome.exe"),
    ...at(local, "Google", "Chrome", "Application", "chrome.exe"),
    ...at(filesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
    ...at(files, "Microsoft", "Edge", "Application", "msedge.exe"),
    ...at(local, "Chromium", "Application", "chrome.exe"),
    ...at(files, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
  ];
}

/** A Chrome (or Chromium, Edge, Brave) to start, or null when this machine has none. */
export function findChromeExecutable(options: FindChromeOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.homeDir ?? os.homedir();
  const exists = options.exists ?? existsSync;
  // Read on each call, so a test's spy on Bun.which is seen.
  const which = options.which ?? ((name: string) => Bun.which(name));
  const first = (places: (string | undefined)[]) => places.find((p): p is string => !!p && exists(p)) ?? null;
  const onPath = (names: string[]) => {
    for (const name of names) {
      const found = which(name);
      if (found) return found;
    }
    return null;
  };

  const set = first([
    options.override,
    ...(options.preferFirecrawlWrapper ? [env.FIRECRAWL_CHROME_PATH, FIRECRAWL_CHROMIUM_WRAPPER] : []),
    env.AGENT_BROWSER_EXECUTABLE_PATH,
  ]);
  if (set) return set;
  if (platform === "darwin") return first(macPlaces(home)) ?? onPath(LINUX_NAMES);
  if (platform === "win32") return first(windowsPlaces(env)) ?? onPath(["chrome.exe", "msedge.exe"]);
  return onPath(LINUX_NAMES) ?? first(LINUX_PLACES);
}
