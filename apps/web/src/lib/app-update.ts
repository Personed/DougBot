import { BRAND_SITE, DOWNLOAD_URL } from "@talos/i18n/docs";
import { useSyncExternalStore } from "react";
import { inDesktopApp, thisMac } from "./desktop-env";

/**
 * The desktop app's own new version, said in the window (apps/desktop `electron/main/app-update.ts`): the app calls
 * `__agentesAppUpdate(version, notes)` when its check finds one, and the page asks for it once it loads, in case the
 * check came first. "Atualizar agora" downloads it (its progress comes back as `__agentesAppUpdateProgress`) and the
 * app reopens on the new version. "Depois" puts the card away for a day. Outside the app nothing is installed.
 */

/** What the card shows now. */
export type AppUpdateStage =
  | { kind: "offer" }
  | { kind: "downloading"; got: number; total: number | null }
  | { kind: "reopening" }
  /** `offline`: the download didn't reach the internet, and the card says so; anything else is said as such. */
  | { kind: "failed"; offline: boolean };

export interface AppUpdateCard {
  version: string;
  /** The release's notes, a line each (at most `NOTES_SHOWN`). */
  notes: string[];
  stage: AppUpdateStage;
}

/** Notes the card lists; the rest are in Preferences › Updates. */
export const NOTES_SHOWN = 3;
/** "Depois" puts the card away this long; the next check after it shows it again. */
export const LATER_MS = 24 * 60 * 60 * 1000;
const LATER_KEY = "talos.appUpdate.later";
const CALL = "__agentesAppUpdate";
const PROGRESS = "__agentesAppUpdateProgress";

/** The notes as lines: one per non-empty line, without a leading "-", "*" or "•", headings left out. */
export function noteLines(notes: string): string[] {
  return notes
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .slice(0, NOTES_SHOWN);
}

const OFFLINE = /ERR_INTERNET_DISCONNECTED|ERR_NETWORK|ERR_NAME_NOT_RESOLVED|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|offline/i;

/**
 * Whether a failed install failed for want of the internet: only then does the card ask to check it. Any other cause
 * (the feed refused a file, the installer failed) is said without blaming the person's connection.
 */
export function isOfflineError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const text = typeof error === "string" ? error : String(error ?? "");
  return OFFLINE.test(text);
}

/**
 * Where a failed install's "Baixar do site" leads: on a Mac the newest installer itself, from DougBot's site (whatever
 * server this page is), elsewhere the download page. An app whose own updater is broken (the Electron builds before
 * `updater.ts` loaded `electron-updater` with `require`: every install failed at once) gets out this way, one click.
 */
export function appDownloadUrl(
  userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): string {
  return /Macintosh|Mac OS X/.test(userAgent)
    ? `${BRAND_SITE}/api/desktop/download/latest?target=darwin`
    : DOWNLOAD_URL;
}

/** The progress line's numbers: a percent when the size is known, else the megabytes so far. */
export function progressOf(got: number, total: number | null): { percent: number | null; size: number } {
  if (total && total > 0) return { percent: Math.min(100, Math.floor((got * 100) / total)), size: 0 };
  return { percent: null, size: Math.floor(got / 1_048_576) };
}

interface Later {
  version: string;
  until: number;
}

function readLater(): Later | null {
  try {
    const raw = JSON.parse(localStorage.getItem(LATER_KEY) ?? "null") as unknown;
    if (raw && typeof raw === "object" && typeof (raw as Later).version === "string") return raw as Later;
  } catch {
    // Storage blocked or unreadable: the card shows.
  }
  return null;
}

function writeLater(later: Later | null): void {
  try {
    if (later) localStorage.setItem(LATER_KEY, JSON.stringify(later));
    else localStorage.removeItem(LATER_KEY);
  } catch {
    // Storage blocked: "Depois" lasts until the page reloads.
  }
}

export function createAppUpdateStore(now: () => number = Date.now) {
  let card: AppUpdateCard | null = null;
  let later: Later | null = readLater();
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const put = (next: AppUpdateCard | null) => {
    card = next;
    emit();
  };
  const setStage = (stage: AppUpdateStage) => {
    if (card) put({ ...card, stage });
  };
  /** The card when it shows: put away by "Depois" until its day is over (a download under way always shows). */
  const shown = (): AppUpdateCard | null => {
    if (!card) return null;
    const away = later && later.version === card.version && later.until > now() && card.stage.kind === "offer";
    return away ? null : card;
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Stable between changes, for `useSyncExternalStore`. */
    get: shown,
    /** The app found `version`: the card offers it (a download of it under way keeps its stage). */
    found(version: string, notes: string): void {
      if (card?.version === version) return;
      put({ version, notes: noteLines(notes), stage: { kind: "offer" } });
    },
    progress(step: unknown, total: unknown): void {
      if (step === "reopening") setStage({ kind: "reopening" });
      else if (typeof step === "number" && Number.isFinite(step))
        setStage({ kind: "downloading", got: step, total: typeof total === "number" && total > 0 ? total : null });
    },
    /** "Atualizar agora": the app downloads, installs and reopens; a failure offers it again. */
    async install(run: () => Promise<{ installing: boolean }> = () => thisMac.installAppUpdate()): Promise<void> {
      if (!card || card.stage.kind === "downloading" || card.stage.kind === "reopening") return;
      setStage({ kind: "downloading", got: 0, total: null });
      try {
        const { installing } = await run();
        // Nothing newer after all (the feed was a step behind the check): the card goes.
        if (installing) setStage({ kind: "reopening" });
        else put(null);
      } catch (error) {
        setStage(error === "cancelled" ? { kind: "offer" } : { kind: "failed", offline: isOfflineError(error) });
      }
    },
    /** "Depois": away for a day, then back. */
    later(): void {
      if (!card) return;
      later = { version: card.version, until: now() + LATER_MS };
      writeLater(later);
      emit();
      setTimeout(emit, LATER_MS);
    },
  };
}

export type AppUpdateStore = ReturnType<typeof createAppUpdateStore>;

export const appUpdate = createAppUpdateStore();

export const useAppUpdate = (store: AppUpdateStore = appUpdate) =>
  useSyncExternalStore(store.subscribe, store.get, store.get);

/** In the desktop app: the names the app calls, and the version it may have found before this page loaded. */
export function listenForAppUpdates(store: AppUpdateStore = appUpdate): void {
  if (!inDesktopApp()) return;
  const page = window as unknown as Record<string, unknown>;
  page[CALL] = (version: unknown, notes: unknown) => {
    if (typeof version !== "string" || version === "") return false;
    store.found(version, typeof notes === "string" ? notes : "");
    return true;
  };
  page[PROGRESS] = (step: unknown, total: unknown) => store.progress(step, total);
  // An app older than the card refuses the question: nothing shows, as before.
  void thisMac
    .appUpdate()
    .then((answer) => {
      if (answer.update) store.found(answer.update.version, answer.update.notes);
    })
    .catch(() => {});
}
