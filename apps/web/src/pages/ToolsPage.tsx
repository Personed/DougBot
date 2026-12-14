import {
  MISSIONS_WAITING_COUNT,
  useCalendar,
  useMissionList,
  useNotificationCount,
  useOverview,
  useRoutines,
  useTaskManager,
  useTasksUnread,
  useWhatsApp,
  useWhatsAppChats,
} from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { type ToolTile, toolTilesHere } from "@talos/client/lib/places";
import { badgeCount } from "@talos/client/lib/unread";
import { whatsappShown, whatsappWaiting } from "@talos/client/lib/whatsapp-shown";
import { Icon, type IconName, PageHeader, SearchField } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocalAppsWords } from "@/components/local-apps/words";
import { useMarketplaceWords } from "@/components/marketplace/words";
import { useOrg } from "@/components/org-context";
import { SIDEBAR_TOOLS, useHiddenTools, useLocalAppsOn, useMediaOn } from "@/components/SidebarSetup";
import { WhatsAppMark } from "@/components/whatsapp/WhatsAppMark";
import { storage, storedStrings } from "@/lib/storage";
import "./tools.css";

/** All tile ids rendered by Ferramentas, including the iPhone app's Senhas e acessos and Computador. */
export type ToolsGridId = ToolTile | "vault" | "computer";

/**
 * Primary tools shown on Ferramentas' first grid, matching the iPhone app's order:
 * Tarefas, Rotinas, Arquivos, Agenda, WhatsApp, Painéis, Mídia, Time, Senhas e acessos, Computador.
 */
export const PRIMARY_TOOLS: readonly ToolsGridId[] = [
  "issues",
  "routines",
  "drive",
  "calendar",
  "whatsapp",
  "dashboards",
  "media",
  "team",
  "vault",
  "computer",
];

/** Where each tile opens. */
const TILE_TO: Record<ToolsGridId, string> = {
  ...Object.fromEntries(Object.entries(SIDEBAR_TOOLS).map(([id, tool]) => [id, tool.to])),
  whatsapp: "/org/$orgId/whatsapp",
  notifications: "/org/$orgId/notifications",
  memory: "/org/$orgId/memory",
  marketplace: "/org/$orgId/marketplace",
  localApps: "/org/$orgId/apps",
  vault: "/org/$orgId/settings/vault",
  computer: "/org/$orgId/settings/devices",
} as Record<ToolsGridId, string>;

/** Additional tools from `@talos/client`. */
const MORE = new Set<ToolTile>([
  "kanban",
  "wiki",
  "taskManager",
  "approvals",
  "proposals",
  "notifications",
  "memory",
  "marketplace",
  "localApps",
]);
/** The redesign's short names for the tiles that had another one in the old sidebar (Rotinas, Arquivos, Agenda, Time). */
const MOCK_NAMES = new Set<ToolTile>(["routines", "drive", "calendar", "team"]);
/** How often the tiles' live lines ask again while the page is open (the task manager's own pace is 3 s). */
const LIVE_MS = 30_000;

/** Computes the primary and secondary tool grids from `@talos/client`'s `toolTilesHere` plus workspace access tools. */
export function toolsPageTiles(
  hidden: readonly string[],
  have: { media: boolean; whatsapp: boolean; member: boolean; localApps?: boolean },
): { first: ToolsGridId[]; more: ToolTile[] } {
  const tiles = toolTilesHere(hidden, {
    media: have.media,
    whatsapp: have.whatsapp,
    localApps: have.localApps,
  });
  const baseFirst: ToolsGridId[] = tiles.filter((id) => !MORE.has(id));
  const extra: ToolsGridId[] = have.member ? ["vault", "computer"] : [];
  const first: ToolsGridId[] = [...baseFirst, ...extra];
  const more = tiles.filter((id) => MORE.has(id));
  return { first, more };
}

/** Today, from its first to its last moment, in this computer's day. */
function today() {
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(to.getDate() + 1);
  return { from: from.toISOString(), to: to.toISOString() };
}

/** Search the existing tool catalog, including the tools under Mais. */
export function ToolsPage() {
  const { org: workspace } = useOrg();
  return <WorkspaceTools key={workspace.id} />;
}

