import type { AgentSetupResult, MachineAccountKind } from "@talos/client";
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
import { ownSignInTitle } from "@talos/client/lib/ai-accounts";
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
import { Button, Card, Checkbox, GroupHeading, Icon, Locked, OptionList, ProviderLogo, SettingNote } from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useConnectAi, useMayConnectAi } from "@/components/ConnectAi";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";

/** "Claude Max · de Rui", or the workspace's key: a place as the lines under the agents name it. */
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
 * "Sem cota agora" (ADR doug-0003, addendum 2026-11-28): at the top of the Painel de IA while an agent the viewer may
 * change is stopped at a limit. Those agents, all picked, one place with room (`quotaTargets`, the phone's too) and
 * "Trocar N agentes", which moves them through "Usar em outros agentes" (`applySetup`): each agent by its own rules,
 * the preview saying under each one what it would do. Hidden when nobody is stopped.
 */
export function NoQuota() {
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const statuses = useAgentStatuses(org.id);
  const limits = useAiLimits(org.id);
  const stuck = stuckAgents(dir.agents, statuses.data, limits.data?.alerts, me.user.id);
  if (dir.loading || stuck.length === 0) return null;
  return <Section stuck={stuck} />;
}

function Section({ stuck }: { stuck: StuckAgent[] }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const connect = useConnectAi();
  const mayConnect = useMayConnectAi();
  const dir = useDirectory(org.id);
  const ai = useAiAccounts(org.id);
  const models = useModels().data?.models ?? [];
  const credentials = useCredentials(org.id, can(org, "manage_credentials"));
  const platform = usePlatformKey(org.id);
  const hasKey = usableModels(modelChoices(models, credentials.data ?? [], platform.data ?? false)).size > 0;
  const targets = quotaTargets(
    ai.data,
    hasKey,
    (kind, plan) => ownSignInTitle(t, { kind: kind as MachineAccountKind, plan }),
    stuck,
  );
  // Every agent picked at first; one taken off stays off while the list changes under it.
  const [off, setOff] = useState<ReadonlySet<string>>(() => new Set());
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const target = targets.find((x) => x.key === chosenKey) ?? targets[0];
  const picked = stuck.filter((s) => !off.has(s.agent.id));
  const asked = target ? picked.filter((s) => targetHelps(target, s)).map((s) => s.agent.id) : [];
  const preview = useSetupPreview(org.id, target && asked.length > 0 ? target.setup : null, asked);
  const results = new Map((preview.data ?? []).map((r) => [r.agentId, r]));
  const go = target ? movers((preview.data ?? []).filter((r) => asked.includes(r.agentId))) : [];
  const checking = asked.length > 0 && preview.isPending;

  const outcome = (s: StuckAgent): { text: string; ok: boolean } | null => {
    if (!target || off.has(s.agent.id)) return null;
    if (!targetHelps(target, s)) return { text: t("aiPanel.noQuota.keyBudget"), ok: false };
    const r: AgentSetupResult | undefined = results.get(s.agent.id);
    if (!r) return null;
    if (go.includes(r.agentId)) return { text: t("aiPanel.noQuota.moves", { place: placeName(t, target) }), ok: true };
    const owner = s.agent.ownerUserId ? dir.memberById.get(s.agent.ownerUserId)?.name : null;
    return { text: setupResultLine(t, r, { now: placeName(t, target), owner }), ok: false };
  };

  const toggle = (id: string, on: boolean) =>
    setOff((prev) => {
      const next = new Set(prev);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });

  const run = async () => {
    if (!target || go.length === 0) return;
    setBusy(true);
    try {
      const res = await api.agents.applySetup(org.id, { setup: target.setup, agentIds: go });
      const moved = movers(res).length;
      const missed = go.length - moved;
      const place = placeName(t, target);
      if (moved > 0) setDone(t("aiAccounts.page.useAllDone", { count: moved, model: place }));
      if (missed > 0) toast.show(t("aiAccounts.page.useAllMissed", { count: missed }), "error");
    } catch {
      toast.show(t("agentPage.work.failed"), "error");
    } finally {
      setBusy(false);
      for (const key of [keys.agents(org.id), keys.agentStatus(org.id), keys.aiStatus(org.id), keys.aiLimits(org.id)])
        void qc.invalidateQueries({ queryKey: key });
    }
  };

  return (
    <section className="aip-group" aria-labelledby="aip-quota">
      <GroupHeading id="aip-quota" title={t("aiPanel.noQuota.title")} count={stuck.length} />
      <Card className="aip-quota">
        <Locked when={busy}>
          <p className="aip-quota__sub">{t("aiPanel.noQuota.sub")}</p>
          {done && (
            <SettingNote icon="check" success live>
              {done}
            </SettingNote>
          )}
          <ul className="aip-quota__agents" aria-label={t("aiPanel.noQuota.agents")}>
            {stuck.map((s) => {
              const id = `aip-quota-${s.agent.id}`;
              const o = outcome(s);
              return (
                <li key={s.agent.id} className="aip-quota__agent">
                  <Checkbox id={id} checked={!off.has(s.agent.id)} onCheckedChange={(on) => toggle(s.agent.id, on)} />
                  <label htmlFor={id} className="aip-quota__who">
                    <AgentAvatar agentId={s.agent.id} size="sm" name={s.agent.name} />
                    <b className="aip-quota__name">{s.agent.name}</b>
                    <span className="aip-quota__line ac-iconline">
                      {s.account && s.reason === "plan" && <ProviderLogo id={s.account.mark} size="xs" />}
                      {stuckLine(t, i18n.language, s)}
                    </span>
                    {o && (
                      <span className="aip-quota__outcome" data-ok={o.ok || undefined}>
                        {o.text}
                      </span>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
          <h3 className="aip-quota__label" id="aip-quota-to">
            {t("aiPanel.noQuota.to")}
          </h3>
          {targets.length === 0 ? (
            <>
              <SettingNote icon="alert">{t("aiPanel.dialog.noneLimited")}</SettingNote>
              {connect && mayConnect && (
                <span className="ac-acts">
                  <Button icon="plus" onClick={() => connect.open({})}>
                    {t("aiPanel.dialog.connect")}
                  </Button>
                </span>
              )}
            </>
          ) : (
            <>
              <OptionList
                aria-labelledby="aip-quota-to"
                value={target?.key ?? ""}
                onValueChange={setChosenKey}
                options={targets.map((p) => ({
                  value: p.key,
                  leading: p.mark ? <ProviderLogo id={p.mark} size="sm" /> : <Icon name="key" size={20} />,
                  title: p.kind === "key" ? t("aiPanel.noQuota.key") : p.title,
                  description:
                    p.kind === "key"
                      ? t("aiPanel.noQuota.keyLine")
                      : [p.owner ? t("aiPanel.noQuota.of", { name: p.owner }) : null, p.computer]
                          .filter(Boolean)
                          .join(" · ") || undefined,
                  ...(p.kind === "key" ? {} : { side: t("aiPanel.noQuota.used", { percent: p.used }) }),
                }))}
              />
              <span className="ac-acts aip-quota__acts">
                {checking && <span className="small muted">{t("aiPanel.noQuota.checking")}</span>}
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={checking || go.length === 0}
                  onClick={() => void run()}
                >
                  {go.length > 0 ? t("aiPanel.noQuota.go", { count: go.length }) : t("aiPanel.noQuota.pick")}
                </Button>
              </span>
            </>
          )}
        </Locked>
      </Card>
    </section>
  );
}
