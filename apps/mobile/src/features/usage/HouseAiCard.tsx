import type { HouseAi } from "@talos/client";
import { useHouseAi, useSetHouseAi } from "@talos/client";
import { parseAmount } from "@talos/client/lib/text";
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, fieldText, Text, Toggle, useTheme, useToast } from "@/ui";
import { useErrorToast } from "../shared/hooks";
import { useOpenCredits } from "../wallet/hooks";
import { UsageCard } from "./parts";

/**
 * Uso: the house AI (docs/adr/doug-0047-house-ai.md), as the web's card in Configurações › Uso: the last stand-in of the
 * Doug and the WhatsApp agent when every AI of the workspace fails, paid in Doug Wallet's credits by the token (its "buy" opens the wallet, doug-0135 §9). Its switch
 * and monthly limit for who configures the workspace, its state for everyone; nothing where the server has none.
 */
export function HouseAiCard() {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const house = useHouseAi(orgId);
  const set = useSetHouseAi(orgId);
  const failed = useErrorToast();
  const openCredits = useOpenCredits();
  const view = house.data;
  if (!view?.available) return null;
  const on = (set.isPending ? set.variables?.on : undefined) ?? view.on;
  return (
    <UsageCard
      icon="sparkle"
      title={t("houseAi.title")}
      hint={{ name: t("common.about", { label: t("houseAi.title") }), text: t("houseAi.lead") }}
    >
      <View style={styles.stack}>
        {view.editable ? (
          <Toggle
            label={t("houseAi.on")}
            value={on}
            onChange={(next) => set.mutate({ on: next }, { onError: failed })}
          />
        ) : null}
        {on || !view.editable ? (
          <Text variant="small" tone={view.state === "empty" || view.state === "limit" ? "danger" : "muted"}>
            {view.on ? stateLine(t, view) : t("houseAi.lead")}
          </Text>
        ) : null}
        {view.on ? <MonthlyLimit view={view} /> : null}
        <Text variant="small" tone="muted">
          {t("houseAi.price")}
        </Text>
        {openCredits ? (
          <View style={styles.start}>
            <Button size="sm" variant="secondary" label={t("houseAi.buy")} onPress={openCredits} />
          </View>
        ) : null}
      </View>
    </UsageCard>
  );
}

function stateLine(t: TFunction, view: Pick<HouseAi, "state" | "balance">) {
  if (view.state === "empty") return t("houseAi.state.empty");
  if (view.state === "limit") return t("houseAi.state.limit");
  return view.balance === null ? t("houseAi.state.ready") : t("houseAi.state.balance", { balance: view.balance });
}

/** The month's limit in credits (empty: none but the wallet) and what it spent; saved by who configures. */
function MonthlyLimit({ view }: { view: HouseAi }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const set = useSetHouseAi(orgId);
  const toast = useToast();
  const failed = useErrorToast();
  const { colors: c, shadows } = useTheme();
  const saved = view.monthlyCredits;
  const [value, setValue] = useState(saved === null ? "" : String(saved));
  useEffect(() => setValue(saved === null ? "" : String(saved)), [saved]);
  const amount = value.trim() === "" ? null : Math.floor(parseAmount(value));
  const invalid = amount !== null && !(amount > 0);
  const dirty = !invalid && amount !== saved;
  const spent =
    saved === null
      ? t("houseAi.spentNoLimit", { spent: view.spentThisMonth })
      : t("houseAi.spent", { spent: view.spentThisMonth, limit: saved });
  return (
    <View style={styles.limit}>
      <Text variant="small" tone="ink2" style={styles.bold}>
        {t("houseAi.monthly")}
      </Text>
      <TextInput
        value={value}
        onChangeText={setValue}
        keyboardType="number-pad"
        editable={view.editable && !set.isPending}
        placeholder={t("houseAi.monthlyNone")}
        placeholderTextColor={c.muted}
        accessibilityLabel={t("houseAi.monthly")}
        style={[styles.input, { color: c.ink, backgroundColor: c.bg, boxShadow: `${shadows.e1}, ${shadows.top}` }]}
      />
      <Text variant="small" tone={invalid ? "danger" : "muted"}>
        {invalid ? t("agent.budgetInvalid") : spent}
      </Text>
      {view.editable ? (
        <View style={styles.start}>
          <Button
            size="sm"
            variant="primary"
            label={t("common.save")}
            disabled={!dirty || set.isPending}
            onPress={() =>
              set.mutate(
                { monthlyCredits: amount },
                { onSuccess: () => toast({ title: t("common.saved"), icon: "check" }), onError: failed },
              )
            }
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 10 },
  limit: { gap: 6 },
  bold: { fontWeight: "600" },
  input: { minHeight: 46, borderRadius: 13, paddingHorizontal: 14, paddingVertical: 10, ...fieldText("body") },
  start: { alignSelf: "flex-start", marginTop: 4 },
});
