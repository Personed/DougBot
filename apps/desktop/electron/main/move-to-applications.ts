/**
 * A Mac app outside Applications can't update itself (docs/adr/doug-0104-desktop-electron.md, "The Mac app moves itself into Applications"):
 * opened straight from Downloads or a disk image, macOS runs it from a read-only copy (App Translocation), and the
 * updater's rename of the bundle fails; anywhere else outside Applications, the update may need a password the
 * updater can't ask for. So once the app is open and knows its language (the popover's labels), it offers to move
 * itself (`app.moveToApplicationsFolder`, which moves the bundle and opens it again from there). "Not now" holds the
 * offer for a week (`move-to-applications.json` in the app's data folder).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { api } from "./api";
import { logLine } from "./cover";
import { appDataDir } from "./paths";

/** How long "Not now" holds the offer. */
export const HOLD_MS = 7 * 24 * 60 * 60 * 1000;
const FILE = "move-to-applications.json";

/** Where the app runs, as the offer reads it. */
export interface Placement {
  platform: NodeJS.Platform;
  packaged: boolean;
  /** `app.isInApplicationsFolder()`: /Applications or ~/Applications. */
  inApplications: boolean;
  /** `process.execPath`. */
  execPath: string;
  /** `TALOS_MOVE_OFFER=off`: the release workflow's builds, opened from their output folder by its checks. */
  offerOff?: boolean;
}

/** A copy macOS runs from a read-only place of its own: it can never update itself, wherever it was put. */
export const translocated = (execPath: string): boolean => execPath.includes("/AppTranslocation/");

/** Whether to offer the move: a packaged Mac app outside Applications, or translocated. Never in development. */
export function needsMove(p: Placement): boolean {
  if (p.platform !== "darwin" || !p.packaged || p.offerOff) return false;
  return !p.inApplications || translocated(p.execPath);
}

/** Whether a "Not now" at `heldAt` still holds at `now`. */
export const held = (heldAt: number | null, now: number): boolean => heldAt !== null && now - heldAt < HOLD_MS;

function readHeld(dir: string): number | null {
  try {
    const at = (JSON.parse(readFileSync(join(dir, FILE), "utf8")) as { notNowAt?: unknown }).notNowAt;
    return typeof at === "number" && Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

function writeHeld(dir: string, at: number): void {
  try {
    writeFileSync(join(dir, FILE), JSON.stringify({ notNowAt: at }));
  } catch {
    // Asked again at the next start: nothing else depends on it.
  }
}

/** The texts the dialog needs, from the popover's labels; null until it sent them. */
export function moveTexts(labels: Record<string, string>) {
  const { moveTitle, moveBody, moveAllow, moveNotNow, moveFailed } = labels;
  if (!moveTitle || !moveBody || !moveAllow || !moveNotNow || !moveFailed) return null;
  return { moveTitle, moveBody, moveAllow, moveNotNow, moveFailed };
}

let asked = false;

/**
 * Offers the move once per run, when it applies and the labels are there (`labels` is the popover's set, so it is
 * called again whenever they change until it asked). Returns what happened, for the log and the tests.
 */
export async function offerMove(
  labels: Record<string, string>,
  now: number = Date.now(),
  dir: string = appDataDir(),
): Promise<"not-needed" | "waiting" | "held" | "moved" | "declined" | "failed"> {
  if (asked) return "not-needed";
  const { app, dialog } = api();
  const placement: Placement = {
    platform: process.platform,
    packaged: app.isPackaged,
    inApplications: app.isInApplicationsFolder(),
    execPath: process.execPath,
    offerOff: process.env.TALOS_MOVE_OFFER === "off",
  };
  if (!needsMove(placement)) {
    asked = true;
    return "not-needed";
  }
  const texts = moveTexts(labels);
  if (!texts) return "waiting";
  asked = true;
  if (held(readHeld(dir), now)) return "held";
  const answer = await dialog.showMessageBox({
    type: "info",
    message: texts.moveTitle,
    detail: texts.moveBody,
    buttons: [texts.moveAllow, texts.moveNotNow],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (answer.response !== 0) {
    writeHeld(dir, now);
    return "declined";
  }
  try {
    // Moves the bundle, quits and opens it again from Applications; false when another TALOS there stays.
    if (app.moveToApplicationsFolder()) return "moved";
  } catch (error) {
    logLine(`moving to Applications: ${error instanceof Error ? error.message : String(error)}`);
  }
  await dialog.showMessageBox({ type: "warning", message: texts.moveFailed, buttons: ["OK"], noLink: true });
  return "failed";
}

/** For tests: a new run. */
export function resetMoveOffer(): void {
  asked = false;
}
