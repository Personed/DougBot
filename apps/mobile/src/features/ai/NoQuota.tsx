import type { MachineAccountKind } from "@talos/client";
import {
  keys,
  useAgentStatuses,
  useAiAccounts,
  useAiLimits,
  useApi,
  useCredentials,
  useModels,
  usePlatformKey,
  useSetupPreview,
} from "@talos/client";
import { setupResultLine } from "@talos/client/lib/agent-setup";
import { accountCardTitle } from "@talos/client/lib/ai-panel";
import {
  movers,
  type QuotaTarget,
  quotaTargets,
  type StuckAgent,
  stuckAgents,
  targetHelps,
} from "@talos/client/lib/no-quota";
import { can } from "@talos/client/lib/permissions";
import { usageWhen } from "@talos/client/lib/plan-usage";
import { modelChoices, usableModels } from "@talos/client/lib/providers";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, GroupedFooter, GroupedList, GroupedRow, ProviderLogo, useToast } from "@/ui";
import { AgentFace } from "../shared/Face";
import { useDirectory, useMeId } from "../shared/hooks";
import { PanelHeading } from "./AiPanel";
import { openConnectAi } from "./NoAiCard";
import { Note } from "./parts";

/** "Claude Max · de Rui", or the workspace's key: a place as the lines under the agents name it (the web's words). */
const placeName = (t: TFunction, p: QuotaTarget) =>
  p.kind === "key"
    ? t("aiPanel.noQuota.key")
    : [p.title, p.owner ? t("aiPanel.noQuota.of", { name: p.owner }) : null].filter(Boolean).join(" · ");

/** Why the agent stopped and when it comes back ("Claude Max chegou ao limite · volta às 18:00"). */
function stuckLine(t: TFunction, locale: string, s: StuckAgent) {
  const why =
    s.reason === "budget"
      ? t("aiPanel.noQuota.budget")
      : s.account
        ? t("aiPanel.noQuota.plan", { account: s.account.title })
        : t("aiPanel.noQuota.planUnknown");
  const back = s.until ? t("presence.agent.backAt", { when: usageWhen(t, locale, s.until) }) : null;
  return [why, back].filter(Boolean).join(" · ");
}

/**
 * "Sem cota agora" on the phone, the web's section at the top of the Painel de IA (ADR doug-0003, addendum
 * 2026-11-28): the agents the person may change that stopped at a limit, all picked (a tap takes one off), one place
 * with room (`quotaTargets`, the web's rule) and "Trocar N agentes" through "Usar em outros agentes" (`applySetup`).
 * Nothing while nobody is stopped.
 */
export function NoQuotaSection() {
  const { orgId } = useOrg();
  const dir = useDirectory();
  const meId = useMeId();
  const statuses = useAgentStatuses(orgId);
  const limits = useAiLimits(orgId);
  const stuck = stuckAgents(dir.agents, statuses.data, limits.data?.alerts, meId);
  if (dir.loading || stuck.length === 0) return null;
  return <Section stuck={stuck} />;
}

