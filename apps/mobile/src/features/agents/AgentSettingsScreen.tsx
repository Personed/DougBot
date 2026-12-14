import {
  type Agent,
  type AgentAudience,
  type AudienceMode,
  type Memory,
  useApprovalRules,
  useLiveVoice,
  useMemory,
  useMemoryAboutMe,
  useMemoryAction,
  useModelLabel,
  useRemoveApprovalRule,
  useRoles,
  useSyncMarketplaceAgent,
  useUpdateAgent,
  useWidenAudience,
  useWorkspaceUsesApi,
} from "@talos/client";
import { sameAudience } from "@talos/client/lib/agent-edit";
import { approvalRuleServer, approvalRuleWords } from "@talos/client/lib/approval-words";
import { APPROVALS_LEVELS, followsWorkspace, shownApprovalsLevel } from "@talos/client/lib/approvals-level";
import {
  agentsReach,
  audienceOf,
  audiencePatch,
  audienceSummary,
  canEditAudience,
  consultableLocked,
  editsAgent,
  managesAgent,
  offersConsultable,
  seesDetails,
} from "@talos/client/lib/audience";
import { brainLine } from "@talos/client/lib/brain";
import { agentGrammar } from "@talos/client/lib/grammar";
import { agentVoiceOf, VOICE_FIELD, voiceLabelOf } from "@talos/client/lib/live-voices";
import { can } from "@talos/client/lib/permissions";
import { rolePicksInSight } from "@talos/client/lib/personal-view";
import { memoryLine } from "@talos/client/lib/proposals";
import { isRightHand, rightHandOf } from "@talos/client/lib/right-hand";
import { isEveryone, sortRoles } from "@talos/client/lib/roles";
import { modeKey } from "@talos/client/lib/workspace-mode";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  fieldText,
  GROUPED_ROW,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Icon,
  IconButton,
  type IconName,
  ProviderLogo,
  RoleMark,
  Sheet,
  SwipeRow,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { openAgentAi } from "../ai/AgentAiScreen";
import { openChangeAi } from "../ai/ChangeAiSheet";
import { askNeverAskReason, needsNeverAskReason } from "../approvals/NeverAskReason";
import { useWidenAsk } from "../chat/ReachLines";
import { ConnectorIcon } from "../connectors/ConnectorIcon";
import { useConnectedById } from "../settings/hooks";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useErrorToast, useMeId, useOrgId, useWhen } from "../shared/hooks";
import { genderOf } from "../shared/logic";
import { pickOne } from "../shared/PickerSheet";
import { PushedHeader, successHaptic, tapHaptic } from "../shared/parts";
import { voiceOptions } from "../shared/voice-options";
import { openAgentEditors, useEditorsSummary } from "./AgentEditorsScreen";
import { openAgentLook } from "./AgentLookScreen";
import { openAgentPermissions, openAgentSkills, useAskDoug, useRemoveAgent } from "./elsewhere";
import { useHouseLine } from "./HouseTexts";
import { openAgentInstructions } from "./InstructionsScreen";
import { keyModelWords } from "./lite";
import { byPlaybook, canEditMemories, knownAboutMe } from "./logic";
import { useMemoryOriginText } from "./useMemoryOriginText";

const WORKSPACE_DEFAULT = "__default__";
const AUDIENCE_MODES: readonly AudienceMode[] = ["everyone", "people", "owner"];

/**
 * An agent's complete native settings screen: identity & look, instructions, AI, budget, permissions & approvals,
 * voice, audience, editors, memories, given rules, always-approved rules, Ask Doug, and archive/delete.
 */
export function AgentSettingsScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const dir = useDirectory();
  const agent = dir.agentById.get(id);
  if (!agent) {
    return (
      <View style={[styles.screen, { backgroundColor: c.grouped }]}>
        <PushedHeader title={t("mobile.agentLite.settings")} solid={false} grouped />
        <EmptyState icon="agent" title={t("mobile.agentEdit.missing")} />
      </View>
    );
  }
  return <AgentSettingsBody agent={agent} />;
}

