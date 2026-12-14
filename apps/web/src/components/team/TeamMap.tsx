import type { Routine, Team, TeamAgent } from "@talos/client";
import { useAgentGroups, useApprovals, useProposeChannelMove, useRoutines } from "@talos/client";
import { managesAgent } from "@talos/client/lib/audience";
import { errorText } from "@talos/client/lib/errors";
import { shownName } from "@talos/client/lib/shown-name";
import {
  filterMapAgents,
  mapColumns,
  mayReportTo,
  NO_SECTOR_FILTER,
  sharedSupervisor,
  supervisorOf,
} from "@talos/client/lib/team-views";
import { excerpt } from "@talos/client/lib/text";
import { Button, CountChip, EmptyState, FilterToggle, HintLine, Icon, SearchField, Select, Toolbar } from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { type DragEvent, type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { lookOf } from "@/lib/look";
import { useToast } from "@/lib/toast";
import { useWhen } from "@/pages/routines-helpers";
import { useSetReportsTo } from "./ReportsTo";
import { ChannelName, SectorMark, useTeamLookups } from "./shared";
import {
  computeMapHighlight,
  type MapAgentAnchor,
  type MapColBox,
  type MapEdge,
  type MapEdgeKind,
  type MapEdgeSpec,
  type MapFocusTarget,
  type MapLayers,
  type MapRect,
  routeMapEdges,
} from "./team-map-routing";

/** "What it does" on a card: its instructions' first line, in whole sentences while they fit. */
const SUMMARY_MAX = 120;
/** Routines shown on a card before "and N more". */
const CARD_ROUTINES = 2;
const NO_CHANNEL = "none";
const ALL_SECTORS = "__all__";
const AGENT_DRAG = "application/x-agentes-map-agent";
const LAYER_KINDS: readonly MapEdgeKind[] = ["owner", "line", "ask"];

const sameFocus = (a: MapFocusTarget | null, b: MapFocusTarget | null) =>
  a !== null && b !== null && a.kind === b.kind && a.id === b.id;

const toLocalRect = (r: DOMRect, base: DOMRect): MapRect => ({
  left: r.left - base.left,
  top: r.top - base.top,
  right: r.right - base.left,
  bottom: r.bottom - base.top,
  width: r.width,
  height: r.height,
});

/**
 * Equipe › Mapa (ADR 0148): the people who look after the agents on top, one column per channel with its agents,
 * what each does on its own (routines) and what waits for a person, dashed lines between agents that asked each
 * other in the last day, and the right hand under them. When an agent reports to another, a band of supervisors sits
 * between the people and the channels, with a solid line to each report. Dropping an agent on another channel asks
 * the right hand for a settings card in my DM with it, applied there like any other; dropping it on a supervisor in
 * the band (who manages that agent) makes it report there at once, with Desfazer.
 */
export function TeamMap({ team }: { team: Team }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const groups = useAgentGroups(org.id).data ?? [];
  const look = useTeamLookups(groups);
  const routines = useRoutines(org.id).data ?? [];
  const approvals = useApprovals(org.id).data ?? [];
  const when = useWhen();
  const toast = useToast();
  const navigate = useNavigate();
  const propose = useProposeChannelMove(org.id);
  const setReportsTo = useSetReportsTo();

  const [q, setQ] = useState("");
  const [sectorId, setSectorId] = useState<string | null>(null);
  const [layers, setLayers] = useState<MapLayers>({ owner: true, line: true, ask: true });
  const [collapsedCols, setCollapsedCols] = useState<Set<string>>(() => new Set());
  const [hovered, setHovered] = useState<MapFocusTarget | null>(null);
  const [pinned, setPinned] = useState<MapFocusTarget | null>(null);
  const [dragging, setDragging] = useState<{ agentId: string; from: string | null } | null>(null);
  const [over, setOver] = useState<string | null>(null);

  // Drop stale sector filter if the sector was deleted while viewing the map.
  const activeSectorId =
    sectorId && sectorId !== NO_SECTOR_FILTER && !groups.some((g) => g.id === sectorId) ? null : sectorId;

  const nonLodi = useMemo(() => team.agents.filter((a) => !look.isLodi(a)), [team.agents, look]);
  const allColumns = useMemo(() => mapColumns(nonLodi, look.channelOrder), [nonLodi, look.channelOrder]);

  const filteredAgents = useMemo(
    () =>
      filterMapAgents(nonLodi, {
        q,
        sectorId: activeSectorId,
        groups,
        channelName: (id) => look.channelById.get(id)?.name,
      }),
    [nonLodi, q, activeSectorId, groups, look.channelById],
  );
  const filteredIds = useMemo(() => new Set(filteredAgents.map((a) => a.id)), [filteredAgents]);
  const columns = useMemo(() => mapColumns(filteredAgents, look.channelOrder), [filteredAgents, look.channelOrder]);

  // Supervisors for the visible agents (keeps a supervisor in the band when its report matches a filter).
  const sups = useMemo(
    () => nonLodi.filter((s) => filteredAgents.some((a) => a.id !== s.id && a.reportsToAgentId === s.id)),
    [nonLodi, filteredAgents],
  );
  const owners = useMemo(
    () =>
      [
        ...new Set(columns.flatMap((c) => c.agents.map((a) => a.ownerUserId)).filter((id): id is string => !!id)),
      ].filter((id) => look.members.has(id)),
    [columns, look.members],
  );

  // Edge definitions before layout measurement (also drives the connection counts on layer toggles).
  const edgeSpecs = useMemo<MapEdgeSpec>(() => {
    const owner: MapEdgeSpec["owner"] = [];
    for (const personId of owners) {
      for (const c of columns) {
        const mine = c.agents.filter((a) => a.ownerUserId === personId).map((a) => a.id);
        if (mine.length > 0) owner.push({ personId, colId: c.channelId ?? NO_CHANNEL, agentIds: mine });
      }
    }
    const line: MapEdgeSpec["line"] = [];
    for (const s of sups) {
      for (const a of filteredAgents) {
        if (a.reportsToAgentId === s.id) line.push({ supId: s.id, agentId: a.id });
      }
    }
    const ask: MapEdgeSpec["ask"] = [];
    const seenPairs = new Set<string>();
    for (const c of team.consultations) {
      if (c.askerAgentId === c.targetAgentId) continue;
      if (!filteredIds.has(c.askerAgentId) || !filteredIds.has(c.targetAgentId)) continue;
      const pairKey = [c.askerAgentId, c.targetAgentId].sort().join("|");
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      ask.push({ askerId: c.askerAgentId, targetId: c.targetAgentId });
    }
    return { owner, line, ask };
  }, [owners, columns, sups, filteredAgents, filteredIds, team.consultations]);

  const edgeCounts: Record<MapEdgeKind, number> = {
    owner: edgeSpecs.owner.length,
    line: edgeSpecs.line.length,
    ask: edgeSpecs.ask.length,
  };

  const waiting = (id: string) => approvals.filter((a) => a.agentId === id && a.status === "pending").length;
  // A routine shows in the column of the channel it posts to, else in its agent's first column.
  const routinesIn = (agent: TeamAgent, channelId: string | null, first: boolean) =>
    routines.filter((r) => {
      if (r.agentId !== agent.id || !r.active) return false;
      const target = "channelId" in r.target ? r.target.channelId : null;
      const here = target !== null && agent.channelIds?.includes(target);
      return here ? target === channelId : first;
    });

  // Its line changes only for who manages the agent dragged (`setReportsTo`, ADR 0085 addendum of 2026-11-17). While
  // they drag it, the band also offers every agent it may report to: the first supervisor is made here too, not only
  // on the Organograma.
  const links = !!dragging && managesAgent(team.agents.find((a) => a.id === dragging.agentId));
  const band =
    dragging && links
      ? [
          ...sups,
          ...nonLodi.filter(
            (a) =>
              a.id !== dragging.agentId &&
              !sups.includes(a) &&
              a.canManage === true &&
              mayReportTo(team.agents, dragging.agentId, a.id),
          ),
        ]
      : sups;

  // Escape clears any pinned focus selection.
  useEffect(() => {
    if (!pinned) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPinned(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pinned]);

  const box = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<MapEdge[]>([]);
  const collapsedKey = [...collapsedCols].sort().join(",");
  const layersKey = `${Number(layers.owner)}${Number(layers.line)}${Number(layers.ask)}`;
  const shape = `${band.map((a) => a.id).join()}#${columns.map((c) => `${c.channelId}:${c.agents.map((a) => a.id).join()}`).join("|")}#${edgeSpecs.ask.length}#${filteredAgents.map((a) => a.reportsToAgentId ?? "").join()}#${collapsedKey}#${layersKey}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measured when layout, filters, collapse state or edge layers change
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const base = el.getBoundingClientRect();
      const people = new Map<string, MapRect>();
      for (const node of el.querySelectorAll<HTMLElement>("[data-map-person]")) {
        const id = node.dataset.mapPerson;
        if (id) people.set(id, toLocalRect(node.getBoundingClientRect(), base));
      }
      const supMap = new Map<string, MapRect>();
      for (const node of el.querySelectorAll<HTMLElement>("[data-map-sup]")) {
        const id = node.dataset.mapSup;
        if (id) supMap.set(id, toLocalRect(node.getBoundingClientRect(), base));
      }
      const colBoxes: MapColBox[] = [];
      const colRectById = new Map<string, MapRect>();
      for (const node of el.querySelectorAll<HTMLElement>(".team-map__cols [data-map-col]")) {
        const id = node.dataset.mapCol;
        if (!id) continue;
        const rect = toLocalRect(node.getBoundingClientRect(), base);
        colBoxes.push({ id, rect });
        colRectById.set(id, rect);
      }

      // Locate each visible agent's card; if its column is collapsed, anchor to that column's vertical center.
      const agents = new Map<string, MapAgentAnchor>();
      for (const c of columns) {
        const cid = c.channelId ?? NO_CHANNEL;
        const colRect = colRectById.get(cid);
        if (!colRect) continue;
        const isColCollapsed = collapsedCols.has(cid);
        for (const a of c.agents) {
          if (agents.has(a.id)) continue;
          const card = el.querySelector<HTMLElement>(`[data-map-agent="${a.id}"]`);
          if (card) {
            const cardRect = toLocalRect(card.getBoundingClientRect(), base);
            const hostColId = card.closest<HTMLElement>("[data-map-col]")?.dataset.mapCol ?? cid;
            agents.set(a.id, {
              id: a.id,
              colId: hostColId,
              centerY: cardRect.top + cardRect.height / 2,
              collapsed: false,
            });
          } else {
            agents.set(a.id, {
              id: a.id,
              colId: cid,
              centerY: colRect.top + colRect.height / 2,
              collapsed: isColCollapsed,
            });
          }
        }
      }

      setEdges(
        routeMapEdges(
          {
            canvasWidth: base.width,
            canvasHeight: base.height,
            people,
            supervisors: supMap,
            columns: colBoxes,
            agents,
          },
          edgeSpecs,
          layers,
        ),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shape, owners.join()]);

  // Active focus: suspend dimming during drag so drop targets stay clear.
  const activeFocus = dragging ? null : (hovered ?? pinned);
  const highlight = useMemo(() => computeMapHighlight(activeFocus, edges), [activeFocus, edges]);
  const sortedEdges = useMemo(() => {
    if (!highlight) return edges;
    return [...edges].sort(
      (a, b) => Number(highlight.activeEdges.has(a.key)) - Number(highlight.activeEdges.has(b.key)),
    );
  }, [edges, highlight]);

  const togglePin = (target: MapFocusTarget) => setPinned((cur) => (sameFocus(cur, target) ? null : target));
  const focusState = (active: boolean): "active" | "dim" | undefined =>
    !highlight ? undefined : active ? "active" : "dim";

  const toggleCol = (colId: string) =>
    setCollapsedCols((prev) => {
      const next = new Set(prev);
      if (next.has(colId)) next.delete(colId);
      else next.add(colId);
      return next;
    });
  const allCollapsed = columns.length > 0 && columns.every((c) => collapsedCols.has(c.channelId ?? NO_CHANNEL));
  const toggleAllCollapsed = () => {
    if (allCollapsed) setCollapsedCols(new Set());
    else setCollapsedCols(new Set(columns.map((c) => c.channelId ?? NO_CHANNEL)));
  };

  /** A supervisor in the band takes an agent that may report to it, from who manages that agent (`links`). */
  const supZone = (supId: string) => {
    const takes = () =>
      !!dragging &&
      links &&
      team.agents.find((a) => a.id === dragging.agentId)?.reportsToAgentId !== supId &&
      team.agents.find((a) => a.id === supId)?.canManage === true &&
      mayReportTo(team.agents, dragging.agentId, supId);
    const key = `sup:${supId}`;
    return {
      "data-drop": over === key || undefined,
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (!takes()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "link";
        if (over !== key) setOver(key);
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === key ? null : o));
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        e.preventDefault();
        const agentId = dragging?.agentId;
        const ok = takes();
        setDragging(null);
        setOver(null);
        if (agentId && ok) setReportsTo([{ agentId, reportsToAgentId: supId }]);
      },
    };
  };
  const drop = (to: string) => {
    if (!dragging) return;
    const { agentId, from } = dragging;
    setDragging(null);
    setOver(null);
    const agent = team.agents.find((a) => a.id === agentId);
    if (!agent || agent.channelIds?.includes(to)) return;
    const toName = look.channelById.get(to)?.name ?? "";
    const fromName = from ? (look.channelById.get(from)?.name ?? "") : "";
    propose.mutate(
      {
        agentId,
        fromChannelId: from,
        toChannelId: to,
        reason: from
          ? t("team.map.reasonMove", { agent: agent.name, from: fromName, to: toName })
          : t("team.map.reasonJoin", { agent: agent.name, to: toName }),
      },
      {
        onError: (e) => toast.show(errorText(t, e), "error"),
        onSuccess: (r) =>
          toast.show(t("team.map.proposed", { name: look.lodi?.name ?? "" }), "success", {
            label: t("team.map.open"),
            run: () =>
              void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: r.rightHandId } }),
          }),
      },
    );
  };
  const zone = (channelId: string | null) =>
    channelId === null
      ? {}
      : {
          "data-drop": over === channelId || undefined,
          onDragOver: (e: DragEvent<HTMLElement>) => {
            if (!dragging || dragging.from === channelId) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (over !== channelId) setOver(channelId);
          },
          onDragLeave: (e: DragEvent<HTMLElement>) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === channelId ? null : o));
          },
          onDrop: (e: DragEvent<HTMLElement>) => {
            e.preventDefault();
            drop(channelId);
          },
        };

  // Every agent still outside the channels: there's no map to draw yet. One in a channel I don't see is placed.
  if (allColumns.every((c) => c.channelId === null && c.agents.every((a) => !a.channelIds?.length))) {
    // The one agent this person may place: an agent's channels are its owner's or who manages it's to change.
    const first = team.agents.find((a) => !look.isLodi(a) && (managesAgent(a) || a.ownerUserId === me.user.id));
    return (
      <EmptyState
        size="page"
        agent={lookOf(look.lodi) ?? true}
        title={t("team.map.emptyTitle")}
        actions={
          first && (
            <Button asChild variant="primary" icon="channel">
              <Link
                to="/org/$orgId/agents/$agentId"
                params={{ orgId: org.id, agentId: first.id }}
                search={{ tab: "settings", sec: "channels" }}
              >
                {t("team.map.emptyAction")}
              </Link>
            </Button>
          )
        }
      >
        {t(first ? "team.map.empty" : "team.map.emptyViewer")}
      </EmptyState>
    );
  }

  const hasUngrouped = groups.length > 0 && nonLodi.some((a) => !groups.some((g) => g.agentIds.includes(a.id)));
  const sectorOptions = [
    { value: ALL_SECTORS, label: t("team.map.allSectors") },
    ...groups.map((g) => ({
      value: g.id,
      label: g.name,
      leading: <SectorMark group={g} size={14} />,
    })),
    ...(hasUngrouped ? [{ value: NO_SECTOR_FILTER, label: t("agentGroups.none") }] : []),
  ];

  // Channels with no agent yet: chips under the columns, to drop an agent on.
  const others = look.channelOrder.filter((id) => !allColumns.some((c) => c.channelId === id));
  const isFiltered = q.trim().length > 0 || activeSectorId !== null;
  const seen = new Set<string>();

  const onCanvasClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!pinned) return;
    const target = e.target as HTMLElement | null;
    if (!target?.closest("[data-map-person], [data-map-sup], [data-map-agent], .team-map__col")) {
      setPinned(null);
    }
  };

  return (
    <section className="team-map" aria-label={t("team.view.map")}>
      <p className="muted team-map__lead">
        <HintLine name={t("common.about", { label: t("team.view.map") })} hint={t("team.map.lead")}>
          {t("team.map.short")}
        </HintLine>
      </p>
      <Toolbar
        label={t("team.map.controlsLabel")}
        search={
          <SearchField
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onClear={() => setQ("")}
            clearLabel={t("filters.clearSearch")}
            placeholder={t("team.map.search")}
            aria-label={t("team.map.search")}
          />
        }
        actions={
          columns.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              icon={allCollapsed ? "chevronDown" : "chevronUp"}
              onClick={toggleAllCollapsed}
            >
              {t(allCollapsed ? "team.map.expandAll" : "team.map.collapseAll")}
            </Button>
          )
        }
      >
        {groups.length > 0 && (
          <Select
            size="sm"
            aria-label={t("team.map.sectorLabel")}
            value={activeSectorId ?? ALL_SECTORS}
            onValueChange={(v) => setSectorId(v === ALL_SECTORS ? null : v)}
            options={sectorOptions}
          />
        )}
        {LAYER_KINDS.map((kind) => (
          <FilterToggle
            key={kind}
            pressed={layers[kind]}
            onPressedChange={(on) => setLayers((prev) => ({ ...prev, [kind]: on }))}
            count={edgeCounts[kind]}
          >
            <span className="team-map__swatch" data-kind={kind} aria-hidden="true" />
            {t(`team.map.layer.${kind}`)}
          </FilterToggle>
        ))}
      </Toolbar>
      {columns.length === 0 && isFiltered ? (
        <EmptyState
          size="inline"
          actions={
            <Button
              size="sm"
              onClick={() => {
                setQ("");
                setSectorId(null);
              }}
            >
              {t("filters.clearAll")}
            </Button>
          }
        >
          {t("team.map.filteredEmpty")}
        </EmptyState>
      ) : (
        // biome-ignore lint/a11y/useKeyWithClickEvents: Escape clears pinned selection globally; clicking canvas background clears it for pointer users
        // biome-ignore lint/a11y/noStaticElementInteractions: canvas background click clears pinned focus
        <div className="team-map__canvas" ref={box} data-focused={highlight ? "" : undefined} onClick={onCanvasClick}>
          <svg className="team-map__lines" aria-hidden="true">
            {sortedEdges.map((edge) => {
              const state = !highlight ? undefined : highlight.activeEdges.has(edge.key) ? "active" : "dim";
              return (
                <g key={edge.key} data-kind={edge.kind} data-state={state}>
                  <path d={edge.d} data-kind={edge.kind} data-state={state} />
                  {edge.dots.map((dot) => (
                    <circle
                      key={`${edge.key}-${dot.x}-${dot.y}`}
                      cx={dot.x}
                      cy={dot.y}
                      r={state === "active" ? 3.5 : 2.5}
                      data-kind={edge.kind}
                      data-state={state}
                    />
                  ))}
                </g>
              );
            })}
          </svg>
          {owners.length > 0 && (
            <div className="team-map__people">
              {owners.map((id) => {
                const m = look.dir.memberById.get(id);
                const target: MapFocusTarget = { kind: "person", id };
                const isPinned = sameFocus(pinned, target);
                return (
                  <button
                    key={id}
                    type="button"
                    className="team-node team-node--person team-map__person-btn"
                    data-map-person={id}
                    data-focus={focusState(highlight?.activePeople.has(id) ?? false)}
                    aria-pressed={isPinned}
                    onMouseEnter={() => setHovered(target)}
                    onMouseLeave={() => setHovered((cur) => (sameFocus(cur, target) ? null : cur))}
                    onFocus={() => setHovered(target)}
                    onBlur={() => setHovered((cur) => (sameFocus(cur, target) ? null : cur))}
                    onClick={() => togglePin(target)}
                  >
                    <PersonAvatar id={id} name={m?.name ?? ""} size="sm" presence />
                    <span className="team-node__text">
                      <b className="ac-captop">{m?.name}</b>
                      <span className="muted">{m ? t(`roles.${m.role}`) : ""}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {band.length > 0 && (
            <section className="team-map__band" aria-label={t("team.map.band")}>
              {band.map((s) => {
                const target: MapFocusTarget = { kind: "sup", id: s.id };
                return (
                  <Link
                    key={s.id}
                    to="/org/$orgId/agents/$agentId"
                    params={{ orgId: org.id, agentId: s.id }}
                    className="team-node team-map__sup"
                    data-map-sup={s.id}
                    data-focus={focusState(highlight?.activeSups.has(s.id) ?? false)}
                    draggable={false}
                    onMouseEnter={() => setHovered(target)}
                    onMouseLeave={() => setHovered((cur) => (sameFocus(cur, target) ? null : cur))}
                    onFocus={() => setHovered(target)}
                    onBlur={() => setHovered((cur) => (sameFocus(cur, target) ? null : cur))}
                    {...supZone(s.id)}
                  >
                    <AgentAvatar agentId={s.id} name={s.name} size="sm" />
                    <span className="team-node__text">
                      <b className="ac-captop">{s.name}</b>
                      <span className="muted">
                        {sups.includes(s)
                          ? t("team.agents", {
                              count: filteredAgents.filter((a) => a.reportsToAgentId === s.id).length,
                            })
                          : s.role}
                      </span>
                    </span>
                  </Link>
                );
              })}
            </section>
          )}
          <div className="team-map__cols">
            {columns.map((c) => {
              const cid = c.channelId ?? NO_CHANNEL;
              const channel = c.channelId ? look.channelById.get(c.channelId) : undefined;
              const colLabel = channel ? `#${channel.name}` : t("team.list.noChannel");
              const face = sups.length > 0 ? sharedSupervisor(c.agents, team.agents) : null;
              const isCollapsed = collapsedCols.has(cid);
              const colTarget: MapFocusTarget = { kind: "col", id: cid };
              return (
                <section
                  key={cid}
                  className="team-map__col"
                  data-map-col={cid}
                  data-none={c.channelId ? undefined : ""}
                  data-collapsed={isCollapsed ? "" : undefined}
                  data-focus={focusState(highlight?.activeCols.has(cid) ?? false)}
                  aria-label={colLabel}
                  onMouseEnter={isCollapsed ? () => setHovered(colTarget) : undefined}
                  onMouseLeave={
                    isCollapsed ? () => setHovered((cur) => (sameFocus(cur, colTarget) ? null : cur)) : undefined
                  }
                  {...zone(c.channelId)}
                >
                  <header className="team-map__head">
                    <div className="team-map__head-main">
                      {channel ? (
                        <Link to="/org/$orgId/c/$channelId" params={{ orgId: org.id, channelId: channel.id }}>
                          <ChannelName name={channel.name} private={channel.visibility === "private"} />
                        </Link>
                      ) : (
                        <span className="muted">{t("team.list.noChannel")}</span>
                      )}
                      <CountChip size="sm">{c.agents.length}</CountChip>
                    </div>
                    <div className="team-map__head-end">
                      {face && (
                        <span className="team-map__face" title={t("team.map.reportsTo", { name: face.name })}>
                          <AgentAvatar agentId={face.id} name={face.name} size="xs" />
                        </span>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={isCollapsed ? "chevronRight" : "chevronDown"}
                        aria-expanded={!isCollapsed}
                        aria-label={t(isCollapsed ? "team.map.expandGroup" : "team.map.collapseGroup", {
                          name: colLabel,
                        })}
                        onClick={() => toggleCol(cid)}
                      />
                    </div>
                  </header>
                  {!isCollapsed &&
                    c.agents.map((a) => {
                      const first = !seen.has(a.id);
                      seen.add(a.id);
                      const target: MapFocusTarget = { kind: "agent", id: a.id };
                      const isPinned = sameFocus(pinned, target);
                      const summary = excerpt(look.dir.agentById.get(a.id)?.instructions ?? "", SUMMARY_MAX, 1);
                      return (
                        <MapCard
                          key={a.id}
                          agent={a}
                          summary={summary}
                          reportsTo={supervisorOf(a, team.agents)?.name ?? null}
                          first={first}
                          routines={routinesIn(a, c.channelId, first)}
                          when={when}
                          waiting={first ? waiting(a.id) : 0}
                          focusState={focusState(highlight?.activeAgents.has(a.id) ?? false)}
                          pinned={isPinned}
                          onFocusEnter={() => setHovered(target)}
                          onFocusLeave={() => setHovered((cur) => (sameFocus(cur, target) ? null : cur))}
                          onTogglePin={() => togglePin(target)}
                          onDragStart={(e) => {
                            e.dataTransfer.setData(AGENT_DRAG, a.id);
                            // A channel moves it, a supervisor links it: a drop whose effect isn't allowed never fires.
                            e.dataTransfer.effectAllowed = "linkMove";
                            setDragging({ agentId: a.id, from: c.channelId });
                          }}
                          onDragEnd={() => {
                            setDragging(null);
                            setOver(null);
                          }}
                        />
                      );
                    })}
                </section>
              );
            })}
          </div>
          {others.length > 0 && (
            <div className="team-map__others">
              <span className="muted">{t("team.map.others")}</span>
              {others.map((id) => {
                const channel = look.channelById.get(id);
                return (
                  channel && (
                    <span key={id} className="team-chip team-map__drop" data-map-col={id} {...zone(id)}>
                      <ChannelName name={channel.name} private={channel.visibility === "private"} />
                    </span>
                  )
                );
              })}
            </div>
          )}
          {look.lodi && (
            <Link
              to="/org/$orgId/dm/agent/$agentId"
              params={{ orgId: org.id, agentId: look.lodi.id }}
              className="team-node team-node--lodi team-map__lodi"
            >
              <AgentAvatar agentId={look.lodi.id} name={look.lodi.name} size="sm" />
              <span className="team-node__text">
                <b className="ac-captop">{look.lodi.name}</b>
                <span className="muted">{t("team.map.lodi")}</span>
              </span>
            </Link>
          )}
        </div>
      )}
      <p className="team-map__hint muted">
        <Icon name="arrowRight" size={14} />
        {t("team.map.hint", { name: look.lodi?.name ?? "" })}
      </p>
    </section>
  );
}

