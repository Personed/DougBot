import {
  type CaptureExtra,
  createErrorReporter,
  type ErrorReporter,
  type ErrorTags,
  noErrorReports,
} from "@talos/adapters/error-reports";
import type { ErrorReportsConfig } from "@talos/client";
import Constants from "expo-constants";
import { Platform } from "react-native";
import { breadcrumbsForReport, getBreadcrumbs, lastContext } from "./breadcrumbs";

type Handler = (error: unknown, isFatal?: boolean) => void;
type ErrorUtilsLike = { getGlobalHandler(): Handler; setGlobalHandler(handler: Handler): void };

/**
 * Hermes' own rejection tracker: promise rejections never reach `ErrorUtils` in a release build, and the engine's
 * hook is the only way to hear them without a polyfill.
 */
interface HermesLike {
  enablePromiseRejectionTracker?(options: {
    allRejections: boolean;
    onUnhandled: (id: number, error: unknown) => void;
    onHandled: (id: number) => void;
  }): void;
}

/** Reports kept while the server hasn't said yet where they go, at most. */
const MAX_WAITING = 20;

let reporter: ErrorReporter | null = null;
let waiting: { error: unknown; tags: ErrorTags; unhandled: boolean; extra?: CaptureExtra }[] = [];
let scope: ErrorTags = {};
/** The rejections already reported: Hermes reports a promise handled later, and says the same error once. */
const reportedRejections = new Set<unknown>();

/**
 * Reports an error of the phone app (ADR 0104): scrubbed as the server's and the web's are, to where the server says
 * (`auth-config`'s `mobileErrorReports`). Kept until that's known, dropped if it says nowhere.
 *
 * Every report carries the trail of what the person was doing (`breadcrumbs.ts`) and is tagged with its last screen,
 * last component and last action, so a report whose stack says nothing (a native crash, a frozen frame) still says
 * where. The fields are scrubbed as breadcrumbs are: a route's pattern, never a name or what someone typed.
 */
export function reportError(error: unknown, tags: ErrorTags = {}, unhandled = false, extra?: CaptureExtra) {
  const entries = getBreadcrumbs();
  const where = lastContext(entries);
  const all: ErrorTags = {
    ...scope,
    os: Platform.OS,
    ...(where.screen ? { last_screen: where.screen } : {}),
    ...(where.component ? { last_component: where.component } : {}),
    ...(where.action ? { last_action: where.action } : {}),
    ...tags,
  };
  const carried: CaptureExtra = {
    ...(extra?.componentStack ? { componentStack: extra.componentStack } : {}),
    breadcrumbs: [...(extra?.breadcrumbs ?? []), ...breadcrumbsForReport(entries)],
  };
  if (reporter) reporter.capture(error, all, unhandled, carried);
  else if (waiting.length < MAX_WAITING) waiting.push({ error, tags: all, unhandled, extra: carried });
}

/** Who and where, for the reports from now on: internal ids only. */
export function setErrorScope(next: { orgId?: string; userId?: string }) {
  scope = { org_id: next.orgId, user_id: next.userId };
}

/**
 * The build's own number, as the pair a source map is found by: `release` is the app's version (`mobile@0.1.0`), `dist`
 * its build (TestFlight's `57`). Expo sets it from `IOS_BUILD_NUMBER`/`ANDROID_VERSION_CODE` at build time, and a
 * native build string is the fallback when the config carries none (a dev client).
 */
export function buildNumber(): string | undefined {
  const config = Constants.expoConfig;
  const fromConfig = Platform.OS === "ios" ? config?.ios?.buildNumber : config?.android?.versionCode;
  if (fromConfig !== undefined && fromConfig !== null && String(fromConfig) !== "") return String(fromConfig);
  const native = String(Constants.nativeBuildVersion ?? "").trim();
  return native === "" ? undefined : native;
}

/** Reports go where this server says, under the app's own version and build; null: nowhere, what was kept is dropped. */
export async function startErrorReports(config: ErrorReportsConfig | null) {
  const dist = buildNumber();
  const next = config
    ? await createErrorReporter({
        dsn: config.dsn,
        environment: config.environment,
        release: `mobile@${Constants.expoConfig?.version ?? "0"}`,
        ...(dist ? { dist } : {}),
        platform: "javascript",
        runtime: { name: Platform.OS },
      }).catch(() => noErrorReports)
    : noErrorReports;
  reporter = next;
  const kept = waiting;
  waiting = [];
  for (const w of kept) next.capture(w.error, w.tags, w.unhandled, w.extra);
}

/**
 * Errors nothing caught (a tap's handler, a timer) are reported too, before the system's handler goes on. A promise
 * nobody awaited is reported through the engine's own tracker where it has one (`enablePromiseRejectionTracker`, which
 * Hermes has and a test build's JSC may not): enabled only where it exists, and never twice for one promise.
 */
export function catchGlobalErrors() {
  const errorUtils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
  if (errorUtils) {
    const next = errorUtils.getGlobalHandler();
    errorUtils.setGlobalHandler((error, isFatal) => {
      reportError(error, { fatal: Boolean(isFatal) }, true);
      next(error, isFatal);
    });
  }
  enablePromiseRejections();
}

/** Hermes' rejection tracker, when the engine is Hermes and has one: a rejection nobody handled is a report. */
export function enablePromiseRejections(hermes = (globalThis as { HermesInternal?: HermesLike }).HermesInternal) {
  if (!hermes || typeof hermes.enablePromiseRejectionTracker !== "function") return false;
  try {
    hermes.enablePromiseRejectionTracker({
      allRejections: true,
      onUnhandled: (_id, error) => {
        if (reportedRejections.has(error)) return;
        // A rejection is a value, not always an Error: one report per value, held bounded so a loop can't grow it.
        if (reportedRejections.size > 200) reportedRejections.clear();
        reportedRejections.add(error);
        reportError(error, { rejection: true }, true);
      },
      onHandled: () => undefined,
    });
    return true;
  } catch {
    // An engine that says it has the hook and throws on it: no rejections reported, everything else still is.
    return false;
  }
}