function WorkspaceTools() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const recentKey = `talos.recent-tools.${org.id}`;
  const [recent] = useState(() => storedStrings(recentKey));
  const openTool = (id: ToolsGridId) => {
    storage.set(recentKey, JSON.stringify([id, ...storedStrings(recentKey).filter((key) => key !== id)].slice(0, 4)));
  };
  const [query, setQuery] = useState("");
  const localApps = useLocalAppsWords();
  const marketplace = useMarketplaceWords();
  const hidden = useHiddenTools();
  const media = useMediaOn();
  const localAppsOn = useLocalAppsOn();
  const whatsapp = useWhatsApp(org.id).data;
  const whatsappOn = whatsappShown(whatsapp);
  const { first, more } = toolsPageTiles(hidden, {
    media,
    whatsapp: whatsappOn,
    member: can(org, "read"),
    localApps: localAppsOn,
  });
  const unread = useNotificationCount(org.id).data?.unread ?? 0;
  const overview = useOverview(org.id).data;
  const proposals = overview?.proposalsWaitingForMe ?? 0;
  const missions = useMissionList(org.id, MISSIONS_WAITING_COUNT).data?.counts.waitingYou ?? 0;
  const tasksNew = useTasksUnread(org.id).unread;
  // Older servers omit the totals. Only those need the first number's chat list for the badge.
  const accounts = whatsapp?.accounts ?? [];
  const hasWhatsAppCounts = accounts.some((a) => a.unreadCount !== undefined || a.needsPersonCount !== undefined);
  const fallbackNumber = !hasWhatsAppCounts && whatsappOn && !hidden.includes("whatsapp") ? accounts[0]?.id : null;
  const chats = useWhatsAppChats(org.id, fallbackNumber);
  const whatsappCount = hasWhatsAppCounts
    ? whatsappWaiting(whatsapp)
    : (chats.data?.pages.reduce((sum, page) => sum + page.chats.filter((c) => c.unread > 0).length, 0) ?? 0);
  const counts: Partial<Record<ToolsGridId, number>> = {
    notifications: unread,
    proposals,
    issues: missions + tasksNew,
    whatsapp: whatsappCount,
  };
  const tasks = useTaskManager(org.id, { pollMs: LIVE_MS });
  const working = tasks.data?.tasks.length ?? 0;
  const routines = useRoutines(org.id);
  const automatic = (routines.data ?? []).filter((r) => r.active).length;
  const day = useMemo(today, []);
  const calendar = useCalendar(org.id, day.from, day.to);
  const agenda = calendar.data;
  const todayCount = (agenda?.events.length ?? 0) + (agenda?.reminders?.length ?? 0);
  const label = (id: ToolsGridId) => {
    if (id === "drive") return t("ux.filesTitle");
    if (id === "team") return t("team.title");
    if (id === "whatsapp") return "WhatsApp";
    if (id === "vault") return t("settings.section.vault");
    if (id === "computer") return t("appsDownload.computer");
    if (id === "notifications") return t("shell.notifications");
    if (id === "memory") return t("places.memory.title");
    if (id === "marketplace") return marketplace.title;
    if (id === "localApps") return localApps.title;
    if (MOCK_NAMES.has(id)) return t(`places.tiles.${id as "routines" | "drive" | "calendar" | "team"}`);
    return t(`shell.${id}`);
  };
  const hint = (id: ToolsGridId): string => {
    if (id === "wiki") return t("ux.wikiGuide");
    if (id === "memory") return t("ux.memoryGuide");
    if (id === "drive") return t("ux.filesGuide");
    if ((id === "issues" && tasks.isLoading) || (id === "routines" && routines.isLoading)) return "";
    if (id === "calendar" && calendar.isLoading) return "";
    if (id === "issues")
      return working > 0 ? t("places.tiles.doing", { count: working }) : t("places.tiles.issuesIdle");
    if (id === "routines")
      return automatic > 0 ? t("places.tiles.auto", { count: automatic }) : t("places.tiles.routinesIdle");
    if (id === "calendar")
      return todayCount > 0 ? t("places.tiles.today", { count: todayCount }) : t("places.tiles.calendarIdle");
    if (id === "team")
      return overview
        ? `${t("places.tiles.agents", { count: overview.agents })} · ${t("places.tiles.people", { count: overview.people })}`
        : "";
    if (id === "vault") return t("places.dev.vaultSub");
    if (id === "computer") return t("places.dev.computersSub");
    if (id === "marketplace") return marketplace.subtitle;
    if (id === "localApps") return localApps.subtitle;
    return t(`places.tiles.${id}Hint`);
  };
  const icon = (id: Exclude<ToolsGridId, "whatsapp">): IconName => {
    if (id === "notifications") return "bell";
    if (id === "memory") return "star";
    if (id === "marketplace") return "store";
    if (id === "localApps") return "layers";
    if (id === "vault") return "lock";
    if (id === "computer") return "computer";
    return SIDEBAR_TOOLS[id].icon;
  };
  const recentTiles = recent.flatMap((id) => {
    const tile = [...first, ...more].find((candidate) => candidate === id);
    return tile ? [tile] : [];
  });
  const tile = (id: ToolsGridId) => {
    const count = counts[id] ?? 0;
    return (
      <li key={id}>
        <Link
          to={TILE_TO[id] as never}
          params={{ orgId: org.id } as never}
          className="tools-tile"
          data-tool={id}
          onClick={() => openTool(id)}
        >
          <span className="tools-tile__icon">
            {id === "whatsapp" ? <WhatsAppMark size={18} /> : <Icon name={icon(id)} size={18} />}
          </span>
          {count > 0 && <span className="tools-tile__count">{badgeCount(count)}</span>}
          <span className="tools-tile__name">{label(id)}</span>
          <span className="tools-tile__hint">{hint(id)}</span>
          <Icon name="chevronRight" size={16} className="tools-tile__arrow" />
        </Link>
      </li>
    );
  };
  const term = query.trim().toLocaleLowerCase();
  const matches = (id: ToolsGridId) =>
    term ? [label(id), hint(id)].some((text) => text.toLocaleLowerCase().includes(term)) : !recentTiles.includes(id);
  const primary = first.filter(matches);
  const additional = more.filter(matches);
  return (
    <div className="page tools-page">
      <PageHeader
        title={t("places.tools")}
        actions={
          <SearchField
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            clearLabel={t("filters.clearSearch")}
            aria-label={t("ux.toolSearch")}
            placeholder={t("ux.toolSearch")}
          />
        }
      />
      {term && primary.length + additional.length === 0 && (
        <p className="muted" role="status">
          {t("ux.emptySearch")}
        </p>
      )}
      <div className="tools-catalog">
        {!term && recentTiles.length > 0 && (
          <section aria-label={t("ux.recentTools")}>
            <h2>{t("ux.recentTools")}</h2>
            <ul className="tools-grid vd-card">{recentTiles.map(tile)}</ul>
          </section>
        )}
        {primary.length > 0 && <ul className="tools-grid vd-card">{primary.map(tile)}</ul>}
        {additional.length > 0 && (
          <section aria-label={t("shell.more")}>
            <h2>{t("shell.more")}</h2>
            <ul className="tools-grid vd-card">{additional.map(tile)}</ul>
          </section>
        )}
      </div>
    </div>
  );
}
