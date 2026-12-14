import { instanceQuery, meQuery, useApi, useClientLook, useMe } from "@talos/client/boot";
import { setClientProductName } from "@talos/ui/boot";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet, useRouter, useRouterState } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RouterContext } from "@/app/router-context";
import { DesktopDragStrip } from "@/components/DesktopWindow";
import { BootCurtain, DougMoments, WorkspaceSwitch } from "@/components/DougScreens";
import { ErrorScreen } from "@/components/ErrorScreen";
import { PixCheckoutHost } from "@/components/PixCheckout";
import { useBackCloses } from "@/hooks/useBackCloses";
import { rebrandLoaded } from "@/i18n";
import { switchAccount } from "@/lib/accounts";
import { afterBoot } from "@/lib/after-boot";
import { subscribeContextMenuDemand } from "@/lib/context-menu";
import { askForPhone, asksForPhone, inDesktopApp, pageReadyWhenSettled, routeNewWindowLinks } from "@/lib/desktop-env";
import { dispatchPushOpen } from "@/lib/push-open-core";
import { firstScreenPainted } from "@/lib/vitals";

const LazyNotFound = lazy(() => import("@/components/NotFoundScreen").then((m) => ({ default: m.NotFoundScreen })));

function NotFoundFallback() {
  return (
    <Suspense fallback={null}>
      <LazyNotFound />
    </Suspense>
  );
}

const LazyContextMenuHost = lazy(() =>
  import("@/components/DesktopMenus").then((m) => ({ default: m.ContextMenuHost })),
);

function LazyContextMenu() {
  const [needed, setNeeded] = useState(inDesktopApp);
  useEffect(() => {
    if (needed) return;
    return subscribeContextMenuDemand(() => setNeeded(true));
  }, [needed]);
  if (!needed) return null;
  return (
    <Suspense fallback={null}>
      <LazyContextMenuHost />
    </Suspense>
  );
}

// An account on its way out sees only this screen: it brings the deletion and sign-in forms, which no other page of the
// first load needs, so it loads when an account has a deletion date (ADR 0088).
const AccountDeletingScreen = lazy(() =>
  import("@/components/Standing").then((m) => ({ default: m.AccountDeletingScreen })),
);

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Root,
  notFoundComponent: NotFoundFallback,
  errorComponent: ErrorScreen,
});

function Root() {
  // A client's page of the installation's approval portal (docs/adr/doug-0031-embedded-approval-portal.md): no account,
  // so none of the signed-in app is asked for — no `useMe`, no push listener, no desktop bridge. It is only its own
  // page and its own `/p/api/<token>` data.
  const isPortal = useRouterState({
    select: (s) => s.location.pathname === "/p" || s.location.pathname.startsWith("/p/"),
  });
  if (isPortal) return <Outlet />;
  return <SignedIn />;
}

