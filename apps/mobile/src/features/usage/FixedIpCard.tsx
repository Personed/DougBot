import type { FixedIp } from "@talos/client";
import { useFixedIp, useSetFixedIp } from "@talos/client";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, Text, Toggle } from "@/ui";
import { useErrorToast } from "../shared/hooks";
import { useOpenCredits } from "../wallet/hooks";
import { UsageCard } from "./parts";

/**
 * Uso: the fixed Brazilian IP (docs/adr/doug-0075-ip-fixo.md), as the web's card in Configurações › Uso: a residential
 * address the agents' web traffic leaves through when nobody's computer lends its internet, R$ 5 a month in credits.
 * Its switch for who configures the workspace, its state for everyone; nothing where the server has none.
 */
export function FixedIpCard() {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const fixed = useFixedIp(orgId);
  const set = useSetFixedIp(orgId);
  const failed = useErrorToast();
  const openCredits = useOpenCredits();
  const view = fixed.data;
  if (!view?.available) return null;
  const on = (set.isPending ? set.variables : undefined) ?? view.on;
  const stuck = view.on && view.status !== "on";
  return (
    <UsageCard
      icon="globe"
      title={t("fixedIp.title")}
      hint={{ name: t("common.about", { label: t("fixedIp.title") }), text: t("fixedIp.lead") }}
    >
      <View style={styles.stack}>
        {view.editable ? (
          <Toggle label={t("fixedIp.on")} value={on} onChange={(next) => set.mutate(next, { onError: failed })} />
        ) : null}
        {view.on ? (
          <Text variant="small" tone={stuck ? "danger" : "muted"}>
            {statusLine(t, view, i18n.language)}
          </Text>
        ) : null}
        <Text variant="small" tone="muted">
          {t("fixedIp.price")}
        </Text>
        {openCredits || (stuck && view.editable) ? (
          <View style={styles.actions}>
            {openCredits ? (
              <Button size="sm" variant="secondary" label={t("fixedIp.buy")} onPress={openCredits} />
            ) : null}
            {stuck && view.editable ? (
              <Button
                size="sm"
                variant="primary"
                label={t("fixedIp.retry")}
                disabled={set.isPending}
                onPress={() => set.mutate(true, { onError: failed })}
              />
            ) : null}
          </View>
        ) : null}
      </View>
    </UsageCard>
  );
}

function statusLine(t: TFunction, view: FixedIp, language: string) {
  if (view.status === "no_credit") return t("fixedIp.state.noCredit");
  if (view.status === "none_available") return t("fixedIp.state.noneAvailable");
  if (view.status === "off") return t("fixedIp.state.off");
  if (!view.renewsAt) return t("fixedIp.state.onNoDate");
  return t("fixedIp.state.on", { date: new Date(view.renewsAt).toLocaleDateString(language) });
}

const styles = StyleSheet.create({
  stack: { gap: 10 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 },
});
