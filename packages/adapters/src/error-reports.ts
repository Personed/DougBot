import type { Breadcrumb, StackFrame, StackLineParser } from "@sentry/core";
import { REPORT_OPTIONS } from "./error-scrub";

/**
 * A report's tags: pseudonymous internal ids (org_id, user_id, agent_id, run_id, machine_id), the route as a
 * pattern, the HTTP method and status, a job's kind and attempt. Empty values are left out.
 */
export type ErrorTags = Record<string, string | number | boolean | null | undefined>;

/**
 * What a report carries besides its error (ADR 0104 addendum of 2026-11-29): the trail of what the person was doing,
 * and React's render stack when a screen broke. Scrubbed as bare breadcrumbs are (`scrubBreadcrumb`), so the same
 * rules hold: a route's pattern, never words people wrote.
 */
export interface CaptureExtra {
  breadcrumbs?: Breadcrumb[];
  /** React's `componentStack`: `<TabScreen> in <Tabs>`, which names components, never people. */
  componentStack?: string;
}

/** Where the server's unexpected errors go besides its log (ADR 0104). */
export interface ErrorReporter {
  /** Reports `error`; `unhandled`: nothing caught it. Returns the report's id, or undefined when none is sent. */
  capture(error: unknown, tags?: ErrorTags, unhandled?: boolean, extra?: CaptureExtra): string | undefined;
  /** Waits up to `timeoutMs` for the reports still on their way, before the process exits. */
  flush(timeoutMs: number): Promise<boolean>;
}

export const noErrorReports: ErrorReporter = { capture: () => undefined, flush: async () => true };

export interface ErrorReportsOptions {
  /** A project's DSN on a Sentry-compatible server (`SENTRY_DSN`); absent: no reports. */
  dsn?: string;
  environment: string;
  release: string;
  /**
   * A build's own number under the release (`mobile@0.1.0` + `dist: "57"`): a phone app's Hermes source maps are
   * found by the pair, so two TestFlight builds of one version stay apart (ADR 0104 addendum of 2026-11-29).
   */
  dist?: string;
  fetch?: typeof fetch;
  /** What runs the reporting code: the server's Bun, the phone app's JavaScript engine. */
  platform?: string;
  runtime: { name: string; version?: string };
}

/** Reports wait at most this long for the server that takes them. */
const SEND_TIMEOUT_MS = 10_000;

/**
 * The time budget of one send, as a signal. `AbortSignal.timeout` is newer than some JavaScript engines a phone app
 * may run on (Hermes on an older iOS): where it is missing, the same deadline from a controller and a timer, which is
 * cleared as the send settles so a long-lived page never keeps one alive.
 */
