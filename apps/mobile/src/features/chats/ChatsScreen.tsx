import {
  type AgentGroup,
  keys,
  useAgentGroups,
  useArchivedChannels,
  useChannelCategories,
  useChannels,
  useMe,
  useMuteChannel,
  usePortalOverview,
  useServerUpdate,
} from "@talos/client";
import { canTalk } from "@talos/client/lib/audience";
import { FOLDER_LIMIT, sectorFolders, sectorOfTab, sectorTab } from "@talos/client/lib/lab-list";
import { waitingComputerByAgent } from "@talos/client/lib/machine-outages";
import { groupsAreClients } from "@talos/client/lib/portal";
import { rightHandOf } from "@talos/client/lib/right-hand";
import { labShape } from "@talos/client/lib/simple-mode";
import { WORKING_POLL_MS } from "@talos/client/lib/working";
import { isPersonal, modeKey } from "@talos/client/lib/workspace-mode";
import { useQueryClient } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, Text as RNText, StyleSheet, View } from "react-native";
import { LivePause } from "@/agent/live";
import { DB_FONTES } from "@/brand/tokens";
import { STORED } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import {
  FILTER_MARK,
  Filters,
  GroupedRow,
  PULL_TINT,
  PullOrbit,
  RoleMark,
  SCREEN_X,
  SkeletonList,
  SwipeRow,
  Text,
  useTheme,
} from "@/ui";
import { liquidHere } from "@/ui/Glass";
import { glassInk } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { HouseTextsNotice } from "../agents/HouseTexts";
import { AiLimitNotices } from "../ai/AiLimitNotices";
import { useCategoryMenus } from "../categories/menus";
import { SetupNotice } from "../computer/SetupWait";
import { HomeWidgets } from "../home/HomeWidgets";
import { SectionLabel } from "../home/SectionLabel";
import { chatHref } from "../links/logic";
import { useOpenStart } from "../me/useStart";
import { useOpenDm } from "../new/useOpenDm";
import { OutageNotices } from "../outages/OutageNotice";
import { useMachineOutages } from "../outages/queries";
import { usePortalOn } from "../portal/hooks";
import type { SearchFilter } from "../search/logic";
import { SearchResults } from "../search/SearchResults";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useOrgId, usePullRefresh } from "../shared/hooks";
import { useConversations, useHiddenAgents, useWorkingNow } from "../shared/queries";
import { SectionErrorBoundary } from "../shared/SectionErrorBoundary";
import { SheetHostProvider } from "../shared/SheetHost";
import { useTabHeader } from "../shared/tabHeader";
import { searchTabShown } from "../shell/places";
import { TabScreen } from "../shell/TabScreen";
import { useTabPlaces } from "../shell/useTabPlaces";
import { ConversationRowView, UnreadPill } from "./ConversationRowView";
import { DeletingNotice } from "./DeletingNotice";
import { FirstAgentEmpty } from "./Greeting";
import { CollapsibleSection, SeeAllRow, useCollapsedSections, useHomeCollapsed } from "./HomeSection";
import { HomeServerError, HomeServerNotice } from "./HomeServerError";
import { type LabRow, labHome, splitUnreadLab, unreadSectionWords, withoutPinnedLab } from "./lab-list";
import { categoryHref, useLabMenus } from "./lab-menus";
import {
  agentStarters,
  type ConversationRow,
  categoryListKind,
  type HomeBlock,
  homeLayout,
  type ListKind,
  teamLast,
  withoutPinnedAgent,
  withoutQuietGeneral,
  withRightHand,
} from "./logic";
import { PinnedDougCard } from "./PinnedDougCard";
import { shouldShowPinnedDoug } from "./pinned-doug";
import { usePins } from "./pins";
import {
  labParts,
  openSectorOf,
  partOpen,
  partSummary,
  partsOpenByDefault,
  REST_PART,
  sectorPart,
  sectorsShown,
  setAllParts,
  togglePart,
} from "./sectors";
import { TodayStrip } from "./TodayStrip";
import { UpdateHero, UpdateHeroChangelog } from "./UpdateHero";
import { dismissUpdateHero, resolveUpdateHero } from "./update-hero";
import { useAgentRowStates } from "./useHomeNow";
import { useHidesQuietGeneral, useLabSource } from "./useLabSource";
import { useWaitingItems } from "./useWaitingItems";

