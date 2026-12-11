import { useAuthConfig, useLocalApp, useLocalAppDocument, useRemoveLocalApp, useUpdateLocalApp } from "@talos/client";
import {
  Alert,
  Button,
  Chip,
  EmptyState,
  Input,
  Menu,
  MenuItem,
  MenuSeparator,
  Popover,
  Select,
  Spinner,
} from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { ErrorState } from "@/components/Loading";
import { desktopHasLocalApps, inLocalAppWindow, type LocalAppInstalledEntry, localAppDesktop } from "@/lib/desktop";
import { useToast } from "@/lib/toast";
import { LocalAppFrame } from "./LocalAppFrame";
import { LocalAppMark } from "./LocalAppMark";
import { useLocalAppError, useLocalAppsWords } from "./words";
import "./local-apps.css";

/**
 * Full-bleed Mini-App runtime header + sandboxed iframe stage (workspace view or standalone Electron/web window).
 * Adapted from OpenMausBot (`src/components/published-apps/LocalAppView.tsx`, Apache-2.0).
 */
export function LocalAppView({
  orgId,
  appId,
  standalone = false,
}: {
  orgId: string;
  appId: string;
  standalone?: boolean;
}) {
  const auth = useAuthConfig();
  const w = useLocalAppsWords();
  const rootClass = standalone ? "la-view la-view--window" : "la-view";

  if (auth.isLoading) {
    return (
      <div className={rootClass}>
        <div className="la-frame__state" aria-busy="true">
          <Spinner />
          <span>{w.frame.loading}</span>
        </div>
      </div>
    );
  }

  if (auth.data?.localApps !== true) {
    return (
      <div className={rootClass}>
        <div className="la-frame__state">
          <EmptyState size="page" icon="layers" title={w.frame.disabledTitle}>
            {w.frame.disabledText}
          </EmptyState>
        </div>
      </div>
    );
  }

  return <LocalAppRuntime orgId={orgId} appId={appId} standalone={standalone} />;
}