function MapCard({
  agent,
  summary,
  reportsTo,
  first,
  routines,
  when,
  waiting,
  focusState,
  pinned,
  onFocusEnter,
  onFocusLeave,
  onTogglePin,
  onDragStart,
  onDragEnd,
}: {
  agent: TeamAgent;
  summary: string;
  /** Its supervisor's name: below 720 px, where the lines hide, the card says it. */
  reportsTo: string | null;
  first: boolean;
  routines: Routine[];
  when: (r: Routine) => string;
  waiting: number;
  focusState: "active" | "dim" | undefined;
  pinned: boolean;
  onFocusEnter: () => void;
  onFocusLeave: () => void;
  onTogglePin: () => void;
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: inner Link handles keyboard navigation and focus highlight; clicking card body pins focus
    <article
      className="team-map__card"
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onMouseEnter={onFocusEnter}
      onMouseLeave={onFocusLeave}
      onFocus={onFocusEnter}
      onBlur={onFocusLeave}
      onClick={(e) => {
        if ((e.target as HTMLElement | null)?.closest("a, button")) return;
        onTogglePin();
      }}
      data-map-agent={first ? agent.id : undefined}
      data-focus={focusState}
      data-pinned={pinned ? "" : undefined}
    >
      <Link
        to="/org/$orgId/agents/$agentId"
        params={{ orgId: org.id, agentId: agent.id }}
        className="team-map__who"
        draggable={false}
      >
        <AgentAvatar agentId={agent.id} name={agent.name} size="md" />
        <span className="team-node__text">
          <b className={agent.role ? "ac-captop" : undefined}>{shownName(agent.name)}</b>
          {agent.role && <span className="muted">{agent.role}</span>}
        </span>
      </Link>
      {reportsTo && (
        <span className="team-map__reports-to muted small">{t("team.map.reportsTo", { name: reportsTo })}</span>
      )}
      {first && summary && <p className="team-map__does">{summary}</p>}
      {(routines.length > 0 || waiting > 0) && (
        <ul className="team-map__facts">
          {routines.slice(0, CARD_ROUTINES).map((r) => (
            <li key={r.id} className="ac-iconline">
              <Icon name="routines" size={14} />
              <span>
                {when(r)} · {r.name}
              </span>
            </li>
          ))}
          {routines.length > CARD_ROUTINES && (
            <li className="muted">{t("team.map.moreRoutines", { count: routines.length - CARD_ROUTINES })}</li>
          )}
          {waiting > 0 && (
            <li data-tone="waiting" className="ac-iconline">
              <Icon name="shield" size={14} />
              <span>{t("team.map.waiting", { count: waiting })}</span>
            </li>
          )}
        </ul>
      )}
    </article>
  );
}
