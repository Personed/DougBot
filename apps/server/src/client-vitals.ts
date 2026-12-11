import { z } from "@hono/zod-openapi";

export const CLIENT_PLATFORMS = ["ios", "android", "web", "macos", "windows", "linux"] as const;
export type ClientPlatform = (typeof CLIENT_PLATFORMS)[number];

export const CLIENT_VITAL_MEASURES = [
  "coldStartMs",
  "firstRowsMs",
  "jsLagP95Ms",
  "jsLagMaxMs",
  "heapBytes",
  "webviewBytes",
  "getsPerReturn",
  "reconnects",
] as const;
export type ClientVitalMeasure = (typeof CLIENT_VITAL_MEASURES)[number];

export interface ClientVitalStat {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

export type ClientPlatformVitals = { reports: number } & Partial<Record<ClientVitalMeasure, ClientVitalStat>>;
export type ClientVitalsSummary = Record<string, ClientPlatformVitals>;

const ms = z.number().min(0).max(600_000);
const count = z.number().int().min(0).max(100_000);

/**
 * One start of an app, step by step, so two builds can be compared (ADR 0268): when its code began to run, its first
 * frame, its first screen ready, its first rows, what its saved copy of the workspace gave (whether it had one, its
 * size and its read), and how many requests went out in its first five seconds. `warm`: the process was still alive.
 */
export const ClientStartup = z
  .object({
    build: z
      .string()
      .max(40)
      .regex(/^[\w.+() -]+$/)
      .optional()
      .openapi({ description: "The app's version and build, as the app names it (`0.1.15 (172)`)." }),
    bundleStartMs: ms.optional().openapi({ description: "From the process's start to its JavaScript running." }),
    firstFrameMs: ms.optional(),
    readyMs: ms.optional().openapi({ description: "To its first screen ready to use." }),
    launchedMs: ms.optional().openapi({ description: "To the splash leaving." }),
    firstRowsMs: ms.optional(),
    snapshotHit: z.boolean().optional().openapi({ description: "Whether a saved copy of the workspace drew first." }),
    snapshotBytes: z.number().int().min(0).max(1e9).optional(),
    snapshotParseMs: ms.optional(),
    requestsFirst5s: count.optional(),
    warm: z.boolean().optional(),
  })
  .openapi("ClientStartup");

export type ClientStartup = z.infer<typeof ClientStartup>;

/** An app's report (`POST /api/app/client-vitals`): what it measured since its last one, all optional. */
export const ClientVitalsReport = z
  .object({
    platform: z.enum(CLIENT_PLATFORMS),
    coldStartMs: ms.optional().openapi({
      description:
        "From the app's start to its first screen: a phone's to its splash leaving, a browser's page from its navigation, the desktop app from its process's start to the site's first screen painted.",
    }),
    firstRowsMs: ms.optional().openapi({ description: "From the app's start to its first list drawn with rows." }),
    jsLagP95Ms: ms
      .optional()
      .openapi({ description: "How late its JavaScript thread ran what was due, 95th percentile." }),
    jsLagMaxMs: ms.optional(),
    heapBytes: z.number().int().min(0).max(1e11).optional(),
    webviewBytes: z.number().int().min(0).max(1e11).optional().openapi({
      description:
        "The desktop app's: the memory of the processes behind its main window's web view (macOS: its web content process's footprint; Windows: WebView2's processes; Linux: WebKitGTK's web processes).",
    }),
    getsPerReturn: count
      .optional()
      .openapi({ description: "Reads (GETs) in the 10 s after it came back to the front." }),
    reconnects: count.optional().openapi({ description: "Its realtime socket's reconnects since the last report." }),
    startup: ClientStartup.optional().openapi({
      description:
        "Its last start, step by step (once per start). Summed up per platform, build and cold or warm start, and written to the server's log once a minute.",
    }),
  })
  .openapi("ClientVitalsReport");

export type ClientVitalsReport = z.infer<typeof ClientVitalsReport>;

/** Values kept per measure and platform until the next minute's summary: enough for a percentile, bounded. */
const KEPT = 2000;

const stat = (values: number[]): ClientVitalStat => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] as number;
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1] as number };
};