function AgentSettingsBody({ agent }: { agent: Agent }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const id = agent.id;
  const houseLine = useHouseLine(agent.houseInstructions);
  const orgId = useOrgId();
  const meId = useMeId();
  const org = useOrg().org;
  const dir = useDirectory();
  const toast = useToast();
  const failed = useErrorToast();
  const modelLabel = useModelLabel();
  const askDoug = useAskDoug();
  const usesApi = useWorkspaceUsesApi(orgId);
  const liveVoice = useLiveVoice(orgId).data;
  const roles = useRoles(orgId).data?.roles ?? [];
  const update = useUpdateAgent(orgId, id);
  const syncMarketplace = useSyncMarketplaceAgent(orgId);
  const isPt = i18n.language.toLowerCase().startsWith("pt");
  const name = agent.name;
  const g = agentGrammar(name);
  const doug = rightHandOf(dir.agents);
  const rightHand = isRightHand(agent);
  const mine = Boolean(meId && agent.ownerUserId === meId);
  const manages = managesAgent(agent);
  const decides = mine || manages;
  const details = seesDetails(agent);
  const edits = rightHand ? can(org, "manage_agents") : mine || manages || editsAgent(agent);
  const { removing, chooseRemove } = useRemoveAgent(id, name);

  const [budget, setBudget] = useState(agent.monthlyBudgetUsd == null ? "" : String(agent.monthlyBudgetUsd));
  useEffect(() => {
    setBudget(agent.monthlyBudgetUsd == null ? "" : String(agent.monthlyBudgetUsd));
  }, [agent.monthlyBudgetUsd]);

  const [audienceOpen, setAudienceOpen] = useState(false);

  const thinks =
    agent.brain && agent.brain.kind !== "model" ? brainLine(t, agent.brain, "", { agents: dir.agents }) : null;
  const aiLabel =
    thinks?.text ?? (agent.model ? keyModelWords(t, agent.model, modelLabel) : t("mobile.agentLite.aiNone"));
  const aiMark = thinks?.mark ?? agent.brain?.maker;
  const editorsLine = useEditorsSummary();

  const saveBudget = () => {
    const typed = budget.trim().replace(",", ".");
    const amount = typed === "" ? null : Number(typed);
    if (amount !== null && (!Number.isFinite(amount) || amount <= 0)) {
      toast({ title: t("agent.budgetInvalid"), icon: "x" });
      return;
    }
    if (amount !== (agent.monthlyBudgetUsd ?? null)) {
      update.mutate({ monthlyBudgetUsd: amount }, { onSuccess: () => successHaptic(), onError: failed });
    }
  };

  const level = shownApprovalsLevel(agent, update);
  const approvalsLabel =
    followsWorkspace(agent) && !update.isPending ? t("approvalsLevel.follows") : t(`approvalsLevel.${level}.title`);

  const chooseApprovalsLevel = async () => {
    const currentValue = followsWorkspace(agent) ? WORKSPACE_DEFAULT : level;
    const picked = await pickOne({
      title: t("approvalsLevel.title"),
      note: t("approvalsLevel.lead", { name }),
      value: currentValue,
      options: [
        {
          key: WORKSPACE_DEFAULT,
          label: t("approvalsLevel.follows"),
        },
        ...APPROVALS_LEVELS.map((value) => ({
          key: value,
          label: t(`approvalsLevel.${value}.title`),
          sub: t(`approvalsLevel.${value}.text`),
          subLines: 3,
        })),
      ],
    });
    if (picked === null || picked === currentValue) return;
    const next = picked === WORKSPACE_DEFAULT ? null : APPROVALS_LEVELS.find((value) => value === picked);
    if (next === undefined) return;
    // "Nunca perguntar" says why when no reason is written yet (ADR doug-0152); a cancel changes nothing.
    const reason = needsNeverAskReason(next, agent) ? await askNeverAskReason() : undefined;
    if (reason === null) return;
    update.mutate(
      { approvalsLevel: next, ...(reason ? { neverAskReason: reason } : {}) },
      { onSuccess: () => successHaptic(), onError: failed },
    );
  };

  const voiceEnabled = liveVoice?.state === "ok" && decides;
  const voiceEngine = liveVoice?.engine ?? "gpt-live";
  const voiceField = VOICE_FIELD[voiceEngine];
  const currentVoice = agentVoiceOf(agent, voiceEngine);
  const voiceLabel = voiceLabelOf(currentVoice);

  const chooseVoice = async () => {
    const picked = await pickOne({
      title: t("liveVoice.settings.voiceOf", { name }),
      value: currentVoice,
      options: voiceOptions(t, voiceEngine, i18n.language),
    });
    if (!picked || picked === currentVoice) return;
    update.mutate({ [voiceField]: picked }, { onSuccess: () => successHaptic(), onError: failed });
  };

  const instructionsPreview = (agent.instructions ?? "").trim();
  const audienceLine = audienceSummary(
    t,
    agent,
    (userId) => dir.memberById.get(userId)?.name,
    (roleId) => roles.find((r) => r.id === roleId)?.name,
    org ?? undefined,
  );

  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader title={t("mobile.agentLite.settingsTitle", { name })} solid={false} grouped />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 32 }]}
      >
        {agent && (edits || (manages && !rightHand)) ? (
          <>
            <GroupedHeader>{t("agentPage.settings.identity")}</GroupedHeader>
            <GroupedList>
              {edits ? (
                <GroupedRow
                  leading={<AgentFace agentId={agent.id} size={36} live={false} />}
                  label={agent.name}
                  sub={`@${agent.handle}`}
                  chevron
                  onPress={() => openAgentLook(agent.id)}
                />
              ) : null}
              {manages && !rightHand ? (
                <GroupedRow
                  icon="pen"
                  label={t("simpleMode.agent.does")}
                  sub={instructionsPreview || (agent.houseInstructions ? houseLine : t("mobile.agentInfo.doesEmpty"))}
                  subLines={2}
                  chevron
                  onPress={() => openAgentInstructions(agent.id)}
                />
              ) : null}
            </GroupedList>
          </>
        ) : null}

        {details ? (
          <>
            <GroupedHeader>{t("mobile.agentLite.ai")}</GroupedHeader>
            <GroupedList>
              <GroupedRow
                {...(aiMark ? { leading: <ProviderLogo id={aiMark} size="sm" /> } : { icon: "brain" as const })}
                label={aiLabel}
                {...(decides && agent ? { chevron: true, onPress: () => openChangeAi(agent.id) } : {})}
              />
              {decides && agent && !rightHand ? (
                <GroupedRow
                  icon="sliders"
                  label={t("mobile.agentInfo.aiMore")}
                  chevron
                  onPress={() => openAgentAi(agent.id)}
                />
              ) : null}
            </GroupedList>
          </>
        ) : null}

        {agent && manages && usesApi ? (
          <>
            <GroupedHeader>{t("rightHand.settings.budget")}</GroupedHeader>
            <GroupedList>
              <View style={styles.budget}>
                <Text variant="body" tone="muted">
                  US$
                </Text>
                <TextInput
                  value={budget}
                  onChangeText={setBudget}
                  onEndEditing={saveBudget}
                  keyboardType="decimal-pad"
                  placeholder={t("rightHand.value.budgetDefault")}
                  placeholderTextColor={c.faint}
                  accessibilityLabel={t("rightHand.settings.budget")}
                  editable={!update.isPending}
                  style={[styles.amount, fieldText("body"), { color: c.ink }]}
                />
                <Text variant="body" tone="muted">
                  {t("rightHand.settings.perMonth")}
                </Text>
              </View>
            </GroupedList>
            <GroupedFooter>{t("newAgent.budgetHelp", g)}</GroupedFooter>
          </>
        ) : null}

        {details && agent && (manages || !rightHand) ? (
          <>
            <GroupedHeader>{t("mobile.vidro.places.rulesSection")}</GroupedHeader>
            <GroupedList>
              {manages ? (
                <GroupedRow
                  icon="shield"
                  label={t("mobile.vidro.places.permissions")}
                  chevron
                  onPress={() => openAgentPermissions(agent.id)}
                />
              ) : null}
              {manages && !rightHand ? (
                <GroupedRow
                  icon="shield"
                  label={t("approvalsLevel.title")}
                  value={approvalsLabel}
                  menu
                  disabled={update.isPending}
                  onPress={() => void chooseApprovalsLevel()}
                />
              ) : null}
              {!rightHand ? (
                <GroupedRow
                  icon="puzzle"
                  label={t("agentPage.fields.skills")}
                  chevron
                  onPress={() => openAgentSkills(agent.id)}
                />
              ) : null}
            </GroupedList>
          </>
        ) : null}

        {voiceEnabled ? (
          <>
            <GroupedHeader>{t("liveVoice.settings.title")}</GroupedHeader>
            <GroupedList>
              <GroupedRow
                icon="mic"
                label={t("liveVoice.settings.voiceOf", { name })}
                value={voiceLabel}
                menu
                disabled={update.isPending}
                onPress={() => void chooseVoice()}
              />
            </GroupedList>
          </>
        ) : null}

        {details && agent && !rightHand ? (
          <>
            <GroupedHeader>{t("audience.section")}</GroupedHeader>
            <GroupedList>
              <GroupedRow
                icon="members"
                label={audienceLine}
                labelLines={2}
                {...(canEditAudience(org ?? undefined, agent, meId ?? "")
                  ? { chevron: true, onPress: () => setAudienceOpen(true) }
                  : {})}
              />
            </GroupedList>
          </>
        ) : null}

        {/* Who else changes how it works (ADR 0085 addendum of 2026-11-17): its owner and who manages it open the
            choice; anyone else who sees how it works reads it. Never on the right hand (ADR 0137). */}
        {details && agent && !rightHand ? (
          <>
            <GroupedHeader>{t("editors.section")}</GroupedHeader>
            <GroupedList>
              <GroupedRow
                icon="pen"
                label={editorsLine(agent)}
                labelLines={2}
                {...(canEditAudience(org ?? undefined, agent, meId ?? "")
                  ? { chevron: true, onPress: () => openAgentEditors(agent.id) }
                  : {})}
              />
            </GroupedList>
            <GroupedFooter>{t("editors.note", g)}</GroupedFooter>
          </>
        ) : null}

        <Memories agentId={id} name={name} />
        {agent ? <GivenRules agentId={id} name={name} rightHand={rightHand} /> : null}
        <AlwaysApproved agentId={id} name={name} mayRemove={mine || can(org, "approve_actions")} />

        {details && agent.marketplace ? (
          <>
            <GroupedHeader>{isPt ? "Origem no Marketplace" : "Marketplace origin"}</GroupedHeader>
            <GroupedList>
              <GroupedRow
                icon="sparkle"
                label={`${agent.marketplace.sourceName} · v${agent.marketplace.installedVersion}`}
                sub={
                  agent.marketplace.status === "update_available" && agent.marketplace.latestVersion
                    ? isPt
                      ? `v${agent.marketplace.latestVersion} disponível`
                      : `v${agent.marketplace.latestVersion} available`
                    : agent.marketplace.status === "source_removed"
                      ? isPt
                        ? "Origem removida · edições mantidas"
                        : "Source removed · edits kept"
                      : isPt
                        ? "Atualizado"
                        : "Up to date"
                }
              />
              {edits && agent.marketplace.status === "update_available" && agent.marketplace.latestVersion ? (
                <GroupedRow
                  icon="replay"
                  label={
                    isPt
                      ? `Atualizar para v${agent.marketplace.latestVersion}`
                      : `Update to v${agent.marketplace.latestVersion}`
                  }
                  disabled={syncMarketplace.isPending}
                  onPress={() =>
                    syncMarketplace.mutate(agent.id, {
                      onSuccess: (res) => {
                        successHaptic();
                        toast({
                          title: isPt
                            ? `${name} sincronizado na v${res.toVersion}`
                            : `${name} synced to v${res.toVersion}`,
                          icon: "check",
                        });
                      },
                      onError: failed,
                    })
                  }
                />
              ) : null}
            </GroupedList>
          </>
        ) : null}

        {doug ? (
          <>
            <GroupedHeader>{t("mobile.agentLite.more")}</GroupedHeader>
            <GroupedList>
              <GroupedRow
                icon="chat"
                label={t("mobile.agentLite.askDoug", { name: doug.name })}
                chevron
                onPress={() => askDoug(t("mobile.agentLite.askDougAbout", { name }))}
              />
            </GroupedList>
          </>
        ) : null}

        {agent && !rightHand && managesAgent(agent) ? (
          <>
            <GroupedHeader>{t("agentPage.settings.danger")}</GroupedHeader>
            <GroupedList>
              <GroupedRow
                icon="trash"
                label={t("mobile.vidro.places.deleteAgent")}
                danger
                disabled={removing}
                onPress={chooseRemove}
              />
            </GroupedList>
          </>
        ) : null}
      </ScrollView>

      {agent && !rightHand ? (
        <AudienceSheet agent={agent} open={audienceOpen} onClose={() => setAudienceOpen(false)} />
      ) : null}
    </View>
  );
}

