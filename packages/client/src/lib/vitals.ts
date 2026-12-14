import type { QueryClient } from "@tanstack/react-query";
import type { ApiClient } from "../api/client";
import type { ClientVitalsReport } from "../api/types";

/**
 * Measures client startup phases, event-loop lag, heap usage, return-to-foreground reads, and realtime reconnects,
 * reporting batches to `POST /api/app/client-vitals` (ADR 0268). Each platform supplies its own `VitalsHost`.
 */

/** How often the stall probe asks the JavaScript thread for a turn: how late each turn comes is the thread's lag. */
export const LAG_PROBE_MS = 250;
/** Lags kept between two reports, the newest. */
const LAGS_KEPT = 1200;
/**
 * A turn later than this is the device asleep or the process suspended rather than the thread busy. Stays well below
 * the server's 10 min report cap.
 */
export const SUSPENDED_MS = 60_000;
/** Reads counted after returning to the app from away: those started within this window. */
export const RETURN_WINDOW_MS = 10_000;
/** Maximum wait after launch before sending the initial vitals report if first rows have not rendered yet. */
export const FIRST_ROWS_WAIT_MS = 15_000;
/**
 * Apps reporting launch phases (`VitalsHost.startup`) wait at least this long before sending the first report so
 * `requestsFirst5s` captures the full startup window without counting the vitals POST itself.
 */
export const STARTUP_WINDOW_MS = 5000;

/** Launch phase timings sent once on the initial vitals report. */
export interface StartupPhases {
  bundleStartMs?: number;
  firstFrameMs?: number;
  readyMs?: number;
  launchedMs?: number;
  firstRowsMs?: number;
  snapshotHit?: boolean;
  snapshotBytes?: number;
  snapshotParseMs?: number;
  requestsFirst5s?: number;
  warm?: boolean;
}

export type VitalsReport = ClientVitalsReport & { startup?: StartupPhases };

export type AppPresence = "front" | "between" | "away";

export interface VitalsHost {
  platform: ClientVitalsReport["platform"];
  now(): number;
  startedAt(): number | null;
  heapBytes(): number | null | undefined;
  presence(): AppPresence;
  onPresence(listener: (presence: AppPresence) => void): () => void;
  own?(): Promise<Partial<ClientVitalsReport>>;
  startup?(): StartupPhases;
}

/** 95th percentile and max of sampled event-loop lag values, rounded. */
export function lagStats(values: readonly number[]): Pick<ClientVitalsReport, "jsLagP95Ms" | "jsLagMaxMs"> {
  if (values.length === 0) return {};
  const sorted = [...values].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))] as number;
  return { jsLagP95Ms: Math.round(p95), jsLagMaxMs: Math.round(sorted[sorted.length - 1] as number) };
}

/** Creates a vitals recorder tracking startup timings, lag probes, foreground returns, and reconnect counts. */
export function createVitals(host: VitalsHost) {
  const marks: { launched: boolean; coldStart: number | null; firstRows: number | null; reported: boolean } = {
    launched: false,
    coldStart: null,
    firstRows: null,
    reported: false,
  };
  let lags: number[] = [];
  let reads = 0;
  let reconnects = 0;

  const sinceStart = (now: number) => {
    const start = host.startedAt();
    return start === null ? null : Math.max(0, Math.round(now - start));
  };

  const shared = (): Omit<VitalsReport, "platform"> => {
    const heap = host.heapBytes();
    const out = { ...lagStats(lags), ...(typeof heap === "number" && heap > 0 ? { heapBytes: Math.round(heap) } : {}) };
    lags = [];
    const counted = reconnects;
    reconnects = 0;
    return counted > 0 ? { ...out, reconnects: counted } : out;
  };

  const start = (api: ApiClient, queryClient: QueryClient): (() => void) => {
    const post = (report: Omit<VitalsReport, "platform">) =>
      void api.system.reportVitals?.({ platform: host.platform, ...report }).catch(() => undefined);
    const send = (report: Omit<VitalsReport, "platform">) => {
      if (!host.own) return post(report);
      void host
        .own()
        .catch(() => ({}))
        .then((own) => post({ ...report, ...own }));
    };
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (fn: () => void, ms: number) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        fn();
      }, ms);
      timers.add(timer);
    };

    const offReads = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "fetch") reads++;
    });

    let probe: ReturnType<typeof setInterval> | null = null;
    const probing = (on: boolean) => {
      if (on === (probe !== null)) return;
      if (!on) {
        if (probe) clearInterval(probe);
        probe = null;
        return;
      }
      let due = host.now() + LAG_PROBE_MS;
      probe = setInterval(() => {
        const now = host.now();
        if (now - due <= SUSPENDED_MS) {
          lags.push(Math.max(0, now - due));
          if (lags.length > LAGS_KEPT) lags.shift();
        }
        due = now + LAG_PROBE_MS;
      }, LAG_PROBE_MS);
    };
    probing(host.presence() === "front");

    const firstReport = () => {
      if (marks.reported) return;
      marks.reported = true;
      send({
        ...(marks.coldStart !== null ? { coldStartMs: marks.coldStart } : {}),
        ...(marks.firstRows !== null ? { firstRowsMs: marks.firstRows } : {}),
        ...(host.startup ? { startup: host.startup() } : {}),
        ...shared(),
      });
    };

    let waiting = false;
    const waitForRows = () => {
      waiting = false;
      if (marks.reported || (!marks.launched && host.presence() === "away")) return;
      const since = host.now() - (host.startedAt() ?? 0);
      const waited = since > FIRST_ROWS_WAIT_MS;
      const windowOver = !host.startup || since >= STARTUP_WINDOW_MS;
      if (marks.launched && (marks.firstRows !== null || waited) && windowOver) firstReport();
      else {
        waiting = true;
        later(waitForRows, 1000);
      }
    };
    waitForRows();

    let last: AppPresence = host.presence();
    const offPresence = host.onPresence((presence) => {
      probing(presence === "front");
      if (presence !== "away" && !waiting) waitForRows();
      if (presence === "front" && last === "away") {
        const before = reads;
        later(() => send({ getsPerReturn: reads - before, ...shared() }), RETURN_WINDOW_MS);
      }
      if (presence !== "between") last = presence;
    });

    return () => {
      offPresence();
      offReads();
      probing(false);
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };
  };

  return {
    markInView(now = host.now()) {
      marks.coldStart ??= sinceStart(now);
    },
    markLaunchedAt(now = host.now()) {
      if (marks.launched) return;
      marks.launched = true;
      marks.coldStart ??= sinceStart(now);
    },
    markFirstRows(now = host.now()) {
      marks.firstRows ??= sinceStart(now);
    },
    countReconnect() {
      reconnects++;
    },
    start,
  };
}
