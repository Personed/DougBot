import { keys, useApi, useChannels } from "@talos/client";
import { FIELD_LIMITS } from "@talos/client/lib/field-limits";
import { AGENT_HANDLE, cleanHandle, handleForName, handleProblemText, takenHandles } from "@talos/client/lib/new-agent";
import { can } from "@talos/client/lib/permissions";
import { isPersonal, modeKey } from "@talos/client/lib/workspace-mode";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  AgentAvatar,
  Button,
  EmptyState,
  fieldText,
  GROUPED_ROW,
  GroupedField,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SettingsPage } from "../settings/parts";
import { useColors, useDirectory, useErrorToast, useMeId, useOrgId } from "../shared/hooks";
import { successHaptic, tapHaptic } from "../shared/parts";
import { overLimit, TextArea } from "../shared/TextArea";
import { LookPickers } from "./AgentLookScreen";
import type { FullLook } from "./edit";

const INSTRUCTIONS_LIMIT = { max: FIELD_LIMITS.instructions };

const INITIAL_LOOK: FullLook = {
  color: "sky",
  eyes: "round",
  accessory: "none",
  shape: "squircle",
};

/** Opens the native screen to create a new agent, optionally starting in `channel`. */
export const openAgentNew = (channel?: string) =>
  router.push(channel ? { pathname: "/agent-new", params: { channel } } : "/agent-new");

/**
 * Native agent creation screen: live avatar preview with look pickers, name, auto-derived @handle,
 * role, and instructions. Creates via `api.agents.create` and opens the new agent's profile.
 */
