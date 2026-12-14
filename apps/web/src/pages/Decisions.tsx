import type { Proposal } from "@talos/client";
import { ApiError, useApi, useDecideProposal, useProposals } from "@talos/client";
import { DECISION_FILTERS, type DecisionFilter, matchesQuery } from "@talos/client/lib/decisions";
import { errorText } from "@talos/client/lib/errors";
import { relativeTime } from "@talos/client/lib/format";
import { isOpen, proposalTitle, proposalWhy, proposerOf, sortProposals } from "@talos/client/lib/proposals";
import { shownName } from "@talos/client/lib/shown-name";
import { Button, Icon, type IconName, SearchField } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import "./decisions.css";

/**
 * Decisões' head (docs/adr/doug-0055-redesign-vidro.md §9): the title, the chips that sort what waits by what it asks
 * (Tudo with its count, Aprovar, Conectar, Gastos: the mock's four, nothing more), a small search at the right that
 * filters every row on the page by its words. Nothing else, as the mock: what was decided before is in Ferramentas › Mais
 * (Pedidos de autorização, Propostas de melhoria), and nothing is under the cards.
 */
export const DECISION_FILTER_LABELS = {
  approve: "ux.decisionApprovals",
  connect: "ux.decisionConnections",
  proposals: "ux.decisionProposals",
  spend: "ux.decisionSpend",
  all: "decisionsPage.filter.all",
} as const satisfies Record<DecisionFilter, string>;

