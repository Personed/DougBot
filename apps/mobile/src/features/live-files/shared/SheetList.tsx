import { type SheetPreview, type SheetTone, sheetList } from "@talos/live/spreadsheet";
import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Text, useTheme } from "@/ui";

/** Rows a message's card lists before "+ N rows" (the web's `LIST_ROWS`). */
const LIST_ROWS = 5;

/**
 * A spreadsheet on its message as the web draws it (`SheetListCover`): its rows read whole, never a grid drawn small.
 * Each row is its label (a short first column, in the tone its words read), its main words wrapping, and the rest of
 * its cells in a quiet line under them; the labels share one column, as wide as the widest.
 */
export const SheetList = memo(function SheetList({ preview }: { preview: SheetPreview }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const { hasLead, rows, more } = useMemo(() => sheetList(preview, LIST_ROWS), [preview]);
  const [lead, setLead] = useState(0);
  const tone = (which: SheetTone) =>
    which === "danger"
      ? { backgroundColor: `${c.danger}26`, color: c.danger }
      : which === "warn"
        ? { backgroundColor: c.warnSoft, color: c.warn }
        : { backgroundColor: c.plate, color: c.ink2 };
  return (
    <View style={styles.list}>
      {rows.map((row, i) => {
        const quiet = row.rest.filter(Boolean).join(" · ");
        const look = tone(row.leadTone);
        return (
          <View
            // biome-ignore lint/suspicious/noArrayIndexKey: the sheet's rows, in order.
            key={i}
            style={[styles.row, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.line }]}
          >
            {hasLead ? (
              <View style={{ minWidth: lead }}>
                {row.lead ? (
                  <View
                    onLayout={(e) => {
                      const w = Math.ceil(e.nativeEvent.layout.width);
                      setLead((was) => (w > was ? w : was));
                    }}
                    style={[styles.tag, { backgroundColor: look.backgroundColor }]}
                  >
                    <Text variant="caption" style={[styles.tagText, { color: look.color }]}>
                      {row.lead}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : null}
            <View style={styles.words}>
              <Text variant="footnote" style={[{ color: c.ink }, row.mainAlign === "r" && styles.right]}>
                {row.main}
              </Text>
              {quiet ? (
                <Text variant="caption" tone="faint">
                  {quiet}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
      {more.count > 0 ? (
        <Text variant="caption" tone="faint" style={styles.more}>
          {`${t("artifacts.moreRows", { count: more.count })}${more.atLeast ? "+" : ""}`}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  list: { paddingTop: 4, paddingBottom: 8 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  tag: { alignSelf: "flex-start", borderRadius: 999, paddingHorizontal: 8, marginTop: 1 },
  tagText: { fontWeight: "600" },
  words: { flex: 1, minWidth: 0, gap: 2 },
  right: { textAlign: "right" },
  more: { paddingHorizontal: 16, paddingTop: 4 },
});
