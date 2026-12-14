import {
  type AgentBrain,
  type AgentFallbackMode,
  type AgentFallbackSlot,
  type BrainEffortSetting,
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
import { computerNameOf } from "@talos/client/lib/computer";
import { errorText } from "@talos/client/lib/errors";
import { planLabel, planMark, planOfAccount } from "@talos/client/lib/no-ai";
import { can as canDo } from "@talos/client/lib/permissions";
import { AUTO, apiProviderOf, isAuto, providerLabel } from "@talos/client/lib/providers";
import { isRightHand } from "@talos/client/lib/right-hand";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import {
  Button,
  Card,
  Chip,
  EmptyState,
  Menu,
  MenuHeading,
  MenuItem,
  MenuSeparator,
  ProviderLogo,
  Segmented,
  Select,
  SettingNote,
  SettingRow,
} from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { ownsOrManages } from "@/lib/agent-edit";
import { useToast } from "@/lib/toast";
import { CardHead, useAgentEdit } from "./context";
import "./fallback-card.css";

function modeOfView(view: Pick<AgentBrain, "fallbackMode" | "accountPinned"> | undefined): AgentFallbackMode {
  if (view?.fallbackMode) return view.fallbackMode;
  return view?.accountPinned ? "pinned" : "inherit";
}

function slotDraftFingerprint(mode: AgentFallbackMode, slots: readonly AgentFallbackSlot[]): string {
  return JSON.stringify([mode, fallbackToInputs(slots)]);
}

/**
 * Per-agent multi-LLM priority & fallback order card inside bot Settings (`docs/adr/doug-0171-agent-fallback-chain.md`).
 * Allows each agent to inherit workspace defaults, lock to its primary AI, or define an independent ordered chain
 * across workspace API keys and connected computer plans.
 */
export function FallbackCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { agent, viewer, ownerFirst, openWork } = useAgentEdit();

  const rightHand = isRightHand(agent);
  const mayView = !rightHand && ownsOrManages(viewer);
  const brain = useAgentBrain(org.id, agent.id, mayView);
  const detail = useAgentDetail(org.id, agent.id);
  const modelsQ = useModels();
  const credentialsQ = useCredentials(org.id, mayView && canDo(org, "manage_credentials"));
  const platformQ = usePlatformKey(org.id);
  const machinesQ = useMachines(org.id, mayView);
  const view = brain.data;
  const aiAccountsQ = useAiAccounts(org.id, mayView && view?.canUsePlans === true);

  const savedMode = modeOfView(view);
  const savedSlots = view?.fallbacks ?? [];
  const serverSignature = view
    ? JSON.stringify([
        savedMode,
        fallbackToInputs(savedSlots),
        savedSlots.map((s) => `${s.id}:${s.ready}:${s.unavailableReason ?? ""}`),
      ])
    : "";

  const [draftMode, setDraftMode] = useState<AgentFallbackMode>(savedMode);
  const [draftSlots, setDraftSlots] = useState<AgentFallbackSlot[]>(savedSlots);
  const [accountProviders, setAccountProviders] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);

  const prevSigRef = useRef("");

  useEffect(() => {
    if (!view || serverSignature === prevSigRef.current) return;
    prevSigRef.current = serverSignature;
    setDraftMode(view.fallbackMode ?? (view.accountPinned ? "pinned" : "inherit"));
    setDraftSlots(view.fallbacks ?? []);
  }, [serverSignature, view]);

  const editable = Boolean(mayView && view?.canEdit);
  const models = modelsQ.data?.models ?? [];
  const credentials = credentialsQ.data ?? [];
  const machinesMeta = machinesQ.data ?? [];
  const aiAccounts = aiAccountsQ.data?.accounts ?? [];

  const dirty = useMemo(() => {
    if (!view) return false;
    if (draftMode !== savedMode) return true;
    if (draftMode !== "custom") return false;
    return slotDraftFingerprint(draftMode, draftSlots) !== slotDraftFingerprint(savedMode, savedSlots);
  }, [view, draftMode, draftSlots, savedMode, savedSlots]);

  const primaryDisplay = useMemo(() => {
    if (!view) return null;
    if (view.brain === "model") {
      const credId = detail.data?.credentialId ?? null;
      const cred =
        (credId ? credentials.find((c) => c.id === credId) : undefined) ??
        (credId ? view.keys?.find((k) => k.id === credId) : undefined);
      const inferredProvider = cred?.provider ?? apiProviderOf(agent.model, models) ?? "anthropic";
      const modelLabel = isAuto(agent.model)
        ? t("agentFallback.autoLabel")
        : (models.find((m) => m.id === agent.model)?.label ?? agent.model);
      return {
        mark: inferredProvider,
        title: providerLabel(inferredProvider),
        subtitle: [cred?.label ?? t("agentFallback.defaultKey"), modelLabel].filter(Boolean).join(" · "),
      };
    }
    const acct = view.accounts.find((a) => a.id === view.account);
    const choice = planOfAccount({ kind: view.brain, provider: acct?.provider ?? null });
    const machineLabel = view.computer ? computerNameOf(t, org.name, view.computer.name, isPersonal(org)) : null;
    const planModels = view.options.find((o) => o.kind === view.brain)?.models ?? [];
    const modelLabel = view.effectiveModel
      ? (planModels.find((m) => m.value === view.effectiveModel)?.label ?? view.effectiveModel)
      : t("agentFallback.autoLabel");
    return {
      mark: planMark(choice),
      title: acct ? `${planLabel(t, choice)} · ${acct.label}` : planLabel(t, choice),
      subtitle: [machineLabel, modelLabel].filter(Boolean).join(" · "),
    };
  }, [view, detail.data?.credentialId, credentials, agent.model, models, t, org]);

  const candidates = useMemo(() => {
    if (!view) return { apis: [], plans: [] };
    return buildFallbackCandidates(t, {
      view,
      agent: { model: agent.model, credentialId: detail.data?.credentialId ?? null },
      models,
      credentials,
      platformKey: platformQ.data === true,
      machinesMeta,
      aiAccounts,
      currentSlots: draftSlots,
    });
  }, [
    t,
    view,
    agent.model,
    detail.data?.credentialId,
    models,
    credentials,
    platformQ.data,
    machinesMeta,
    aiAccounts,
    draftSlots,
  ]);

  const modeDesc =
    draftMode === "custom"
      ? t("agentFallback.modeCustomDesc")
      : draftMode === "pinned"
        ? t("agentFallback.modePinnedDesc")
        : t("agentFallback.modeInheritDesc");

  const accountProviderFor = (slot: AgentFallbackSlot): string | null | undefined => {
    if (!slot.machineAccountId) return null;
    return (
      accountProviders[slot.machineAccountId] ??
      view?.accounts.find((a) => a.id === slot.machineAccountId)?.provider ??
      aiAccounts.find((a) => a.id === slot.machineAccountId)?.provider
    );
  };

  const updateSlot = (index: number, patch: Partial<AgentFallbackSlot>) => {
    setDraftSlots((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  };

  const save = async () => {
    if (!editable || !dirty || busy) return;
    setBusy(true);
    try {
      const updated = await api.agents.setBrain(org.id, agent.id, {
        fallbackMode: draftMode,
        ...(draftMode === "custom" ? { fallbacks: fallbackToInputs(draftSlots) } : {}),
      });
      setDraftMode(modeOfView(updated));
      setDraftSlots(updated.fallbacks ?? draftSlots);
      toast.show(t("agentFallback.saved"), "success");
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.agentBrain(org.id, agent.id) }),
        qc.invalidateQueries({ queryKey: keys.agents(org.id) }),
        qc.invalidateQueries({ queryKey: keys.aiStatus(org.id) }),
      ]);
    } catch (error) {
      toast.show(errorText(t, error), "error");
    } finally {
      setBusy(false);
    }
  };

  if (rightHand) return null;

  return (
    <Card as="section" id="agp-sec-fallback" className="agp-card agp-sec fb-card" aria-labelledby="agp-h-fallback">
      <CardHead
        id="agp-h-fallback"
        icon="layers"
        title={t("agentFallback.title")}
        subtitle={t("agentFallback.subtitle")}
        lock="brain"
      />

      {!mayView ? (
        <p className="small muted">{t("agentPage.computer.hidden", { owner: ownerFirst ?? t("roles.adminLower") })}</p>
      ) : brain.isLoading && !view ? (
        <LoadingLine width={240} />
      ) : brain.isError || !view ? (
        <EmptyState size="inline">{errorText(t, brain.error)}</EmptyState>
      ) : (
        <>
          <div className="fb-mode">
            <SettingRow title={t("agentFallback.modeLabel")}>
              <Segmented<AgentFallbackMode>
                size="sm"
                label={t("agentFallback.modeLabel")}
                value={draftMode}
                disabled={!editable || busy}
                onValueChange={(next) => setDraftMode(next)}
                options={[
                  { value: "inherit", label: t("agentFallback.modeInherit") },
                  { value: "custom", label: t("agentFallback.modeCustom") },
                  { value: "pinned", label: t("agentFallback.modePinned") },
                ]}
              />
            </SettingRow>
            <p className="small muted fb-mode__desc">{modeDesc}</p>
          </div>

          {primaryDisplay && (
            <div className="fb-row fb-row--primary" data-testid="fb-primary">
              <span className="fb-row__head">
                <span className="fb-row__rank">{t("agentFallback.slotIndex", { index: 1 })}</span>
                <ProviderLogo id={primaryDisplay.mark} size="sm" />
              </span>
              <span className="fb-row__meta">
                <span className="fb-row__titleline">
                  <span className="fb-row__title">{primaryDisplay.title}</span>
                  <Chip tone="info">{t("agentFallback.primaryBadge")}</Chip>
                </span>
                <span className="small muted fb-row__sub">{primaryDisplay.subtitle}</span>
              </span>
              {editable && (
                <span className="fb-row__acts">
                  <Button size="sm" variant="ghost" onClick={() => openWork("brain")}>
                    {t("editors.change")}
                  </Button>
                </span>
              )}
            </div>
          )}

          {draftMode === "custom" && (
            <>
              {draftSlots.length === 0 ? (
                <EmptyState size="inline">{t("agentFallback.emptyCustom")}</EmptyState>
              ) : (
                <ol className="fb-list">
                  {draftSlots.map((slot, index) => {
                    const display = fallbackSlotDisplay(t, slot, accountProviderFor(slot));
                    const reasonLabel = slot.ready === false ? fallbackReasonLabel(t, slot.unavailableReason) : null;
                    const modelOpts = fallbackSlotModelOptions(t, slot, view, models);
                    const effortKind = slot.kind === "api" ? "model" : slot.kind;
                    const hideEffort = modelSetsEffort(effortKind, slot.model);
                    const efforts = slot.kind === "api" ? KEY_EFFORT_LEVELS : EFFORT_LEVELS;
                    return (
                      <li key={slot.id} className="fb-row" data-testid={`fb-slot-${index}`}>
                        <span className="fb-row__head">
                          <span className="fb-row__rank">{t("agentFallback.slotIndex", { index: index + 2 })}</span>
                          <ProviderLogo id={display.mark} size="sm" />
                        </span>

                        <span className="fb-row__meta">
                          <span className="fb-row__titleline">
                            <span className="fb-row__title">{display.title}</span>
                            <Chip tone="neutral">{display.badge}</Chip>
                            {reasonLabel && <Chip tone="waiting">{reasonLabel}</Chip>}
                          </span>
                          <span className="small muted fb-row__sub">{display.subtitle}</span>
                        </span>

                        <span className="fb-row__controls">
                          <Select
                            size="sm"
                            aria-label={`${display.title} · ${t("agentFallback.modelLabel")}`}
                            disabled={!editable || busy}
                            value={slot.model ?? AUTO}
                            onValueChange={(v) => {
                              const nextModel = v === AUTO ? null : v;
                              updateSlot(index, {
                                model: nextModel,
                                ...(modelSetsEffort(effortKind, nextModel) ? { effort: null } : {}),
                              });
                            }}
                            options={modelOpts}
                          />
                          {!hideEffort && (
                            <Select
                              size="sm"
                              aria-label={`${display.title} · ${t("agentFallback.effortLabel")}`}
                              disabled={!editable || busy}
                              value={slot.effort ?? AUTO}
                              onValueChange={(v) =>
                                updateSlot(index, { effort: v === AUTO ? null : (v as BrainEffortSetting) })
                              }
                              options={[
                                { value: AUTO, label: t("agentFallback.autoLabel") },
                                ...efforts.map((e) => ({
                                  value: e,
                                  label: t(`agentPage.work.brain.efforts.${e}`),
                                })),
                              ]}
                            />
                          )}
                          {editable && (
                            <span className="fb-row__acts">
                              <Button
                                size="sm"
                                variant="ghost"
                                icon="chevronUp"
                                iconOnly
                                aria-label={`${display.title} · ${t("agentFallback.moveUp")}`}
                                disabled={busy || index === 0}
                                onClick={() => setDraftSlots((prev) => moveFallbackSlot(prev, index, -1))}
                              />
                              <Button
                                size="sm"
                                variant="ghost"
                                icon="chevronDown"
                                iconOnly
                                aria-label={`${display.title} · ${t("agentFallback.moveDown")}`}
                                disabled={busy || index === draftSlots.length - 1}
                                onClick={() => setDraftSlots((prev) => moveFallbackSlot(prev, index, 1))}
                              />
                              <Button
                                size="sm"
                                variant="ghost"
                                icon="close"
                                iconOnly
                                aria-label={`${display.title} · ${t("agentFallback.remove")}`}
                                disabled={busy}
                                onClick={() => setDraftSlots((prev) => removeFallbackSlot(prev, index))}
                              />
                            </span>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}

              {draftSlots.some((s) => slotUsesPaidApi(s, view.brain)) && (
                <SettingNote icon="info" quiet>
                  {t("agentFallback.paidApiHint")}
                </SettingNote>
              )}

              {draftSlots.length >= AGENT_FALLBACKS_MAX && (
                <SettingNote icon="info" quiet>
                  {t("agentFallback.maxReached", { max: AGENT_FALLBACKS_MAX })}
                </SettingNote>
              )}
            </>
          )}

          {editable && (
            <div className="fb-footer">
              <div className="fb-footer__start">
                {draftMode === "custom" && (
                  <Menu
                    label={t("agentFallback.addProvider")}
                    trigger={
                      <Button
                        size="sm"
                        icon="plus"
                        disabled={
                          busy ||
                          draftSlots.length >= AGENT_FALLBACKS_MAX ||
                          (candidates.apis.length === 0 && candidates.plans.length === 0)
                        }
                      >
                        {t("agentFallback.addProvider")}
                      </Button>
                    }
                  >
                    {candidates.apis.length > 0 && <MenuHeading>{t("agentFallback.groupApis")}</MenuHeading>}
                    {candidates.apis.map((c) => (
                      <MenuItem
                        key={c.key}
                        leading={<ProviderLogo id={c.mark} size="sm" />}
                        description={c.description}
                        onSelect={() => {
                          if (draftSlots.length >= AGENT_FALLBACKS_MAX) return;
                          setDraftSlots((prev) => [...prev, draftSlotFromCandidate(c, prev.length)]);
                        }}
                      >
                        {c.label}
                      </MenuItem>
                    ))}
                    {candidates.apis.length > 0 && candidates.plans.length > 0 && <MenuSeparator />}
                    {candidates.plans.length > 0 && <MenuHeading>{t("agentFallback.groupPlans")}</MenuHeading>}
                    {candidates.plans.map((c) => (
                      <MenuItem
                        key={c.key}
                        leading={<ProviderLogo id={c.mark} size="sm" />}
                        description={c.description}
                        onSelect={() => {
                          if (draftSlots.length >= AGENT_FALLBACKS_MAX) return;
                          if (c.slot.machineAccountId && c.accountProvider !== undefined) {
                            setAccountProviders((prev) => ({
                              ...prev,
                              [c.slot.machineAccountId as string]: c.accountProvider ?? null,
                            }));
                          }
                          setDraftSlots((prev) => [...prev, draftSlotFromCandidate(c, prev.length)]);
                        }}
                      >
                        {c.label}
                      </MenuItem>
                    ))}
                  </Menu>
                )}
              </div>
              <Button
                size="sm"
                variant="primary"
                className="fb-footer__end"
                disabled={!dirty || busy}
                onClick={() => void save()}
              >
                {busy ? t("agentFallback.saving") : t("agentFallback.save")}
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
