/**
 * The app icon the person picked on this computer (ADR 0179), from the site's Settings › Account › This device
 * (`this_mac` `appIcon`): the Dock's icon on macOS and the windows' (the taskbar's) on Windows and Linux, while the
 * app runs. The bundle keeps the default one, so Finder, Launchpad and the Dock of a closed app show that: changing
 * the bundle would break its signature. Kept in `app-icon.json` (the app's config folder) and shown again at launch and
 * whenever a window is made. The ids are the site's (packages/client `app-icons.ts`); the images come from the Doug's
 * app icons (apps/desktop/scripts/icons.ts, TALOS's doug-0010). The pick can also be one of a workspace's agents: the
 * site draws it (it has the agent engine) and sends both pictures, kept beside the choice, so the Dock shows it on
 * every server.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { api } from "./api";
import { appConfigDir, isMac, resourcesDir } from "./paths";

/** The icons a person may pick, in the site's order (`packages/client/src/lib/app-icons.ts`); the first is the bundle's own. */
export const APP_ICONS = ["night", "moon", "sky", "peekNight", "peekSky"] as const;

export type AppIconId = (typeof APP_ICONS)[number];

export const DEFAULT_ICON: AppIconId = APP_ICONS[0];

/** The choice and an agent's two pictures, in the app's config folder. */
export const CHOICE = "app-icon.json";
export const AGENT_DOCK = "app-icon-agent.png";
export const AGENT_WINDOW = "app-icon-agent-window.png";
/** A picture the site drew is a PNG of at most this many bytes (the Dock's is 512 px). */
export const MAX_PICTURE = 1 << 20;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const find = (id: unknown): AppIconId | null =>
  typeof id === "string" ? (APP_ICONS.find((icon) => icon === id) ?? null) : null;