/** A section's "Ver todos", pushed: a kind, or one channel category (ADR 0080). */
export const openKindList = (kind: ListKind | `category-${string}`) => router.push(`/conversations/${kind}`);

/**
 * Início, the home (docs/adr/doug-0014-latest-first.md): no large title and no greeting, the bar holds TALOS's
 * signature alone. First the tools (WhatsApp, Mídia, Buscar, Tarefas, and "Mais" with "Novo agente" and the rest),
 * small cards of what the team asks about all day, the agents waiting on your reply, then Agentes, Canais and Pessoas,
 * each collapsible (remembered), five rows and "Ver todos". Agents and people go by their latest message alone, the
 * right hand among them; only a channel may be pinned on top. Above it, the workspace's own computer while it is being
 * prepared, and a notice per computer that went offline with agents waiting for it. An agent's row says it waits on
 * your ok, waits for its computer, or what it is doing. A channel swiped left pins it on top (or takes it off), the
 * long press's menu has the rest. While the list loads, rows of its own shape stand in (no spinner, nothing moves when
 * it lands). Empty, it invites the first agent. Nothing opens over it on its own. When the server doesn't answer it
 * says so (`HomeServerError`), over the kept rows as a card, and tries again on its own. A personal workspace (ADR
 * 0159) calls its channels group conversations and, while its person is alone in it, leaves a quiet #general out.
 */
const OTHER_CHANNELS = "otherChannels";
/** The chips over the lab's list that aren't a category of the person's: Todas and Não lidas. */
const ALL_TAB = "all";
const UNREAD_TAB = "unread";
const NO_GROUPS: AgentGroup[] = [];
/** A closed part's faces of who works in it: at most this many. */
const PART_FACES = 3;
/** A sector's mark beside its part's name. */
const PART_MARK = 18;

export function ChatsScreen() {
  return (
    <SheetHostProvider>
      <Home />
    </SheetHostProvider>
  );
}