/** Native sheet to edit who can talk to an agent, wired through `useWidenAudience` and `useWidenAsk`. */
function AudienceSheet({ agent, open, onClose }: { agent: Agent; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const meId = useMeId();
  const dir = useDirectory();
  const failed = useErrorToast();
  const roles = useRoles(orgId).data?.roles ?? [];
  const widen = useWidenAudience(orgId, agent.id);
  const ask = useWidenAsk(agent);
  const g = agentGrammar(agent.name);
  const saved = audienceOf(agent);
  const [draft, setDraft] = useState<AgentAudience>(saved);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setDraft(audienceOf(agent));
  }, [agent, open]);

  const owner = agent.ownerUserId;
  const ownerName = owner ? dir.memberById.get(owner)?.name : undefined;
  const ownerIsMe = Boolean(meId && owner === meId);
  const onPlan = Boolean(agent.brain && agent.brain.kind !== "model");
  const pickedPeople = new Set(draft.userIds);
  const pickedRoles = new Set(draft.roleIds ?? []);
  const rolesInSight = rolePicksInSight(org, roles, draft.roleIds ?? []);
  const roleList = rolesInSight ? sortRoles(roles.filter((r) => !isEveryone(r))) : [];
  const people = [...dir.memberById.values()].filter((m) => m.userId !== owner);
  const valid =
    draft.mode === "everyone" ||
    (draft.mode === "owner" ? Boolean(owner) : pickedPeople.size > 0 || pickedRoles.size > 0 || Boolean(owner));
  const changed = !sameAudience(draft, saved);
  const reach = agentsReach(draft, onPlan, owner);
  const consultLocked = consultableLocked(saved, { owner: ownerIsMe, onPlan });

  const modeLabel = (mode: AudienceMode) =>
    mode === "owner" ? t("audience.mode.owner") : t(modeKey(org, `audience.mode.${mode}`));
  const modeText = (mode: AudienceMode) =>
    mode === "owner"
      ? ownerName
        ? t("audience.modeText.owner", { ...g, owner: ownerIsMe ? t("agentSetup.who.you") : ownerName })
        : t("audience.modeText.noOwner")
      : t(modeKey(org, `audience.modeText.${mode}`), g);

  const flip = (kind: "userIds" | "roleIds", targetId: string) => {
    tapHaptic();
    setDraft((prev) => {
      const list = prev[kind] ?? [];
      return { ...prev, [kind]: list.includes(targetId) ? list.filter((x) => x !== targetId) : [...list, targetId] };
    });
  };

  const save = async () => {
    if (!valid || saving) return;
    if (!changed) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      const next = audiencePatch(draft);
      const ok = await widen.saveAsync(next, ask(next));
      if (ok) {
        successHaptic();
        onClose();
      }
    } catch (error) {
      failed(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      solid
      header={
        <View style={styles.sheetHeader}>
          <Text variant="title" accessibilityRole="header" numberOfLines={1} style={styles.sheetTitle}>
            {t("audience.title", { name: agent.name })}
          </Text>
        </View>
      }
    >
      <View style={styles.sheetBody}>
        <GroupedList>
          {AUDIENCE_MODES.map((mode) => (
            <GroupedRow
              key={mode}
              label={modeLabel(mode)}
              sub={modeText(mode)}
              subLines={2}
              checked={draft.mode === mode}
              disabled={saving}
              onPress={() => {
                tapHaptic();
                setDraft((prev) => ({ ...prev, mode }));
              }}
            />
          ))}
        </GroupedList>
        {!valid ? (
          <GroupedFooter>
            {draft.mode === "owner" ? t("audience.modeText.noOwner") : t("audience.pickSomeone")}
          </GroupedFooter>
        ) : null}

        {draft.mode === "people" ? (
          <>
            <GroupedHeader>{rolesInSight ? t("agentSetup.who.people") : t("audience.people")}</GroupedHeader>
            <GroupedList>
              {roleList.map((r) => (
                <GroupedRow
                  key={r.id}
                  leading={<RoleMark color={r.color} icon={r.icon} size={30} />}
                  label={r.name}
                  checked={pickedRoles.has(r.id)}
                  disabled={saving}
                  onPress={() => flip("roleIds", r.id)}
                />
              ))}
              {people.map((m) => (
                <GroupedRow
                  key={m.userId}
                  icon="person"
                  label={m.name}
                  checked={pickedPeople.has(m.userId)}
                  disabled={saving}
                  onPress={() => flip("userIds", m.userId)}
                />
              ))}
            </GroupedList>
            {ownerName ? (
              <GroupedFooter>
                {t("audience.ownerAlways", { name: ownerIsMe ? t("agentSetup.who.youCap") : ownerName })}
              </GroupedFooter>
            ) : null}
          </>
        ) : null}

        {offersConsultable(draft, onPlan) ? (
          <>
            <GroupedHeader>{t("audience.section")}</GroupedHeader>
            <GroupedList>
              <GroupedRow
                label={t("audience.consultable", g)}
                labelLines={2}
                toggle={draft.consultable !== false}
                disabled={saving || consultLocked}
                onPress={() => {
                  tapHaptic();
                  setDraft((prev) => ({ ...prev, consultable: prev.consultable === false }));
                }}
              />
            </GroupedList>
            {reach ? <GroupedFooter>{t(`audience.agents.${reach}`, g)}</GroupedFooter> : null}
          </>
        ) : null}

        <View style={styles.sheetSave}>
          <Button
            variant="primary"
            wide
            icon="check"
            label={t("common.save")}
            disabled={!valid || !changed || saving}
            loading={saving}
            onPress={() => void save()}
          />
        </View>
      </View>
    </Sheet>
  );
}