const STARTUP_MEASURES = [
  "bundleStartMs",
  "firstFrameMs",
  "readyMs",
  "launchedMs",
  "firstRowsMs",
  "snapshotBytes",
  "snapshotParseMs",
  "requestsFirst5s",
] as const;
type StartupMeasure = (typeof STARTUP_MEASURES)[number];

/** A minute's starts of one platform and build, cold or warm: how many, how many drew from a saved copy, each step. */
export interface ClientStartupSummary {
  platform: string;
  build: string | null;
  warm: boolean;
  starts: number;
  snapshotHits: number;
  measures: Partial<Record<StartupMeasure, ClientVitalStat>>;
}

/**
 * The apps' reports to this process, numbers only and nobody's id (ADR 0268 §7): summed up once a minute and written to
 * the server's log (`client startups`, `client vitals`).
 */
export function createClientVitals() {
  let byPlatform = new Map<string, { reports: number; values: Partial<Record<ClientVitalMeasure, number[]>> }>();
  type Starts = Omit<ClientStartupSummary, "measures"> & { values: Partial<Record<StartupMeasure, number[]>> };
  let starts = new Map<string, Starts>();

  const addStartup = (platform: string, startup: ClientStartup) => {
    const build = startup.build ?? null;
    const warm = startup.warm === true;
    const key = `${platform}\u0000${build ?? ""}\u0000${warm}`;
    let line = starts.get(key);
    if (!line) {
      // Bounded like the rest: past this many lines a minute, a new build's starts wait for the next one.
      if (starts.size >= 50) return;
      line = { platform, build, warm, starts: 0, snapshotHits: 0, values: {} };
      starts.set(key, line);
    }
    line.starts++;
    if (startup.snapshotHit) line.snapshotHits++;
    for (const measure of STARTUP_MEASURES) {
      const value = startup[measure];
      if (value === undefined) continue;
      const values = line.values[measure] ?? [];
      line.values[measure] = values;
      if (values.length < KEPT) values.push(value);
    }
  };

  return {
    add(report: ClientVitalsReport) {
      if (report.startup) addStartup(report.platform, report.startup);
      let bucket = byPlatform.get(report.platform);
      if (!bucket) {
        bucket = { reports: 0, values: {} };
        byPlatform.set(report.platform, bucket);
      }
      bucket.reports++;
      for (const measure of CLIENT_VITAL_MEASURES) {
        const value = report[measure];
        if (value === undefined) continue;
        const values = bucket.values[measure] ?? [];
        bucket.values[measure] = values;
        if (values.length < KEPT) values.push(value);
      }
    },
    /** The minute's summary, and a fresh minute; null when no app reported. */
    take(): ClientVitalsSummary | null {
      if (byPlatform.size === 0) return null;
      const summary: ClientVitalsSummary = {};
      for (const [platform, { reports, values }] of byPlatform) {
        summary[platform] = { reports };
        for (const measure of CLIENT_VITAL_MEASURES) {
          const list = values[measure];
          if (list?.length) summary[platform][measure] = stat(list);
        }
      }
      byPlatform = new Map();
      return summary;
    },
    /** The minute's starts, per platform, build and cold or warm, and a fresh minute; empty when none came. */
    takeStartups(): ClientStartupSummary[] {
      const out = [...starts.values()].map(({ values, ...line }) => {
        const measures: ClientStartupSummary["measures"] = {};
        for (const measure of STARTUP_MEASURES) {
          const list = values[measure];
          if (list?.length) measures[measure] = stat(list);
        }
        return { ...line, measures };
      });
      starts = new Map();
      return out;
    },
  };
}

/** This process's: the route adds, the startup minute timer logs (`start.ts`). */
export const clientVitals = createClientVitals();
