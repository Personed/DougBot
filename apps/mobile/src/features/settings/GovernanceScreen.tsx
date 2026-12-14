import { type GovernanceOverview, useGovernanceOverview, useSetAgentPause, useSetWorkspacePause } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { relativeTime } from "@talos/client/lib/format";
import {
  activeGuardrailPoliciesCount,
  canOpenGovernance,
  isWorkspacePaused,
  neverAskAgentsCount,
} from "@talos/client/lib/governance";
import { can } from "@talos/client/lib/permissions";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import {
  Button,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  haptics,
  type IconName,
  SkeletonList,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { Note } from "../ai/parts";
import { LoadFailed } from "../shared/FirstUse";
import { errorHaptic } from "../shared/parts";
import { confirmAction, Gap, SettingsPage } from "./parts";

/*
 * Configurações › Governança on the phone (docs/adr/doug-0136-guardrails-and-governance.md): what someone away from
 * the computer needs at once. The workspace's kill switch (autonomous work, every agent), the agents paused one by one
 * with Resume, the posture in counts and the screens around it (history, the agents' access, roles, usage). Policies
 * are edited on the web and the computer app, where their lists fit; the server checks every change.
 */

type Switch = "autonomy" | "allAgents";

export function GovernanceScreen() {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const opens = canOpenGovernance(org);
  const overview = useGovernanceOverview(orgId, opens);
  const title = t("governance.mobile.title");
  if (!opens) {
    return (
      <SettingsPage title={title}>
        <Gap />
        <Note icon="lock">{t("governance.errors.forbidden")}</Note>
      </SettingsPage>
    );
  }
  if (!overview.data) {
    return (
      <SettingsPage title={title}>
        {overview.isError ? <LoadFailed onRetry={() => void overview.refetch()} /> : <SkeletonList rows={4} />}
      </SettingsPage>
    );
  }
  return (
    <SettingsPage title={title}>
      <Banner overview={overview.data} />
      <KillSwitch overview={overview.data} />
      <PausedAgents overview={overview.data} />
      <Posture overview={overview.data} />
      <Shortcuts overview={overview.data} />
    </SettingsPage>
  );
}

/** On top while anything holds the agents: the workspace's own pause, and apart from it a hold from outside. */
function Banner({ overview }: { overview: GovernanceOverview }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const paused = isWorkspacePaused(overview.config);
  const held = !!org?.standing && org.standing.state !== "active";
  if (!paused && !held) return null;
  const { reason, updatedAt } = overview.config.pause;
  return (
    <>
      <Gap />
      {held ? (
        <Note icon="lock" danger live>
          {t("governance.killSwitch.operatorHold")}
        </Note>
      ) : null}
      {paused ? (
        <Note icon="pause" danger live>
          {[
            t("governance.mobile.pausedBanner"),
            updatedAt ? t("governance.killSwitch.pausedAt", { when: relativeTime(t, i18n.language, updatedAt) }) : null,
            reason ? t("governance.alerts.reason", { reason }) : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Note>
      ) : null}
    </>
  );
}

/**
 * The two switches. Pausing asks first, with the system's alert; resuming happens at once, with a light tap. Off for
 * who can't pause, with the reason under them.
 */
function KillSwitch({ overview }: { overview: GovernanceOverview }) {
  const { t } = useTranslation();
  const toast = useToast();
  const { orgId } = useOrg();
  const pause = useSetWorkspacePause(orgId);
  const { config, canPause } = overview;
  const failed = (err: unknown) => {
    errorHaptic();
    toast({ title: errorText(t, err), icon: "x" });
  };
  const set = (which: Switch, on: boolean) =>
    pause.mutate(which === "autonomy" ? { autonomy: on } : { allAgents: on }, {
      onSuccess: () => (on ? haptics.warning() : haptics.success()),
      onError: failed,
    });
  const flip = (which: Switch) => {
    const on = config.pause[which];
    if (on) {
      set(which, false);
      return;
    }
    const all = which === "allAgents";
    confirmAction({
      title: t(all ? "governance.killSwitch.confirm.allTitle" : "governance.killSwitch.confirm.autonomyTitle"),
      text: t(all ? "governance.killSwitch.confirm.allText" : "governance.killSwitch.confirm.autonomyText"),
      action: t("governance.killSwitch.confirm.pause"),
      cancel: t("governance.killSwitch.confirm.cancel"),
      onConfirm: () => {
        haptics.medium();
        set(which, true);
      },
    });
  };
  const row = (which: Switch, icon: IconName) => (
    <GroupedRow
      key={which}
      icon={icon}
      label={t(`governance.killSwitch.${which}`)}
      labelLines={0}
      sub={t(`governance.killSwitch.${which}Text`)}
      subLines={0}
      toggle={config.pause[which]}
      disabled={!canPause || pause.isPending}
      onPress={() => flip(which)}
    />
  );
  return (
    <>
      <GroupedHeader>{t("governance.killSwitch.title")}</GroupedHeader>
      <GroupedList>
        {row("autonomy", "pause")}
        {row("allAgents", "stop")}
      </GroupedList>
      <GroupedFooter>
        {canPause ? t("governance.killSwitch.lead") : t("governance.killSwitch.noPermission")}
      </GroupedFooter>
    </>
  );
}

/** The agents paused one by one, each with Resume (the server decides who may: whoever manages that agent). */
function PausedAgents({ overview }: { overview: GovernanceOverview }) {
  const { t } = useTranslation();
  const toast = useToast();
  const { orgId } = useOrg();
  const resume = useSetAgentPause(orgId);
  const paused = overview.agentLevels.filter((a) => a.paused);
  if (paused.length === 0) return null;
  return (
    <>
      <GroupedHeader>{t("governance.overview.pausedAgents")}</GroupedHeader>
      <GroupedList>
        {paused.map((a) => (
          <GroupedRow
            key={a.id}
            icon="pause"
            label={a.name}
            sub={`@${a.handle}`}
            trailing={
              <Button
                variant="secondary"
                size="sm"
                label={t("governance.agents.resume")}
                loading={resume.isPending && resume.variables?.agentId === a.id}
                disabled={resume.isPending}
                onPress={() =>
                  resume.mutate(
                    { agentId: a.id, paused: false },
                    {
                      onSuccess: () => haptics.success(),
                      onError: (err) => {
                        errorHaptic();
                        toast({ title: errorText(t, err), icon: "x" });
                      },
                    },
                  )
                }
              />
            }
          />
        ))}
      </GroupedList>
    </>
  );
}

/** The posture in counts; the policies themselves are changed on the web and the computer app. */
function Posture({ overview }: { overview: GovernanceOverview }) {
  const { t } = useTranslation();
  return (
    <>
      <GroupedHeader>{t("governance.overview.posture")}</GroupedHeader>
      <GroupedList>
        <GroupedRow
          icon="shield"
          label={t("governance.mobile.policiesOn", { count: activeGuardrailPoliciesCount(overview.config) })}
        />
        <GroupedRow icon="check" label={t("governance.mobile.rulesCount", { count: overview.approvalRulesCount })} />
        <GroupedRow
          icon="bolt"
          label={t("governance.overview.neverAsk")}
          value={String(neverAskAgentsCount(overview))}
        />
        <GroupedRow
          icon="chart"
          label={t("governance.overview.events7d")}
          value={String(overview.stats7d.totalGuardrailEvents)}
        />
      </GroupedList>
      <GroupedFooter>{t("governance.mobile.editOnWeb")}</GroupedFooter>
    </>
  );
}

/** The screens around governance, each for who may open it. */
function Shortcuts({ overview }: { overview: GovernanceOverview }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const rows: { key: string; icon: IconName; label: string; href: string }[] = [
    ...(overview.canViewAudit
      ? [{ key: "audit", icon: "list" as const, label: t("settings.section.audit"), href: "/settings/audit" }]
      : []),
    ...(overview.canManageAgents
      ? [
          {
            key: "access",
            icon: "shield" as const,
            label: t("mobile.settings.section.access"),
            href: "/settings/access",
          },
        ]
      : []),
    ...(can(org, "manage_roles")
      ? [{ key: "roles", icon: "lock" as const, label: t("mobile.settings.section.roles"), href: "/settings/roles" }]
      : []),
    { key: "usage", icon: "chart", label: t("settings.section.usage"), href: "/usage" },
  ];
  return (
    <>
      <Gap />
      <GroupedList>
        {rows.map((r) => (
          <GroupedRow key={r.key} icon={r.icon} label={r.label} chevron onPress={() => router.push(r.href as never)} />
        ))}
      </GroupedList>
    </>
  );
}
