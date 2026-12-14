import { useMe } from "@talos/client/boot";
import { useRouter } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { dougMomentNow, subscribeDougMoment } from "@/lib/doug-moments";
import { orgOfPath, startWorkspaceSwitch, subscribeWorkspaceSwitch, workspaceSwitchNow } from "@/lib/workspace-switch";

const LazyBootSplashScene = lazy(() => import("./DougOverlayScenes").then((m) => ({ default: m.BootSplashScene })));
const LazyBootCurtainScene = lazy(() => import("./DougOverlayScenes").then((m) => ({ default: m.BootCurtainScene })));
const LazySwitchCurtainScene = lazy(() =>
  import("./DougOverlayScenes").then((m) => ({ default: m.SwitchCurtainScene })),
);
const LazyDougMomentScene = lazy(() => import("./DougOverlayScenes").then((m) => ({ default: m.DougMomentScene })));

/**
 * The opening is held while any page loads (`BootSplash`, the routes' pending screen) and played by one curtain at the
 * root (`BootCurtain`), so it outlives the page that held it: when the page is ready the Doug lands on the sidebar's
 * logo (docs/adr/doug-0060-animations.md, addendum 2026-11-30). Where no curtain is mounted (the error screen stands in
 * for the root) `BootSplash` draws the opening itself.
 */
let bootHolds = 0;
let bootHosts = 0;
const bootListeners = new Set<() => void>();
const bootTell = () => {
  for (const l of bootListeners) l();
};
const subscribeBoot = (l: () => void) => {
  bootListeners.add(l);
  return () => bootListeners.delete(l);
};
const bootHeld = () => bootHolds > 0;
const bootHosted = () => bootHosts > 0;

/**
 * The whole app loading (the workspace's first load, docs/adr/doug-0060-animations.md, addendum 2026-11-29): the Doug
 * walks in, jumps into his tile and becomes the logo, the name under it. With the root's curtain mounted it only holds
 * it; during a workspace switch the switch's curtain says it instead.
 */
export function BootSplash() {
  const note = useSyncExternalStore(subscribeWorkspaceSwitch, workspaceSwitchNow, workspaceSwitchNow);
  const hosted = useSyncExternalStore(subscribeBoot, bootHosted, bootHosted);
  useLayoutEffect(() => {
    bootHolds += 1;
    bootTell();
    return () => {
      bootHolds -= 1;
      bootTell();
    };
  }, []);
  if (hosted) return null;
  return (
    <Suspense fallback={null}>
      <LazyBootSplashScene note={note} />
    </Suspense>
  );
}

/** The root's curtain for the opening: shown while a page holds it, it lands on the sidebar's logo when released. */
export function BootCurtain() {
  const held = useSyncExternalStore(subscribeBoot, bootHeld, bootHeld);
  const note = useSyncExternalStore(subscribeWorkspaceSwitch, workspaceSwitchNow, workspaceSwitchNow);
  const [showing, setShowing] = useState(false);
  useLayoutEffect(() => {
    bootHosts += 1;
    bootTell();
    return () => {
      bootHosts -= 1;
      bootTell();
    };
  }, []);
  useEffect(() => {
    if (held && !note) setShowing(true);
  }, [held, note]);
  if (!showing) return null;
  return (
    <Suspense fallback={null}>
      <LazyBootCurtainScene leaving={!held} onLeft={() => setShowing(false)} />
    </Suspense>
  );
}

/**
 * The curtain over the app while it moves to another workspace: the Doug walks out of his tile and back in, "Switching
 * workspace…" and the workspace's name. It starts on any move from one workspace to another (and goes on in a page
 * that loaded for one, `resumeWorkspaceSwitch`), and goes once the workspace is there and it showed long enough.
 */
export function WorkspaceSwitch() {
  const router = useRouter();
  const me = useMe().data;
  const note = useSyncExternalStore(subscribeWorkspaceSwitch, workspaceSwitchNow, workspaceSwitchNow);

  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
        const from = fromLocation ? orgOfPath(fromLocation.pathname) : null;
        const to = orgOfPath(toLocation.pathname);
        if (!from || !to || from === to) return;
        startWorkspaceSwitch(me?.organizations.find((o) => o.id === to)?.name ?? "", to);
      }),
    [router, me],
  );

  if (!note) return null;
  return (
    <Suspense fallback={null}>
      <LazySwitchCurtainScene key={note.at} note={note} />
    </Suspense>
  );
}

/**
 * The Doug's moments over the app (docs/adr/doug-0060-animations.md, addendum 2026-11-30): a workspace made and
 * signing out. Loaded lazily when a moment plays.
 */
export function DougMoments() {
  const moment = useSyncExternalStore(subscribeDougMoment, dougMomentNow, dougMomentNow);
  if (!moment) return null;
  return (
    <Suspense fallback={null}>
      <LazyDougMomentScene key={moment.at} moment={moment} />
    </Suspense>
  );
}