/** What it knows about the viewer and how it works: a tap corrects, a swipe forgets (for its owner and admins). */
function Memories({ agentId, name }: { agentId: string; name: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const meId = useMeId();
  const org = useOrg().org;
  const toast = useToast();
  const failed = useErrorToast();
  const dir = useDirectory();
  const agent = dir.agentById.get(agentId);
  const knows = useMemoryAboutMe(orgId, agentId);
  const memoryAct = useMemoryAction(orgId, agentId);
  const originText = useMemoryOriginText();
  const g = genderOf(name);
  const owner = agent?.ownerUserId ? dir.memberById.get(agent.ownerUserId)?.name : undefined;
  const editable = canEditMemories(agent, { id: meId, org });
  if (!knows.data) return null;
  const learned = byPlaybook(knownAboutMe(knows.data));
  const forgetAsk = (m: Memory) =>
    Alert.alert(
      t("mobile.intentAgents.knows.forgetTitle"),
      t("mobile.intentAgents.knows.forgetBody", agentGrammar(name)),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("mobile.intentAgents.knows.forget"),
          style: "destructive",
          onPress: () =>
            memoryAct.mutate(
              { type: "archive", id: m.id, archived: true },
              {
                onSuccess: () => toast({ title: t("mobile.intentAgents.fix.forgotten"), agentId }),
                onError: failed,
              },
            ),
        },
      ],
    );
  const memoryRow = (m: Memory) => {
    const row = (
      <GroupedRow
        icon="brain"
        label={m.summary ?? memoryLine(t, m)}
        labelLines={2}
        sub={originText(m)}
        // The same screen Memória opens for it (one place to read, fix or forget a memory).
        chevron
        onPress={() => router.push(`/memory/${m.id}`)}
      />
    );
    if (!editable) return <Fragment key={m.id}>{row}</Fragment>;
    return (
      <SwipeRow
        key={m.id}
        right={{
          label: t("mobile.intentAgents.knows.forget"),
          icon: "trash",
          color: c.danger,
          ink: c.bg,
          onAction: () => forgetAsk(m),
        }}
      >
        {/* The swipe's pane shows under the row, so the row is opaque, in the list's own white. */}
        <View style={{ backgroundColor: c.raised }}>{row}</View>
      </SwipeRow>
    );
  };
  // Who may correct what it knows, said once under the memories (a tap corrects, a swipe forgets).
  const editFoot = editable
    ? t("mobile.intentAgents.knows.footSwipe")
    : owner
      ? t("mobile.intentAgents.knows.footOwner", { name: owner })
      : t("mobile.intentAgents.knows.footAdmins");
  return (
    <>
      <GroupedHeader>{t("mobile.intentAgents.knows.title", agentGrammar(name))}</GroupedHeader>
      <GroupedList>{learned.people.map(memoryRow)}</GroupedList>
      <GroupedFooter>
        {learned.people.length > 0 ? editFoot : t(`mobile.intentAgents.knows.empty${g}`, { name })}
      </GroupedFooter>
      {learned.playbook.length > 0 ? (
        <>
          <GroupedHeader
            hint={{
              name: t("common.about", { label: t("agentPage.memory.playbook", agentGrammar(name)) }),
              text: t("agentPage.memory.playbookNote"),
            }}
          >
            {t("agentPage.memory.playbook", agentGrammar(name))}
          </GroupedHeader>
          <GroupedList>{learned.playbook.map(memoryRow)}</GroupedList>
          {learned.people.length === 0 ? <GroupedFooter>{editFoot}</GroupedFooter> : null}
        </>
      ) : null}
    </>
  );
}

