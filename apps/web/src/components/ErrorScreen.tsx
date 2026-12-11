import { noAnswer } from "@talos/client/boot";
import { BootEmptyState, Button } from "@talos/ui/boot";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useBrowserOffline } from "@/chat/offline";
import { DesktopDragStrip } from "@/components/DesktopWindow";
import { BootSplash } from "@/components/DougScreens";
import { useServerBack } from "@/hooks/useServerBack";
import { onVersionReload, reloadIfStale, reloadingForNewVersion } from "@/lib/app-version";
import { inDesktopApp, pageReadyAfterPaint } from "@/lib/desktop-env";
import { onReportTaken, reportError, reportTaken, shortErrorId } from "@/lib/error-reports";

const LazyDougNap = lazy(() => import("@talos/ui/components/doug-scenes").then((m) => ({ default: m.DougNap })));

/**
 * A page that broke, in place of the router's own screen: a short message, a reload, and the code of its report
 * (ADR 0104) for whoever asks for help, once the report is on its way. Without reports there is no code to give. It
 * stands in for the root's own component, so in the desktop app it brings the strip the window drags by and lifts
 * the app's cover. Two failures are no crash, so no report and no code: a request that got no answer, or only the
 * proxy's (the server restarting, the network gone), which opens again by itself once the server answers, and a
 * page's file from before a deploy, the boot sky while the new version loads. A crash in a tab a deploy left behind
 * reloads into the new version too.
 */
export function ErrorScreen({ error }: ErrorComponentProps) {
  const { t } = useTranslation();
  const [id] = useState(() => reportError(error));
  const sent = useSyncExternalStore(onReportTaken, () => reportTaken(id));
  const unreachable = noAnswer(error);
  const offline = useBrowserOffline();
  // Back: the Doug wakes in his tile a moment before the page loads again (docs/adr/doug-0060-animations.md).
  const [back, setBack] = useState(false);
  useServerBack(unreachable, () => setBack(true));
  // The sky only while the reload is on its way: a person who stayed (a page asked before leaving) gets the crash back.
  const reloading = useSyncExternalStore(onVersionReload, reloadingForNewVersion);
  useEffect(pageReadyAfterPaint, []);
  useEffect(() => {
    if (!unreachable) void reloadIfStale();
  }, [unreachable]);
  if (reloading) return <BootSplash />;
  const reload = () => window.location.reload();
  return (
    <div className="page page--mid">
      {inDesktopApp() && <DesktopDragStrip />}
      <header className="page__header" data-tauri-drag-region="deep">
        <h1 className="page-title">
          {unreachable
            ? t(back ? "channel.backOnline" : offline ? "empty.offlineTitle" : "empty.unreachableTitle")
            : t("empty.crashTitle")}
        </h1>
      </header>
      {unreachable ? (
        <BootEmptyState
          art={
            <Suspense fallback={null}>
              <LazyDougNap awake={back} />
            </Suspense>
          }
          actions={
            back ? undefined : (
              <Button variant="primary" icon="refresh" onClick={reload}>
                {t("common.retry")}
              </Button>
            )
          }
        >
          {back ? null : t(offline ? "empty.offlineText" : "empty.unreachableText")}
        </BootEmptyState>
      ) : (
        <BootEmptyState
          icon="alert"
          actions={
            <Button variant="primary" icon="refresh" onClick={reload}>
              {t("common.reload")}
            </Button>
          }
        >
          {t("empty.crashText")}
          {id && sent && ` ${t("empty.crashCode", { id: shortErrorId(id) })}`}
        </BootEmptyState>
      )}
    </div>
  );
}
