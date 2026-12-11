import { type AiLimit, useAiLimits, useChooseBackup } from "@talos/client";
import { aiLimitAccount, aiLimitWords, backupWay, changeAiAgent, shownAiLimits } from "@talos/client/lib/ai-limits";
import { errorText } from "@talos/client/lib/errors";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { STORED } from "@/lib/storage";
import { Button, IconButton, ProviderLogo, Text, textLineOf, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { useFontScale } from "@/ui/text-scale";
import { closedNotices, forgetClosedNotices, keepClosedNotices, useNoticeClosings } from "../shared/closed-notices";
import { useOrgId } from "../shared/hooks";
import { useSurface } from "../shared/parts";
import { openAgentAi } from "./AgentAiScreen";

/**
 * On Conversas, under the greeting with the other notices, as on the web (ADR doug-0003, addendum 2026-11-27): one
 * card per AI account of the person's at its plan's limit with agents stopped on it. "Sua conta Claude · Max chegou ao
 * limite até 18:00", who stopped, then "Trocar a IA" (the agent's AI, or the Painel de IA for several) and the backup:
 * "Usar … como backup" in one tap when they already have an account that could be, else Conectar uma IA. Closed, it
 * stays closed for that episode; it goes by itself when the account has room again.
 */
export function AiLimitNotices({ flush = false }: { flush?: boolean } = {}) {
  const orgId = useOrgId();
  const limits = useAiLimits(orgId);
  const alerts = limits.data?.alerts;
  useNoticeClosings();
  const live = (alerts ?? []).map((a) => a.id).join(",");
  useEffect(() => {
    if (alerts) forgetClosedNotices(STORED.aiLimitsDismissed, new Set(live ? live.split(",") : []));
  }, [alerts, live]);
  const dismiss = (a: AiLimit) =>
    keepClosedNotices(STORED.aiLimitsDismissed, [...closedNotices(STORED.aiLimitsDismissed), a.id]);
  const shown = shownAiLimits(alerts, closedNotices(STORED.aiLimitsDismissed));
  if (shown.length === 0) return null;
  return (
    <View style={[styles.list, flush ? styles.flush : null]}>
      {shown.map((a) => (
        <AiLimitNotice key={a.id} alert={a} orgId={orgId} onDismiss={() => dismiss(a)} />
      ))}
    </View>
  );
}

function AiLimitNotice({ alert: a, orgId, onDismiss }: { alert: AiLimit; orgId: string; onDismiss: () => void }) {
  const { t, i18n } = useTranslation();
  const surface = useSurface();
  const toast = useToast();
  const use = useChooseBackup(orgId);
  const words = aiLimitWords(t, i18n.language, a);
  const way = backupWay(a);
  const agentId = changeAiAgent(a);
  // The close's middle where the eye reads the title's first line, as the logo across from it.
  const fontScale = useFontScale();
  const line = textLineOf("subhead", fontScale);
  const closeTop = line.middle - CLOSE / 2;
  const logoTop = line.middle - LOGO / 2;
  const change = () => (agentId ? openAgentAi(agentId) : router.push("/ai-accounts" as never));
  const backup = a.backup;
  const useBackup = () => {
    if (!backup) return;
    use.mutate(
      { accountId: a.accountId, backupId: backup.accountId },
      {
        onSuccess: () => toast({ title: t("aiLimit.backupSet", { account: aiLimitAccount(backup) }) }),
        onError: (error) => toast({ title: errorText(t, error), icon: "x" }),
      },
    );
  };
  return (
    <View style={[styles.card, surface]}>
      <View style={styles.top}>
        <View
          style={styles.line}
          accessible
          accessibilityRole="summary"
          accessibilityLabel={`${words.title}. ${words.sub}`}
        >
          <View style={{ marginTop: logoTop }}>
            <ProviderLogo id={a.provider ?? a.kind} size="xs" />
          </View>
          <View style={styles.tx}>
            <Text variant="subhead" tone="ink" style={styles.bold}>
              {words.title}
            </Text>
            <Text variant="small" tone="muted">
              {words.sub}
            </Text>
          </View>
        </View>
        <View style={[styles.close, { marginTop: closeTop }]}>
          <IconButton icon="x" label={t("aiLimit.dismiss")} onPress={onDismiss} />
        </View>
      </View>
      {way === "use" && backup ? (
        <Button
          variant="primary"
          size="sm"
          wide
          label={t("aiLimit.useBackup", { account: aiLimitAccount(backup) })}
          loading={use.isPending}
          disabled={use.isPending}
          onPress={useBackup}
        />
      ) : way === "add" ? (
        <Button
          variant="primary"
          size="sm"
          wide
          label={t("aiLimit.addBackup")}
          onPress={() => router.push("/connect-ai" as never)}
        />
      ) : null}
      <Button variant={way ? "secondary" : "primary"} size="sm" wide label={t("aiLimit.change")} onPress={change} />
    </View>
  );
}

/** `IconButton`'s box and the logo's (`xs`). */
const CLOSE = 40;
const LOGO = 14;

const styles = StyleSheet.create({
  list: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8, gap: 10 },
  // Inside a sheet ("Hoje"), which has its own sides: none of the list's.
  flush: { paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0 },
  card: { borderRadius: 20, paddingHorizontal: 14, paddingVertical: 12, gap: 10 },
  top: { flexDirection: "row", alignItems: "flex-start", gap: 4 },
  line: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: 10 },
  tx: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  // The × stands as far from the card's edge as the logo across from it, and the buttons don't grow the card.
  close: { marginBottom: -8, marginRight: -12 },
});