/**
 * "Aprovado sempre", as on the web's Ferramentas e acesso: what the agent runs without asking, approved for good
 * from a request, by whom and when. Its owner and whoever decides approvals take one back with its ×, at once.
 * Shown only when there is something.
 */
export function AlwaysApproved({ agentId, name, mayRemove }: { agentId: string; name: string; mayRemove: boolean }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const failed = useErrorToast();
  const when = useWhen();
  const dir = useDirectory();
  const connected = useConnectedById();
  const rules = useApprovalRules(orgId, agentId);
  const remove = useRemoveApprovalRule(orgId, agentId);
  const list = rules.data ?? [];
  if (list.length === 0) return null;
  return (
    <>
      <GroupedHeader>{t("agentPage.access.always.title")}</GroupedHeader>
      <GroupedList>
        {list.map((rule) => {
          const what = approvalRuleWords(t, rule);
          const who = rule.createdByUserId ? dir.memberById.get(rule.createdByUserId)?.name : undefined;
          const at = when.short(rule.createdAt);
          return (
            <ButtonRow
              key={rule.id}
              leading={
                <ConnectorIcon
                  def={(rule.connectionId && connected.get(rule.connectionId)?.def) || null}
                  image={rule.connectionId ? connected.get(rule.connectionId)?.image : null}
                  label={approvalRuleServer(t, rule)}
                  size={30}
                />
              }
              label={what}
              labelLines={2}
              sub={
                who
                  ? t("agentPage.access.always.by", { name: who, when: at })
                  : t("agentPage.access.always.byNobody", { when: at })
              }
              trailing={
                mayRemove ? (
                  <IconButton
                    icon="x"
                    label={t("agentPage.access.always.remove", { what })}
                    disabled={remove.isPending}
                    onPress={() =>
                      remove.mutate(rule.id, {
                        onSuccess: () => toast({ title: t("agentPage.access.always.removed", { name }), agentId }),
                        onError: failed,
                      })
                    }
                  />
                ) : undefined
              }
            />
          );
        })}
      </GroupedList>
      <GroupedFooter>{t("agentPage.access.always.help")}</GroupedFooter>
    </>
  );
}

