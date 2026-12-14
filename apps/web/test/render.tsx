import { afterAll, beforeAll } from "bun:test";
import type { ApiClient, SocketFactory } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { domWindow } from "@talos/ui/testing/dom";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { type ReactNode, StrictMode, useEffect } from "react";
import { AppProviders, type AppServices } from "@/app/providers";
import { createQueryClient } from "@/app/query-client";
import type { RouterContext } from "@/app/router-context";
import { backToSignIn } from "@/app/unauthorized";
import type { AuthClient } from "@/auth/client";
import { OrgProvider } from "@/components/org-context";
import { loadSidebarState } from "@/components/shell-events";
import { forgetComposerDrafts } from "@/hooks/useComposerDraft";
import { createI18n, type LocaleCode, setLocale } from "@/i18n";
import { dougMomentNow, endDougMoment } from "@/lib/doug-moments";
import { loadPaneWidth } from "@/lib/right-pane-width";
import { loadSidebarWidths } from "@/lib/sidebar-width";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";
import { createToastStore } from "@/lib/toast";
import { RealtimeProvider } from "@/realtime/context";
import { routeTree } from "@/routeTree.gen";
import { fakeLiveOf, ORG_ID } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { fakeSockets } from "./fake-socket";

// Screen tests check end states: with reduced motion, streamed text shows whole at once and scrolls
// jump instead of gliding. The reveal pace itself is unit-tested in `chat-motion.test.ts`. It stays for the rest of
// the process: a file after this one that needs motion says so (agent-cursor.test.tsx).
domWindow().happyDOM.settings.device.prefersReducedMotion = "reduce";

export function makeServices(
  api: ApiClient,
  auth: AuthClient = createFakeAuth().auth,
  createSocket: SocketFactory = fakeSockets().factory,
  onUnauthorized: () => void = () => {},
): AppServices {
  const toasts = createToastStore();
  const i18n = createI18n("pt-BR");
  const queryClient = createQueryClient({
    onUnauthorized,
    onMutationError: (m) => toasts.show(m, "error"),
    describeError: (error) => errorText(i18n.t, error, i18n.language),
  });
  // A query that retries by itself (an invitation that got no answer) does so at once.
  queryClient.setDefaultOptions({ queries: { retry: false, retryDelay: 0, refetchOnWindowFocus: false } });
  return { api, auth, queryClient, i18n, toasts, createSocket };
}

/**
 * The sidebar as its rail for the tests around this call, as a person who collapsed it finds it. The stored choice and
 * the module's copy of it are set together: toggling from what is stored alone opened the sidebar again whenever a
 * file before had left the copy collapsed.
 */
export function withCollapsedSidebar() {
  const choose = (collapsed: boolean) => {
    // A top-level `afterAll` runs once the file's DOM is gone, its storage with it.
    if (collapsed) globalThis.localStorage?.setItem(STORAGE_KEYS.sidebarCollapsed, "1");
    else globalThis.localStorage?.removeItem(STORAGE_KEYS.sidebarCollapsed);
    loadSidebarState();
  };
  beforeAll(() => choose(true));
  afterAll(() => choose(false));
}

/** Lets pending promises and React updates settle. */
export async function settle(times = 3) {
  for (let i = 0; i < times; i++) await act(() => new Promise((r) => setTimeout(r, 0)));
}

/**
 * Waits for what a secret's send led to. The value is sealed first (WebCrypto, off the JS thread), which on a loaded
 * machine outlasts any number of `settle` ticks.
 */
export const afterSealing = (check: () => void) => waitFor(check, { timeout: 10_000 });

export const screen = () => within(document.body);

/** A conversation header's search field, opened from its icon when it is still closed. */
export function headerSearchBox(header = document.querySelector(".channel__header") as HTMLElement) {
  const field = () => within(header).queryByRole("combobox", { name: "Buscar" }) as HTMLInputElement | null;
  if (!field()) fireEvent.click(within(header).getByRole("button", { name: "Buscar" }));
  return field() as HTMLInputElement;
}

/**
 * The app in another language, as a person's pick shows it, the page's `lang` too: CI's geometry capture keeps a
 * screen per language, so a test's worst case in German or Japanese is measured there.
 */
