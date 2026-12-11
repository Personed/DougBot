import type { LocalApp } from "@talos/client";
import { useUpdateLocalApp } from "@talos/client";
import { Button, Card, Chip, Input, Menu, MenuItem, MenuSeparator } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { desktopHasLocalApps, type LocalAppInstalledEntry } from "@/lib/desktop";
import { useToast } from "@/lib/toast";
import { LocalAppMark } from "./LocalAppMark";
import { useLocalAppError, useLocalAppsWords } from "./words";

/**
 * Card representing a saved or sample starter Mini-App inside the workspace catalog.
 * Adapted from OpenMausBot (`src/components/published-apps/LocalAppCard.tsx`, Apache-2.0).
 */
export function LocalAppCard({
  orgId,
  app,
  installedEntry,
  desktopBusy = false,
  onOpenWindow,
  onOpenChat,
  onRemove,
  onDesktopAction,
}: {
  orgId: string;
  app: LocalApp;
  installedEntry?: LocalAppInstalledEntry;
  desktopBusy?: boolean;
  onOpenWindow: (app: LocalApp) => void;
  onOpenChat: (app: LocalApp) => void;
  onRemove: (app: LocalApp) => void;
  onDesktopAction?: (action: "install" | "uninstall" | "addDesktop" | "removeDesktop", app: LocalApp) => void;
}) {
  const w = useLocalAppsWords();
  const toast = useToast();
  const say = useLocalAppError();
  const update = useUpdateLocalApp(orgId);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(app.name);

  const connectorUses = app.uses.filter((u) => u !== "state");
  const hasDesktop = desktopHasLocalApps();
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
      setRenaming(false);
    } catch (error) {
      toast.show(say(error), "error");
    }
  };

  const subtitle = app.sample
    ? w.meta.sample
    : app.agentName
      ? `${app.agentName} · v${app.activeRev}`
      : `v${app.activeRev}`;

  return (
    <Card padded className="la-card" data-testid={`local-app-card-${app.id}`}>
      <div className="la-card__head">
        <LocalAppMark appId={app.id} name={app.name} starter={app.sample} size={36} />
        <div className="la-card__titles">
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
          ) : (
            <Link to="/org/$orgId/apps/$appId" params={{ orgId, appId: app.id }} className="la-card__name">
              {app.name}
            </Link>
          )}
          <span className="la-card__meta">{subtitle}</span>
        </div>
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
          <MenuItem icon="external" onSelect={() => onOpenWindow(app)}>
            {w.openWindow}
          </MenuItem>
          {app.chatExists && app.channelId && (
            <MenuItem icon="message" onSelect={() => onOpenChat(app)}>
              {w.openChat}
            </MenuItem>
          )}
          {hasDesktop && onDesktopAction && (
            <>
              <MenuSeparator />
              <MenuItem
                icon="computer"
                disabled={desktopBusy}
                onSelect={() => onDesktopAction(hasShortcut ? "removeDesktop" : "addDesktop", app)}
              >
                {hasShortcut ? w.removeFromDesktop : w.addToDesktop}
              </MenuItem>
              <MenuItem
                icon="layers"
                disabled={desktopBusy}
                onSelect={() => onDesktopAction(isInstalled ? "uninstall" : "install", app)}
              >
                {isInstalled ? w.uninstallApp : w.installApp}
              </MenuItem>
            </>
          )}
          {app.canChange && (
            <>
              <MenuSeparator />
              <MenuItem icon="trash" danger onSelect={() => onRemove(app)}>
                {w.remove}
              </MenuItem>
            </>
          )}
        </Menu>
      </div>

      {(app.sample || app.pinnedRev !== null || connectorUses.length > 0 || hasShortcut || isInstalled) && (
        <div className="la-card__chips">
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
          {connectorUses.length > 0 && <Chip icon="plug">{w.connectors.label(connectorUses.length)}</Chip>}
          {hasShortcut ? (
            <Chip tone="done">{w.badges.desktop}</Chip>
          ) : isInstalled ? (
            <Chip tone="done">{w.badges.installed}</Chip>
          ) : null}
        </div>
      )}

      <div className="la-card__acts">
        <Button size="sm" variant="default" asChild>
          <Link to="/org/$orgId/apps/$appId" params={{ orgId, appId: app.id }}>
            {w.openInWorkspace}
          </Link>
        </Button>
        <Button type="button" size="sm" variant="ghost" icon="external" onClick={() => onOpenWindow(app)}>
          {w.openWindow}
        </Button>
      </div>
    </Card>
  );
}