/**
 * A row of a grouped list that holds its own button (a rule's ×, a mailbox's Remove access), drawn as `GroupedRow`
 * draws its rows. A plain view, not a pressable one: a pressable row would fold the button into itself for
 * VoiceOver. `GroupedList` reads `icon` and `leading` for where its hairline starts.
 */
function ButtonRow({
  icon,
  leading,
  label,
  labelLines = 1,
  sub,
  value,
  trailing,
  below,
}: {
  icon?: IconName;
  leading?: ReactNode;
  label: string;
  labelLines?: number;
  sub?: string | null;
  value?: string;
  trailing?: ReactNode;
  below?: ReactNode;
}) {
  const c = useColors();
  return (
    <View style={styles.row}>
      {icon ? (
        <View style={styles.lead}>
          <View style={[styles.tile, { backgroundColor: c.sunken }]}>
            <Icon name={icon} size={16} color={c.ink2} />
          </View>
        </View>
      ) : null}
      {leading ? <View style={styles.lead}>{leading}</View> : null}
      <View style={styles.grow}>
        <View accessible accessibilityLabel={[label, sub].filter(Boolean).join(", ")}>
          <Text variant="body" numberOfLines={labelLines}>
            {label}
          </Text>
          {sub ? (
            <Text variant="footnote" tone="faint" numberOfLines={2}>
              {sub}
            </Text>
          ) : null}
        </View>
        {below}
      </View>
      {value ? (
        <Text variant="callout" tone="faint" numberOfLines={1} style={styles.value}>
          {value}
        </Text>
      ) : null}
      {trailing}
    </View>
  );
}

