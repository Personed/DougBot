import { notifyManager } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode, startTransition } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
// Doug: ahead of styles.css, the stylesheets in their old order (vite-boot-styles.ts).
import "./boot-styles";
import "./styles.css";
// The side panel's chat-first look, unlayered after the rest (docs/adr/doug-0078-browser-extension.md).
import "./extension.css";
import {
  authConfigQuery,
  createApiClient,
  createSnapshot,
  instanceQuery,
  keys,
  type Me,
  meQuery,
  notifyOncePerFrame,
  outbox,
  readBoot,
  type WorkspaceBoot,
} from "@talos/client/boot";
import { ErrorBoundary } from "@talos/client/lib/error-boundary";
import { installTitleTips, SKELETON_DELAY_MS, setClientProductName, trackInput, watchSight } from "@talos/ui/boot";
import { AppProviders, type AppServices } from "./app/providers";
import { createQueryClient } from "./app/query-client";
import { backToSignIn } from "./app/unauthorized";
import type { AuthClient } from "./auth/client";
import { lazyAuthClient } from "./auth/lazy";
import { copyPillAddresses } from "./chat/link-pill-copy";
import { ErrorScreen } from "./components/ErrorScreen";
import { PagePending } from "./components/PagePending";
import { ensureFullLocale, type LocaleCode, loadI18n, rebrandLoaded, savedLocale, translateTabTitle } from "./i18n";
import { accountInLink, followAccountChanges, takeAccountMove, watchAccount, withoutAccount } from "./lib/accounts";
import { afterBoot } from "./lib/after-boot";
import { reloadForNewVersion } from "./lib/app-version";
import { handlePreloadError, installStylesheetRetry } from "./lib/asset-retry";
import { holdBootCover } from "./lib/boot-cover";
import { withComposerDraftsSignOut } from "./lib/composer-draft-signout";
import { paintsFromCriticalCss } from "./lib/critical-paths";
import {
  applyDesktopDevice,
  askForPhone,
  asksForPhone,
  desktopPlatform,
  desktopRenderer,
  inDesktopApp,
} from "./lib/desktop-env";
import { dropKeylessKeyEvents, tolerateForeignDomEdits } from "./lib/dom-guard";
import { catchEarlyErrors, reportError, setErrorScope, startErrorReports } from "./lib/error-reports";
import { pageScrollReset } from "./lib/page-scroll";
import { installScrollingMark } from "./lib/scrolling-mark";
import { bindPollingToSight } from "./lib/sight-polling";
import { snapshotStore } from "./lib/snapshot-store";
import { STORAGE_KEYS, sessionStore } from "./lib/storage";
import { createToastStore } from "./lib/toast";
import { noteSnapshotRestore, startVitals } from "./lib/vitals";
import { resumeWorkspaceSwitch } from "./lib/workspace-switch";
import { routeTree } from "./routeTree.gen";

// Errors from the very start wait for the server to say where reports go (ADR 0104), asked before anything that can
// fail to load (the locale's chunk): a boot that breaks is reported too.
catchEarlyErrors();
tolerateForeignDomEdits();
dropKeylessKeyEvents();
const earlyFetchStore = (window as { __agentesEarlyFetch?: Record<string, Promise<Response>> }).__agentesEarlyFetch;
const api = createApiClient({
  fetch: earlyFetchStore
    ? (input, init) => {
        const method = (init?.method ?? "GET").toUpperCase();
        if (
          method === "GET" &&
          typeof input === "string" &&
          Object.hasOwn(earlyFetchStore, input) &&
          !init?.signal?.aborted
        ) {
          const pending = earlyFetchStore[input];
          delete earlyFetchStore[input];
          if (pending) return pending;
        }
        return fetch(input, init);
      }
    : undefined,
});
const authConfig = api.account.authConfig();
void authConfig.then(
  (config) => startErrorReports(config.errorReports ?? null),
  () => startErrorReports(null),
);
// The language's file is the app's own too: index.html's boot fallback reloads or says so, and the error is reported.
// The first screen waits for it, and for nothing else: a server deployed for one client (ADR doug-0032) is named
// beside it, the strings load as they do on any server, and the name reaches them when its answer does.
// Public, one request, asked before the language's file so both travel together: a server with a client sets the name, rebrands
// the bundles already loaded (`rebrandLoaded`, which rewrites the tab's title too) and leaves its answer in the
// cache. A server with no client, or one that doesn't answer, changes nothing at all.
function capturePromise<T>(promise: Promise<T>): () => Promise<T> {
  const settled = promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  return () =>
    settled.then((result) => {
      if (result.ok) return result.value;
      throw result.error;
    });
}

