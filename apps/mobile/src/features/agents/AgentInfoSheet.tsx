import {
  useAgentAccess,
  useAgentBrain,
  useAgentSkills,
  useAiStatus,
  useMemory,
  useModels,
  useRoutines,
  useUpdateAgent,
} from "@talos/client";
import { canEditAudience, editsAgent, managesAgent, seesDetails } from "@talos/client/lib/audience";
import { can } from "@talos/client/lib/permissions";
import { isRightHand } from "@talos/client/lib/right-hand";
import { exactAi } from "@talos/client/lib/simple-mode";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAgentLiveBotState } from "@/agent/bot-live-state";
import { useOrg } from "@/providers/org";
import {
  AgentAvatar,
  EmptyState,
  fieldText,
  GROUPED_ROW,
  GroupedField,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  IconButton,
  Text,
} from "@/ui";
import { goBack, router } from "@/ui/navigation";
import { openAgentAi } from "../ai/AgentAiScreen";
import { openChangeAi } from "../ai/ChangeAiSheet";
import { openRightHandSettings } from "../right-hand/SettingsScreen";
import { useColors, useDirectory, useErrorToast, useMeId, useOrgId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { successHaptic } from "../shared/parts";
import { agentTasksHref } from "../task-manager/logic";
import { openAgentUsage } from "../usage/UsageScreen";
import { openAgentEditors, useEditorsSummary } from "./AgentEditorsScreen";
import { openAgentLook } from "./AgentLookScreen";
import { openAgentPermissions, openAgentSettings, openAgentSkills, useRemoveAgent } from "./elsewhere";
import { useHouseLine } from "./HouseTexts";
import { openAgentInstructions } from "./InstructionsScreen";
import { agentRoutinesCount, aiValue, enabledSkillsCount, permissionsSummary } from "./logic";

/** Opens an agent's "Informações" sheet (pulling its conversation past the end, `EndPull.tsx`). */
export const openAgentInfo = (agentId: string) =>
  router.push({ pathname: "/agent-info/[id]", params: { id: agentId } });

/** The sheet closes, then what was asked opens over the conversation behind it (as the settings sheet does). */
function leaveFor(go: () => void) {
  goBack();
  setTimeout(go, 0);
}

/**
 * An agent's information as one sheet over its conversation: its face, name and title (changed here by who may edit
 * it), what it does, then its AI, what it knows, what it does and its rules. It holds no screen of its own: every row
 * opens the one the profile and Ajustes already open, and only for who may use it there.
 */
export function AgentInfoSheet({ id }: { id: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const orgId = useOrgId();
  const org = useOrg().org;
  const meId = useMeId();
  const dir = useDirectory();
  const agent = dir.agentById.get(id);
  const houseLine = useHouseLine(agent?.houseInstructions);
  const details = seesDetails(agent);
  const rightHand = isRightHand(agent);
  const mine = Boolean(meId && agent?.ownerUserId === meId);
  // As the profile reads them: its instructions and access for who manages agents, its AI also for its owner.
  const manages = can(org, "manage_agents");
  const picksAi = manages || mine;
  // Its name and title: who edits it (its "Quem pode editar", ADR 0085 addendum of 2026-11-17); never the right hand's.
  const edits = !rightHand && (mine || managesAgent(agent) || editsAgent(agent));
  const models = useModels().data?.models;
  const aiStatus = useAiStatus(orgId).data;
  const brain = useAgentBrain(orgId, id, picksAi && !rightHand).data;
  const access = useAgentAccess(orgId, id, details && manages);
  const skills = useAgentSkills(orgId, id, details && !rightHand);
  const routines = useRoutines(orgId);
  const memory = useMemory(orgId, id);
  const editorsLine = useEditorsSummary();
  const liveEstado = useAgentLiveBotState(id);
  const { removing, chooseRemove } = useRemoveAgent(id, agent?.name ?? "", () => {});

  if (!agent)
    return (
      <View style={[styles.fill, { backgroundColor: c.grouped }]}>
        <EmptyState icon="agent" title={t("mobile.agentInfo.missing")} />
      </View>
    );

  const known = memory.data?.length;
  const perms = permissionsSummary(access.data);
  const enabledSkills = enabledSkillsCount(skills.data);
  const routinesCount = agentRoutinesCount(routines.data, id);
  const ai = aiValue(
    t,
    exactAi(agent, {
      t,
      ...(models ? { models } : {}),
      ...(aiStatus ? { status: aiStatus } : {}),
      effort: brain?.effort ?? null,
    }),
  );
  const instructions = (agent.instructions ?? "").trim();
  const settings = () => leaveFor(() => (rightHand ? openRightHandSettings() : openAgentSettings(id)));
  return (
    <ScrollView
      style={{ backgroundColor: c.grouped }}
      contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 32 }]}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      <Text variant="title" style={styles.title} accessibilityRole="header">
        {t("mobile.agentInfo.title")}
      </Text>
      <View style={styles.face}>
        <AgentAvatar agent={agentLook(agent)} size={88} estado={liveEstado ?? undefined} name={agent.name} />
        {edits || (rightHand && manages) ? (
          <View style={styles.pencil}>
            <IconButton
              icon="pen"
              plate
              small
              label={t("look.change")}
              onPress={() => leaveFor(() => openAgentLook(id))}
            />
          </View>
        ) : null}
      </View>

      <GroupedList>
        <NameField agentId={id} label={t("mobile.agentInfo.name")} value={agent.name} editable={edits} required />
        <NameField
          agentId={id}
          label={t("mobile.agentInfo.role")}
          value={agent.role ?? ""}
          placeholder={t("mobile.agentInfo.rolePlaceholder")}
          editable={edits}
        />
      </GroupedList>

      <GroupedHeader>{t("simpleMode.agent.does")}</GroupedHeader>
      <GroupedList>
        <GroupedRow
          label={instructions || (agent.houseInstructions ? houseLine : t("mobile.agentInfo.doesEmpty"))}
          labelLines={3}
          {...(instructions ? {} : { faint: true })}
          {...(manages && !rightHand
            ? { chevron: true, onPress: () => leaveFor(() => openAgentInstructions(id)) }
            : {})}
        />
      </GroupedList>

      {details ? (
        <>
          <GroupedHeader>{t("mobile.vidro.places.brainSection")}</GroupedHeader>
          <GroupedList>
            <GroupedRow
              icon="cpu"
              label={t("agentPage.fields.model")}
              {...(ai ? { sub: ai } : {})}
              {...(picksAi ? { chevron: true, onPress: () => leaveFor(() => openChangeAi(id)) } : {})}
            />
            {picksAi && !rightHand ? (
              <GroupedRow
                icon="sliders"
                label={t("mobile.agentInfo.aiMore")}
                chevron
                onPress={() => leaveFor(() => openAgentAi(id))}
              />
            ) : null}
          </GroupedList>

          <GroupedHeader>{t("mobile.vidro.places.knowsSection")}</GroupedHeader>
          <GroupedList>
            <GroupedRow
              icon="book"
              label={t("mobile.vidro.places.memories")}
              {...(known !== undefined ? { value: t("mobile.vidro.places.things", { count: known }) } : {})}
              chevron
              onPress={() => leaveFor(() => router.push(`/memory?agent=${id}`))}
            />
            <GroupedRow
              icon="puzzle"
              label={t("agentPage.fields.skills")}
              {...(enabledSkills > 0 ? { value: String(enabledSkills) } : {})}
              chevron
              onPress={() => leaveFor(() => openAgentSkills(id))}
            />
            <GroupedRow
              icon="drive"
              label={t("agentPage.tabs.files")}
              chevron
              onPress={() => leaveFor(() => router.push({ pathname: "/drive", params: { agent: id } }))}
            />
          </GroupedList>

          <GroupedHeader>{t("mobile.vidro.places.doesSection")}</GroupedHeader>
          <GroupedList>
            <GroupedRow
              icon="issue"
              label={t("mobile.agentLite.tasks")}
              chevron
              onPress={() => leaveFor(() => router.push(agentTasksHref(id, null)))}
            />
            <GroupedRow
              icon="calendar"
              label={t("routines.title")}
              {...(routinesCount > 0 ? { value: String(routinesCount) } : {})}
              chevron
              onPress={() => leaveFor(() => router.push({ pathname: "/routines", params: { agent: id } }))}
            />
            <GroupedRow
              icon="gauge"
              label={t("agentPage.tabs.usage")}
              chevron
              onPress={() => leaveFor(() => openAgentUsage(id))}
            />
          </GroupedList>
        </>
      ) : null}

      <GroupedHeader>{t("mobile.vidro.places.rulesSection")}</GroupedHeader>
      <GroupedList>
        {details && manages ? (
          <GroupedRow
            icon="shield"
            label={t("mobile.vidro.places.permissions")}
            {...(perms.total > 0 ? { value: String(perms.total) } : {})}
            chevron
            onPress={() => leaveFor(() => openAgentPermissions(id))}
          />
        ) : null}
        {details && !rightHand ? (
          <GroupedRow
            icon="pen"
            label={t("editors.section")}
            value={editorsLine(agent)}
            {...(canEditAudience(org ?? undefined, agent, meId ?? "")
              ? { chevron: true, onPress: () => leaveFor(() => openAgentEditors(id)) }
              : {})}
          />
        ) : null}
        <GroupedRow icon="sliders" label={t("mobile.agentLite.settings")} chevron onPress={settings} />
      </GroupedList>

      <GroupedList>
        <GroupedRow
          icon="agent"
          label={t("mobile.agentInfo.profile")}
          chevron
          onPress={() => leaveFor(() => router.push(`/agent/${id}`))}
        />
      </GroupedList>

      {!rightHand && managesAgent(agent) ? (
        <GroupedList>
          <GroupedRow
            icon="trash"
            label={t("mobile.vidro.places.deleteAgent")}
            danger
            disabled={removing}
            onPress={() => leaveFor(chooseRemove)}
          />
        </GroupedList>
      ) : null}
    </ScrollView>
  );
}

