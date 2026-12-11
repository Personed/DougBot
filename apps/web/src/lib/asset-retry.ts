/**
 * Recovers from transient stylesheet and lazy-chunk failures (e.g. a brief local server restart or network blip):
 * failed `<link rel="stylesheet">` elements (both Vite's lazy CSS chunks and deferred stylesheets) are retried with
 * backoff and again as soon as the server or network comes back, and `vite:preloadError` waits for `/api/health`
 * before reloading so the window never reloads blindly into an unreachable server (`chrome-error://`).
 */
import { HEALTH_PATH } from "@talos/client/boot";

/** Backoff schedule (ms) for retrying a failed stylesheet link. */
export const CSS_RETRY_DELAYS_MS = [500, 1500, 3000, 6000] as const;
/** How often `handlePreloadError` probes `/api/health` before reloading a failed chunk. */
export const PRELOAD_PROBE_DELAYS_MS = [0, 500, 1500, 3000, 5000] as const;

/** Strips our retry cache-buster (`_r=N`) so retries of the same stylesheet share one key. */
export function canonicalHref(raw: string, base: string): string | null {
  try {
    const url = new URL(raw, base);
    if (url.origin !== new URL(base).origin) return null;
    url.searchParams.delete("_r");
    return url.pathname + url.search;
  } catch {
    return null;
  }
}

/** Appends a retry counter query param so Chromium re-fetches instead of reusing a failed cache entry. */
export function retryHref(canonical: string, attempt: number, base: string): string {
  const url = new URL(canonical, base);
  url.searchParams.set("_r", String(attempt));
  return url.pathname + url.search;
}

export interface StylesheetRetryOptions {
  delays?: readonly number[];
  doc?: Document;
  win?: Window;
}

/**
 * Watches for failed `<link rel="stylesheet">` loads across the document (Vite lazy route CSS and deferred CSS) and
 * retries them automatically with backoff, as well as immediately on `online` and `agentes:server-recovered`.
 */
export function installStylesheetRetry(options: StylesheetRetryOptions = {}): () => void {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const delays = options.delays ?? CSS_RETRY_DELAYS_MS;
  const base = win.location?.href || "http://localhost/";

  type Pending = {
    canonical: string;
    attempt: number;
    crossOrigin: string | null;
    link: HTMLLinkElement;
    timer: ReturnType<typeof setTimeout> | null;
  };
  const pending = new Map<string, Pending>();

  const retryNow = (entry: Pending) => {
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    const nextAttempt = entry.attempt + 1;
    if (nextAttempt > delays.length) {
      pending.delete(entry.canonical);
      return;
    }
    entry.attempt = nextAttempt;
    const fresh = doc.createElement("link");
    fresh.rel = "stylesheet";
    if (entry.crossOrigin !== null) fresh.crossOrigin = entry.crossOrigin;
    fresh.dataset.cssRetry = String(nextAttempt);
    fresh.href = retryHref(entry.canonical, nextAttempt, base);
    const oldLink = entry.link;
    entry.link = fresh;
    fresh.addEventListener(
      "load",
      () => {
        pending.delete(entry.canonical);
        if (oldLink.isConnected) oldLink.remove();
      },
      { once: true },
    );
    if (oldLink.parentNode) oldLink.parentNode.insertBefore(fresh, oldLink.nextSibling);
    else doc.head.appendChild(fresh);
    // Clean up an earlier failed retry link right away so <head> never accumulates stale links.
    if (oldLink.dataset.cssRetry && oldLink.isConnected) oldLink.remove();
  };

  const schedule = (link: HTMLLinkElement) => {
    const raw = link.getAttribute("href");
    if (!raw) return;
    const key = canonicalHref(raw, base);
    if (!key) return;
    const existing = pending.get(key);
    const attempt = existing ? existing.attempt : 0;
    if (attempt >= delays.length) {
      pending.delete(key);
      return;
    }
    if (existing?.timer !== null && existing?.timer !== undefined) clearTimeout(existing.timer);
    const entry: Pending = {
      canonical: key,
      attempt,
      crossOrigin: link.getAttribute("crossorigin"),
      link,
      timer: null,
    };
    const wait = delays[attempt] ?? delays[delays.length - 1] ?? 1000;
    entry.timer = setTimeout(() => retryNow(entry), wait);
    pending.set(key, entry);
  };

  const onError = (event: Event) => {
    const target = event.target;
    if (!target || typeof target !== "object") return;
    const el = target as HTMLElement;
    if (el.tagName !== "LINK") return;
    const link = el as HTMLLinkElement;
    if (link.rel !== "stylesheet") return;
    schedule(link);
  };

  const retryAllPending = () => {
    for (const entry of [...pending.values()]) retryNow(entry);
  };

  doc.addEventListener("error", onError, true);
  win.addEventListener("online", retryAllPending);
  win.addEventListener("agentes:server-recovered", retryAllPending);

  return () => {
    doc.removeEventListener("error", onError, true);
    win.removeEventListener("online", retryAllPending);
    win.removeEventListener("agentes:server-recovered", retryAllPending);
    for (const entry of pending.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer);
    }
    pending.clear();
  };
}

export interface PreloadRecoveryDeps {
  probe?: () => Promise<boolean>;
  reload?: () => boolean;
  delays?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

const defaultProbe = async (): Promise<boolean> => {
  try {
    const res = await fetch(HEALTH_PATH, { cache: "no-store", credentials: "same-origin" });
    return res.ok;
  } catch {
    return false;
  }
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let preloadRecovering: Promise<boolean> | null = null;

/**
 * Handles Vite's `vite:preloadError` (failed lazy JS/CSS chunk): prevents an uncaught crash while probing
 * `/api/health` so a transient local-server restart waits until the server answers again before reloading.
 */
export function handlePreloadError(event: Event, deps: PreloadRecoveryDeps = {}): Promise<boolean> {
  event.preventDefault();
  if (preloadRecovering) return preloadRecovering;
  const probe = deps.probe ?? defaultProbe;
  const reload = deps.reload ?? (() => false);
  const delays = deps.delays ?? PRELOAD_PROBE_DELAYS_MS;
  const sleep = deps.sleep ?? defaultSleep;

  preloadRecovering = (async () => {
    try {
      for (const wait of delays) {
        if (wait > 0) await sleep(wait);
        if (await probe()) return reload();
      }
      return false;
    } finally {
      preloadRecovering = null;
    }
  })();
  return preloadRecovering;
}

/** For tests. */
export function resetPreloadRecovery(): void {
  preloadRecovering = null;
}
