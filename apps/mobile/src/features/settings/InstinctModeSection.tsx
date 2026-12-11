import { useInstinctMode, useSetInstinctMode } from "@talos/client";
import { centsOf, reaisOf } from "@talos/client/lib/instinct";
import { can } from "@talos/client/lib/permissions";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput } from "react-native";
import { useOrg } from "@/providers/org";
import { fieldText, GroupedField, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, useToast } from "@/ui";
import { useColors } from "../shared/hooks";
import { Gap } from "./parts";

/**
 * Geral: instinct mode (docs/adr/doug-0080-instinct-mode.md), the web's card in Configurações › Geral on the phone. The
 * switch, on by default, and the most one purchase may cost with no card; read by who configures the workspace,
 * changed by owners and administrators.
 */
export function InstinctModeSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const c = useColors();
  const { orgId, org } = useOrg();
  const view = useInstinctMode(orgId, org ? can(org, "configure") : false).data;
  const set = useSetInstinctMode(orgId);
  const saved = view ? reaisOf(view.purchaseLimitCents) : "";
  const [limit, setLimit] = useState("");
  useEffect(() => setLimit(saved), [saved]);
  if (!view) return null;
  const failed = () => toast({ title: t("instinct.failed"), icon: "x" });
  const on = (set.isPending ? set.variables?.on : undefined) ?? view.on;
  const flushLimit = () => {
    if (limit.trim() === saved) return;
    const cents = centsOf(limit);
    if (cents === undefined) {
      setLimit(saved);
      failed();
      return;
    }
    set.mutate({ purchaseLimitCents: cents }, { onError: failed });
  };
  const title = t("instinct.title");
  return (
    <>
      <Gap />
      <GroupedHeader hint={{ name: t("common.about", { label: title }), text: t("instinct.help") }}>
        {title}
      </GroupedHeader>
      <GroupedList>
        <GroupedRow
          icon="bolt"
          label={t("instinct.switch")}
          labelLines={0}
          toggle={on}
          disabled={!view.canEdit || set.isPending}
          hint={{ name: t("common.about", { label: t("instinct.switch") }), text: t("instinct.switchHelp") }}
          onPress={() => set.mutate({ on: !on }, { onError: failed })}
        />
        <GroupedField
          stacked
          label={t("instinct.purchaseLimit")}
          hint={{
            name: t("common.about", { label: t("instinct.purchaseLimit") }),
            text: t("instinct.purchaseLimitHelp"),
          }}
        >
          <TextInput
            value={limit}
            onChangeText={setLimit}
            onBlur={flushLimit}
            onSubmitEditing={flushLimit}
            editable={view.canEdit && !set.isPending}
            keyboardType="decimal-pad"
            returnKeyType="done"
            placeholder={t("instinct.purchaseLimitOff")}
            placeholderTextColor={c.faint}
            accessibilityLabel={t("instinct.purchaseLimit")}
            style={[fieldText("callout"), styles.input, { color: c.ink }]}
          />
        </GroupedField>
      </GroupedList>
      {view.canEdit ? null : <GroupedFooter>{t("instinct.adminsOnly")}</GroupedFooter>}
    </>
  );
}

const styles = StyleSheet.create({
  input: { paddingVertical: 4, paddingHorizontal: 0 },
});
