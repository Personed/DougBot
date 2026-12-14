import type { DougTeamUnavailable } from "@talos/client";
import { dougUnavailableKey, dougUnavailableTitleKey } from "@talos/client/lib/team-plan";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, Text, weights } from "@/ui";
import { useColors } from "../shared/hooks";

/**
 * The Doug team on a server that should offer it and can't for now
 * (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): its card where the team would be, not to be picked,
 * saying why and with a way to try again. Never left out in silence, nor another team in its place.
 */
export function DougUnavailable({
  unavailable,
  asking,
  onRetry,
}: {
  unavailable: DougTeamUnavailable;
  asking: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  return (
    <View style={[styles.card, { borderColor: c.line2, backgroundColor: c.sunken }]}>
      <Text variant="subhead" tone="ink" style={styles.title}>
        {t(dougUnavailableTitleKey(unavailable))}
      </Text>
      <Text variant="small" tone="muted" accessibilityRole="alert">
        {t(dougUnavailableKey(unavailable))}
      </Text>
      <Button variant="secondary" wide label={t("common.retry")} loading={asking} onPress={onRetry} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 8 },
  title: { fontWeight: weights.semibold },
});