const instanceAnswer = api.system.instance();
const asAccountEarly = accountInLink(window.location.search);
const skipsEarlyMe =
  /^\/(?:forgot-password|reset-password|invite|terms|privacy|termos|privacidade|download|empresas)(?:\/|$)/.test(
    window.location.pathname,
  );
const earlyOrgId = /^\/org\/([^/?#]+)/.exec(window.location.pathname)?.[1] ?? null;
const accountMoved = takeAccountMove();
const hasSavedSnapshot = (() => {
  try {
    return typeof localStorage === "undefined" || localStorage.getItem("agentes.snapshot.v1") === "1";
  } catch {
    return true;
  }
})();
let earlySnapshotRead: Promise<string | null> | null =
  !accountMoved && !asAccountEarly && hasSavedSnapshot ? snapshotStore.read() : null;
// Overlap auth/workspace/snapshot reads with locale chunk download so boot avoids client waterfalls.
const readEarlyMe = !asAccountEarly && !skipsEarlyMe ? capturePromise(api.account.me()) : null;
const readEarlyBoot =
  !asAccountEarly && earlyOrgId && api.orgs.boot ? capturePromise<WorkspaceBoot>(api.orgs.boot(earlyOrgId)) : null;
const i18n = await loadI18n(savedLocale()).catch((error: unknown) => {
  window.__agentesBootFailed?.();
  throw error;
});
document.documentElement.lang = i18n.language;
translateTabTitle(i18n);
// In the desktop app (ADR 0036): the site draws the window's title bar (desktop.css), with room for a Mac's
// buttons only there; and "this Mac" is this computer's own name.
const platform = desktopPlatform();
if (platform) {
  document.documentElement.dataset.desktop = platform;
  applyDesktopDevice(i18n, platform);
  if (asksForPhone(window.location.search)) askForPhone();
  // Painted in software (Linux's WebKitGTK): the skies stand still, or their frames keep a core busy (holdSkies), and
  // desktop.css drops the blurs and endless loops.
  const renderer = desktopRenderer();
  if (renderer) document.documentElement.dataset.desktopRenderer = renderer;
  if (renderer === "cpu") void import("@talos/ui/sky/engine").then((m) => m.holdSkies());
}
// Focus rings only while the keys move the focus (`data-pointer` on <html>, read by the stylesheet).
// Focus rings follow keyboard navigation; `watchSight` pauses idle loops when nobody is looking (ADR 0228).
watchSight();
bindPollingToSight();
trackInput();
installTitleTips();
document.addEventListener("copy", copyPillAddresses);
// The agent's side shows its scrollbar only while it scrolls (lab.css).
installScrollingMark();
const toasts = createToastStore();

const onUnauthorized = () => backToSignIn({ router, queryClient, toasts, i18n });

const queryClient = createQueryClient({
  onUnauthorized,
  onMutationError: (message) => toasts.show(message, "error"),
  describeError: (error) => import("@talos/client/lib/errors").then((m) => m.errorText(i18n.t, error, i18n.language)),
});
if (!(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT) {
  notifyManager.setScheduler(notifyOncePerFrame());
  notifyManager.setBatchNotifyFunction((callback) => startTransition(callback));
}
startVitals(api, queryClient);

// The answers above are the cache's: the sign-in guards don't ask again, and the first render's `useClientLook` reads
// the client's name without a second request.
void queryClient.prefetchQuery({ ...authConfigQuery(api), queryFn: () => authConfig });
void queryClient.prefetchQuery({ ...instanceQuery(api), queryFn: () => instanceAnswer });
void instanceAnswer.then(
  (instance) => {
    // The language's bundle was branded when it downloaded, before the answer was here (ADR doug-0032): the bundles
    // already in the instance are branded again, so every string drawn from now on reads the client's name — and the
    // tab's title, already written as the build's, follows. A second call (the render's `ClientBrand`) is a no-op.
    if (instance.client?.name) {
      setClientProductName(instance.client.name);
      rebrandLoaded(i18n);
    }
  },
  () => {},
);

// The last lists and chats saved on this device show at once; everything revalidates as usual.
const bootSnapshotStore = earlySnapshotRead
  ? {
      ...snapshotStore,
      read: () => {
        if (earlySnapshotRead) {
          const pending = earlySnapshotRead;
          earlySnapshotRead = null;
          return pending;
        }
        return snapshotStore.read();
      },
    }
  : snapshotStore;
const snapshot = createSnapshot(queryClient, bootSnapshotStore);
snapshot.start();
// Another of the browser's accounts took this tab (ADR 0183), by the workspace menu or by the address the desktop app
// opened (`?as=`): what the one before saved or left waiting to send stays behind.
const asAccount = asAccountEarly;
if (accountMoved || (asAccount && inDesktopApp())) sessionStore.remove(STORAGE_KEYS.outbox);
// In the browser extension's side panel: load extension bridge only when embedded inside an extension frame.
if (
  typeof window !== "undefined" &&
  window.parent !== window &&
  (new URLSearchParams(window.location.search).get("surface") === "extension" ||
    (() => {
      try {
        return window.sessionStorage.getItem("doug.surface") === "extension";
      } catch {
        return false;
      }
    })())
) {
  void import("./lib/extension").then((m) => m.startExtensionBridge());
}
followAccountChanges();
// A workspace switch that loaded this page (another account): its curtain goes on here.
resumeWorkspaceSwitch();
watchAccount(api, () => queryClient.getQueryData<Me | null>(keys.me)?.user.id ?? null);
// What waits for the connection survives a reload of this tab: a new version loaded after a deploy, for one.
outbox.keep(queryClient, {
  read: () => sessionStore.get(STORAGE_KEYS.outbox),
  write: (value) => sessionStore.set(STORAGE_KEYS.outbox, value),
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void snapshot.flush();
});
/** Opening never waits longer than this for the snapshot (a slow disk loads from the server instead). */
const SNAPSHOT_WAIT_MS = 300;

const pageScroll = pageScrollReset();
const router = createRouter({
  routeTree,
  context: { queryClient, api },
  defaultPreload: "intent",
  defaultPreloadStaleTime: 30_000,
  // A page change keeps the screen before until the next one is ready; past 150 ms (the kit's skeleton delay) the next
  // page's skeleton stands in, for at least 300 ms on web so it never flashes, or 0 ms in the desktop shell.
  defaultPendingMs: SKELETON_DELAY_MS,
  defaultPendingMinMs: inDesktopApp() ? 0 : 300,
  defaultPendingComponent: PagePending,
  scrollRestoration: true,
  scrollToTopSelectors: pageScroll.selectors,
  // No View Transitions: they freeze the whole page while the next one renders (the sidebar's pill
  // stalled mid-slide). Each page's main fades in on mount instead (layout.css).
});

router.subscribe("onBeforeLoad", (event) => {
  pageScroll.track(event);
  if (event.fromLocation && event.pathChanged) void ensureFullLocale(i18n, i18n.language as LocaleCode);
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

// What an error report says about where it happened: the route's pattern, the workspace and the person, by id.
router.subscribe("onResolved", () => {
  const match = router.state.matches.at(-1);
  setErrorScope({
    route: match?.routeId,
    orgId: (match?.params as { orgId?: string } | undefined)?.orgId,
    userId: queryClient.getQueryData<Me | null>(keys.me)?.user.id,
  });
});

// Back from a provider's sign-in that didn't connect (a connector, the GitHub App, a mailbox): why, once.
if (/[?&](?:connector_error|github_app_error|github_app|mail)=/.test(window.location.search)) {
  void import("./lib/return-notices").then((m) => m.showReturnNotices(i18n.t, toasts.show));
}

function createLazyBetterAuthClient(origin: string, language: () => string): AuthClient {
  return lazyAuthClient(() => import("./auth/better-auth").then((m) => m.createBetterAuthClient(origin, language)));
}

function withLazyWebPushSignOut(client: AuthClient): AuthClient {
  return {
    ...client,
    async signOut() {
      const mod = await import("./lib/web-push").catch(() => null);
      return mod ? mod.withWebPushSignOut(client, api).signOut() : client.signOut();
    },
  };
}

const services: AppServices = {
  api,
  // Signing out also stops this browser's notifications for the account (ADR 0071) and forgets unsent texts.
  auth: withComposerDraftsSignOut(
    withLazyWebPushSignOut(createLazyBetterAuthClient(window.location.origin, () => i18n.language)),
  ),
  queryClient,
  i18n,
  toasts,
};

// The confirmation email's link: wherever `/` then goes, the person hears how it went.
if (/[?&]email_confirmed(?:=|&|$)/.test(window.location.search)) {
  void import("./lib/email-confirmation").then(({ emailConfirmedToast, announceConfirmation }) => {
    const confirmation = emailConfirmedToast(window.location.search);
    if (!confirmation) return;
    window.history.replaceState(null, "", window.location.pathname);
    void announceConfirmation(confirmation, {
      auth: services.auth,
      t: i18n.t,
      show: toasts.show,
      me: () => queryClient.fetchQuery({ ...meQuery(api), staleTime: 0 }),
    });
  });
}

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing from index.html");
// index.html's boot screen stays over the app until the app draws something of its own, then fades into it.
holdBootCover(root);

// The address names an account. In the desktop app, whose window the app itself steers, the browser moves to it
// before anything is read; refused (not signed in on this window any more), the page opens as whoever is. In a
// browser a link never moves the account by itself: whoever opened the address (the service worker, for a clicked
// notification) moved it first, and the name only keeps the account before's saved start out of this load.
if (asAccount) {
  const { pathname, search, hash } = window.location;
  window.history.replaceState(window.history.state, "", withoutAccount(pathname, search, hash));
}
const arrived =
  asAccount && inDesktopApp() ? api.account.switchDeviceAccount(asAccount).catch(() => {}) : Promise.resolve();
let earlyMeStarted = false;
let earlyBootStarted = false;
const startEarlyMe = () => {
  if (!readEarlyMe || earlyMeStarted) return;
  earlyMeStarted = true;
  void queryClient.prefetchQuery({ ...meQuery(api), queryFn: readEarlyMe });
};
const startEarlyBoot = () => {
  if (!earlyOrgId || !readEarlyBoot || earlyBootStarted) return;
  earlyBootStarted = true;
  void readBoot(queryClient, api, earlyOrgId, { prefetched: readEarlyBoot() });
};
if (!accountMoved && !asAccount && !hasSavedSnapshot) {
  startEarlyMe();
  startEarlyBoot();
}
const restoreStartedAt = performance.now();
let revalidatedMe = false;
const restored = arrived
  .then(() =>
    accountMoved || asAccount
      ? snapshotStore.remove().then(() => false)
      : hasSavedSnapshot
        ? snapshot.restore()
        : false,
  )
  .catch(() => false)
  .then((found) => {
    noteSnapshotRestore({ hit: Boolean(found), parseMs: Math.round(performance.now() - restoreStartedAt) });
    if (!found) {
      if (!queryClient.getQueryState(keys.me)) startEarlyMe();
      startEarlyBoot();
      return;
    }
    outbox.show(queryClient);
    const recheckMe = () => {
      if (readEarlyMe && !revalidatedMe) {
        revalidatedMe = true;
        return readEarlyMe();
      }
      return api.account.me();
    };
    void queryClient
      .fetchQuery({ ...meQuery(api), queryFn: recheckMe, staleTime: 0 })
      .then((me) => {
        if (!me) onUnauthorized();
      })
      .catch(() => {});
    startEarlyBoot();
  });
/** A render error a boundary caught (the error screen) or none did: logged as React would, and reported. */
const renderError = (error: unknown) => {
  console.error(error);
  reportError(error);
};

// Failed lazy or deferred stylesheets (e.g. brief local-server restart) retry automatically instead of staying unstyled.
installStylesheetRetry();
// A page's code or stylesheet chunk failed to preload: wait for the server to answer before reloading, never into chrome-error://.
window.addEventListener("vite:preloadError", (event) => {
  void handlePreloadError(event, { reload: () => reloadForNewVersion() });
});
// Local server restarted and is answering again (desktop cover.ts): refetch active queries so open views recover.
window.addEventListener("agentes:server-recovered", () => {
  void queryClient.refetchQueries({ type: "active" });
});

// In the desktop shell, warm an immutable hashed `/assets/*` cache lazily after load without delaying boot.
if (inDesktopApp() && typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  const registerAssetSw = () => {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  };
  if (document.readyState === "complete") registerAssetSw();
  else window.addEventListener("load", registerAssetSw, { once: true });
}

// The account the address names comes first, however long its answer takes: the page never opens as another one.
void arrived
  .then(() => Promise.race([restored, new Promise((resolve) => setTimeout(resolve, SNAPSHOT_WAIT_MS))]))
  .then(() => {
    createRoot(root, { onCaughtError: renderError, onUncaughtError: renderError }).render(
      <StrictMode>
        {/* Above the router's own boundary: a provider that throws (theme, toasts, sign-in) gets the crash screen. */}
        <ErrorBoundary
          fallback={(error) => (
            <I18nextProvider i18n={i18n}>
              <ErrorScreen error={error as Error} reset={() => window.location.reload()} />
            </I18nextProvider>
          )}
        >
          <AppProviders services={services}>
            <RouterProvider router={router} />
          </AppProviders>
        </ErrorBoundary>
      </StrictMode>,
    );
    const loadDeferredCss = () => {
      const list = (window as { __agentesDeferredCss?: unknown }).__agentesDeferredCss;
      if (!Array.isArray(list) || list.length === 0) return;
      for (const item of list) {
        if (typeof item !== "string" || !item) continue;
        if (document.querySelector(`link[rel="stylesheet"][href="${item}"]`)) continue;
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.crossOrigin = "";
        link.href = item;
        document.head.appendChild(link);
      }
    };
    // The rest of the stylesheet and the app's later work come at the first quiet moment after the first screen
    // (`afterBoot`), never on the person's first click: that moved the whole recalculation onto it.
    const scheduleDeferredCss = () => {
      let done = false;
      const fire = () => {
        if (done) return;
        done = true;
        offBoot();
        offNavigate();
        loadDeferredCss();
      };
      // Another screen than the first one the critical stylesheet was cut for: its rules come now.
      const offNavigate = router.subscribe("onBeforeNavigate", ({ toLocation }) => {
        if (!paintsFromCriticalCss(toLocation.pathname)) fire();
      });
      const offBoot = afterBoot(fire);
      if (!paintsFromCriticalCss(window.location.pathname)) fire();
    };
    const schedulePostBoot = () => {
      afterBoot(
        () => void import("./app/post-boot").then((m) => m.startPostBoot({ i18n, toasts, router, queryClient })),
      );
    };
    if (document.readyState === "complete") {
      scheduleDeferredCss();
      schedulePostBoot();
    } else {
      window.addEventListener(
        "load",
        () => {
          scheduleDeferredCss();
          schedulePostBoot();
        },
        { once: true },
      );
    }
  });