/** An agent as the site describes it: who it is (checked, with nothing else). */
export interface AgentAbout {
  orgId: string;
  id: string;
  name: string;
  look: Record<string, string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const idOf = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= 64 && /^[A-Za-z0-9_-]+$/.test(value) ? value : null;

/**
 * An agent as the site describes it, checked and with nothing else: its workspace's id and its own (ids as the site
 * writes them), its name (80 characters at most) and its look (color, eyes and accessory, short words).
 */
export function about(agent: unknown): AgentAbout | null {
  if (!isRecord(agent)) return null;
  const orgId = idOf(agent.orgId);
  const id = idOf(agent.id);
  const name = typeof agent.name === "string" ? agent.name.trim() : "";
  if (!orgId || !id || !name || Array.from(name).length > 80 || !isRecord(agent.look)) return null;
  const look: Record<string, string> = {};
  for (const key of ["color", "eyes", "accessory"]) {
    const part = agent.look[key];
    if (typeof part === "string" && part.length <= 32 && /^[A-Za-z0-9#_-]+$/.test(part)) look[key] = part;
  }
  return { orgId, id, name, look };
}

/** A picture the site drew, from its base64: a PNG, at most `MAX_PICTURE` bytes. */
export function picture(base64: unknown): Buffer | null {
  if (typeof base64 !== "string" || base64.length > Math.floor((MAX_PICTURE * 4) / 3) + 4) return null;
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) return null;
  const bytes = Buffer.from(base64, "base64");
  return bytes.length <= MAX_PICTURE && bytes.subarray(0, PNG.length).equals(PNG) ? bytes : null;
}

/** What `app-icon.json` keeps: one of the app's icons, or an agent (who it is; its pictures are beside it). */
export type Saved = { icon: AppIconId } | { agent: AgentAbout };

/** The choice in `app-icon.json`'s text, when it is one of ours or a well-formed agent. */
export function parse(text: string): Saved | null {
  let saved: unknown;
  try {
    saved = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(saved)) return null;
  if ("agent" in saved) {
    const agent = about(saved.agent);
    return agent ? { agent } : null;
  }
  const icon = find(saved.icon);
  return icon ? { icon } : null;
}

/** What is shown: one of the app's icons, or an agent with the pictures the site drew. */
export type Picked = { icon: AppIconId } | { agent: AgentAbout; dock: Buffer; window: Buffer };

const own = (): string => join(resourcesDir(), "icons", "app");

let cachedPicked: { dir: string; picked: Picked } | null = null;
let cachedWinImage: { key: string; image: import("electron").NativeImage } | null = null;
let lastMacIconKey: string | null = null;

function pickedKey(picked: Picked): string {
  return "agent" in picked
    ? `agent:${picked.agent.id ?? picked.agent.name}:${picked.dock.length}:${picked.window.length}`
    : `icon:${picked.icon}`;
}

/** The icon picked on this computer (the bundle's own until someone picks, or when an agent's pictures are gone). */
export function current(dir?: string): Picked {
  const resolvedDir = dir ?? appConfigDir();
  if (dir === undefined && cachedPicked && cachedPicked.dir === resolvedDir) return cachedPicked.picked;
  let saved: Saved | null = null;
  try {
    saved = parse(readFileSync(join(resolvedDir, CHOICE), "utf8"));
  } catch {
    saved = null;
  }
  let result: Picked;
  if (saved && "agent" in saved) {
    const read = (name: string): Buffer | null => {
      try {
        const bytes = readFileSync(join(resolvedDir, name));
        return bytes.subarray(0, 4).equals(PNG.subarray(0, 4)) ? bytes : null;
      } catch {
        return null;
      }
    };
    const dock = read(AGENT_DOCK);
    const window = read(AGENT_WINDOW);
    result = dock && window ? { agent: saved.agent, dock, window } : { icon: DEFAULT_ICON };
  } else {
    result = { icon: saved?.icon ?? DEFAULT_ICON };
  }
  if (dir === undefined) cachedPicked = { dir: resolvedDir, picked: result };
  return result;
}

/** What the site is told this computer keeps: `{ icon }` or `{ agent }`. */
export function kept(dir?: string): { icon: AppIconId } | { agent: AgentAbout } {
  const picked = current(dir);
  return "agent" in picked ? { agent: picked.agent } : { icon: picked.icon };
}

function keep(files: ReadonlyArray<readonly [string, Buffer | string]>, dir: string = appConfigDir()): void {
  cachedPicked = null;
  cachedWinImage = null;
  lastMacIconKey = null;
  mkdirSync(dir, { recursive: true });
  for (const [name, bytes] of files) writeFileSync(join(dir, name), bytes);
}

/** Keeps one of the app's icons and shows it. */
export function set(id: string): void {
  const icon = find(id);
  if (!icon) throw "unknown icon";
  keep([[CHOICE, JSON.stringify({ icon })]]);
  show();
}

/** Keeps an agent (`who` as `about` checked it) with its two pictures, and shows it. The pictures first, so the choice never names pictures that aren't there. */
export function setAgent(who: AgentAbout, dock: Buffer, window: Buffer): void {
  keep([
    [AGENT_DOCK, dock],
    [AGENT_WINDOW, window],
  ]);
  keep([[CHOICE, JSON.stringify({ agent: who })]]);
  show();
}

/** Whether the Dock's icon was changed from the bundle's, so going back to it takes a call. */
let dockChanged = false;

/** The bundle's own icon, for the Dock to go back to it. */
function bundleIcon(): string | null {
  const resources = process.resourcesPath;
  for (const path of [
    resources ? join(resources, "..", "Resources", "icon.icns") : "",
    join(own(), `${DEFAULT_ICON}.png`),
  ]) {
    if (path && existsSync(path)) return path;
  }
  return null;
}

/**
 * Shows the kept icon: at launch, after a pick and when a window is made (on Windows and Linux a new window starts
 * with the bundle's). The Mac's Dock gets the Dock image (its shape and shadow), the others the window's tile.
 */
export function show(): void {
  const picked = current();
  const key = pickedKey(picked);
  const { app, BrowserWindow, nativeImage } = api();
  if (isMac()) {
    if ("agent" in picked) {
      if (lastMacIconKey === key) return;
      app.dock?.setIcon(nativeImage.createFromBuffer(picked.dock));
      lastMacIconKey = key;
      dockChanged = true;
    } else if (picked.icon === DEFAULT_ICON) {
      // The bundle's own, which is showing unless a pick changed it.
      if (dockChanged) {
        const path = bundleIcon();
        if (path) app.dock?.setIcon(nativeImage.createFromPath(path));
        dockChanged = false;
      }
      lastMacIconKey = key;
    } else {
      if (lastMacIconKey === key) return;
      app.dock?.setIcon(nativeImage.createFromPath(join(own(), `${picked.icon}.png`)));
      lastMacIconKey = key;
      dockChanged = true;
    }
    return;
  }
  let image = cachedWinImage?.key === key ? cachedWinImage.image : null;
  if (!image) {
    image =
      "agent" in picked
        ? nativeImage.createFromBuffer(picked.window)
        : nativeImage.createFromPath(join(own(), `${picked.icon}-tile.png`));
    if (image.isEmpty()) return;
    cachedWinImage = { key, image };
  }
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.setIcon(image);
}