/**
 * "Regras que as pessoas deram", as on the web's Memória: what people told it to always do, by whom and when. Its
 * giver, the agent's owner and admins take one back with a swipe, confirmed by a system alert (never a bare × that
 * deletes on the tap). Shown only when there is something.
 */
function GivenRules({ agentId, name, rightHand }: { agentId: string; name: string; rightHand: boolean }) {
  const { t } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const toast = useToast();
  const failed = useErrorToast();
  const when = useWhen();
  const memory = useMemory(orgId, agentId);
  const remove = useMemoryAction(orgId, agentId);
  const list = (memory.data ?? []).filter((m) => m.kind === "rule" && !m.archived);
  if (list.length === 0) return null;
  const ask = (m: Memory) =>
    Alert.alert(t("mobile.intentAgents.knows.ruleTitle"), t("mobile.intentAgents.knows.ruleBody", agentGrammar(name)), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("mobile.intentAgents.knows.ruleRemove"),
        style: "destructive",
        onPress: () =>
          remove.mutate(
            { type: "archive", id: m.id, archived: true },
            {
              onSuccess: () => toast({ title: t("agentPage.memory.ruleRemoved"), agentId }),
              onError: failed,
            },
          ),
      },
    ]);
  return (
    <>
      <GroupedHeader
        hint={{
          name: t("common.about", { label: t("agentPage.memory.rules") }),
          text: t(rightHand ? "agentPage.memory.rulesNoteRightHand" : "agentPage.memory.rulesNote"),
        }}
      >
        {t("agentPage.memory.rules")}
      </GroupedHeader>
      <GroupedList>
        {list.map((m) => {
          const row = (
            <GroupedRow
              icon="flag"
              label={m.text}
              labelLines={3}
              sub={t("agentPage.memory.ruleBy", {
                name: m.origin?.name ?? t("memory.origin.someone"),
                date: when.short(m.origin?.at ?? m.updatedAt),
              })}
            />
          );
          if (!m.removable) return <Fragment key={m.id}>{row}</Fragment>;
          return (
            <SwipeRow
              key={m.id}
              right={{
                label: t("mobile.intentAgents.knows.ruleRemove"),
                icon: "trash",
                color: c.danger,
                ink: c.bg,
                onAction: () => ask(m),
              }}
            >
              <View style={{ backgroundColor: c.raised }}>{row}</View>
            </SwipeRow>
          );
        })}
      </GroupedList>
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { paddingHorizontal: 16 },
  grow: { flex: 1, minWidth: 0 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: GROUPED_ROW.minHeight,
    paddingHorizontal: GROUPED_ROW.padX,
    paddingVertical: GROUPED_ROW.padY,
  },
  lead: { width: 36, alignItems: "center", justifyContent: "center" },
  tile: { width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  value: { flexShrink: 1, maxWidth: "50%" },
  budget: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: GROUPED_ROW.padX,
    minHeight: GROUPED_ROW.minHeight,
  },
  amount: { flex: 1, paddingVertical: GROUPED_ROW.tallPadY },
  sheetHeader: { paddingHorizontal: 16, paddingBottom: 12, alignItems: "center" },
  sheetTitle: { textAlign: "center" },
  sheetBody: { paddingHorizontal: 16, paddingBottom: 16 },
  sheetSave: { marginTop: 18 },
});
