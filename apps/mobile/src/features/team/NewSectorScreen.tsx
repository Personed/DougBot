import { useAgentGroupAction } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { FIELD_LIMITS } from "@talos/client/lib/field-limits";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput } from "react-native";
import { GroupedField, GroupedHeader, GroupedList, useFieldText, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { Gap, SettingsPage } from "../settings/parts";
import { useColors, useOrgId } from "../shared/hooks";
import { successHaptic } from "../shared/parts";
import { overLimit, TextArea } from "../shared/TextArea";

/** The web's name field (the server takes up to this many characters). */
const NAME_MAX = 80;
const GROUP_LIMIT = { max: FIELD_LIMITS.groupInstructions };

/** The first setor from the phone: its name and optional standing instructions. */
export function NewSectorScreen() {
  const { t } = useTranslation();
  const c = useColors();
  const words = useFieldText("body");
  const toast = useToast();
  const action = useAgentGroupAction(useOrgId());
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const tooLong = overLimit(instructions, GROUP_LIMIT);
  const save = () => {
    if (!name.trim() || tooLong || action.isPending) return;
    action.mutate(
      { type: "create", name: name.trim(), instructions: instructions.trim() || undefined },
      {
        onSuccess: () => {
          successHaptic();
          router.back();
        },
        onError: (e) => toast({ title: errorText(t, e), icon: "x" }),
      },
    );
  };
  return (
    <SettingsPage
      title={t("agentGroups.newGroup")}
      action={{ label: t("agentGroups.create"), onPress: save, disabled: action.isPending || !name.trim() || tooLong }}
    >
      <Gap />
      <GroupedList>
        <GroupedField label={t("agentGroups.nameLabel")}>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={t("agentGroups.namePlaceholder")}
            placeholderTextColor={c.faint}
            maxLength={NAME_MAX}
            editable={!action.isPending}
            autoFocus
            autoCapitalize="words"
            returnKeyType="done"
            onSubmitEditing={save}
            style={[styles.input, words, { color: c.ink }]}
          />
        </GroupedField>
      </GroupedList>
      <Gap />
      <GroupedHeader>{t("agentGroups.instructionsLabel")}</GroupedHeader>
      <TextArea
        value={instructions}
        onChangeText={setInstructions}
        limit={GROUP_LIMIT}
        placeholder={t("agentGroups.instructionsPlaceholder")}
        minHeight={120}
        editable={!action.isPending}
      />
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  input: { flex: 1, paddingVertical: 12, paddingHorizontal: 0 },
});
