import { ErrorBoundary } from "@talos/client/lib/error-boundary";
import { installTitleTips, switchTheme } from "@talos/ui";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import "./fonts.css";
import { AppProvider } from "./app";
import { toolWords } from "./control/activity";
import type { LocalPhase, ServeProblem, SetupStep, Tailnet } from "./control/local-server";
import { DesktopStore, orgName } from "./control/store";
import { readPref } from "./hooks";
import { createElectronHost, inElectron } from "./host/electron";
import type { Scenario } from "./host/fake";
import { type Host, WINDOW_NAMES, type WindowName } from "./host/types";
import { LOCALE_PREF, loadDesktopI18n, pickLocale, switchDesktopLocale, systemLocale } from "./i18n/runtime";
import { ToastProvider } from "./ui/Toast";
import { baseName } from "./ui/time";
import { WindowError } from "./WindowError";

const params = new URLSearchParams(window.location.search);
const asked = params.get("window");
const scenario = params.get("scenario");
const fakeHost = inElectron()
  ? null
  : await import("./host/fake").then(({ createFakeHost, SCENARIOS }) =>
      createFakeHost(
        (WINDOW_NAMES as readonly string[]).includes(asked ?? "") ? (asked as WindowName) : "popover",
        (SCENARIOS as readonly string[]).includes(scenario ?? "") ? (scenario as Scenario) : "selfhost",
        {
          link: params.get("link"),
          found: params.get("found") !== "0",
          someCommands: params.get("commands") === "some",
          macReady: params.get("mac") === "ready",
          here: {
            phase: (params.get("phase") as LocalPhase | null) ?? undefined,
            reach: params.get("reach") === "1",
            back: params.get("back"),
            run: params.get("run") !== "0",
            owner: params.get("owner") !== "0",
            usage: params.get("usage") !== "0",
            tailscale: (params.get("tailscale") as Tailnet["state"] | null) ?? undefined,
            installed: params.get("installed") === "terminal" ? "terminal" : undefined,
            claim: params.get("claim") === "1",
            serving: params.get("serving") !== "0",
            fail: (params.get("fail") as SetupStep | null) ?? undefined,
            reason: (params.get("reason") as ServeProblem["reason"] | null) ?? undefined,
            hold: (params.get("hold") as SetupStep | null) ?? undefined,
            otherBuild: params.get("other") === "1",
          },
        },
      ),
    );
const host: Host = fakeHost ?? createElectronHost();
document.body.dataset.window = host.window;
document.body.dataset.desktop = host.platform;
document.documentElement.dataset.desktop = host.platform;
const LazyNotch = lazy(() => import("./windows/Notch").then((m) => ({ default: m.Notch })));
const WindowView = lazy(() => import("./WindowView").then((m) => ({ default: m.WindowView })));
const LazyDevFrame = lazy(() => import("./dev/DevFrame").then((m) => ({ default: m.DevFrame })));
// The browser harness stands for a Mac's screen, not the browser's: a headless one reports 600 px, which would cap the
// popover (`--pop-room`) lower than any Mac's menu bar ever does. The app reads the real screen.
if (fakeHost && window.screen.availHeight < 860) {
  Object.defineProperty(window.screen, "availHeight", { value: 860, configurable: true });
}

const needWebAssets = host.window !== "notch";
// The browser's own language, or `?lang=` while designing.
const [i18n] = await Promise.all([
  loadDesktopI18n(fakeHost && params.get("lang") ? pickLocale([params.get("lang")]) : systemLocale(), host.platform, {
    webStrings: needWebAssets,
  }),
  ...(needWebAssets ? [import("./styles.css"), import("./lab.css")] : []),
]);
document.documentElement.lang = i18n.language;
// A language picked in Preferences reaches every open window.
window.addEventListener("storage", (e) => {
  if (e.key === `agentes.desktop.${LOCALE_PREF}`) {
    switchDesktopLocale(i18n, systemLocale(), host.platform, { webStrings: needWebAssets });
  }
});

// Light or dark like the system (`?theme=` while designing). The real notch panel always renders on a black cutout.
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const forced = fakeHost ? params.get("theme") : null;
const applyTheme = () => {
  if (!fakeHost && host.window === "notch") {
    switchTheme("dark");
    return;
  }
  switchTheme(forced === "dark" || forced === "light" ? forced : dark.matches ? "dark" : "light");
};
applyTheme();
dark.addEventListener("change", applyTheme);

const store = new DesktopStore(host, {
  notchLite: host.window === "notch",
  // Only the popover window raises notifications (every window has its own store).
  onAccessRequested: (home, request) => {
    if (host.window !== "popover" || !readPref("notify", true)) return;
    const title = i18n.t("desktop.tray.notifTitle", { agent: request.agent.name, folder: baseName(request.path) });
    const org = home.status?.org?.name;
    void host.notify(title, org ? `${org} · ${request.reason}` : request.reason).catch(() => {});
  },
  // Always told, whatever the notification preference: a tool turned on from elsewhere must never go unseen.
  onToolAllowed: (home, allowed) => {
    if (host.window !== "popover") return;
    const values = { name: allowed.byName || orgName(home), tool: toolWords(i18n.t, allowed.tool) };
    void host.notify(i18n.t("desktop.tray.allowedTitle", values), i18n.t("desktop.tray.allowedBody")).catch(() => {});
  },
});
store.start();

if (host.window !== "notch") installTitleTips();
const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <AppProvider host={host} store={store}>
          <ToastProvider>
            {/* A window that breaks shows why and a way to try again, never an empty window. */}
            <ErrorBoundary fallback={() => <WindowError />}>
              {fakeHost ? (
                <Suspense fallback={null}>
                  <LazyDevFrame host={fakeHost} />
                </Suspense>
              ) : host.window === "notch" ? (
                <Suspense fallback={null}>
                  <LazyNotch />
                </Suspense>
              ) : (
                <Suspense fallback={null}>
                  <WindowView name={host.window} />
                </Suspense>
              )}
            </ErrorBoundary>
          </ToastProvider>
        </AppProvider>
      </I18nextProvider>
    </StrictMode>,
  );
}
