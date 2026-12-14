import type { AgentBrain, AgentFallbackMode, AgentFallbackSlot, BrainEffortSetting } from "@talos/client";
import {
  keys,
  useAgentBrain,
  useAgentDetail,
  useAiAccounts,
  useApi,
  useCredentials,
  useMachines,
  useModels,
  usePlatformKey,
} from "@talos/client";
import {
  AGENT_FALLBACK_MODES,
  AGENT_FALLBACKS_MAX,
  buildFallbackCandidates,
  draftSlotFromCandidate,
  fallbackReasonLabel,
  fallbackSlotDisplay,
  fallbackSlotModelOptions,
  fallbackToInputs,
  moveFallbackSlot,
  removeFallbackSlot,
  slotUsesPaidApi,
} from "@talos/client/lib/agent-fallback";
import { EFFORT_LEVELS, KEY_EFFORT_LEVELS, modelSetsEffort } from "@talos/client/lib/brain-advanced";
import { errorText } from "@talos/client/lib/errors";
import { planLabel, planMark, planOfAccount } from "@talos/client/lib/no-ai";
import { can } from "@talos/client/lib/permissions";
import { AUTO, apiProviderOf, isAuto, providerLabel } from "@talos/client/lib/providers";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOrg } from "@/providers/org";
import { GroupedHeader, GroupedList, GroupedRow, IconButton, ProviderLogo, Text, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { useColors, useDirectory } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { errorHaptic, PushedHeader, successHaptic } from "../shared/parts";
import { Note } from "./parts";

/** Opens an agent's priority & fallback order screen. */
export const openAgentFallback = (agentId: string) => router.push(`/agent-fallback/${agentId}` as never);

function modeOfView(view: Pick<AgentBrain, "fallbackMode" | "accountPinned"> | undefined): AgentFallbackMode {
  if (view?.fallbackMode) return view.fallbackMode;
  return view?.accountPinned ? "pinned" : "inherit";
}

export function AgentFallbackScreen({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const dir = useDirectory();
  const agent = dir.agentById.get(agentId);

  const brain = useAgentBrain(orgId, agentId);
  const detail = useAgentDetail(orgId, agentId);
  const modelsQ = useModels();
  const credentialsQ = useCredentials(orgId, Boolean(org && can(org, "manage_credentials")));
  const platformQ = usePlatformKey(orgId);
  const machinesQ = useMachines(orgId);
  const view = brain.data;
  const aiAccountsQ = useAiAccounts(orgId, view?.canUsePlans === true);

  const [busy, setBusy] = useState(false);
  const mode = modeOfView(view);
  const slots = view?.fallbacks ?? [];
  const may = !busy && view?.canEdit === true;

  const models = modelsQ.data?.models ?? [];
  const credentials = credentialsQ.data ?? [];
  const machinesMeta = machinesQ.data ?? [];
  const aiAccounts = aiAccountsQ.data?.accounts ?? [];

  const primaryDisplay = useMemo(() => {
    if (!view || !agent) return null;
    if (view.brain === "model") {
      const credId = detail.data?.credentialId ?? null;
      const cred =
        (credId ? credentials.find((x) => x.id === credId) : undefined) ??
        (credId ? view.keys?.find((x) => x.id === credId) : undefined);
      const inferred = cred?.provider ?? apiProviderOf(agent.model, models) ?? "anthropic";
      const modelLabel = isAuto(agent.model)
        ? t("agentFallback.autoLabel")
        : (models.find((m) => m.id === agent.model)?.label ?? agent.model);
      return {
        mark: inferred,
        title: providerLabel(inferred),
        subtitle: [cred?.label ?? t("agentFallback.defaultKey"), modelLabel].filter(Boolean).join(" · "),
      };
    }
    const acct = view.accounts.find((a) => a.id === view.account);
    const choice = planOfAccount({ kind: view.brain, provider: acct?.provider ?? null });
    const planModels = view.options.find((o) => o.kind === view.brain)?.models ?? [];
    const modelLabel = view.effectiveModel
      ? (planModels.find((m) => m.value === view.effectiveModel)?.label ?? view.effectiveModel)
      : t("agentFallback.autoLabel");
    return {
      mark: planMark(choice),
      title: acct ? `${planLabel(t, choice)} · ${acct.label}` : planLabel(t, choice),
      subtitle: [view.computer?.name ?? null, modelLabel].filter(Boolean).join(" · "),
    };
  }, [view, agent, detail.data?.credentialId, credentials, models, t]);

  const candidates = useMemo(() => {
    if (!view) return { apis: [], plans: [] };
    return buildFallbackCandidates(t, {
      view,
      agent: {
        ...(agent?.model !== undefined ? { model: agent.model } : {}),
        credentialId: detail.data?.credentialId ?? null,
      },
      models,
      credentials,
      platformKey: platformQ.data === true,
      machinesMeta,
      aiAccounts,
      currentSlots: slots,
    });
  }, [
    t,
    view,
    agent?.model,
    detail.data?.credentialId,
    models,
    credentials,
    platformQ.data,
    machinesMeta,
    aiAccounts,
    slots,
  ]);

  const allCandidates = useMemo(() => [...candidates.apis, ...candidates.plans], [candidates]);

  const save = async (nextMode: AgentFallbackMode, nextSlots: readonly AgentFallbackSlot[]) => {
    if (busy || !view?.canEdit) return;
    setBusy(true);
    try {
      await api.agents.setBrain(orgId, agentId, {
        fallbackMode: nextMode,
        ...(nextMode === "custom" ? { fallbacks: fallbackToInputs(nextSlots) } : {}),
      });
      successHaptic();
      toast({ title: t("agentFallback.saved"), icon: "check" });
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.agentBrain(orgId, agentId) }),
        qc.invalidateQueries({ queryKey: keys.agents(orgId) }),
        qc.invalidateQueries({ queryKey: keys.aiStatus(orgId) }),
      ]);
    } catch (error) {
      errorHaptic();
      toast({ title: errorText(t, error), icon: "x" });
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    if (!may || mode !== "custom" || slots.length >= AGENT_FALLBACKS_MAX || allCandidates.length === 0) return;
    const picked = await pickOne({
      title: t("agentFallback.addProvider"),
      options: allCandidates.map((cand) => ({
        key: cand.key,
        label: cand.label,
        ...(cand.description ? { sub: cand.description, subLines: 2 } : {}),
      })),
    });
    const chosen = allCandidates.find((cand) => cand.key === picked);
    if (!chosen) return;
    const next = [...slots, draftSlotFromCandidate(chosen, slots.length)];
    await save("custom", next);
  };

  const pickModel = async (index: number) => {
    if (!may || !view) return;
    const slot = slots[index];
    if (!slot) return;
    const opts = fallbackSlotModelOptions(t, slot, view, models);
    const current = slot.model ?? AUTO;
    const picked = await pickOne({
      title: t("agentFallback.modelLabel"),
      value: current,
      options: opts.map((o) => ({ key: o.value, label: o.label })),
    });
    if (!picked || picked === current) return;
    const nextModel = picked === AUTO ? null : picked;
    const effortKind = slot.kind === "api" ? "model" : slot.kind;
    const nextSlots = slots.map((s, i) =>
      i === index ? { ...s, model: nextModel, ...(modelSetsEffort(effortKind, nextModel) ? { effort: null } : {}) } : s,
    );
    await save("custom", nextSlots);
  };

  const pickEffort = async (index: number) => {
    if (!may) return;
    const slot = slots[index];
    if (!slot) return;
    const efforts = slot.kind === "api" ? KEY_EFFORT_LEVELS : EFFORT_LEVELS;
    const current = slot.effort ?? AUTO;
    const picked = await pickOne({
      title: t("agentFallback.effortLabel"),
      value: current,
      options: [
        { key: AUTO, label: t("agentFallback.autoLabel") },
        ...efforts.map((e) => ({ key: e, label: t(`agentPage.work.brain.efforts.${e}`) })),
      ],
    });
    if (!picked || picked === current) return;
    const nextEffort = picked === AUTO ? null : (picked as BrainEffortSetting);
    const nextSlots = slots.map((s, i) => (i === index ? { ...s, effort: nextEffort } : s));
    await save("custom", nextSlots);
  };

  const modeOptionText = (m: AgentFallbackMode) => {
    if (m === "custom") return { label: t("agentFallback.modeCustom"), sub: t("agentFallback.modeCustomDesc") };
    if (m === "pinned") return { label: t("agentFallback.modePinned"), sub: t("agentFallback.modePinnedDesc") };
    return { label: t("agentFallback.modeInherit"), sub: t("agentFallback.modeInheritDesc") };
  };

  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader
        title={t("agentFallback.title")}
        solid={false}
        grouped
        {...(may && mode === "custom" && slots.length < AGENT_FALLBACKS_MAX && allCandidates.length > 0
          ? {
              right: (
                <IconButton
                  icon="plus"
                  label={t("agentFallback.addProvider")}
                  disabled={busy}
                  onPress={() => void add()}
                />
              ),
            }
          : {})}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[styles.in, { paddingBottom: insets.bottom + 24 }]}
      >
        {brain.isLoading && !view ? <ActivityIndicator color={c.muted} /> : null}
        {brain.isError ? <Note icon="x">{errorText(t, brain.error)}</Note> : null}

        {view && (
          <>
            <GroupedHeader>{t("agentFallback.modeLabel")}</GroupedHeader>
            <GroupedList>
              {AGENT_FALLBACK_MODES.map((m) => {
                const text = modeOptionText(m);
                return (
                  <GroupedRow
                    key={m}
                    label={text.label}
                    sub={text.sub}
                    subLines={2}
                    checked={mode === m}
                    disabled={!may}
                    onPress={() => {
                      if (m !== mode) void save(m, slots);
                    }}
                  />
                );
              })}
            </GroupedList>

            {primaryDisplay && (
              <>
                <GroupedHeader>{t("agentFallback.primaryBadge")}</GroupedHeader>
                <GroupedList>
                  <GroupedRow
                    media
                    leading={<ProviderLogo id={primaryDisplay.mark} size="sm" />}
                    label={`#1 · ${primaryDisplay.title}`}
                    sub={primaryDisplay.subtitle}
                    subLines={2}
                  />
                </GroupedList>
              </>
            )}

            {mode === "custom" && (
              <>
                <GroupedHeader>{t("agentFallback.title")}</GroupedHeader>
                {slots.length === 0 ? (
                  <Text variant="small" tone="muted">
                    {t("agentFallback.emptyCustom")}
                  </Text>
                ) : (
                  <GroupedList>
                    {slots.flatMap((slot, index) => {
                      const acctProvider = slot.machineAccountId
                        ? (view.accounts.find((a) => a.id === slot.machineAccountId)?.provider ??
                          aiAccounts.find((a) => a.id === slot.machineAccountId)?.provider ??
                          null)
                        : null;
                      const display = fallbackSlotDisplay(t, slot, acctProvider);
                      const reasonLabel = slot.ready === false ? fallbackReasonLabel(t, slot.unavailableReason) : null;
                      const sub = [display.subtitle, display.badge, reasonLabel].filter(Boolean).join(" · ");
                      const modelOpts = fallbackSlotModelOptions(t, slot, view, models);
                      const modelLabel =
                        modelOpts.find((o) => o.value === (slot.model ?? AUTO))?.label ??
                        slot.model ??
                        t("agentFallback.autoLabel");
                      const effortKind = slot.kind === "api" ? "model" : slot.kind;
                      const hideEffort = modelSetsEffort(effortKind, slot.model);
                      const effortLabel = slot.effort
                        ? t(`agentPage.work.brain.efforts.${slot.effort}`)
                        : t("agentFallback.autoLabel");
                      return [
                        <GroupedRow
                          key={slot.id}
                          media
                          leading={<ProviderLogo id={display.mark} size="sm" />}
                          label={`${t("agentFallback.slotIndex", { index: index + 2 })} · ${display.title}`}
                          labelLines={2}
                          sub={sub}
                          subLines={3}
                          disabled={!may}
                          remove={{
                            label: `${display.title} · ${t("agentFallback.remove")}`,
                            onPress: () => void save("custom", removeFallbackSlot(slots, index)),
                          }}
                          buttons={[
                            {
                              icon: "up",
                              label: `${display.title} · ${t("agentFallback.moveUp")}`,
                              disabled: !may || index === 0,
                              onPress: () => void save("custom", moveFallbackSlot(slots, index, -1)),
                            },
                            {
                              icon: "down",
                              label: `${display.title} · ${t("agentFallback.moveDown")}`,
                              disabled: !may || index === slots.length - 1,
                              onPress: () => void save("custom", moveFallbackSlot(slots, index, 1)),
                            },
                          ]}
                        />,
                        <GroupedRow
                          key={`${slot.id}:model`}
                          label={t("agentFallback.modelLabel")}
                          value={modelLabel}
                          menu
                          disabled={!may}
                          onPress={() => void pickModel(index)}
                        />,
                        ...(!hideEffort
                          ? [
                              <GroupedRow
                                key={`${slot.id}:effort`}
                                label={t("agentFallback.effortLabel")}
                                value={effortLabel}
                                menu
                                disabled={!may}
                                onPress={() => void pickEffort(index)}
                              />,
                            ]
                          : []),
                      ];
                    })}
                  </GroupedList>
                )}

                {may && slots.length < AGENT_FALLBACKS_MAX && allCandidates.length > 0 && (
                  <GroupedList>
                    <GroupedRow label={t("agentFallback.addProvider")} onPress={() => void add()} />
                  </GroupedList>
                )}

                {slots.some((s) => slotUsesPaidApi(s, view.brain)) && (
                  <Text variant="small" tone="muted">
                    {t("agentFallback.paidApiHint")}
                  </Text>
                )}

                {slots.length >= AGENT_FALLBACKS_MAX && (
                  <Text variant="small" tone="muted">
                    {t("agentFallback.maxReached", { max: AGENT_FALLBACKS_MAX })}
                  </Text>
                )}
              </>
            )}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  in: { paddingHorizontal: 16, paddingTop: 8, gap: 12 },
});