/**
 * A short field of the agent's (its name, its title), saved when the person leaves it. An empty name goes back to
 * the saved one: an agent always has one.
 */
function NameField({
  agentId,
  label,
  value,
  placeholder,
  editable,
  required = false,
}: {
  agentId: string;
  label: string;
  value: string;
  placeholder?: string;
  editable: boolean;
  required?: boolean;
}) {
  const c = useColors();
  const orgId = useOrgId();
  const failed = useErrorToast();
  const update = useUpdateAgent(orgId, agentId);
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  const save = () => {
    if (draft === null) return;
    const next = draft.trim();
    if (next === value.trim() || (required && !next)) {
      setDraft(null);
      return;
    }
    update.mutate(required ? { name: next } : { role: next }, {
      onSuccess: () => {
        successHaptic();
        setDraft(null);
      },
      onError: (error) => {
        setDraft(null);
        failed(error);
      },
    });
  };
  return (
    <GroupedField label={label}>
      {editable ? (
        <TextInput
          value={shown}
          onChangeText={setDraft}
          onEndEditing={save}
          returnKeyType="done"
          placeholder={placeholder}
          placeholderTextColor={c.faint}
          accessibilityLabel={label}
          editable={!update.isPending}
          style={[fieldText("callout"), styles.input, { color: c.ink }]}
        />
      ) : (
        <Text variant="callout" numberOfLines={2} tone={value ? "ink" : "faint"} style={styles.readOnly}>
          {value || placeholder}
        </Text>
      )}
    </GroupedField>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: "center" },
  page: { paddingHorizontal: 16, paddingTop: 20 },
  title: { textAlign: "center", marginBottom: 16 },
  face: { alignSelf: "center", marginBottom: 20 },
  pencil: { position: "absolute", right: -6, bottom: -6 },
  input: { flex: 1, paddingVertical: GROUPED_ROW.tallPadY, paddingHorizontal: 0 },
  readOnly: { paddingVertical: GROUPED_ROW.tallPadY },
});
