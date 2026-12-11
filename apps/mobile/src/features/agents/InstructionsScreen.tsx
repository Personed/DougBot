import { useAgentGroups, useCommonInstructions, useSetCommonInstructions, useUpdateAgent } from "@talos/client";
import { groupOf } from "@talos/client/lib/agent-groups";
import { FIELD_LIMITS } from "@talos/client/lib/field-limits";
import { can } from "@talos/client/lib/permissions";
import { isRightHand } from "@talos/client/lib/right-hand";
import { usePreventRemove } from "expo-router";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, EmptyState, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, Text, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { Gap, SettingsPage } from "../settings/parts";
import { useColors, useDirectory, useErrorToast } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { goBack, PushedHeader, successHaptic } from "../shared/parts";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { overLimit, TextArea } from "../shared/TextArea";
import { useHouseLine } from "./HouseTexts";

/** "O que faz" › Editar on an agent's page in simple mode (docs/adr/doug-0045-simple-mode.md). */
export const openAgentInstructions = (agentId: string) =>
  router.push({ pathname: "/agent-instructions/[id]", params: { id: agentId } });

/** "Pode usar" › Conectar: the agents' access with this one alone, where a tap moves a level on. */
export const openAgentAccess = (agentId: string) =>
  router.push({ pathname: "/settings/access", params: { agent: agentId } });

const LIMIT = { max: FIELD_LIMITS.instructions };
const COMMON_LIMIT = { max: FIELD_LIMITS.commonInstructions };

function EditCommonSheet({ initial, onDone }: { initial: string; onDone: () => void }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const set = useSetCommonInstructions(orgId);
  const [text, setText] = useState(initial);
  const tooLong = overLimit(text, COMMON_LIMIT);
  const save = () =>
    set.mutate(text.trim(), {
      onSuccess: () => {
        successHaptic();
        toast({ title: t("commonInstructions.saved"), icon: "check" });
        onDone();
      },
      onError: () => toast({ title: t("commonInstructions.saveFailed"), icon: "x" }),
    });
  return (
    <>
      <SheetTitle title={t("commonInstructions.title")} />
      <TextArea
        value={text}
        onChangeText={setText}
        limit={COMMON_LIMIT}
        placeholder={t("commonInstructions.placeholder")}
        autoFocus
      />
      <Button
        variant="primary"
        wide
        icon="check"
        label={t("common.save")}
        disabled={tooLong || set.isPending}
        onPress={save}
      />
    </>
  );
}

/**
 * An agent's instructions, as one text, for who manages agents (the web's "O que faz", saved in place there): "Salvar"
 * in the bar saves and goes back, a back swipe with changes asks first. The right hand's are the product's: not here.
 */
export function InstructionsScreen({ agentId }: { agentId: string }) {
  return (
    <SheetHostProvider>
      <InstructionsBody agentId={agentId} />
    </SheetHostProvider>
  );
}

function InstructionsBody({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const { orgId, org } = useOrg();
  const failed = useErrorToast();
  const sheet = useSheet();
  const agent = useDirectory().agentById.get(agentId);
  const houseLine = useHouseLine(agent?.houseInstructions);
  const common = useCommonInstructions(orgId);
  const groups = useAgentGroups(orgId);
  const group = groupOf(groups.data, agentId);
  const update = useUpdateAgent(orgId, agentId);
  const [text, setText] = useState<string | null>(null);
  const [skipCommon, setSkipCommon] = useState<boolean | null>(null);
  const [showCommon, setShowCommon] = useState(false);
  const done = useRef(false);
  const value = text ?? agent?.instructions ?? "";
  const skipValue = skipCommon ?? Boolean(agent?.skipCommonInstructions);
  const textChanged = agent !== undefined && text !== null && text !== agent.instructions;
  const skipChanged =
    agent !== undefined && skipCommon !== null && skipCommon !== Boolean(agent.skipCommonInstructions);
  const changed = textChanged || skipChanged;
  usePreventRemove(changed, ({ repeat }) => {
    if (done.current) return repeat();
    Alert.alert(t("edit.unsaved"), undefined, [
      { text: t("edit.keepEditing"), style: "cancel" },
      { text: t("edit.discard"), style: "destructive", onPress: repeat },
    ]);
  });
  if (!agent || isRightHand(agent) || !can(org, "manage_agents")) {
    return (
      <View style={[styles.fill, { backgroundColor: c.bg }]}>
        <PushedHeader title={t("simpleMode.agent.does")} solid={false} />
        <EmptyState icon="agent" title={t("mobile.agentEdit.missing")} />
      </View>
    );
  }
  const save = () => {
    if (!changed) return goBack();
    update.mutate(
      {
        ...(textChanged ? { instructions: value } : {}),
        ...(skipChanged ? { skipCommonInstructions: skipValue } : {}),
      },
      {
        onSuccess: () => {
          done.current = true;
          successHaptic();
          goBack();
        },
        onError: failed,
      },
    );
  };
  const commonText = common.data?.instructions.trim() ?? "";
  const groupText = group?.instructions?.trim() ?? "";
  return (
    <SettingsPage
      title={t("simpleMode.agent.does")}
      busy={update.isPending}
      action={{ label: t("common.save"), onPress: save, disabled: update.isPending || overLimit(value, LIMIT) }}
    >
      <GroupedHeader>{t("commonInstructions.shortTitle")}</GroupedHeader>
      <GroupedList>
        <GroupedRow
          label={t("commonInstructions.inheritedTitle")}
          sub={commonText ? commonText.slice(0, 80) : t("commonInstructions.empty")}
          chevron
          onPress={() => setShowCommon((v) => !v)}
        />
        {showCommon && commonText ? (
          <View style={styles.inheritedBody}>
            <Text variant="small" tone={skipValue ? "muted" : "ink2"}>
              {commonText}
            </Text>
          </View>
        ) : null}
        {showCommon && common.data?.canEdit ? (
          <GroupedRow
            label={t("commonInstructions.edit")}
            onPress={() =>
              sheet.open(<EditCommonSheet initial={common.data?.instructions ?? ""} onDone={sheet.close} />)
            }
          />
        ) : null}
        {group && groupText ? (
          <GroupedRow label={t("commonInstructions.groupTitle", { name: group.name })} sub={groupText} subLines={4} />
        ) : null}
        <GroupedRow
          label={t("commonInstructions.skipLabel")}
          labelLines={2}
          toggle={skipValue}
          hint={{
            name: t("common.about", { label: t("commonInstructions.skipLabel") }),
            text: t("commonInstructions.skipHint"),
          }}
          disabled={update.isPending}
          onPress={() => setSkipCommon(!skipValue)}
        />
      </GroupedList>
      <Gap />
      <GroupedHeader>{t("agentSetup.how.instructions")}</GroupedHeader>
      <TextArea
        value={value}
        onChangeText={setText}
        placeholder={t("newAgent.instructionsPlaceholder")}
        accessibilityLabel={t("simpleMode.agent.does")}
        limit={LIMIT}
        minHeight={220}
        scrollEnabled={false}
        editable={!update.isPending}
      />
      {/* A Doug template's text stays on the server (docs/adr/doug-0063-protected-house-material.md). */}
      {agent?.houseInstructions ? <GroupedFooter>{houseLine}</GroupedFooter> : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  inheritedBody: { paddingHorizontal: 14, paddingBottom: 12 },
});