export function AgentNewScreen({ channel }: { channel?: string | undefined }) {
  const { t } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const { org } = useOrg();
  const meId = useMeId();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const failed = useErrorToast();
  const dir = useDirectory();
  const channels = useChannels(orgId).data ?? [];

  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [handleEdited, setHandleEdited] = useState(false);
  const [role, setRole] = useState("");
  const [instructions, setInstructions] = useState("");
  const [look, setLook] = useState<FullLook>(INITIAL_LOOK);
  const [creating, setCreating] = useState(false);

  const taken = useMemo(() => takenHandles(dir.agents, [...dir.memberById.values()]), [dir.agents, dir.memberById]);

  if (!can(org, "create_agents")) {
    return (
      <SettingsPage title={t("newAgent.title")}>
        <EmptyState icon="agent" title={t(modeKey(org, "newAgent.adminsOnly"), { org: org?.name ?? "" })} />
      </SettingsPage>
    );
  }

  const trimmedName = name.trim();
  const handleError = handle ? handleProblemText(t, handle, taken) : null;
  const handleOk = AGENT_HANDLE.test(handle) && !handleError;
  const tooLong = overLimit(instructions, INSTRUCTIONS_LIMIT);
  const ready = trimmedName.length > 0 && handleOk && !tooLong && !creating;

  const targetChannel = channel ? channels.find((ch) => ch.id === channel) : undefined;

  const onNameChange = (value: string) => {
    setName(value);
    if (!handleEdited) {
      setHandle(handleForName(value));
    }
  };

  const onHandleChange = (value: string) => {
    const cleaned = cleanHandle(value);
    setHandle(cleaned);
    setHandleEdited(cleaned.length > 0);
  };

  const pickLook = (patch: Partial<FullLook>) => {
    tapHaptic();
    setLook((prev) => ({ ...prev, ...patch }));
  };

  const submit = async () => {
    if (!ready) return;
    setCreating(true);
    try {
      const personal = isPersonal(org);
      const created = await api.agents.create(orgId, {
        name: trimmedName,
        handle,
        ...(role.trim() ? { role: role.trim() } : {}),
        ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
        ...(meId ? { ownerUserId: meId } : {}),
        audience: { mode: personal ? "owner" : "everyone", userIds: [], roleIds: [], consultable: true },
        appearance: look,
      });
      if (channel) {
        await api.agents.setChannels(orgId, created.id, [{ channelId: channel }]).catch(() => undefined);
      }
      await qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      successHaptic();
      toast({
        title: t(modeKey(org, "newAgent.createdTitle"), { name: created.name }),
        icon: "check",
      });
      router.replace(`/agent/${created.id}`);
    } catch (error) {
      failed(error);
    } finally {
      setCreating(false);
    }
  };

  const shownName = trimmedName || t("newAgent.defaultName");

  return (
    <SettingsPage
      title={t("newAgent.title")}
      locked={creating}
      bottom={
        <Button
          variant="primary"
          wide
          icon="plus"
          label={t("newAgent.create", { name: shownName })}
          disabled={!ready}
          loading={creating}
          onPress={() => void submit()}
        />
      }
    >
      <View style={styles.previewBox}>
        <AgentAvatar
          agent={{
            color: look.color,
            eyes: look.eyes,
            ...(look.accessory !== "none" ? { accessory: look.accessory } : {}),
            ...(look.shape ? { shape: look.shape } : {}),
            ...(look.figure ? { figure: look.figure } : {}),
            ...(look.material ? { material: look.material } : {}),
            ...(trimmedName ? { name: trimmedName } : {}),
            ...(handle ? { handle } : {}),
            ...(role.trim() ? { role: role.trim() } : {}),
          }}
          size={88}
          name={trimmedName || t("newAgent.previewName")}
        />
      </View>

      <GroupedHeader>{t("newAgent.steps.identity.name")}</GroupedHeader>
      <GroupedList>
        <GroupedField label={t("newAgent.name")}>
          <TextInput
            value={name}
            onChangeText={onNameChange}
            maxLength={80}
            autoCapitalize="words"
            returnKeyType="next"
            placeholder={t("newAgent.namePlaceholder")}
            placeholderTextColor={c.faint}
            accessibilityLabel={t("newAgent.name")}
            editable={!creating}
            style={[fieldText("callout"), styles.fieldInput, { color: c.ink }]}
          />
        </GroupedField>

        <GroupedField label={t("newAgent.handle")}>
          <View style={styles.handleRow}>
            <Text variant="callout" tone="muted">
              @
            </Text>
            <TextInput
              value={handle}
              onChangeText={onHandleChange}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="next"
              placeholder={t("newAgent.handlePlaceholder")}
              placeholderTextColor={c.faint}
              accessibilityLabel={t("newAgent.handle")}
              editable={!creating}
              style={[fieldText("callout"), styles.fieldInput, { color: c.ink }]}
            />
          </View>
        </GroupedField>

        <GroupedField label={t("newAgent.steps.role.name")}>
          <TextInput
            value={role}
            onChangeText={setRole}
            maxLength={200}
            returnKeyType="next"
            placeholder={t("mobile.agentInfo.rolePlaceholder")}
            placeholderTextColor={c.faint}
            accessibilityLabel={t("newAgent.steps.role.name")}
            editable={!creating}
            style={[fieldText("callout"), styles.fieldInput, { color: c.ink }]}
          />
        </GroupedField>
      </GroupedList>
      <GroupedFooter>
        {handleError ? handleError : handleOk ? t("newAgent.handleHelp", { handle }) : t("newAgent.handleEmpty")}
      </GroupedFooter>

      {targetChannel ? (
        <>
          <GroupedHeader>{t("newAgent.channels")}</GroupedHeader>
          <GroupedList>
            <GroupedRow icon="hash" label={targetChannel.name} checked />
          </GroupedList>
        </>
      ) : null}

      <GroupedHeader>{t("newAgent.instructions")}</GroupedHeader>
      <TextArea
        value={instructions}
        onChangeText={setInstructions}
        placeholder={t("newAgent.instructionsPlaceholder")}
        accessibilityLabel={t("newAgent.instructions")}
        minHeight={140}
        scrollEnabled={false}
        limit={INSTRUCTIONS_LIMIT}
        editable={!creating}
      />

      <LookPickers
        look={look}
        fallbackShape={look.shape ?? "squircle"}
        disabled={creating}
        allowCustomHex
        onPick={pickLook}
      />
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  previewBox: { alignItems: "center", paddingTop: 12, paddingBottom: 8 },
  handleRow: { flexDirection: "row", alignItems: "center", gap: 4, flex: 1 },
  fieldInput: { flex: 1, paddingVertical: GROUPED_ROW.tallPadY, paddingHorizontal: 0 },
});