function Home() {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const orgId = useOrgId();
  const { org } = useOrg();
  const personal = isPersonal(org);
  const hideGeneral = useHidesQuietGeneral();
  const qc = useQueryClient();
  const focused = useIsFocused();
  // What the person chose to open when the app starts goes over Conversas, once (ADR 0108).
  useOpenStart(focused);
  // The bar holds TALOS's signature alone: Buscar is one of the tools, "+" is in their "Mais".
  const header = useTabHeader();
  const places = useTabPlaces();
  // Procurar in place: the roster and the messages that match, as the words come; a chip keeps one kind.
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<SearchFilter>("all");
  const kinds: { key: SearchFilter; label: string }[] = [
    { key: "all", label: t("mobile.find.filter.all") },
    { key: "chats", label: t("mobile.find.conversations") },
    { key: "messages", label: t("mobile.find.messages") },
    { key: "files", label: t("mobile.find.files") },
  ];
  const dir = useDirectory();
  const list = useConversations();
  const work = useWorkingNow();
  const waiting = useWaitingItems();
  const { collapsed, toggle } = useHomeCollapsed();
  const categories = useChannelCategories(orgId);
  // An administrator reads every channel (ADR 0151): the ones they aren't in wait at the end of the home.
  const allChannels = useChannels(orgId).data;
  const others = (allChannels ?? []).filter((c) => c.seenAsAdmin);
  // "Clientes" or "Grupos": the web's rule (`groupsAreClients`), a group matched to one of the portal's clients.
  const portalOn = usePortalOn();
  const portal = usePortalOverview(orgId, !personal && portalOn);
  const clientsHere = groupsAreClients(allChannels ?? [], {
    team: !personal,
    portalOn,
    clients: portal.data?.clients,
    failed: portal.isError,
  });
  const archived = useArchivedChannels(orgId).data?.length ?? 0;
  const menus = useCategoryMenus();
  const mute = useMuteChannel(orgId);

  useEffect(() => {
    if (!focused) return;
    const timer = setInterval(() => void qc.invalidateQueries({ queryKey: keys.working(orgId) }), WORKING_POLL_MS);
    return () => clearInterval(timer);
  }, [focused, qc, orgId]);

  const outages = useMachineOutages();
  const offline = useMemo(() => waitingComputerByAgent(outages.outages), [outages.outages]);
  const { hidden } = useHiddenAgents();
  const agentStates = useAgentRowStates(list.rows, work, waiting.items, offline);
  const pull = usePullRefresh(() => Promise.allSettled([list.refetch(), waiting.refetch(), outages.refetch()]));
  const openDm = useOpenDm();
  const startDm = useCallback((agentId: string) => void openDm({ agentId }), [openDm]);
  // The right hand (ADR 0137) is one of Agentes' rows, by its latest message as every agent; before its first
  // conversation it waits at the list's end, to start one. Outside its audience, none.
  const rightHand = rightHandOf(dir.agents);
  // Doug is pinned above the tools (docs/adr/doug-0016-doug-pinned.md): its row leaves Agentes while it is there.
  const pinnedId = rightHand && canTalk(rightHand) ? rightHand.id : undefined;
  const allRows = withRightHand(list.rows, rightHand && canTalk(rightHand) ? rightHand : undefined);
  const rows = withoutPinnedAgent(allRows, pinnedId);
  const starters = useMemo(
    () => withoutPinnedAgent(agentStarters(dir.agents, hidden), pinnedId),
    [dir.agents, hidden, pinnedId],
  );
  const pins = usePins();
  // The lab's shape (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26), the web's rule: one list as a chat
  // app's, the Doug first, the pins, then everything by its last message, no sections; the person's categories are
  // chips over the list (the owner, 29 November 2026).
  // Modo Dev and a personal workspace keep the sections below.
  const lab = labShape(org);
  const labMenus = useLabMenus(pinnedId);
  const labSource = useLabSource();
  const pinnedRow = pinnedId
    ? (allRows.find(
        (r): r is Extract<ConversationRow, { kind: "dm" }> =>
          r.kind === "dm" && r.with.type === "agent" && r.with.id === pinnedId,
      ) ??
      (lab
        ? labSource.find(
            (r): r is Extract<ConversationRow, { kind: "dm" }> =>
              r.kind === "dm" && r.with.type === "agent" && r.with.id === pinnedId,
          )
        : undefined))
    : undefined;
  // The team's sectors (agent groups, ADR 0083; docs/adr/doug-0045-simple-mode.md, addendum 2026-12-09): a chip each
  // after Não lidas and, on Todas, parts of the list that close. Only the ones with an agent the list shows.
  const groups = useAgentGroups(orgId).data ?? NO_GROUPS;
  const sectors = lab ? sectorsShown(groups, labSource) : NO_GROUPS;
  // The chip chosen over the list, as the web's tabs: Todas (null), Não lidas, a sector, or one of the person's
  // categories; one that went falls back to Todas.
  const [labTab, setLabTab] = useState<string | null>(null);
  const unreadOnly = labTab === UNREAD_TAB;
  const openSector = unreadOnly ? null : openSectorOf(labTab, sectors);
  const openFolder = labTab && !unreadOnly ? (labMenus.folders.find((f) => f.id === labTab) ?? null) : null;
  const chosenTab = unreadOnly ? UNREAD_TAB : openSector ? sectorTab(openSector.id) : (openFolder?.id ?? ALL_TAB);
  const unreadCount = allRows.filter((r) => r.unread > 0).length;
  const showPinnedDoug = shouldShowPinnedDoug({
    hasPinnedRow: Boolean(pinnedRow),
    pinnedUnread: pinnedRow?.unread ?? 0,
    lab,
    unreadOnly,
    hasOpenFolder: Boolean(openFolder || openSector),
  });
  // A sector's chip: its agents alone, newest first, its pinned on top, never the Doug (the web's).
  const everyLab = !lab
    ? null
    : openSector
      ? withoutPinnedLab(
          labHome(
            labSource,
            pins.pins,
            sectorFolders([openSector]),
            pinnedId,
            labMenus.nameOf,
            sectorTab(openSector.id),
            pins.pinOrder,
          ),
          pinnedId,
        )
      : labHome(
          labSource,
          pins.pins,
          labMenus.folders,
          pinnedId,
          labMenus.nameOf,
          openFolder?.id ?? null,
          pins.pinOrder,
        );
  const baseLab = everyLab && showPinnedDoug ? withoutPinnedLab(everyLab, pinnedId) : everyLab;
  const onTodas = !unreadOnly && !openFolder && !openSector;
  // The pinned rows Todas shows, for "Mover para cima" / "Mover para baixo" (only there, where all of them are).
  labMenus.shownPins.current =
    onTodas && baseLab ? baseLab.pinned.filter((r) => r.key !== `a:${pinnedId}`).map((r) => r.key) : [];
  // Não lidas: only what has something new in it, the pinned rows too, still newest first.
  const labList =
    baseLab && unreadOnly
      ? { pinned: baseLab.pinned.filter((r) => r.row.unread > 0), rest: baseLab.rest.filter((r) => r.row.unread > 0) }
      : baseLab;
  // Agents and people by their latest message alone, as WhatsApp's chats (docs/adr/doug-0014-latest-first.md): a pin
  // keeps only channels on top.
  const laid = homeLayout(withoutQuietGeneral(rows, hideGeneral), categories.data ?? [], undefined, starters, {
    ...pins.pins,
    agents: [],
    people: [],
  });
  // The redesign's order (rule 3's roster): Fixado (Doug), Clientes (channels and their categories), then Time.
  const sections = teamLast(laid);
  // A section's title: a fixed one by its key (a personal workspace's channels are its group conversations), a
  // category by its name.
  const sectionTitle = (b: HomeBlock) =>
    b.name !== undefined
      ? b.name
      : personal && b.key === "channels"
        ? t("shell.channelsPersonal")
        : b.key === "channels"
          ? clientsHere
            ? t("mobile.vidro.home.clients")
            : t("shell.channels")
          : b.key === "agents"
            ? t("mobile.vidro.home.team")
            : t(`mobile.chats.section.${b.key as ListKind}`);
  // A category's, or a personal workspace's group conversations': the plain "See all" under the section's title.
  const seeAllLabel = (b: HomeBlock) =>
    b.categoryId || (personal && b.key === "channels")
      ? t("mobile.categories.seeAll")
      : t(`mobile.chats.seeAll.${b.key}`);
  // A list that failed to load isn't an empty workspace: it says the server didn't answer.
  const failed = list.failed && list.rows.length === 0;
  // Agents already in the team fill the home (Agentes) instead of the invitation to create the first one.
  const empty = !list.loading && !failed && allRows.length === 0 && starters.length === 0 && !pinnedId;
  // One conversation's row: its long press (the lab's menu or the sections'), and swiped left Fixar no topo (or
  // Desafixar) and on a channel Silenciar (or Reativar), on panes.
  const rowMenus = lab ? labMenus : menus;
  // Every visible row joins the shared mobile live-avatar budget (working agents first, capped at MOBILE_ALIVE_MAX).
  const rowOf = (r: ConversationRow, shown: boolean, pinned: boolean, divider = false) => {
    const view = (
      <ConversationRowView
        key={r.key}
        row={r}
        live={shown}
        divider={divider}
        agent={agentStates.get(r.key)}
        pinned={pinned}
        onHold={rowMenus.openRowMenu}
        holdLabel={t("sidebarPins.pin")}
        holdActions={rowMenus.rowActionsOf}
        {...(r.kind === "dm" && !r.channelId ? { onStart: startDm } : {})}
      />
    );
    // Swiped left: Fixar no topo (or Desafixar), the menu's first action, and on a channel Silenciar (or
    // Reativar) beside it, on panes; the row stays opaque over them (the hairline and the sky never show).
    const pin = rowMenus.rowActionsOf(r).find((a) => a.key === "pin");
    if (!pin) return view;
    const pinPane = {
      label: pin.label,
      icon: "pin" as const,
      color: c.agent,
      ink: c.onAgent,
      onAction: pin.run,
    };
    const mutePane =
      r.kind === "channel"
        ? {
            label: t(r.muted ? "mobile.chats.swipe.unmute" : "mobile.chats.swipe.mute"),
            icon: "mute" as const,
            color: c.muted,
            ink: c.bg,
            onAction: () => mute.mutate({ channelId: r.channelId, muted: !r.muted }),
          }
        : null;
    return (
      <SwipeRow key={r.key} right={mutePane ? [pinPane, mutePane] : pinPane}>
        {/* On the stage itself (its lights show through), the swipe's panes hidden until it moves. */}
        <View>{view}</View>
      </SwipeRow>
    );
  };
  // The lab's list (the owner's passes of 4 December 2026): one list, the unread conversations grouped on top when
  // viewing Todas, the pinned rows, and the rest by latest message, a thin line between rows. Over it, the web's tabs
  // as the kit's chips from the first day: Todas, Não lidas, the person's categories (held: Editar, Excluir) and the
  // round "+" that makes one, choosing its conversations as it is made (or from a conversation's long press, "Mover
  // para categoria").
  const labRowsOf = (rows: readonly LabRow[], pinned: boolean, after: boolean) =>
    rows.map((r, i) =>
      rowOf(r.row, true, pinned && !(r.row.kind === "dm" && r.row.with.id === pinnedId), after || i > 0),
    );
  const unreadWords = unreadSectionWords(i18n.language);
  // Todas in the team's sectors, under the Doug and the pinned rows, each a part that closes, then "Outras
  // conversas" (the web's). Here the unread conversations stay in their own part instead of a group on top: each
  // conversation in one place, a closed part saying on its head how many messages wait in it and who of it works.
  const parts = labList && onTodas ? labParts(labList.rest, sectors) : null;
  const unreadSplit = labList && onTodas && !parts ? splitUnreadLab(labList.pinned, labList.rest) : null;
  const partState = useCollapsedSections<string>(STORED.sectorParts, null);
  const agentsShown = new Set(labSource.flatMap((r) => (r.kind === "dm" && r.with.type === "agent" ? [r.with.id] : [])))
    .size;
  // A long team's sectors start closed, as the web's; "Outras conversas" starts open.
  const sectorsOpen = partsOpenByDefault(agentsShown);
  const partIds = [...sectors.map((g) => sectorPart(g.id)), REST_PART];
  const setAllOpen = (open: boolean) => partState.change((list) => setAllParts(list, partIds, open));
  const atWork = useMemo(() => new Set(work.map((w) => w.agentId)), [work]);
  const partOf = (id: string, title: string, rows: readonly LabRow[], sector?: AgentGroup) => {
    const byDefault = sector ? sectorsOpen : true;
    const open = partOpen(partState.collapsed, id, byDefault);
    const sum = partSummary(rows, atWork);
    const said = [
      sum.working.length > 0 ? t("sidebarAgents.working", { count: sum.working.length }) : null,
      sum.unread > 0 ? t("mobile.chats.unreadLabel", { count: sum.unread }) : null,
    ].filter((x): x is string => x !== null);
    return (
      <CollapsibleSection
        key={id}
        title={title}
        count={rows.length}
        collapsed={!open}
        onToggle={() => partState.change((list) => togglePart(list, id, byDefault))}
        {...(sector
          ? { mark: <RoleMark color={sector.color ?? "graphite"} icon={sector.icon ?? "person"} size={PART_MARK} /> }
          : {})}
        menuDots={false}
        menu={{
          label: t("lab.folders.options", { name: title }),
          onPress: () => labMenus.partsMenu(title, setAllOpen, sector?.id),
        }}
        summary={
          said.length > 0
            ? {
                label: said.join(", "),
                node: (
                  <View style={styles.partSummary}>
                    {sum.working.slice(0, PART_FACES).map((agentId) => (
                      <AgentFace key={agentId} agentId={agentId} size={20} live={false} />
                    ))}
                    {sum.unread > 0 ? <UnreadPill value={sum.unread} mention={sum.mention} /> : null}
                  </View>
                ),
              }
            : null
        }
      >
        {labRowsOf(rows, false, false)}
      </CollapsibleSection>
    );
  };
  const unreadPillBg = scheme === "dark" ? "#D97706" : "#f5cc7f";
  const unreadPillInk = scheme === "dark" ? "#0A0A0A" : "#050505";
  const labReady = lab && !org?.deletion && !failed && !empty && !list.loading;
  const labChips = labReady ? (
    <View style={styles.chips}>
      <Filters
        items={[
          { key: ALL_TAB, label: t("lab.all") },
          { key: UNREAD_TAB, label: t("lab.unread"), ...(unreadCount > 0 ? { count: unreadCount } : {}) },
          // The team's sectors, each with its mark, then the person's own categories.
          ...sectors.map((g) => ({
            key: sectorTab(g.id),
            label: g.name,
            mark: <RoleMark color={g.color ?? "graphite"} icon={g.icon ?? "person"} size={FILTER_MARK} />,
          })),
          ...labMenus.folders.map((f) => ({ key: f.id, label: f.name })),
        ]}
        value={chosenTab}
        onChange={(k) => setLabTab(k === ALL_TAB ? null : k)}
        onHold={{
          keys: [...sectors.map((g) => sectorTab(g.id)), ...labMenus.folders.map((f) => f.id)],
          label: (k) => {
            const id = sectorOfTab(k);
            const name = id ? sectors.find((g) => g.id === id)?.name : labMenus.folders.find((f) => f.id === k)?.name;
            return t("lab.folders.options", { name: name ?? "" });
          },
          run: (k) => {
            const sector = openSectorOf(k, sectors);
            if (sector) {
              labMenus.partsMenu(sector.name, setAllOpen, sector.id);
              return;
            }
            const folder = labMenus.folders.find((f) => f.id === k);
            if (folder) labMenus.folderMenu(folder);
          },
        }}
        // At the most categories there may be (`FOLDER_LIMIT`), no "+": one goes before another comes.
        {...(labMenus.folders.length < FOLDER_LIMIT
          ? { add: { label: t("lab.folders.new"), onPress: labMenus.newFolder } }
          : {})}
      />
    </View>
  ) : undefined;
  const labNothing = !showPinnedDoug && (labList ? labList.pinned.length === 0 && labList.rest.length === 0 : false);
  const labView = labList ? (
    <>
      {unreadSplit && unreadSplit.unread.length > 0 ? (
        <View>
          <View style={styles.unreadHead}>
            <RNText
              accessibilityRole="header"
              maxFontSizeMultiplier={1.3}
              style={[styles.unreadLabel, { color: ink.ink3 }]}
            >
              {unreadWords.unread.toUpperCase()}
            </RNText>
            <View style={[styles.unreadCountPill, { backgroundColor: unreadPillBg }]}>
              <RNText maxFontSizeMultiplier={1.2} style={[styles.unreadCountText, { color: unreadPillInk }]}>
                {String(unreadSplit.unread.length)}
              </RNText>
            </View>
          </View>
          {labRowsOf(unreadSplit.unread, false, false)}
          {unreadSplit.pinned.length > 0 || unreadSplit.rest.length > 0 ? (
            <SectionLabel text={unreadWords.all} />
          ) : null}
          {unreadSplit.pinned.length > 0 ? <View>{labRowsOf(unreadSplit.pinned, pins.chosen, false)}</View> : null}
          {unreadSplit.rest.length > 0 ? (
            <View>{labRowsOf(unreadSplit.rest, false, unreadSplit.pinned.length > 0)}</View>
          ) : null}
        </View>
      ) : parts ? (
        <>
          {labList.pinned.length > 0 ? <View>{labRowsOf(labList.pinned, pins.chosen, false)}</View> : null}
          {parts.sectors.map(({ sector, rows }) => partOf(sectorPart(sector.id), sector.name, rows, sector))}
          {parts.rest.length > 0 ? partOf(REST_PART, t("lab.sectors.rest"), parts.rest) : null}
        </>
      ) : (
        <>
          {labList.pinned.length > 0 ? <View>{labRowsOf(labList.pinned, pins.chosen, false)}</View> : null}
          {labList.rest.length > 0 ? <View>{labRowsOf(labList.rest, false, labList.pinned.length > 0)}</View> : null}
        </>
      )}
      {labNothing && (openFolder || unreadOnly) ? (
        <Text variant="small" tone="faint" style={styles.folderEmpty}>
          {openFolder ? t("lab.folders.empty") : t("lab.noUnread")}
        </Text>
      ) : null}
      {/* An empty category's way to fill it, as the web's: the screen that made it. */}
      {labNothing && openFolder ? (
        <SeeAllRow label={t("lab.folders.edit")} onPress={() => router.push(categoryHref({ id: openFolder.id }))} />
      ) : null}
    </>
  ) : null;

  const me = useMe();
  const serverUpdate = useServerUpdate();
  const [, setHeroRev] = useState(0);
  const [notesOpen, setNotesOpen] = useState(false);
  const heroModel = resolveUpdateHero({
    notice: me.data?.updateAvailable ?? null,
    serverUpdate: serverUpdate.data ?? null,
    locale: i18n.language,
  });
  const showHero = Boolean(heroModel && !query.trim() && !org?.deletion && !failed && !list.loading);

  useEffect(() => {
    if (!showHero) setNotesOpen(false);
  }, [showHero]);

  const dismissHero = useCallback(() => {
    if (!heroModel) return;
    setNotesOpen(false);
    dismissUpdateHero(heroModel.key);
    setHeroRev((n) => n + 1);
  }, [heroModel]);

  const todayStripNode = labReady ? (
    <SectionErrorBoundary component="TodayStrip" screen="/">
      <View style={styles.widgets}>
        <TodayStrip />
      </View>
    </SectionErrorBoundary>
  ) : undefined;

  const tabScreen = (
    <TabScreen
      title={t("mobile.vidro.place.chats")}
      bare
      {...header}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={PULL_TINT} />}
      pullMark={<PullOrbit refreshing={pull.refreshing} />}
      hidePullDoug={showHero}
      find={{
        query,
        onQuery: setQuery,
        chips: <Filters items={kinds} value={kind} onChange={(k) => setKind(k as SearchFilter)} />,
      }}
      // The owner on 4 December 2026: over the large title, "Hoje" closed to one line, its chevron opening the
      // person's own widgets small (each one's choice, the web's), the search a round glass button in the top bar.
      large={lab}
      // Where Buscar is the system's search tab beside the tab bar: no second search at the top.
      noSearch={lab && searchTabShown(liquidHere, places.length)}
      {...(todayStripNode && !showHero ? { above: todayStripNode } : {})}
      below={query.trim() ? undefined : labChips}
      aboveWithScroll={
        showHero && heroModel
          ? (scrollY) => (
              <>
                <UpdateHero
                  model={heroModel}
                  scrollY={scrollY}
                  notesOpen={notesOpen}
                  paused={notesOpen}
                  onToggleNotes={() => setNotesOpen((prev) => !prev)}
                  onDismiss={dismissHero}
                />
                {todayStripNode}
              </>
            )
          : undefined
      }
    >
      {query.trim() ? (
        <SearchResults q={query.trim()} filter={kind} />
      ) : (
        <>
          {/* Being deleted, its line comes first and alone: its work stopped, nothing else is news (ADR 0088 §7). */}
          {org?.deletion ? (
            <DeletingNotice />
          ) : (
            <>
              <SetupNotice />
              {lab ? null : <HouseTextsNotice />}
              {/* In the lab's list what stopped work is a row inside "Hoje" (`TodayStrip`), its notices whole in a
                  sheet: nothing pushes the conversations down. */}
              {lab ? null : <OutageNotices />}
              {lab ? null : <AiLimitNotices />}
            </>
          )}
          {list.stale && !failed ? <HomeServerNotice retry={list.refetch} /> : null}
          {failed || empty || list.loading ? null : (
            <>
              {/* The redesign's widgets (rule 11): Decisões and Alterações first, two to a page, hold to edit. The
                  lab's list has them over its title. */}
              {lab ? null : (
                <SectionErrorBoundary component="HomeWidgets" screen="/">
                  <HomeWidgets />
                </SectionErrorBoundary>
              )}
              {/* Fixado: Doug pinned #1 at the top in a compact green Liquid Glass card (never duplicated below). */}
              {showPinnedDoug && pinnedRow ? (
                <PinnedDougCard
                  row={pinnedRow}
                  agent={agentStates.get(pinnedRow.key)}
                  onStart={startDm}
                  onHold={rowMenus.openRowMenu}
                  holdLabel={t("sidebarPins.pin")}
                />
              ) : null}
            </>
          )}
          {failed ? (
            <HomeServerError retry={list.refetch} />
          ) : empty ? (
            <FirstAgentEmpty />
          ) : list.loading ? (
            // While the list loads: the redesign's labels over quiet rows, never a count (a "0" read as nothing there).
            <>
              <CollapsibleSection
                title={t("mobile.chats.section.agents")}
                count={0}
                collapsed={false}
                onToggle={() => {}}
                panel
              >
                <SkeletonList rows={4} />
              </CollapsibleSection>
              {/* A personal workspace's person alone in it rarely has a group conversation: no rows stand in for one. */}
              {hideGeneral ? null : (
                <CollapsibleSection
                  title={personal ? t("shell.channelsPersonal") : t("mobile.chats.section.channels")}
                  count={0}
                  collapsed={false}
                  onToggle={() => {}}
                  panel
                >
                  <SkeletonList rows={2} />
                </CollapsibleSection>
              )}
            </>
          ) : labView ? (
            labView
          ) : (
            sections.map((s) => {
              const off = collapsed.includes(s.key);
              const row = (r: ConversationRow, i: number, shown: boolean) =>
                // The pin mark only for what the person pinned, not day one's default (every agent they made).
                rowOf(r, shown, pins.chosen && i < (s.pinned ?? 0));
              const hold = s.categoryId ? menus.categoryMenu(s.categoryId, s.name ?? "") : undefined;
              return (
                <CollapsibleSection
                  key={s.key}
                  title={sectionTitle(s)}
                  count={s.total}
                  collapsed={off}
                  onToggle={() => toggle(s.key)}
                  panel
                  // A closed category keeps its unread channels in sight, as on the web.
                  {...(s.categoryId && s.unread.length > 0 ? { kept: s.unread.map((r, i) => row(r, i, true)) } : {})}
                  {...(hold
                    ? { menu: { label: t("channelCategories.options", { name: s.name ?? "" }), onPress: hold } }
                    : {})}
                >
                  {s.rows.map((r, i) => row(r, i, !off))}
                  {s.more ? (
                    <SeeAllRow
                      label={seeAllLabel(s)}
                      onPress={() => openKindList(s.categoryId ? categoryListKind(s.categoryId) : (s.key as ListKind))}
                    />
                  ) : null}
                </CollapsibleSection>
              );
            })
          )}
          {others.length > 0 ? (
            <CollapsibleSection
              title={t(modeKey(org, "shell.otherChannels"))}
              count={others.length}
              collapsed={collapsed.includes(OTHER_CHANNELS)}
              onToggle={() => toggle(OTHER_CHANNELS)}
            >
              {others.map((o) => (
                <GroupedRow key={o.id} icon="lock" label={`#${o.name}`} onPress={() => router.push(chatHref(o.id))} />
              ))}
            </CollapsibleSection>
          ) : null}
          {archived > 0 && !failed && !list.loading ? (
            <SeeAllRow
              label={t("channel.archivedCount", { count: archived })}
              onPress={() => router.push("/archived-channels")}
            />
          ) : null}
        </>
      )}
    </TabScreen>
  );

  const notesShown = Boolean(showHero && heroModel && notesOpen);
  return (
    <View style={styles.root}>
      {/* Under the open release notes the page rests: its loops stop (its own reconnect banner too, one is enough) and
          a screen reader stays in the notes. */}
      <LivePause paused={notesShown}>
        <View
          style={styles.root}
          accessibilityElementsHidden={notesShown}
          importantForAccessibility={notesShown ? "no-hide-descendants" : "auto"}
        >
          {tabScreen}
        </View>
      </LivePause>
      {showHero && heroModel && notesOpen ? (
        <LivePause paused={!focused}>
          <UpdateHeroChangelog
            model={heroModel}
            paused={!focused}
            onClose={() => setNotesOpen(false)}
            onDismiss={dismissHero}
          />
        </LivePause>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  folderEmpty: { paddingHorizontal: 22, paddingVertical: 8 },
  // The chips sit 4 under the title's row and 8 over the first conversation.
  chips: { paddingTop: 0, paddingBottom: 6 },
  // The widgets 8 under the top bar.
  widgets: { paddingTop: 8 },
  // A closed part's faces of who works and its unread count, 4 apart.
  partSummary: { flexDirection: "row", alignItems: "center", gap: 4 },
  unreadHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: SCREEN_X + 6,
    paddingTop: 12,
    paddingBottom: 4,
  },
  unreadLabel: {
    fontFamily: DB_FONTES.texto500,
    fontSize: 10.5,
    letterSpacing: 1.5,
  },
  unreadCountPill: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 6,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  unreadCountText: {
    fontFamily: DB_FONTES.texto700,
    fontSize: 10.5,
    lineHeight: 13,
    fontVariant: ["tabular-nums"],
  },
});