export async function showIn(services: { i18n: AppServices["i18n"] }, lang: LocaleCode) {
  await act(async () => setLocale(lang, services.i18n));
  await settle(4);
  // Only words changed, which the capture doesn't watch for: it saves the screen in this language now.
  (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
}

/**
 * Elements matching `selector` are on screen once observed, as a browser's IntersectionObserver says (happy-dom's
 * never answers): what streams only while on screen, like the browser card in the conversation, streams. Returns
 * the undo.
 */
export function onScreen(selector: string) {
  const native = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    answer: IntersectionObserverCallback;
    constructor(answer: IntersectionObserverCallback) {
      this.answer = answer;
    }
    observe(target: Element) {
      if (target.matches(selector))
        this.answer([{ isIntersecting: true, target } as IntersectionObserverEntry], this as never);
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;
  return () => {
    globalThis.IntersectionObserver = native;
  };
}

/**
 * A dialog that closes stays on screen until `endExit`, as a browser keeps it through its exit animation (Radix waits
 * for one): what it shows while it closes can be checked. The next app rendered starts without it.
 */
export function exitsLast() {
  const sheet = document.createElement("style");
  sheet.dataset.exitsLast = "";
  sheet.textContent = '.ac-dialog[data-state="closed"] { animation-name: dialog-out; }';
  document.head.append(sheet);
}

/** Ends the exit of a dialog that `exitsLast` keeps on screen. */
export const endExit = (dialog: Element) =>
  act(async () => void fireEvent.animationEnd(dialog, { animationName: "dialog-out" }));

const forgetExits = () => {
  for (const sheet of document.querySelectorAll("style[data-exits-last]")) sheet.remove();
};

/**
 * Renders one page inside the app providers and a minimal router (for
 * `<Link>`), optionally inside an organization (sidebar context + realtime).
 */
export async function renderPage(
  node: ReactNode,
  options: {
    api: ApiClient;
    auth?: AuthClient;
    org?: boolean;
    createSocket?: SocketFactory;
    path?: string;
  },
) {
  forgetExits();
  // A live file's socket reaches the fake API's live server (ADR 0196); the rest are the test's to drive.
  const sockets = fakeSockets({ live: fakeLiveOf.get(options.api)?.server });
  const createSocket = options.createSocket ?? sockets.factory;
  const services = makeServices(options.api, options.auth, createSocket);
  const me = await options.api.account.me();
  const content =
    options.org && me?.organizations[0] ? (
      <OrgProvider org={me.organizations[0]} me={me}>
        <RealtimeProvider orgId={me.organizations[0].id} createSocket={createSocket}>
          {node}
        </RealtimeProvider>
      </OrgProvider>
    ) : (
      node
    );
  const root = createRootRouteWithContext<RouterContext>()({ component: Outlet });
  const page = createRoute({ getParentRoute: () => root, path: "$", component: () => content });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [options.path ?? "/page"] }),
    context: { queryClient: services.queryClient, api: options.api },
  });
  const result = render(
    <AppProviders services={services}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  await settle();
  return { ...result, services, router, sockets };
}

/**
 * A moment of the Doug still on screen (a workspace made, signing out) goes with its app, as closing the page ends it:
 * the state is the process's, and its curtain (a `status` over everything) would open on the next test file's screens.
 */
function EndsMomentsWithTheApp() {
  useEffect(
    () => () => {
      if (dougMomentNow()) endDougMoment();
    },
    [],
  );
  return null;
}

/**
 * Renders the real app routes (route guards, redirects) at `path`. `strict`: inside StrictMode, as development runs
 * the app (every effect twice on mounting).
 */
export async function renderApp(
  path: string,
  options: {
    api: ApiClient;
    auth?: AuthClient;
    createSocket?: SocketFactory;
    strict?: boolean;
    /** A reload of the same browser: keep what this browser wrote down (unsent composer text). */
    reload?: boolean;
    /**
     * A channel's members column starts closed since the redesign (docs/adr/doug-0055-redesign-vidro.md). The tests
     * written for the column open it as its person once had; `freshColumns` starts as one who never chose.
     */
    freshColumns?: boolean;
  },
) {
  const columnKey = `${STORAGE_KEYS.membersColumn}.u-walter.${ORG_ID}`;
  if (!options.freshColumns && localStorage.getItem(columnKey) === null) localStorage.setItem(columnKey, "1");
  // Unsent composer text lives in localStorage, a flow's way back in sessionStorage: an app starts like a fresh
  // browser unless the test reloads one.
  if (!options.reload) {
    forgetComposerDrafts();
    sessionStore.remove(STORAGE_KEYS.flowReturn);
  }
  // Each app starts in its own language (pt-BR), whatever page language a test before it showed (`showIn`).
  document.documentElement.lang = "";
  // And with the sidebar as a page load finds it (the stored choice), not as the last app in this process left it.
  loadSidebarState();
  loadSidebarWidths();
  loadPaneWidth();
  forgetExits();
  const sockets = fakeSockets({ live: fakeLiveOf.get(options.api)?.server });
  // An ended session is answered as the app answers it (`main.tsx`).
  const services: AppServices = makeServices(options.api, options.auth, options.createSocket ?? sockets.factory, () =>
    backToSignIn({ router, ...services }),
  );
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient: services.queryClient, api: options.api },
  });
  const app = (
    <AppProviders services={services}>
      <RouterProvider router={router} />
    </AppProviders>
  );
  const result = render(
    <>
      <EndsMomentsWithTheApp />
      {options.strict ? <StrictMode>{app}</StrictMode> : app}
    </>,
  );
  await settle(6);
  return { ...result, services, router, sockets };
}

/** The "…" of a message's bar, opened: where an agent reply's Útil, Não ajudou and Corrigir resposta are. */
export async function openMoreMenu(bar: HTMLElement) {
  const trigger = within(bar).getByRole("button", { name: "Mais ações da mensagem" });
  trigger.focus();
  await act(async () => {
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyUp(trigger, { key: "Enter" });
  });
  await act(() => new Promise((r) => setTimeout(r, 0)));
  return within(document.body).getByRole("menu");
}
