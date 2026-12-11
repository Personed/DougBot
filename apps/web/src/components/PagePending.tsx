import { useRouterState } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const LazyChannelSkeleton = lazy(() => import("@/chat/ChannelSkeleton").then((m) => ({ default: m.ChannelSkeleton })));
const LazyLoadingPage = lazy(() => import("@/components/LoadingPage").then((m) => ({ default: m.LoadingPage })));

/** What a workspace address is, for the skeleton that stands in for it while its page loads. */
export type PendingShape = "channel" | "dm-agent" | "dm-person" | "thread" | "page" | "none";

/** The skeleton an address gets: a conversation's for a channel, a DM or a thread, a page's for the rest. */
export function pendingShape(pathname: string): PendingShape {
  const inOrg = /^\/org\/[^/]+(\/.*)?$/.exec(pathname);
  if (!inOrg) return "none";
  const rest = inOrg[1] ?? "";
  if (/^\/c\/[^/]+\/?$/.test(rest)) return "channel";
  if (/^\/dm\/agent\/[^/]+\/?$/.test(rest)) return "dm-agent";
  if (/^\/dm\/person\/[^/]+\/?$/.test(rest)) return "dm-person";
  if (/^\/threads\/[^/]+\/?$/.test(rest)) return "thread";
  return "page";
}

/**
 * The router's pending page (`defaultPendingComponent`, main.tsx): a page whose code or data is still on its way after
 * `defaultPendingMs` shows the skeleton of what is coming, in the shell, instead of nothing, and at once: that wait was
 * its delay. Before that the screen before stays. Outside a workspace it draws nothing: the first load's boot screen
 * is still over the app there.
 */
export function PagePending() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const shape = pendingShape(pathname);
  switch (shape) {
    case "channel":
      return (
        <Suspense fallback={null}>
          <LazyChannelSkeleton delayMs={0} />
        </Suspense>
      );
    case "dm-agent":
      return (
        <Suspense fallback={null}>
          <LazyChannelSkeleton dm="agent" delayMs={0} />
        </Suspense>
      );
    case "dm-person":
      return (
        <Suspense fallback={null}>
          <LazyChannelSkeleton dm="person" delayMs={0} />
        </Suspense>
      );
    case "thread":
      return (
        <Suspense fallback={null}>
          <LazyChannelSkeleton thread delayMs={0} />
        </Suspense>
      );
    case "page":
      return (
        <main className="shell__main">
          <div className="page page--mid">
            <Suspense fallback={null}>
              <LazyLoadingPage delayMs={0} />
            </Suspense>
          </div>
        </main>
      );
    default:
      return null;
  }
}
