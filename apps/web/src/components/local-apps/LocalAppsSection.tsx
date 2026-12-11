import type { LocalApp } from "@talos/client";
import { useLocalApps, useRemoveLocalApp, useRestoreStarterLocalApp, useSaveLocalApp } from "@talos/client";
import { Button, EmptyState, SearchField, Segmented, Toolbar } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { desktopHasLocalApps, type LocalAppInstalledEntry, localAppDesktop } from "@/lib/desktop";
import { useToast } from "@/lib/toast";
import { LocalAppCard } from "./LocalAppCard";
import { useLocalAppError, useLocalAppsWords } from "./words";
import "./local-apps.css";

export type LocalAppsFilter = "all" | "saved" | "samples";

const FILTER_OPTIONS: readonly LocalAppsFilter[] = ["all", "saved", "samples"];

/**
 * Searchable, filterable Mini-Apps gallery with Electron desktop integration and undoable removal.
 * Adapted from OpenMausBot (`src/components/published-apps/LocalAppsSection.tsx`, Apache-2.0).
 */
export function LocalAppsSection({ orgId }: { orgId: string }) {
  const navigate = useNavigate();
  const toast = useToast();
  const w = useLocalAppsWords();
  const say = useLocalAppError();

  const list = useLocalApps(orgId);
  const remove = useRemoveLocalApp(orgId);
  const restoreStarter = useRestoreStarterLocalApp(orgId);
  const save = useSaveLocalApp(orgId);

  const [filter, setFilter] = useState<LocalAppsFilter>("all");
  const [query, setQuery] = useState("");
  const [installed, setInstalled] = useState<Record<string, LocalAppInstalledEntry>>({});
  const [desktopBusyId, setDesktopBusyId] = useState<string | null>(null);
  const [lastRemoved, setLastRemoved] = useState<LocalApp | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hasDesktop = desktopHasLocalApps();

  const refreshInstalled = useCallback(async () => {
    if (!hasDesktop) return;
    try {
      const rows = await localAppDesktop.listInstalled(orgId);
      const next: Record<string, LocalAppInstalledEntry> = {};
      for (const row of rows) next[row.appId] = row;
      setInstalled(next);
    } catch {
      // Non-fatal: desktop bridge may not have any apps installed yet.
    }
  }, [hasDesktop, orgId]);

  useEffect(() => {
    void refreshInstalled();
  }, [refreshInstalled]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  const apps = list.data ?? [];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return apps.filter((app) => {
      if (filter === "saved" && app.sample) return false;
      if (filter === "samples" && !app.sample) return false;
      if (!q) return true;
      const haystack = `${app.name} ${app.agentName ?? ""} ${app.uses.join(" ")}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [apps, filter, query]);

  const undoRemove = useCallback(
    async (target: LocalApp) => {
      setLastRemoved(null);
      try {
        if (target.sample) {
          await restoreStarter.mutateAsync(target.id);
        } else if (target.artifactId && target.sourceExists) {
          await save.mutateAsync({ artifactId: target.artifactId, name: target.name });
        }
        toast.show(w.restored, "success");
      } catch (error) {
        toast.show(say(error), "error");
      }
    },
    [restoreStarter, save, say, toast, w.restored],
  );

  const handleRemove = async (app: LocalApp) => {
    try {
      await remove.mutateAsync(app.id);
      if (hasDesktop) {
        await localAppDesktop.uninstall(orgId, app.id).catch(() => {});
        const keepIds = apps.filter((item) => item.id !== app.id).map((item) => item.id);
        await localAppDesktop.cleanup(orgId, keepIds).catch(() => {});
        await refreshInstalled();
      }
      const canUndo = app.sample || (Boolean(app.artifactId) && app.sourceExists);
      if (canUndo) {
        setLastRemoved(app);
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        undoTimerRef.current = setTimeout(() => setLastRemoved(null), 6000);
        toast.show(w.removed(app.name), "neutral", {
          label: w.undo,
          run: () => void undoRemove(app),
        });
      } else {
        toast.show(w.removed(app.name), "neutral");
      }
    } catch (error) {
      toast.show(say(error), "error");
    }
  };

  const handleOpenChat = (app: LocalApp) => {
    if (!app.channelId) return;
    void navigate({
      to: "/org/$orgId/c/$channelId",
      params: { orgId, channelId: app.channelId },
      search: app.threadId ? { thread: app.threadId } : {},
    });
  };

  const handleDesktopAction = async (
    action: "install" | "uninstall" | "addDesktop" | "removeDesktop",
    app: LocalApp,
  ) => {
    setDesktopBusyId(app.id);
    try {
      if (action === "install") {
        await localAppDesktop.install(orgId, app.id, app.name);
        toast.show(w.installed, "success");
      } else if (action === "uninstall") {
        await localAppDesktop.uninstall(orgId, app.id);
        toast.show(w.uninstalled, "neutral");
      } else if (action === "addDesktop") {
        await localAppDesktop.addToDesktop(orgId, app.id, app.name);
        toast.show(w.addedToDesktop, "success");
      } else {
        await localAppDesktop.removeFromDesktop(orgId, app.id);
        toast.show(w.removedFromDesktop, "neutral");
      }
      await refreshInstalled();
    } catch (error) {
      toast.show(say(error), "error");
    } finally {
      setDesktopBusyId(null);
    }
  };

  return (
    <div>
      {lastRemoved && (
        <div className="ac-alert ac-alert--neutral la-undo" role="status">
          <span>{w.removed(lastRemoved.name)}</span>
          <Button type="button" size="sm" variant="default" icon="undo" onClick={() => void undoRemove(lastRemoved)}>
            {w.undo}
          </Button>
        </div>
      )}

      <Toolbar
        label={w.filterLabel}
        search={
          <SearchField
            aria-label={w.search}
            placeholder={w.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            clearLabel={w.clearSearch}
          />
        }
      >
        <Segmented
          value={filter}
          onValueChange={setFilter}
          label={w.filterLabel}
          options={FILTER_OPTIONS.map((value) => ({ value, label: w.tabs[value] }))}
        />
      </Toolbar>

      {list.isLoading && <LoadingCards count={4} />}
      {list.isError && !list.data && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}

      {list.data && apps.length === 0 && (
        <EmptyState size="page" icon="layers" title={w.empty.allTitle}>
          {w.empty.allText}
        </EmptyState>
      )}

      {list.data && apps.length > 0 && filtered.length === 0 && (
        <EmptyState
          size="page"
          icon="search"
          title={w.empty.filteredTitle}
          actions={
            <Button
              type="button"
              onClick={() => {
                setQuery("");
                setFilter("all");
              }}
            >
              {w.empty.reset}
            </Button>
          }
        >
          {w.empty.filteredText}
        </EmptyState>
      )}

      {list.data && filtered.length > 0 && (
        <ul className="la-grid" aria-label={w.title}>
          {filtered.map((app) => (
            <li key={app.id}>
              <LocalAppCard
                orgId={orgId}
                app={app}
                installedEntry={installed[app.id]}
                desktopBusy={desktopBusyId === app.id}
                onOpenWindow={(item) => void localAppDesktop.openWindow(orgId, item.id, item.name)}
                onOpenChat={handleOpenChat}
                onRemove={(item) => void handleRemove(item)}
                onDesktopAction={(action, item) => void handleDesktopAction(action, item)}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
