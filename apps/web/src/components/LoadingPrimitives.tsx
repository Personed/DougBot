import {
  Skeleton,
  SkeletonCard,
  SkeletonConversation,
  SkeletonGroup,
  SkeletonList,
  TopProgress,
  useDelayed,
  useMotionCue,
} from "@talos/ui/boot";
import { notifyManager, type Query, useIsMutating, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

/** Placeholder rows for a list (members, routines, PCs, search results…). */
export function LoadingList({
  count = 4,
  avatar = true,
  trailing,
  className,
}: {
  count?: number;
  avatar?: boolean;
  trailing?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <SkeletonList
      label={t("common.loadingList")}
      count={count}
      avatar={avatar}
      trailing={trailing}
      className={className}
    />
  );
}

/** One text line still loading (a summary row, a count): sized at once, shown after 150 ms. */
export function LoadingLine({ width = 180 }: { width?: number | string }) {
  const { t } = useTranslation();
  const shown = useDelayed(true);
  return (
    <span className="loading-line" role="status" aria-label={t("common.loading")}>
      <Skeleton width={width} style={{ visibility: shown ? "visible" : "hidden" }} />
    </span>
  );
}

/** A conversation loading: messages shaped like the real ones (`count`: a thread's replies still on their way). */
export function LoadingConversation({ count }: { count?: number }) {
  const { t } = useTranslation();
  return <SkeletonConversation label={t("common.loadingMessages")} count={count} />;
}

/** Cards (Issues board, Drive, Calendário). */
export function LoadingCards({ count = 3, className }: { count?: number; className?: string }) {
  const { t } = useTranslation();
  return (
    <SkeletonGroup label={t("common.loadingList")} className={className ?? "loading-cards"}>
      {Array.from({ length: count }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholders
        <SkeletonCard key={i} seed={i} lines={2} />
      ))}
    </SkeletonGroup>
  );
}

/** Next step after this long (a long action: install, connect). */
export const STEP_EVERY_MS = 2500;

/** Which step of a long action to show, by time since it started (pure; tests pass a fake clock). */
export const stepAt = (sinceMs: number, nowMs: number, steps: number, everyMs = STEP_EVERY_MS) =>
  Math.min(steps - 1, Math.max(0, Math.floor((nowMs - sinceMs) / everyMs)));

/** The step text of a long action while `active` ("Baixando a skill" → "Lendo os arquivos"…). */
export function useStepText(active: boolean, steps: string[]) {
  const [since, setSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      setSince(null);
      return;
    }
    const start = Date.now();
    setSince(start);
    setNow(start);
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [active]);
  if (!active || since === null || steps.length === 0) return undefined;
  return steps[stepAt(since, now, steps.length)];
}

/**
 * Whether a query's refresh lights the bar: it already has data, it is no background query
 * (`meta: { quiet: true }`), and nothing on screen polls it. A poll (`refetchInterval`) is the app keeping
 * itself fresh, never something the person waits on, and the same query read again on an event (an agent's
 * status, every run that starts or ends) is that same background: with many agents at work it kept the bar
 * running without end.
 */
export function refreshShows(q: Query): boolean {
  if (q.state.fetchStatus !== "fetching" || q.state.data === undefined || q.meta?.quiet === true) return false;
  return !q.observers.some((o) => {
    const every = o.options.refetchInterval;
    const ms = typeof every === "function" ? every(q as never) : every;
    return typeof ms === "number" && ms > 0;
  });
}

/** A thin bar at the top of the page while cached data the person waits on refreshes (`refreshShows`). */
export function RefetchBar() {
  const { t } = useTranslation();
  const cache = useQueryClient().getQueryCache();
  // Not `useIsFetching`: it scans every query on every cache event, each row's observers coming and going included,
  // and with a long conversation on screen that is most of the work of drawing it. A fetch starting or ending is an
  // `updated` event.
  const subscribe = useCallback(
    (change: () => void) => {
      const batched = notifyManager.batchCalls(change);
      return cache.subscribe((e) => {
        if (e.type === "updated" || e.type === "removed") batched();
      });
    },
    [cache],
  );
  const saving =
    useIsMutating({ predicate: (mutation) => !mutation.state.isPaused && mutation.meta?.silent !== true }) > 0;
  const refreshing = useSyncExternalStore(subscribe, () => cache.getAll().some(refreshShows));
  return (
    <>
      <TopProgress active={refreshing || saving} label={t(saving ? "common.loading" : "common.refreshing")} />
      <MutationFeedback />
    </>
  );
}

/** A short acknowledgement for writes, including ones that finish before TopProgress appears.
 * Keep the actual result and any instructions in their original control. Never replay background reads. */
function MutationFeedback() {
  const cache = useQueryClient().getMutationCache();
  const pulse = useRef<HTMLSpanElement>(null);
  const [result, setResult] = useState({ id: 0, failed: false });
  useMotionCue(pulse, result.id, "result");
  useEffect(() => {
    let last = -Infinity;
    return cache.subscribe((event) => {
      if (event.type !== "updated" || event.mutation.meta?.silent === true || document.hidden) return;
      const state = event.action.type;
      if (state !== "success" && state !== "error") return;
      // Coalesce a burst of saves. Never let a rapid sequence strobe.
      const now = performance.now();
      if (now - last < 400) return;
      last = now;
      setResult((previous) => ({ id: previous.id + 1, failed: state === "error" }));
    });
  }, [cache]);
  return <span className="mutation-feedback" ref={pulse} data-error={result.failed || undefined} aria-hidden="true" />;
}
