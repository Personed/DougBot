import type { Memory } from "@talos/client";
import { useOrgMemories } from "@talos/client";
import { relativeTime } from "@talos/client/lib/format";
import { findMemories, memorySky, SKY_FACE, SKY_NARROW, skyMemories } from "@talos/client/lib/memory-sky";
import { memoryLine } from "@talos/client/lib/proposals";
import { shownName } from "@talos/client/lib/shown-name";
import { Icon, PageHeader } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingPage } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import "./memories.css";

/** How many rows each list shows. */
const LIST = 5;

/**
 * Memória (docs/adr/doug-0055-redesign-vidro.md): what every agent learned from the team. A small title with a small
 * search beside it, a filter per agent, then the constellation: each agent's face with its memories around it, drawn
 * smooth in SVG on glass, in the brand's colors only (silver, and the lime for what was used today). Where every dot
 * and every name goes is `memorySky`'s, which never lets two names overlap or one leave the panel. Under it, what was
 * learned lately and what is used most; a search swaps the sky for its results. Each memory opens on its agent's page.
 */
export function MemoriesPage() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const memories = useOrgMemories(org.id);
  const [q, setQ] = useState("");
  const search = useDeferredValue(q.trim());
  const [agent, setAgent] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const nameOf = (id: string) => shownName(dir.anyAgent(id)?.name ?? "");
  const known = useMemo(() => new Set(dir.agents.map((a) => a.id)), [dir.agents]);
  const all = useMemo(
    () => (memories.data ?? []).filter((m) => !m.archived && known.has(m.agentId)),
    [memories.data, known],
  );
  const shown = agent ? all.filter((m) => m.agentId === agent) : all;
  const line = (m: Memory) => m.summary ?? memoryLine(t, m);

  if (memories.isPending) return <LoadingPage />;
  if (memories.isError && !memories.data)
    return <ErrorState error={memories.error} onRetry={() => memories.refetch()} />;

  const agentsHere = [...new Set(all.map((m) => m.agentId))]
    .map((id) => ({ id, name: nameOf(id), count: all.filter((m) => m.agentId === id).length }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const found = search ? findMemories(shown, search, nameOf) : [];
  const recent = [...shown].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, LIST);
  const used = [...shown].sort((a, b) => b.uses - a.uses || a.id.localeCompare(b.id)).slice(0, LIST);
  const row = (m: Memory) => (
    <li key={m.id}>
      <Link
        to="/org/$orgId/agents/$agentId/memory"
        params={{ orgId: org.id, agentId: m.agentId }}
        search={{ item: m.id }}
        className="vd-mem__row"
      >
        <AgentAvatar agentId={m.agentId} name={nameOf(m.agentId)} size="sm" />
        <span className="vd-mem__row-text">
          <span className="vd-mem__row-line">{line(m)}</span>
          <span className="vd-mem__row-meta">
            {t("places.memory.line", { name: nameOf(m.agentId), count: m.uses })} ·{" "}
            {relativeTime(t, i18n.language, m.updatedAt)}
          </span>
        </span>
        <Icon name="chevronRight" size={14} className="vd-mem__row-go" />
      </Link>
    </li>
  );

  return (
    <div className="page vd-mem">
      <PageHeader
        title={t("places.memory.title")}
        actions={
          <label className="vd-mem__search vd-pill">
            <Icon name="search" size={14} />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("places.memory.search")}
              aria-label={t("places.memory.search")}
            />
          </label>
        }
      />
      {all.length === 0 ? (
        <p className="vd-mem__empty vd-card">{t("places.memory.empty")}</p>
      ) : (
        <>
          {agentsHere.length > 1 && (
            <fieldset className="vd-mem__chips" aria-label={t("places.memory.title")}>
              {[{ id: null, name: t("places.memory.all") }, ...agentsHere].map((a) => (
                <button
                  key={a.id ?? "all"}
                  type="button"
                  aria-pressed={agent === a.id}
                  className="vd-mem__chip vd-pill"
                  onClick={() => {
                    setAgent(a.id);
                    setPicked(null);
                  }}
                >
                  {a.name}
                </button>
              ))}
            </fieldset>
          )}
          {search ? (
            <section className="vd-mem__list vd-card" aria-label={t("places.memory.search")}>
              {found.length === 0 ? (
                <p className="vd-mem__none">{t("places.memory.noMatch")}</p>
              ) : (
                <ul>{found.slice(0, 40).map(row)}</ul>
              )}
            </section>
          ) : (
            <>
              <Sky memories={shown} agents={agentsHere} picked={picked} onPick={setPicked} text={line} orgId={org.id} />
              <div className="vd-mem__lists">
                <section className="vd-mem__list vd-card">
                  <h2>{t("places.memory.recent")}</h2>
                  <ul>{recent.map(row)}</ul>
                </section>
                <section className="vd-mem__list vd-card">
                  <h2>{t("places.memory.mostUsed")}</h2>
                  <ul>{used.map(row)}</ul>
                </section>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** The constellation on its glass panel: lines and dots in SVG, faces and names as HTML over it. */
function Sky({
  memories,
  agents,
  picked,
  onPick,
  text,
  orgId,
}: {
  memories: Memory[];
  agents: { id: string; name: string }[];
  picked: string | null;
  onPick: (id: string | null) => void;
  text: (m: Memory) => string;
  orgId: string;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // Wide, 420 high; narrow, the clusters' grid sets it (`memorySky`).
  const given = width > 0 && width < SKY_NARROW ? 300 : 420;
  const sky = useMemo(
    () => (width > 0 ? memorySky(memories, agents, { width, height: given, picked, text }) : null),
    [memories, agents, width, given, picked, text],
  );
  const byId = useMemo(
    () => new Map(skyMemories(memories, new Set(agents.map((a) => a.id))).map((m) => [m.id, m])),
    [memories, agents],
  );
  const at = new Map(sky?.agents.map((a) => [a.id, a]));
  const height = sky?.height ?? given;
  const chosen = picked ? byId.get(picked) : undefined;
  return (
    <section className="vd-mem__sky vd-card" aria-label={t("places.memory.sky")}>
      <header className="vd-mem__sky-head">
        <h2>{t("places.memory.sky")}</h2>
        <span>{t("places.memory.skyLabel")}</span>
      </header>
      <div className="vd-mem__field" ref={box} style={{ height }}>
        {sky && (
          <>
            <svg className="vd-mem__lines" width={width} height={height} aria-hidden="true">
              {sky.stars.map((s) => {
                const a = at.get(s.agentId);
                return a ? (
                  <line
                    key={`l${s.id}`}
                    x1={a.x}
                    y1={a.y}
                    x2={s.x}
                    y2={s.y}
                    className="vd-mem__link"
                    data-recent={s.recent || undefined}
                    data-picked={s.id === picked || undefined}
                  />
                ) : null;
              })}
              {sky.stars.map((s) => (
                <circle
                  key={`d${s.id}`}
                  cx={s.x}
                  cy={s.y}
                  r={s.r}
                  className="vd-mem__dot"
                  data-recent={s.recent || undefined}
                  data-picked={s.id === picked || undefined}
                />
              ))}
            </svg>
            {sky.stars.map((s) => {
              const m = byId.get(s.id);
              return (
                <button
                  key={`b${s.id}`}
                  type="button"
                  className="vd-mem__hit"
                  style={{ left: s.x - 11, top: s.y - 11 }}
                  aria-label={m ? text(m) : ""}
                  aria-pressed={s.id === picked}
                  onClick={() => onPick(s.id === picked ? null : s.id)}
                  onMouseEnter={() => onPick(s.id)}
                  onFocus={() => onPick(s.id)}
                />
              );
            })}
            {sky.agents.map((a) => (
              <span
                key={`f${a.id}`}
                className="vd-mem__face"
                style={{ left: a.x - SKY_FACE, top: a.y - SKY_FACE, width: SKY_FACE * 2, height: SKY_FACE * 2 }}
              >
                <AgentAvatar agentId={a.id} name={a.name} size="md" />
              </span>
            ))}
            {sky.labels.map((l) => (
              <span
                key={`n${l.id}`}
                className="vd-mem__label"
                data-agent={l.id.startsWith("agent:") || undefined}
                data-picked={l.id === picked || undefined}
                style={{ left: l.x, top: l.y, width: l.width, height: l.height }}
                aria-hidden="true"
              >
                {l.text}
              </span>
            ))}
          </>
        )}
      </div>
      {chosen && (
        <div className="vd-mem__picked" aria-live="polite">
          <AgentAvatar
            agentId={chosen.agentId}
            name={agents.find((a) => a.id === chosen.agentId)?.name ?? ""}
            size="sm"
          />
          <span className="vd-mem__row-text">
            <span className="vd-mem__row-line">{text(chosen)}</span>
            <span className="vd-mem__row-meta">
              {t("places.memory.line", {
                name: agents.find((a) => a.id === chosen.agentId)?.name ?? "",
                count: chosen.uses,
              })}
            </span>
          </span>
          <Link
            to="/org/$orgId/agents/$agentId/memory"
            params={{ orgId, agentId: chosen.agentId }}
            search={{ item: chosen.id }}
            className="vd-mem__open vd-pill"
          >
            {t("places.memory.open")}
          </Link>
        </div>
      )}
    </section>
  );
}