function LocalAppRuntime({ orgId, appId, standalone = false }: { orgId: string; appId: string; standalone?: boolean }) {
  const navigate = useNavigate();
  const toast = useToast();
  const w = useLocalAppsWords();
  const say = useLocalAppError();

  const [selectedRev, setSelectedRev] = useState<number | undefined>(undefined);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [installedEntry, setInstalledEntry] = useState<LocalAppInstalledEntry | undefined>(undefined);
  const [desktopBusy, setDesktopBusy] = useState(false);

  const appQuery = useLocalApp(orgId, appId);
  const docQuery = useLocalAppDocument(orgId, appId, selectedRev);
  const update = useUpdateLocalApp(orgId);
  const remove = useRemoveLocalApp(orgId);

  const app = appQuery.data;
  const doc = docQuery.data;
  const hasDesktop = desktopHasLocalApps() || inLocalAppWindow();

  const refreshInstalled = useCallback(async () => {
    if (!hasDesktop) return;
    try {
      const list = await localAppDesktop.listInstalled(orgId);
      setInstalledEntry(list.find((item) => item.appId === appId));
    } catch {
      // Ignore if launcher metadata isn't readable yet.
    }
  }, [hasDesktop, orgId, appId]);

  useEffect(() => {
    void refreshInstalled();
  }, [refreshInstalled]);

  useEffect(() => {
    if (app) {
      document.title = app.name;
    }
  }, [app]);

  if (appQuery.isLoading) {
    return (
      <div className={standalone ? "la-view la-view--window" : "la-view"}>
        <div className="la-frame__state" aria-busy="true">
          <Spinner />
          <span>{w.frame.loading}</span>
        </div>
      </div>
    );
  }

  if (appQuery.isError || !app) {
    return (
      <div className={standalone ? "la-view la-view--window" : "la-view"}>
        <div className="la-frame__state">
          <EmptyState
            size="page"
            icon="layers"
            title={w.frame.notFoundTitle}
            actions={
              !standalone ? (
                <Button asChild>
                  <Link to="/org/$orgId/apps" params={{ orgId }}>
                    {w.frame.backToApps}
                  </Link>
                </Button>
              ) : undefined
            }
          >
            {w.frame.notFoundText}
          </EmptyState>
        </div>
      </div>
    );
  }

  const shownRev = selectedRev ?? doc?.rev ?? app.activeRev;
  const isPinnedRev = app.pinnedRev !== null && app.pinnedRev === shownRev;
  const connectorUses = app.uses.filter((u) => u !== "state");
  const hasShortcut = Boolean(installedEntry?.desktopPath);
  const isInstalled = Boolean(installedEntry?.launcherPath || installedEntry?.installedAt);

  const startRename = () => {
    setDraft(app.name);
    setRenaming(true);
  };

  const commitRename = async () => {
    const trimmed = draft.trim();
    if (!trimmed || trimmed === app.name) {
      setDraft(app.name);
      setRenaming(false);
      return;
    }
    try {
      await update.mutateAsync({ appId: app.id, input: { name: trimmed } });
      toast.show(w.savedName, "success");
      setRenaming(false);
    } catch (error) {
      toast.show(say(error), "error");
    }
  };

  const togglePin = async () => {
    try {
      if (isPinnedRev) {
        await update.mutateAsync({ appId: app.id, input: { pinnedRev: null } });
        setSelectedRev(undefined);
        toast.show(w.versions.unpinnedToast, "neutral");
      } else {
        await update.mutateAsync({ appId: app.id, input: { pinnedRev: shownRev } });
        toast.show(w.versions.pinnedToast(shownRev), "success");
      }
    } catch (error) {
      toast.show(say(error), "error");
    }
  };

  const handleDesktopToggle = async () => {
    setDesktopBusy(true);
    try {
      if (hasShortcut) {
        await localAppDesktop.removeFromDesktop(orgId, app.id);
        toast.show(w.removedFromDesktop, "neutral");
      } else {
        await localAppDesktop.addToDesktop(orgId, app.id, app.name);
        toast.show(w.addedToDesktop, "success");
      }
      await refreshInstalled();
    } catch (error) {
      toast.show(say(error), "error");
    } finally {
      setDesktopBusy(false);
    }
  };

  const handleInstallToggle = async () => {
    setDesktopBusy(true);
    try {
      if (isInstalled) {
        await localAppDesktop.uninstall(orgId, app.id);
        toast.show(w.uninstalled, "neutral");
      } else {
        await localAppDesktop.install(orgId, app.id, app.name);
        toast.show(w.installed, "success");
      }
      await refreshInstalled();
    } catch (error) {
      toast.show(say(error), "error");
    } finally {
      setDesktopBusy(false);
    }
  };

  const handleGoToChat = () => {
    if (!app.channelId) return;
    const channelId = app.channelId;
    void localAppDesktop.openChat(orgId, channelId, app.threadId, () => {
      void navigate({
        to: "/org/$orgId/c/$channelId",
        params: { orgId, channelId },
        search: app.threadId ? { thread: app.threadId } : {},
      });
    });
  };

  const handleRemove = async () => {
    try {
      await remove.mutateAsync(app.id);
      if (hasDesktop) {
        await localAppDesktop.uninstall(orgId, app.id).catch(() => {});
      }
      toast.show(w.removed(app.name), "neutral");
      if (!standalone) {
        await navigate({ to: "/org/$orgId/apps", params: { orgId } });
      }
    } catch (error) {
      toast.show(say(error), "error");
    }
  };

  return (
    <div className={standalone ? "la-view la-view--window" : "la-view"}>
      <header className="la-bar">
        <div className="la-bar__left">
          {!standalone && (
            <Button size="sm" variant="ghost" icon="chevronLeft" asChild aria-label={w.back}>
              <Link to="/org/$orgId/apps" params={{ orgId }}>
                {w.back}
              </Link>
            </Button>
          )}
          <LocalAppMark appId={app.id} name={app.name} starter={app.sample} size={28} />
          {renaming ? (
            <form
              className="la-rename"
              onSubmit={(e) => {
                e.preventDefault();
                void commitRename();
              }}
            >
              <Input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setDraft(app.name);
                    setRenaming(false);
                  }
                }}
                aria-label={w.rename}
                disabled={update.isPending}
                autoFocus
              />
              <Button
                type="submit"
                size="sm"
                variant="default"
                iconOnly
                icon="check"
                loading={update.isPending}
                aria-label={w.saveName}
              />
            </form>
          ) : app.canChange ? (
            <button type="button" className="la-title-btn" title={w.renameHint} onClick={startRename}>
              <h1 className="la-bar__title">{app.name}</h1>
            </button>
          ) : (
            <h1 className="la-bar__title">{app.name}</h1>
          )}
          {app.sample && (
            <Chip icon="sparkle" tone="info">
              {w.badges.sample}
            </Chip>
          )}
          {app.pinnedRev !== null && (
            <Chip icon="pin">
              {w.badges.pinned} · v{app.pinnedRev}
            </Chip>
          )}
        </div>

        <div className="la-bar__right">
          {app.versions.length > 1 && (
            <Select
              size="sm"
              aria-label={w.versions.label}
              value={String(shownRev)}
              onValueChange={(value) => setSelectedRev(Number(value))}
              options={app.versions.map((v) => ({
                value: String(v.rev),
                label:
                  v.rev === app.latestRev
                    ? `${w.versions.revision(v.rev)} · ${w.versions.latest}`
                    : w.versions.revision(v.rev),
              }))}
            />
          )}

          {app.canChange && (app.versions.length > 1 || app.pinnedRev !== null) && (
            <Button
              type="button"
              size="sm"
              variant={isPinnedRev ? "default" : "ghost"}
              icon="pin"
              disabled={update.isPending}
              onClick={() => void togglePin()}
            >
              {isPinnedRev ? w.versions.unpin : w.versions.pin}
            </Button>
          )}

          {connectorUses.length > 0 && (
            <Popover
              label={w.connectors.title}
              align="end"
              trigger={
                <Button type="button" size="sm" variant="ghost" icon="plug">
                  {w.connectors.label(connectorUses.length)}
                </Button>
              }
            >
              <div className="la-connectors-pop">
                <strong>{w.connectors.title}</strong>
                <ul className="la-connectors-pop__list">
                  {connectorUses.map((entry) => (
                    <li key={entry}>
                      <code>{entry}</code>
                    </li>
                  ))}
                </ul>
                <p className="la-connectors-pop__note">{w.connectors.note}</p>
              </div>
            </Popover>
          )}

          {!standalone && (
            <Button
              type="button"
              size="sm"
              variant="default"
              icon="external"
              onClick={() => void localAppDesktop.openWindow(orgId, app.id, app.name)}
            >
              {w.openWindow}
            </Button>
          )}

          {hasDesktop && (
            <Button
              type="button"
              size="sm"
              variant="default"
              icon="computer"
              loading={desktopBusy}
              disabled={desktopBusy}
              onClick={() => void handleDesktopToggle()}
            >
              {hasShortcut ? w.removeFromDesktop : w.addToDesktop}
            </Button>
          )}

          {app.chatExists && app.channelId && (
            <Button type="button" size="sm" variant="ghost" icon="message" onClick={handleGoToChat}>
              {w.openChat}
            </Button>
          )}

          {(hasDesktop || app.canChange) && (
            <Menu
              align="end"
              label={w.moreActions}
              trigger={
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon="more"
                  aria-label={w.moreActions}
                  title={w.moreActions}
                />
              }
            >
              {app.canChange && (
                <MenuItem icon="edit" onSelect={startRename}>
                  {w.rename}
                </MenuItem>
              )}
              {hasDesktop && (
                <MenuItem icon="layers" disabled={desktopBusy} onSelect={() => void handleInstallToggle()}>
                  {isInstalled ? w.uninstallApp : w.installApp}
                </MenuItem>
              )}
              {app.canChange && (
                <>
                  {(hasDesktop || app.canChange) && <MenuSeparator />}
                  <MenuItem icon="trash" danger onSelect={() => void handleRemove()}>
                    {w.remove}
                  </MenuItem>
                </>
              )}
            </Menu>
          )}
        </div>
      </header>

      {!app.sample && !app.sourceExists && (
        <div className="la-notice">
          <Alert tone="neutral" icon="info">
            {w.frame.sourceDeleted}
          </Alert>
        </div>
      )}

      <div className="la-stage">
        {docQuery.isLoading && (
          <div className="la-frame__state" aria-busy="true">
            <Spinner />
            <span>{w.frame.loading}</span>
          </div>
        )}
        {docQuery.isError && !doc && <ErrorState error={docQuery.error} onRetry={() => void docQuery.refetch()} />}
        {doc && <LocalAppFrame orgId={orgId} appId={appId} title={app.name} doc={doc} />}
      </div>
    </div>
  );
}
