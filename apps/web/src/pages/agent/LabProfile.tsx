/*
 * An agent's unified profile and settings panel (docs/adr/doug-0045-simple-mode.md): its face, name, @handle, role and
 * Conversar, then its settings in compact groups of rows by task plus a collapsible Avançado
 * section. Clicking any item (or the edit button in the header) drills down into that single focused view inside the
 * same panel, with no second tabbed screen.
 */
import type { Agent, AgentDetail } from "@talos/client";
import {
  useAgentAccess,
  useAgentBrain,
  useAgentDetail,
  useAgentTwins,
  useAiStatus,
  useMemory,
  useModels,
  useProposals,
  useRuns,
  useUsage,
} from "@talos/client";
import { levelsOf, resourcesOf } from "@talos/client/lib/access-levels";
import { fallbackSummary } from "@talos/client/lib/agent-fallback";
import { audienceSummary, editorsSummary, opensDm, seesDetails } from "@talos/client/lib/audience";
import { formatPercent, formatUsd } from "@talos/client/lib/format";
import { pendingOnAgent } from "@talos/client/lib/proposals";
import { isRightHand } from "@talos/client/lib/right-hand";
import { shownName } from "@talos/client/lib/shown-name";
import { brainAccount, exactAi, exactModelLine } from "@talos/client/lib/simple-mode";
import { excerpt } from "@talos/client/lib/text";
import { Button, Chip, Icon, type IconName, ProviderLogo } from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { usd } from "@/components/AgentFields";
import { AgentSetupCard } from "@/components/AgentSetup";
import { useOpenAgentPanel } from "@/components/agent-panel-context";
import { ModelPickerDialog } from "@/components/ai/ModelPicker";
import { HouseAwayAlert, useHouseAwayHere } from "@/components/HouseTexts";
import { MarketplaceOriginChip } from "@/components/marketplace/OriginBanner";
import { useMarketplaceWords } from "@/components/marketplace/words";
import { NoAiChip } from "@/components/NoAi";
import { useOrg } from "@/components/org-context";
import { RightHandMineRow } from "@/components/RightHandSettings";
import type { useDirectory } from "@/hooks/useDirectory";
import { type AgentSection, type AgentTab, thisMonth } from "@/lib/agent-edit";
import { useVisibleChannels } from "./pieces";
import "./lab-profile.css";

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="lab-prof__group" aria-label={title}>
      <h2 className="lab-prof__group-title">{title}</h2>
      <ul className="lab-prof__rows">{children}</ul>
    </section>
  );
}

function Row({
  icon,
  label,
  value,
  danger,
  onClick,
}: {
  /** An icon by name, or what stands in its place (an AI's logo). */
  icon: IconName | ReactNode;
  label: string;
  value?: ReactNode;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className={danger ? "lab-prof__row lab-prof__row--danger" : "lab-prof__row"}
        onClick={onClick}
      >
        {typeof icon === "string" ? <Icon name={icon as IconName} size={18} /> : icon}
        <span className="lab-prof__label">{label}</span>
        {value != null && value !== "" && <span className="lab-prof__value">{value}</span>}
        <Icon name="chevronRight" size={16} className="lab-prof__chevron" />
      </button>
    </li>
  );
}

function AdminBudgetValue({ orgId, agentId, detail }: { orgId: string; agentId: string; detail?: AgentDetail }) {
  const { t, i18n } = useTranslation();
  const usage = useUsage(orgId);
  const spent = usage.data?.find((u) => u.agentId === agentId)?.costUsd;
  const limit = detail?.monthlyBudgetUsd ?? detail?.defaultBudgetUsd;
  if (spent !== undefined && limit !== undefined) {
    return (
      <>
        {formatUsd(i18n.language, spent)} / {usd(t, i18n.language, limit)}
      </>
    );
  }
  return detail ? formatPercent(i18n.language, detail.budgetUsedPercent ?? 0) : null;
}