export function sendSignal(timeoutMs: number): { signal: AbortSignal; done: () => void } {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return { signal: AbortSignal.timeout(timeoutMs), done: () => undefined };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

/**
 * Hermes' and V8's stack lines as Sentry's frames (ADR 0104 addendum of 2026-11-29). A release build of the phone app
 * runs on Hermes, whose frames name an address in the bundle, never a file:
 *
 *   at doWork (address at index.ios.bundle:1:23456)
 *   at fn (index.ios.bundle:1:234)
 *   fn@app:///index.ios.bundle:1:234
 *
 * Both are `filename` + `lineno` + `colno`, which is what source maps are found by; a URL's query (a bundle's
 * `?platform=ios&dev=true`) is dropped so every build's frames match the one map. This parser goes ahead of the SDK's
 * `nodeStackLineParser` (priority 90), whose own pattern reads the `address at …` prefix as the file's name.
 */
export const hermesStackFrame = (line: string): StackFrame | undefined => {
  const rest = /^\s*at\s+(.*)$/.exec(line)?.[1];
  if (rest !== undefined) {
    const at = splitFrame(rest);
    if (at) return at;
  }
  // `name@file:line:col`, as Hermes and SpiderMonkey write it.
  const flat = /^\s*(.*?)@(.+?):(\d+):(\d+)\s*$/.exec(line);
  return flat ? frameOf(flat[1], flat[2] ?? line, flat[3], flat[4]) : undefined;
};

/**
 * The part after `at `: `name (file:line:col)`, `name (address at file:line:col)`, `(address at file:line:col)` (no
 * name) or a bare `file:line:col`. The address prefix is cut first, so the file's own name never swallows it.
 */
function splitFrame(rest: string): StackFrame | undefined {
  const position = /:(\d+):(\d+)\)?\s*$/.exec(rest);
  if (!position) return undefined;
  const head = rest.slice(0, position.index);
  // `name (…`, or none: the parenthesis says whether there is a name.
  const named = /^(.*?)\s*\((.*)$/.exec(head);
  const fn = named ? named[1] : undefined;
  const file = (named?.[2] ?? head).replace(/^address at\s+/, "");
  if (!file) return undefined;
  return frameOf(fn, file, position[1] ?? "0", position[2] ?? "0");
}

/** The parser as the SDK takes one, with a priority under its own. */
export const hermesStackLineParser: StackLineParser = [10, hermesStackFrame];

function frameOf(fn: string | undefined, file: string, line: string | undefined, col: string | undefined): StackFrame {
  const filename = file.replace(/[?#].*$/, "");
  const lineno = line === undefined ? undefined : Number(line);
  const colno = col === undefined ? undefined : Number(col);
  return {
    filename,
    ...(fn ? { function: fn.replace(/^at\s+/, "") } : {}),
    ...(lineno !== undefined && Number.isFinite(lineno) ? { lineno } : {}),
    ...(colno !== undefined && Number.isFinite(colno) ? { colno } : {}),
  };
}

/**
 * Error reports to a Sentry-compatible server, through the Sentry SDK: errors only, scrubbed (`scrubEvent`), each
 * deduplicated and held back while the server rate-limits. Without a DSN nothing is sent and the SDK is never loaded.
 */
export async function createErrorReporter(
  options: ErrorReportsOptions,
  load = () => import("@sentry/core"),
): Promise<ErrorReporter> {
  if (!options.dsn) return noErrorReports;
  const sentry = await load();
  const send = options.fetch ?? fetch;
  const client = new sentry.ServerRuntimeClient({
    ...REPORT_OPTIONS,
    dsn: options.dsn,
    environment: options.environment,
    release: options.release,
    ...(options.dist !== undefined ? { dist: options.dist } : {}),
    platform: options.platform ?? "node",
    runtime: options.runtime,
    _metadata: { sdk: { name: "sentry.javascript.core", version: sentry.SDK_VERSION } },
    integrations: [sentry.dedupeIntegration(), sentry.linkedErrorsIntegration()],
    // Hermes' frames first (the phone app), then the SDK's for Node and V8: only the first parser that reads a line
    // answers, and each declines what it doesn't know.
    stackParser: sentry.createStackParser(hermesStackLineParser, sentry.nodeStackLineParser()),
    transport: (transport) =>
      sentry.createTransport(transport, async ({ body }) => {
        const { signal, done } = sendSignal(SEND_TIMEOUT_MS);
        try {
          const res = await send(transport.url, {
            method: "POST",
            // A string, or bytes only for an attachment, which these reports never carry.
            body: body as string,
            headers: transport.headers,
            signal,
          });
          return {
            statusCode: res.status,
            headers: {
              "x-sentry-rate-limits": res.headers.get("x-sentry-rate-limits"),
              "retry-after": res.headers.get("retry-after"),
            },
          };
        } finally {
          done();
        }
      }),
  });
  client.init();
  return {
    capture(error, tags = {}, unhandled = false, extra) {
      const scope = new sentry.Scope();
      scope.setClient(client);
      for (const [name, value] of Object.entries(tags)) {
        if (value !== undefined && value !== null && value !== "") scope.setTag(name, String(value));
      }
      if (extra?.componentStack) scope.setContext("react", { componentStack: extra.componentStack });
      // Added through the client's `beforeBreadcrumb` as they go (which the scope's own already has from
      // `REPORT_OPTIONS`), so whatever a caller hands over is scrubbed like the rest.
      for (const crumb of extra?.breadcrumbs ?? []) scope.addBreadcrumb(crumb);
      return scope.captureException(error, { data: { mechanism: { type: "generic", handled: !unhandled } } });
    },
    flush: async (timeoutMs) => client.flush(timeoutMs),
  };
}

/** For tests: keeps what was reported. */
export function createFakeErrorReporter() {
  const reports: { error: unknown; tags: ErrorTags; unhandled: boolean; extra?: CaptureExtra }[] = [];
  const reporter: ErrorReporter = {
    capture(error, tags = {}, unhandled = false, extra) {
      reports.push({ error, tags, unhandled, ...(extra ? { extra } : {}) });
      return `report-${reports.length}`;
    },
    flush: async () => true,
  };
  return { ...reporter, reports };
}
