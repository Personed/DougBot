import { type CardMailRow, cardMailKey } from "@talos/client/lib/action-cards";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { ACT_LINE, Button, LineIcon, Text, useToast } from "@/ui";
import { useColors } from "../shared/hooks";
import { copyText, successHaptic } from "../shared/parts";

/**
 * Under an applied card, each address whose email didn't go (or never will, on a server that sends none): said in its
 * words, with Copy link for whoever may invite, as on the web.
 */
export function CardMail({ rows }: { rows: CardMailRow[] }) {
  const { t } = useTranslation();
  const c = useColors();
  const toast = useToast();
  const copy = async (url: string) => {
    if (!(await copyText(url))) return;
    successHaptic();
    toast({ title: t("common.copied"), icon: "check" });
  };
  return (
    <View style={styles.rows}>
      {rows.map((row) => {
        const tone = row.state === "failed" ? c.danger : c.ink2;
        return (
          <View key={row.email} style={styles.row}>
            <LineIcon variant="footnote" name={row.state === "sending" ? "clock" : "info"} size={14} color={tone} />
            <View style={[ACT_LINE.row, styles.line]}>
              <Text variant="footnote" style={[ACT_LINE.text, { color: tone }]}>
                {t(cardMailKey(row.state), { email: row.email })}
              </Text>
              {row.url ? (
                <Button
                  variant="secondary"
                  size="card"
                  icon="copy"
                  label={t("members.copyLink")}
                  onPress={() => void copy(row.url ?? "")}
                />
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  rows: { gap: 8 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  line: { flex: 1, minWidth: 0, gap: 8 },
});
