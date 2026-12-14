import type { ApiClient } from "@talos/client";
import { type AppPresence, createVitals, type StartupPhases, type VitalsHost } from "@talos/client/lib/vitals";
import type { QueryClient } from "@tanstack/react-query";
import { desktopPlatform } from "./desktop-env";

/**
 * Web and desktop-renderer vitals adapter for `@talos/client/lib/vitals` (ADR 0268): reports navigation cold start,
 * first rows rendered, event-loop lag, JS heap, return-from-away reads, and realtime reconnects to
 * `POST /api/app/client-vitals`.
 */

const DESKTOP_PLATFORMS = { mac: "macos", windows: "windows", linux: "linux" } as const;

let snapshotInfo: Pick<StartupPhases, "snapshotHit" | "snapshotBytes" | "snapshotParseMs"> = {};
let launchedMs: number | undefined;
let firstRowsMs: number | undefined;

/** Records whether startup hydrated from a local snapshot and how long restoring took. */
export function noteSnapshotRestore(info: { hit: boolean; bytes?: number; parseMs?: number }) {
  snapshotInfo = {
    snapshotHit: info.hit,
    ...(typeof info.bytes === "number" ? { snapshotBytes: info.bytes } : {}),
    ...(typeof info.parseMs === "number" ? { snapshotParseMs: info.parseMs } : {}),
  };
}

/** Builds the `VitalsHost` implementation backed by browser visibility/focus and `performance.now()`. */
export function webVitalsHost(): VitalsHost {
  const desktop = desktopPlatform();
  const presence = (): AppPresence =>
    document.visibilityState === "hidden" ? "away" : !desktop || document.hasFocus() ? "front" : "between";
  let timed = document.visibilityState !== "hidden";
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") timed = false;
  });
  return {
    platform: desktop ? DESKTOP_PLATFORMS[desktop] : "web",
    now: () => performance.now(),
    startedAt: () => (timed ? 0 : null),
    heapBytes: () => (performance as { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize,
    presence,
    onPresence: (listener) => {
      const changed = () => listener(presence());
      document.addEventListener("visibilitychange", changed);
      window.addEventListener("focus", changed);
      window.addEventListener("blur", changed);
      return () => {
        document.removeEventListener("visibilitychange", changed);
        window.removeEventListener("focus", changed);
        window.removeEventListener("blur", changed);
      };
    },
    startup: () => ({
      ...snapshotInfo,
      ...(launchedMs !== undefined ? { launchedMs } : {}),
      ...(firstRowsMs !== undefined ? { firstRowsMs } : {}),
    }),
  };
}

let vitals: ReturnType<typeof createVitals> | null = null;

/** Starts collecting and reporting startup/runtime vitals for this browser tab. Returns the cleanup callback. */
export function startVitals(api: ApiClient, queryClient: QueryClient) {
  vitals ??= createVitals(webVitalsHost());
  return vitals.start(api, queryClient);
}

/** Increments the realtime reconnect counter included in the next vitals report. */
export const countReconnect = () => vitals?.countReconnect();

/** Marks when the first workspace rows became available. */
export function markFirstRows() {
  if (firstRowsMs === undefined && typeof performance === "object") firstRowsMs = Math.round(performance.now());
  vitals?.markFirstRows();
}

/** Marks cold start completion after two animation frames once the first root screen mounts. */
export function firstScreenPainted() {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (launchedMs === undefined && typeof performance === "object") launchedMs = Math.round(performance.now());
      vitals?.markLaunchedAt();
    }),
  );
}
