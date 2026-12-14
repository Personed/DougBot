import {
  type GovernanceEvent,
  type GovernanceOverview,
  type GovernanceStats,
  useSetAgentPause,
  useSetWorkspacePause,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { relativeTime } from "@talos/client/lib/format";
import {
  activeGuardrailPoliciesCount,
  isWorkspacePaused,
  neverAskAgentsCount,
  overrideAgentsCount,
} from "@talos/client/lib/governance";
import {
  Alert,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Chip,
  type ChipTone,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  Input,
  SettingNote,
  SettingRow,
  Switch,
} from "@talos/ui";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import type { GovernanceTab } from "./GovernanceSection";

type Scope = "autonomy" | "allAgents";

/**
 * Governança › Visão geral: the kill switch, the posture in numbers, what is worth a look and the last events
 * (docs/adr/doug-0136-guardrails-and-governance.md).
 */
export function OverviewTab({
  overview,
  onTabChange,
}: {
  overview: GovernanceOverview;
  onTabChange: (tab: GovernanceTab) => void;
}) {
  return (
    <>
      <KillSwitchCard overview={overview} />
      <AlertsCard overview={overview} onTabChange={onTabChange} />
      <PostureCard overview={overview} />
      <RecentEvents events={overview.recentEvents} onSeeAll={() => onTabChange("activity")} />
    </>
  );
}

/** The workspace's own pause: autonomous work or every agent, and the agents paused one by one. */
function KillSwitchCard({ overview }: { overview: GovernanceOverview }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const setPause = useSetWorkspacePause(org.id);
  const setAgentPause = useSetAgentPause(org.id);
  const [asking, setAsking] = useState<Scope | null>(null);
  const { pause } = overview.config;
  const heldFromOutside = !!org.standing && org.standing.state !== "active";
  const pausedAgents = overview.agentLevels.filter((a) => pause.agentIds.includes(a.id));
  const who = pause.updatedByUserId ? dir.memberById.get(pause.updatedByUserId)?.name : undefined;
  const failed = (err: unknown) => toast.show(errorText(t, err), "error");
  const stopped = (count: number) => {
    if (count > 0) toast.show(t("governance.killSwitch.canceledRuns", { count }), "info");
  };
  const resume = (input: { autonomy?: boolean; allAgents?: boolean }) =>
    setPause.mutate(input, { onSuccess: (r) => stopped(r.canceledRuns), onError: failed });
  const status = (on: boolean) =>
    on ? (
      <span className="gov-pause__status">
        <span className="gov-pause__state" data-on="">
          {t("governance.killSwitch.on")}
        </span>
        {pause.updatedAt && (
          <span>{t("governance.killSwitch.pausedAt", { when: relativeTime(t, i18n.language, pause.updatedAt) })}</span>
        )}
        {who && <span>{t("governance.killSwitch.pausedBy", { name: who })}</span>}
      </span>
    ) : undefined;
  const row = (scope: Scope) => {
    const on = pause[scope];
    const id = `gov-pause-${scope}`;
    return (
      <SettingRow
        title={t(`governance.killSwitch.${scope}`)}
        htmlFor={id}
        hint={{
          name: t("common.about", { label: t(`governance.killSwitch.${scope}`) }),
          text: t(`governance.killSwitch.${scope}Text`),
        }}
        status={status(on)}
      >
        <Switch
          id={id}
          checked={on}
          disabled={!overview.canPause || setPause.isPending}
          onCheckedChange={(next) => (next ? setAsking(scope) : resume({ [scope]: false }))}
        />
      </SettingRow>
    );
  };
  const anyOn = pause.autonomy || pause.allAgents;
  return (
    <Card aria-labelledby="gov-kill">
      <CardHeader
        id="gov-kill"
        icon="stop"
        title={t("governance.killSwitch.title")}
        subtitle={t("governance.killSwitch.lead")}
        action={
          anyOn && overview.canPause ? (
            <Button
              size="sm"
              loading={setPause.isPending}
              onClick={() => resume({ autonomy: false, allAgents: false })}
            >
              {t("governance.killSwitch.resumeAll")}
            </Button>
          ) : undefined
        }
      />
      {heldFromOutside && (
        <Alert tone="neutral" icon="lock">
          {t("governance.killSwitch.operatorHold")}
        </Alert>
      )}
      <div className="gov-pause">
        {row("autonomy")}
        {row("allAgents")}
        {anyOn && pause.reason && (
          <p className="gov-pause__reason">{t("governance.alerts.reason", { reason: pause.reason })}</p>
        )}
      </div>
      {pausedAgents.length > 0 && (
        <ul className="gov-list" aria-label={t("governance.overview.pausedAgents")}>
          {pausedAgents.map((a) => (
            <li key={a.id} className="gov-list__row">
              <span className="gov-list__text">
                <span className="gov-list__name">{a.name}</span>
                <span className="gov-list__meta">@{a.handle}</span>
              </span>
              <Chip tone="waiting">{t("governance.agents.paused")}</Chip>
              <Button
                size="sm"
                disabled={!overview.canManageAgents || setAgentPause.isPending}
                onClick={() =>
                  setAgentPause.mutate(
                    { agentId: a.id, paused: false },
                    { onSuccess: (r) => stopped(r.canceledRuns), onError: failed },
                  )
                }
              >
                {t("governance.agents.resume")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!overview.canPause && (
        <SettingNote icon="lock" quiet>
          {t("governance.killSwitch.noPermission")}
        </SettingNote>
      )}
      <PauseDialog
        open={asking !== null}
        title={t(
          asking === "allAgents"
            ? "governance.killSwitch.confirm.allTitle"
            : "governance.killSwitch.confirm.autonomyTitle",
        )}
        description={t(
          asking === "allAgents"
            ? "governance.killSwitch.confirm.allText"
            : "governance.killSwitch.confirm.autonomyText",
        )}
        saving={setPause.isPending}
        onClose={() => setAsking(null)}
        onConfirm={(reason, cancelRunning) => {
          if (!asking) return;
          setPause.mutate(
            { [asking]: true, reason: reason.trim() || null, cancelRunning },
            {
              onSuccess: (r) => {
                setAsking(null);
                stopped(r.canceledRuns);
              },
              onError: failed,
            },
          );
        }}
      />
    </Card>
  );
}

/** Pausing asks first: why (optional, for the team and the history) and whether what runs now stops too. */
export function PauseDialog({
  open,
  title,
  description,
  saving,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  saving: boolean;
  onClose: () => void;
  onConfirm: (reason: string, cancelRunning: boolean) => void;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const [cancelRunning, setCancelRunning] = useState(false);
  const boxId = useId();
  const close = () => {
    onClose();
    setReason("");
    setCancelRunning(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={title}
      description={description}
      closeLabel={t("common.close")}
      width={480}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!saving) onConfirm(reason, cancelRunning);
        }}
      >
        <DialogBody>
          <Field label={t("governance.killSwitch.reason")}>
            <Input
              value={reason}
              maxLength={300}
              placeholder={t("governance.killSwitch.reasonPlaceholder")}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <label htmlFor={boxId} className="scope-row gov-check">
            <Checkbox id={boxId} checked={cancelRunning} onCheckedChange={setCancelRunning} disabled={saving} />
            <span className="scope-row__text">
              <span>{t("governance.killSwitch.cancelRunning")}</span>
              <span className="gov-check__text">{t("governance.killSwitch.cancelRunningText")}</span>
            </span>
          </label>
        </DialogBody>
        <DialogFooter>
          <Button type="button" onClick={close} disabled={saving}>
            {t("governance.killSwitch.confirm.cancel")}
          </Button>
          <Button type="submit" variant="danger" loading={saving}>
            {t("governance.killSwitch.confirm.pause")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

const STAT_KEYS = [
  "dlpDetections",
  "dlpBlocks",
  "dlpRedactions",
  "domainBlocks",
  "outboundBlocks",
  "promptInjections",
  "policyRefusals",
  "usageCaps",
  "approvalsDenied",
] as const satisfies readonly (keyof GovernanceStats)[];

/** The workspace's posture in numbers, and the last 7 days' guardrail events by kind. */
function PostureCard({ overview }: { overview: GovernanceOverview }) {
  const { t } = useTranslation();
  const policies = activeGuardrailPoliciesCount(overview.config);
  const stats = overview.stats7d;
  const facts = [
    { key: "activePolicies", value: policies },
    { key: "pausedAgents", value: overview.agentLevels.filter((a) => a.paused).length },
    { key: "neverAsk", value: neverAskAgentsCount(overview) },
    { key: "overrides", value: overrideAgentsCount(overview) },
    { key: "alwaysRules", value: overview.approvalRulesCount },
    { key: "events7d", value: stats.totalGuardrailEvents },
  ] as const;
  const happened = STAT_KEYS.filter((k) => stats[k] > 0);
  return (
    <Card aria-labelledby="gov-posture">
      <CardHeader id="gov-posture" icon="shield" title={t("governance.overview.posture")} />
      <dl className="gov-facts">
        {facts.map((f) => (
          <div key={f.key} className="gov-facts__item">
            <dt>{t(`governance.overview.${f.key}`)}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
      {happened.length > 0 ? (
        <ul className="gov-breakdown" aria-label={t("governance.overview.events7d")}>
          {happened.map((k) => (
            <li key={k}>
              <span>{t(`governance.stats.${k}`)}</span>
              <span className="gov-breakdown__count">{stats[k]}</span>
            </li>
          ))}
        </ul>
      ) : (
        <SettingNote icon="check" quiet>
          {t("governance.overview.allClear")}
        </SettingNote>
      )}
      {policies === 0 && (
        <SettingNote icon="info" quiet>
          {t("governance.overview.noPolicies")}
        </SettingNote>
      )}
    </Card>
  );
}

/** What deserves a look now, each with the tab that changes it. */
function AlertsCard({
  overview,
  onTabChange,
}: {
  overview: GovernanceOverview;
  onTabChange: (tab: GovernanceTab) => void;
}) {
  const { t } = useTranslation();
  const { config, stats7d } = overview;
  const neverAsk = neverAskAgentsCount(overview);
  const held =
    config.requireApproval.overrideNeverAsk &&
    (config.requireApproval.categories.length > 0 || config.requireApproval.tools.length > 0);
  const alerts: { id: string; text: string; tab: GovernanceTab }[] = [];
  if (isWorkspacePaused(config)) alerts.push({ id: "paused", text: t("governance.alerts.paused"), tab: "overview" });
  if (neverAsk > 0 && !held) alerts.push({ id: "neverAsk", text: t("governance.alerts.neverAsk"), tab: "approvals" });
  if (config.dlp.mode === "audit")
    alerts.push({ id: "dlp", text: t("governance.alerts.dlpAuditOnly"), tab: "policies" });
  if (config.domains.mode === "allowlist" && config.domains.list.length === 0)
    alerts.push({ id: "domains", text: t("governance.alerts.domainsEmpty"), tab: "policies" });
  if (config.outbound.emailDomainsMode === "allowlist" && config.outbound.emailDomains.length === 0)
    alerts.push({ id: "email", text: t("governance.alerts.emailEmpty"), tab: "policies" });
  if (config.outbound.whatsappMode === "allowlist" && config.outbound.whatsappNumbers.length === 0)
    alerts.push({ id: "whatsapp", text: t("governance.alerts.whatsappEmpty"), tab: "policies" });
  if (stats7d.promptInjections > 0)
    alerts.push({ id: "injections", text: t("governance.alerts.injections"), tab: "activity" });
  if (alerts.length === 0) return null;
  return (
    <Card aria-labelledby="gov-alerts">
      <CardHeader id="gov-alerts" icon="alert" title={t("governance.alerts.title")} />
      <ul className="gov-list">
        {alerts.map((a) => (
          <li key={a.id} className="gov-list__row" data-alert={a.id}>
            <span className="gov-list__text">{a.text}</span>
            {a.tab !== "overview" && (
              <Button size="sm" variant="ghost" onClick={() => onTabChange(a.tab)}>
                {t(`governance.tabs.${a.tab}`)}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

const EVENT_KINDS = [
  "dlp",
  "domain",
  "outbound",
  "prompt_injection",
  "usage_cap",
  "approval_denied",
  "config",
  "paused",
  "approval_required",
  "policy",
  "other",
] as const;
type EventKind = (typeof EVENT_KINDS)[number];
const kindOf = (kind: string): EventKind => (EVENT_KINDS.includes(kind as EventKind) ? (kind as EventKind) : "other");
const KIND_TONE: Partial<Record<EventKind, ChipTone>> = {
  config: "info",
  paused: "waiting",
  approval_required: "waiting",
};

/** The last guardrail and security events, in the reader's words by their kind. */
export function RecentEvents({ events, onSeeAll }: { events: GovernanceEvent[]; onSeeAll?: () => void }) {
  const { t, i18n } = useTranslation();
  return (
    <Card aria-labelledby="gov-events">
      <CardHeader
        id="gov-events"
        icon="clock"
        title={t("governance.incidents.title")}
        action={
          onSeeAll && events.length > 0 ? (
            <Button size="sm" variant="ghost" onClick={onSeeAll}>
              {t("governance.incidents.seeAll")}
            </Button>
          ) : undefined
        }
      />
      {events.length === 0 ? (
        <EmptyState icon="shield" size="inline">
          {t("governance.incidents.empty")}
        </EmptyState>
      ) : (
        <ul className="gov-list" aria-label={t("governance.incidents.title")}>
          {events.map((e) => {
            const kind = kindOf(e.kind);
            return (
              <li key={e.id} className="gov-list__row">
                <Chip tone={KIND_TONE[kind] ?? "neutral"}>{t(`governance.incidents.kind.${kind}`)}</Chip>
                <span className="gov-list__text">
                  {e.actorName && (
                    <span className="gov-list__meta">{t("governance.incidents.by", { name: e.actorName })}</span>
                  )}
                </span>
                <time className="gov-list__time" dateTime={e.at}>
                  {relativeTime(t, i18n.language, e.at)}
                </time>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