export function DecisionsHead({
  title,
  filter,
  onFilter,
  total,
  query,
  onQuery,
}: {
  /** None when the page around it already has one (Revisão's Decisões). */
  title?: string;
  filter: DecisionFilter;
  onFilter: (filter: DecisionFilter) => void;
  /** How many wait, all kinds together: on Tudo. */
  total: number;
  query: string;
  onQuery: (query: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <header className="dc-head">
      {title && <h1 className="dc-head__title">{title}</h1>}
      {/* biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons, not form fields */}
      <div className="dc-chips" role="group" aria-label={t("decisionsPage.filters")}>
        {DECISION_FILTERS.map((f) => (
          <button key={f} type="button" className="dc-chip" aria-pressed={filter === f} onClick={() => onFilter(f)}>
            {filter === f && <Icon name="check" size={14} />}
            {f === "all" && total > 0
              ? t("decisionsPage.filter.allCount", { count: total })
              : t(DECISION_FILTER_LABELS[f])}
          </button>
        ))}
      </div>
      <div className="dc-head__end">
        <SearchField
          size="sm"
          className="dc-search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onClear={() => onQuery("")}
          clearLabel={t("decisionsPage.clearSearch")}
          placeholder={t("decisionsPage.search")}
          aria-label={t("decisionsPage.search")}
        />
      </div>
    </header>
  );
}

/** A row's lead: the piece's own picture when it has one, else an icon on a glass tile (`children`: a face). */
export function DecisionLead({
  picture,
  icon,
  children,
}: {
  picture?: string | null;
  icon: IconName;
  children?: ReactNode;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  if (picture && broken !== picture)
    return (
      <span className="dc-row__lead dc-row__lead--pic">
        <img src={picture} alt="" loading="lazy" onError={() => setBroken(picture)} />
      </span>
    );
  return (
    <span className="dc-row__lead" aria-hidden={children ? undefined : true}>
      {children ?? <Icon name={icon} size={18} />}
    </span>
  );
}

/**
 * The approval's own picture, when what it sends carries one (docs/adr/doug-0055-redesign-vidro.md §9): a post's
 * cover, else its first file for the kinds that are pictures. A video, or anything else, has none; a file that turns
 * out not to be a picture falls back to the icon (`DecisionLead`).
 */
export function approvalPictureId(params: Record<string, unknown> | undefined): string | null {
  if (!params) return null;
  const id = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
  const cover = id(params.cover_artifact_id);
  if (cover) return cover;
  const files = Array.isArray(params.artifact_ids) ? params.artifact_ids : [];
  if (params.type !== "reel" && files.length > 0) return id(files[0]);
  return id(params.artifact_id);
}

export function usePictureUrl(artifactId: string | null) {
  const api = useApi();
  const { org } = useOrg();
  return artifactId ? api.artifacts.pictureUrl(org.id, artifactId, { size: "tile" }) : null;
}

/**
 * Decisões' "Ideias do time" (docs/adr/doug-0055-redesign-vidro.md §9): what the agents propose to change that this
 * person decides, one row each with Aceitar, read from the proposals (no store of its own). A click on the rest opens
 * it on Propostas de melhoria, with its whole change, where it can be edited or refused.
 */
export function TeamIdeas({
  query = "",
  showEmpty,
  empty,
}: {
  query?: string;
  showEmpty?: boolean;
  empty?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const proposals = useProposals(org.id);
  const agentName = (id: string) => shownName(dir.agentById.get(id)?.name ?? t("channel.unknownAgent"));
  const list = sortProposals((proposals.data ?? []).filter((p) => isOpen(p) && p.canDecide)).filter((p) =>
    matchesQuery(query, [proposalTitle(t, p, org, agentName), agentName(proposerOf(p)), p.why]),
  );
  if (list.length === 0)
    return showEmpty && proposals.isSuccess ? (
      <p className="muted" role="status">
        {t(query.trim() ? "ux.noDecisionMatch" : "notifications.noneWaiting", {
          filter: t("ux.decisionProposals"),
        })}
      </p>
    ) : proposals.isPending ? null : (
      (empty ?? null)
    );
  return (
    <section className="dc-section" aria-labelledby="dc-ideas">
      {/* Every idea, decided ones too, is the head's "···" › Propostas de melhoria: no "Ver todas" here (the mock). */}
      <div className="dc-section__head">
        <h2 className="vd-label dc-section__label" id="dc-ideas">
          {t("decisionsPage.ideas.title")}
          <span aria-hidden="true"> · {list.length}</span>
        </h2>
      </div>
      <ul className="dc-grid">
        {list.map((p) => (
          <IdeaRow
            key={p.id}
            p={p}
            title={ideaHeadline(p)?.title ?? proposalTitle(t, p, org, agentName)}
            who={agentName(proposerOf(p))}
            meta={[
              agentName(proposerOf(p)),
              ideaHeadline(p)?.rest ?? proposalWhy(t, p),
              relativeTime(t, i18n.language, p.createdAt),
            ]
              .filter(Boolean)
              .join(" · ")}
          />
        ))}
      </ul>
    </section>
  );
}

/**
 * An idea whose reason the agent wrote as "what: why" ("Relatório toda sexta: já fiz 3 vezes à mão…") is titled by
 * what it is, as the mock's row ("Relatório toda sexta", "Doug · já fiz 3 vezes à mão"); any other keeps the title of
 * its kind of change. Only the agent's own words (no reason code), and a short head.
 */
export function ideaHeadline(p: Pick<Proposal, "why" | "whyCode">): { title: string; rest: string } | null {
  if (p.whyCode || !p.why) return null;
  const m = /^([^:\n]{3,48}):\s+(\S[\s\S]*)$/.exec(p.why.trim());
  if (!m?.[1] || !m[2]) return null;
  return { title: m[1].trim(), rest: m[2].trim() };
}

function IdeaRow({ p, title, who, meta }: { p: Proposal; title: string; who: string; meta: string }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const decide = useDecideProposal(org.id);
  const toast = useToast();
  const proposer = proposerOf(p);
  const accept = () =>
    decide.mutate(
      { id: p.id, decision: "accept" },
      {
        onSuccess: () =>
          toast.show(p.routine ? t("decisionsPage.ideas.routineMade") : t("decisionsPage.ideas.accepted")),
        onError: (error) =>
          toast.show(
            error instanceof ApiError && error.status === 409
              ? t("proposals.staleError")
              : errorText(t, error, i18n.language),
            "error",
          ),
      },
    );
  return (
    <li className="dc-row vd-card">
      <Link
        to="/org/$orgId/proposals"
        params={{ orgId: org.id }}
        search={p.agentId ? { agent: p.agentId } : {}}
        className="dc-row__main"
        title={t("decisionsPage.ideas.openTip")}
      >
        <DecisionLead icon="bulb">
          {proposer ? <AgentAvatar agentId={proposer} name={who} size="lg" /> : undefined}
        </DecisionLead>
        <span className="dc-row__text">
          <b className="dc-row__title">{title}</b>
          <small className="dc-row__meta">{meta}</small>
        </span>
      </Link>
      {/* An idea that is a routine says what pressing it does, as the mock ("Criar rotina"): it makes the routine. */}
      <Button size="sm" className="dc-row__act" loading={decide.isPending} onClick={accept}>
        {p.routine ? t("decisionsPage.ideas.makeRoutine") : t("decisionsPage.ideas.accept")}
      </Button>
    </li>
  );
}