function SignedIn() {
  // agentes for Mac: the workspace has its title bar (org.$orgId.tsx); every other page drags from the top.
  const inWorkspace = useRouterState({ select: (s) => s.location.pathname.startsWith("/org/") });
  const router = useRouter();
  const me = useMe().data;
  const deletion = me?.user.deletion;
  const api = useApi();
  const myId = me?.user.id ?? null;
  useBackCloses();
  // In the app: once this first screen is on the glass with its first data (or its skeletons, on a slow network), the
  // app's cover over the window goes.
  const queryClient = useQueryClient();
  useEffect(firstScreenPainted, []);
  useEffect(
    () =>
      pageReadyWhenSettled({
        fetching: () => queryClient.isFetching(),
        subscribe: (listener) => queryClient.getQueryCache().subscribe(listener),
      }),
    [queryClient],
  );
  // In the app: a link to another site opens in the browser, one to this server in the window (main-window.ts).
  useEffect(() => (inDesktopApp() ? routeNewWindowLinks() : undefined), []);
  // The app opens a page of the site that is already open (the tray, a notification, ⌘-click) without
  // loading it again: the route moves (main-window.ts). Downloads and the API go as a plain load.
  useEffect(() => {
    if (!inDesktopApp()) return;
    const w = window as { __agentesNavigate?: (path: string) => void };
    w.__agentesNavigate = (path) => {
      if (!path.startsWith("/") || path.startsWith("//")) return;
      // "Show QR code" in the app: the dialog over the page the person is on.
      if (asksForPhone(new URL(path, window.location.origin).search)) askForPhone();
      else if (path.startsWith("/api/")) window.location.assign(path);
      else router.history.push(path);
    };
    return () => {
      delete w.__agentesNavigate;
    };
  }, [router]);
  // A click on a browser notification while the app is open in a tab (ADR 0071): the open workspace opens it
  // where its inbox would (`PushOpens`); on any other page the tab moves to its address.
  // One for another account signed in on this browser (ADR 0183): the browser moves to it, then opens it.
  useEffect(() => {
    if (!myId || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const inTest = Boolean((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT);
    let cancelled = false;
    let stop: (() => void) | undefined;
    const start = () => {
      if (cancelled) return;
      void import("@/lib/web-push").then(({ listenForPushOpens }) => {
        if (cancelled) return;
        stop = listenForPushOpens((click) => {
          const theirs = click.data?.user;
          if (theirs && theirs !== myId) return void switchAccount(api, theirs, click.path).catch(() => {});
          dispatchPushOpen(click, (path) => router.history.push(path));
        });
      });
    };
    if (inTest) {
      start();
      return () => {
        cancelled = true;
        stop?.();
      };
    }
    const off = afterBoot(start);
    return () => {
      cancelled = true;
      off();
      stop?.();
    };
  }, [router, api, myId]);
  return (
    <>
      <ClientBrand />
      {inDesktopApp() && !inWorkspace && <DesktopDragStrip />}
      <LazyContextMenu />
      <BootCurtain />
      <WorkspaceSwitch />
      <DougMoments />
      <PixCheckoutHost />
      {deletion ? (
        <Suspense fallback={null}>
          <AccountDeletingScreen dueAt={deletion.dueAt} />
        </Suspense>
      ) : (
        <Outlet />
      )}
    </>
  );
}

/**
 * This server's client customizations (ADR doug-0032), applied once they arrive: the product's name everywhere the app
 * signs it (the signature, the tab's title, the strings it builds from then on: `setClientProductName`) and the
 * highlight's color on the app's own `--db-verde-acento`-fed tokens. A server with no client draws nothing and changes
 * nothing. Draws nothing at all: a side effect, kept in a component so it re-runs when `me` or the instance change.
 */
function ClientBrand() {
  const { i18n } = useTranslation();
  const api = useApi();
  const client = useClientLook();
  // Both answers decide the look, and both start out empty: until they are here, a null name or color means "not
  // read yet", not "none", and clearing the name the boot already set (main.tsx) would flash the build's own on the
  // signature. The color set on `<html>` is the boot's too, so a cleared one also waits for the answers.
  const instance = useQuery(instanceQuery(api));
  const me = useQuery(meQuery(api));
  const known = instance.isSuccess || me.isSuccess;
  useEffect(() => {
    if (!known) return;
    setClientProductName(client.name);
    // The name that arrives after the strings were built (a boot whose `/api/instance` timed out, or a sign-in that
    // answered late): every bundle already in the instance is branded again, as the boot does (ADR doug-0032).
    rebrandLoaded(i18n);
    const root = document.documentElement;
    // The variable paints the highlight; the attribute lets it reach a part of the page that themes itself
    // (doug.css), and is absent on a server with no client, which keeps the identity's green everywhere.
    if (client.accent) {
      root.style.setProperty("--client-accent", client.accent);
      root.dataset.clientAccent = "";
    } else {
      root.style.removeProperty("--client-accent");
      delete root.dataset.clientAccent;
    }
    // The tab's title follows by itself: `rebrandLoaded` announces the name as a language change, and
    // `translateTabTitle` swaps the old default for the new wherever it shows, keeping a page's own title and the
    // unread count in front of it.
  }, [known, client.name, client.accent, i18n]);
  return null;
}