function Section({ stuck }: { stuck: StuckAgent[] }) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const dir = useDirectory();
  const ai = useAiAccounts(orgId);
  const models = useModels().data?.models ?? [];
  const credentials = useCredentials(orgId, can(org, "manage_credentials"));
  const platform = usePlatformKey(orgId);
  const hasKey = usableModels(modelChoices(models, credentials.data ?? [], platform.data ?? false)).size > 0;
  const targets = quotaTargets(
    ai.data,
    hasKey,
    (kind, plan) => accountCardTitle({ label: t(`aiAccounts.connect.${kind as MachineAccountKind}`), plan }),
    stuck,
  );
  const [off, setOff] = useState<ReadonlySet<string>>(() => new Set());
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const target = targets.find((x) => x.key === chosenKey) ?? targets[0];
  const asked = target
    ? stuck.filter((s) => !off.has(s.agent.id) && targetHelps(target, s)).map((s) => s.agent.id)
    : [];
  const preview = useSetupPreview(orgId, target && asked.length > 0 ? target.setup : null, asked);
  const results = new Map((preview.data ?? []).map((r) => [r.agentId, r]));
  const go = target ? movers((preview.data ?? []).filter((r) => asked.includes(r.agentId))) : [];
  const checking = asked.length > 0 && preview.isPending;

  const outcome = (s: StuckAgent): string | undefined => {
    if (!target || off.has(s.agent.id)) return undefined;
    if (!targetHelps(target, s)) return t("aiPanel.noQuota.keyBudget");
    const r = results.get(s.agent.id);
    if (!r) return undefined;
    if (go.includes(r.agentId)) return t("aiPanel.noQuota.moves", { place: placeName(t, target) });
    const owner = s.agent.ownerUserId ? dir.memberById.get(s.agent.ownerUserId)?.name : null;
    return setupResultLine(t, r, { now: placeName(t, target), owner });
  };

  const toggle = (id: string) =>
    setOff((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const run = async () => {
    if (!target || go.length === 0) return;
    setBusy(true);
    try {
      const res = await api.agents.applySetup(orgId, { setup: target.setup, agentIds: go });
      const moved = movers(res).length;
      const missed = go.length - moved;
      if (moved > 0)
        toast({
          title: t("aiAccounts.page.useAllDone", { count: moved, model: placeName(t, target) }),
          icon: "check",
        });
      if (missed > 0) toast({ title: t("aiAccounts.page.useAllMissed", { count: missed }), icon: "x" });
    } catch {
      toast({ title: t("agentPage.work.failed"), icon: "x" });
    } finally {
      setBusy(false);
      for (const key of [keys.agents(orgId), keys.agentStatus(orgId), keys.aiStatus(orgId), keys.aiLimits(orgId)])
        void qc.invalidateQueries({ queryKey: key });
    }
  };

  return (
    <View style={styles.section}>
      <PanelHeading>{t("aiPanel.noQuota.title")}</PanelHeading>
      <GroupedList>
        {stuck.map((s) => {
          const picked = !off.has(s.agent.id);
          const line = outcome(s);
          return (
            <GroupedRow
              key={s.agent.id}
              media
              leading={<AgentFace agentId={s.agent.id} size={32} live={false} />}
              label={s.agent.name}
              sub={stuckLine(t, i18n.language, s)}
              subLines={0}
              {...(line ? { belowText: line } : {})}
              checked={picked}
              disabled={busy}
              onPress={() => toggle(s.agent.id)}
            />
          );
        })}
      </GroupedList>
      <GroupedFooter>{t("aiPanel.noQuota.sub")}</GroupedFooter>
      <View style={styles.gap}>
        <PanelHeading>{t("aiPanel.noQuota.to")}</PanelHeading>
        {targets.length === 0 ? (
          <>
            <Note icon="pause">{t("aiPanel.dialog.noneLimited")}</Note>
            <View style={styles.gap}>
              <Button variant="secondary" wide label={t("aiPanel.dialog.connect")} onPress={() => openConnectAi()} />
            </View>
          </>
        ) : (
          <GroupedList>
            {targets.map((p) => (
              <GroupedRow
                key={p.key}
                {...(p.mark ? { leading: <ProviderLogo id={p.mark} size="sm" /> } : { icon: "key" as const })}
                label={p.kind === "key" ? t("aiPanel.noQuota.key") : p.title}
                sub={
                  p.kind === "key"
                    ? t("aiPanel.noQuota.keyLine")
                    : [p.owner ? t("aiPanel.noQuota.of", { name: p.owner }) : null, p.computer]
                        .filter(Boolean)
                        .join(" · ") || undefined
                }
                subLines={2}
                {...(p.kind === "key" ? {} : { value: t("aiPanel.noQuota.used", { percent: p.used }) })}
                checked={p.key === target?.key}
                disabled={busy}
                onPress={() => setChosenKey(p.key)}
              />
            ))}
          </GroupedList>
        )}
      </View>
      {targets.length > 0 ? (
        <View style={styles.gap}>
          <Button
            variant="primary"
            wide
            loading={busy}
            label={
              checking
                ? t("aiPanel.noQuota.checking")
                : go.length > 0
                  ? t("aiPanel.noQuota.go", { count: go.length })
                  : t("aiPanel.noQuota.pick")
            }
            disabled={busy || checking || go.length === 0}
            onPress={() => void run()}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginBottom: 8 },
  gap: { marginTop: 12 },
});