function LabProfileAdvanced({
  agent,
  viewer,
  dir,
  onOpen,
}: {
  agent: Agent;
  viewer: "admin" | "owner" | "member";
  dir: ReturnType<typeof useDirectory>;
  onOpen: (tab: AgentTab, section?: AgentSection) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const marketplace = useMarketplaceWords();
  const twins = useAgentTwins(org.id, agent.id);
  const view = twins.data;
  const showTwins = Boolean(view && (view.copies.length > 0 || view.candidates.length > 0 || view.hidden > 0));
  const showMedia = agent.mediaMonthlyCredits !== undefined;
  const showMarketplace = Boolean(agent.marketplace && seesDetails(agent) && !org.hiddenTools?.includes("marketplace"));
  const editorsValue = editorsSummary(t, agent, (id) => dir.memberById.get(id)?.name, dir.roleName);

  return (
    <ul id="lab-prof-adv-list" className="lab-prof__adv-list">
      <Row
        icon="edit"
        label={t("agentPage.settings.editors")}
        value={editorsValue}
        onClick={() => onOpen("settings", "editors")}
      />
      <Row icon="computer" label={t("agentPage.settings.computer")} onClick={() => onOpen("settings", "computer")} />
      <Row icon="routines" label={t("ronda.title")} onClick={() => onOpen("settings", "ronda")} />
      <Row icon="shield" label={t("brakes.title")} onClick={() => onOpen("settings", "brakes")} />
      {showTwins && <Row icon="layers" label={t("agentTwins.title")} onClick={() => onOpen("settings", "twins")} />}
      {showMedia && <Row icon="image" label={t("mediaGen.agent.title")} onClick={() => onOpen("settings", "media")} />}
      {showMarketplace && (
        <Row icon="store" label={marketplace.publishing.cardTitle} onClick={() => onOpen("settings", "marketplace")} />
      )}
      {viewer === "admin" && (
        <Row
          icon="archive"
          label={t("agentPage.settings.danger")}
          danger
          onClick={() => onOpen("settings", "danger")}
        />
      )}
    </ul>
  );
}

export function LabProfile({
  agent,
  viewer,
  onOpen,
  dir,
  menu,
  panel,
  onMcp,
}: {
  agent: Agent;
  viewer: "admin" | "owner" | "member";
  onOpen: (tab: AgentTab, section?: AgentSection) => void;
  dir: ReturnType<typeof useDirectory>;
  /** The page's "…" menu (its other actions), beside Conversar. */
  menu: ReactNode;
  panel?: boolean;
  /** Claude or Gemini talking to it through this server's MCP address (docs/adr/doug-0158-external-ai-mcp-workflow.md). */
  onMcp?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const openPanel = useOpenAgentPanel();
  const rightHand = isRightHand(agent);
  const picksAi = viewer !== "member";
  const models = useModels().data?.models ?? [];
  const status = useAiStatus(org.id).data;
  const brain = useAgentBrain(org.id, agent.id, picksAi).data;
  const detail = useAgentDetail(org.id, agent.id);
  const memory = useMemory(org.id, agent.id).data;
  const access = useAgentAccess(org.id, agent.id);
  const proposals = useProposals(org.id);
  const runs = useRuns(org.id, agent.id, !rightHand && viewer !== "member");
  const visible = useVisibleChannels();
  const [picking, setPicking] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const houseAway = useHouseAwayHere(agent.houseInstructions);
  const exact = exactAi(agent, { t, models, ...(status ? { status } : {}), effort: brain?.effort ?? null });
  // Where it runs, for who picks the AI (only they load the brain view): the account and its email, shortened.
  const account = brainAccount(brain, t);
  const levels = access.data ? levelsOf(access.data) : {};
  const apps = (access.data ? resourcesOf(access.data) : []).filter(
    (r) => r.kind === "connector" && (levels[r.id] ?? "none") !== "none",
  ).length;
  const memories = memory?.filter((m) => !m.archived).length;
  const pending = pendingOnAgent(proposals.data ?? [], agent.id).length;
  const failures =
    !rightHand && viewer !== "member"
      ? (runs.data ?? []).filter((r) => r.status === "failed" && thisMonth(r.createdAt)).length
      : 0;
  const owner = agent.ownerUserId ? dir.memberById.get(agent.ownerUserId)?.name : null;

  const agentChannels =
    !rightHand && detail.data && visible.ready
      ? detail.data.channels.filter((c) => visible.list.some((v) => v.id === c.id))
      : undefined;
  const channelsValue =
    agentChannels === undefined
      ? undefined
      : agentChannels.length === 0
        ? t("lab.agent.none")
        : agentChannels.length === 1
          ? `#${agentChannels[0]?.name}`
          : `#${agentChannels[0]?.name}, +${agentChannels.length - 1}`;

  const subtitle = agent.role ? `@${agent.handle} · ${agent.role}` : `@${agent.handle}`;

  return (
    <div className={panel ? "page page--full lab-prof lab-prof--panel" : "page page--full lab-prof"}>
      <header className="lab-prof__head">
        <AgentAvatar agentId={agent.id} size="lg" name={agent.name} />
        <div className="lab-prof__who">
          <div className="lab-prof__name-line">
            <h1 className="lab-prof__name">{shownName(agent.name)}</h1>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="edit"
              className="lab-prof__edit"
              aria-label={t("agent.editIdentity")}
              title={t("agent.editIdentity")}
              onClick={() => onOpen("settings", rightHand ? undefined : "identity")}
            />
          </div>
          <p className="lab-prof__role">{subtitle}</p>
          <NoAiChip agentId={agent.id} />
          {agent.marketplace && seesDetails(agent) && <MarketplaceOriginChip origin={agent.marketplace} />}
        </div>
        <div className="lab-prof__acts">
          {!panel && opensDm(agent) && (
            <Button asChild size="sm" variant="primary">
              <Link to="/org/$orgId/dm/agent/$agentId" params={{ orgId: org.id, agentId: agent.id }}>
                <Icon name="message" size={14} />
                {t("agent.chat")}
              </Link>
            </Button>
          )}
          {menu}
        </div>
      </header>

      <HouseAwayAlert house={agent.houseInstructions} />
      <AgentSetupCard agent={agent} place="profile" />

      <div className="lab-prof__groups">
        <Group title={t("ux.agentKnowledge")}>
          {!rightHand && (
            <Row
              icon="document"
              label={t("lab.agent.instructions")}
              value={
                houseAway
                  ? t("dougTeam.away.row")
                  : agent.instructions
                    ? excerpt(agent.instructions, 60)
                    : // A Doug team agent's own instructions are protected, never none (doug-0063).
                      t(agent.houseInstructions ? "skills.source.house" : "lab.agent.none")
              }
              onClick={() => onOpen("instructions")}
            />
          )}
          <Row
            icon="book"
            label={t("lab.memory")}
            value={
              memories === undefined && pending === 0 ? undefined : (
                <span className="lab-prof__value-group">
                  {memories !== undefined && <span>{String(memories)}</span>}
                  {pending > 0 && <Chip tone="waiting">{t("agentPage.memory.waitingCount", { count: pending })}</Chip>}
                </span>
              )
            }
            onClick={() => onOpen("memory")}
          />
          {!rightHand && <Row icon="drive" label={t("shell.drive")} onClick={() => onOpen("files")} />}
        </Group>

        <Group title={t("ux.agentResponsibility")}>
          {rightHand ? (
            <Row icon="settings" label={t("agentPage.tabs.settings")} onClick={() => onOpen("settings")} />
          ) : (
            <>
              <Row
                icon="person"
                label={t("lab.agent.owner")}
                value={owner ?? t("lab.agent.none")}
                onClick={() => onOpen("settings", "owner")}
              />
              <Row
                icon="channel"
                label={t("agentPage.settings.channels")}
                value={channelsValue}
                onClick={() => onOpen("settings", "channels")}
              />
              <Row
                icon="members"
                label={t("lab.agent.audience")}
                value={audienceSummary(t, agent, (id) => dir.memberById.get(id)?.name, dir.roleName, org)}
                onClick={() => onOpen("settings", "audience")}
              />
            </>
          )}
          <Row icon="plug" label={t("agentFront.canUse")} value={String(apps)} onClick={() => onOpen("access")} />
          {onMcp && (
            <Row icon="link" label={t("apps.useIn.mcpLabel")} value={t("apps.useIn.mcpValue")} onClick={onMcp} />
          )}
        </Group>

        <Group title={t("ux.agentUsage")}>
          {rightHand && (
            <RightHandMineRow
              agent={agent}
              row={(r) => <Row icon={r.icon} label={r.label} value={r.value} onClick={r.onOpen} />}
            />
          )}
          {account && (
            <Row
              icon={<ProviderLogo id={account.mark} size="xs" />}
              label={t("agentFront.account")}
              value={account.email ? `${account.name} (${account.email})` : account.name}
              onClick={() => (picksAi ? setPicking(true) : onOpen("settings", "brain"))}
            />
          )}
          <Row
            icon={exact.mark ? <ProviderLogo id={exact.mark} size="xs" /> : "settings"}
            label={t("agentFront.ai")}
            value={exactModelLine(t, exact)}
            onClick={() => (picksAi ? setPicking(true) : onOpen("settings", "brain"))}
          />
          {!rightHand && picksAi && (
            <Row
              icon="layers"
              label={t("agentFallback.title")}
              value={fallbackSummary(
                t,
                brain?.fallbackMode ?? agent.brain?.fallbackMode ?? (brain?.accountPinned ? "pinned" : "inherit"),
                brain?.fallbacks?.length ?? agent.brain?.fallbackCount ?? 0,
              )}
              onClick={() => onOpen("settings", "fallback")}
            />
          )}
          {!rightHand && (
            <Row
              icon="wallet"
              label={t("agentPage.settings.budget")}
              value={
                viewer === "admin" ? (
                  <AdminBudgetValue orgId={org.id} agentId={agent.id} detail={detail.data} />
                ) : detail.data ? (
                  formatPercent(i18n.language, detail.data.budgetUsedPercent ?? 0)
                ) : undefined
              }
              onClick={() => onOpen("settings", "budget")}
            />
          )}
          {!rightHand && <Row icon="chart" label={t("lab.usage")} onClick={() => onOpen("usage")} />}
        </Group>

        {!rightHand && viewer !== "member" && (
          <Group title={t("ux.agentActivity")}>
            <Row
              icon="routines"
              label={t("agent.viewRuns")}
              value={
                failures > 0 ? (
                  <span className="lab-prof__fail">{t("agentPage.activity.failuresCount", { count: failures })}</span>
                ) : undefined
              }
              onClick={() => onOpen("activity")}
            />
          </Group>
        )}
      </div>
      {!rightHand && (
        <div className="lab-prof__adv">
          <button
            type="button"
            className="lab-prof__row lab-prof__adv-toggle"
            aria-expanded={advancedOpen}
            aria-controls="lab-prof-adv-list"
            onClick={() => setAdvancedOpen((o) => !o)}
          >
            <Icon name="settings" size={18} />
            <span className="lab-prof__label">{t("agentPage.tabs.advanced")}</span>
            <Icon name="chevronRight" size={16} className="lab-prof__chevron" />
          </button>
          {advancedOpen && <LabProfileAdvanced agent={agent} viewer={viewer} dir={dir} onOpen={onOpen} />}
        </div>
      )}

      {picking && (
        <ModelPickerDialog
          agent={agent}
          onClose={() => setPicking(false)}
          onMore={
            openPanel
              ? undefined
              : () =>
                  void navigate({
                    to: "/org/$orgId/agents/$agentId",
                    params: { orgId: org.id, agentId: agent.id },
                    search: { tab: "settings", sec: "brain", brain: "more" },
                  })
          }
        />
      )}
    </div>
  );
}
