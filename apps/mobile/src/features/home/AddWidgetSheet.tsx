import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text as RNText, StyleSheet, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { haptics, Icon, type IconName, Sheet, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk } from "@/ui/glass-look";
import { HOME_WIDGETS, type HomeWidget, toggleWidget } from "./widgets";

/** Each widget's mark in the sheet: the redesign's own (`.opt .oi`), Tarefas and Rotinas as Ferramentas draws them. */
const ICON: Record<HomeWidget, IconName> = {
  decisions: "checkc",
  changes: "chat",
  working: "grid",
  agenda: "calendar",
  portal: "home",
  review: "review",
  deliveries: "spark",
  aiUsage: "coin",
  whatsapp: "bubble",
  tasks: "issue",
  routines: "repeat",
};

/** The sheet's height as the redesign draws it (`.addsheet`): the rows past it are a scroll away. */
const SHEET_H = 420;
/** Between two options, across and down (`.gr`'s gap). */
const GAP = 10;

/**
 * "+ Widget" (rule 11): every widget this workspace can show, three to a row, the ones on the row marked with the lime
 * ring and a check; a tap puts one in (at the end) or takes it out. On the kit's sheet, one of the blurred layers, as
 * tall as the redesign's: with more widgets than it shows, the last row is cut by its foot and the rest scroll up.
 */
export function AddWidgetSheet({
  open,
  onClose,
  chosen,
  available,
  onChange,
}: {
  open: boolean;
  onClose: () => void;
  chosen: readonly HomeWidget[];
  available: ReadonlySet<HomeWidget>;
  onChange: (next: HomeWidget[]) => void;
}) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const all = HOME_WIDGETS.filter((w) => available.has(w));
  // Three to a row, a last row of one or two included (the grid's own columns, `.gr`).
  const [gridW, setGridW] = useState(0);
  const width = gridW > 0 ? Math.floor((gridW - 2 * GAP) / 3) : undefined;
  return (
    <Sheet open={open} onClose={onClose} maxHeight={SHEET_H}>
      <View style={styles.head}>
        <RNText style={[styles.title, { color: ink.ink }]}>{t("mobile.vidro.home.addTitle")}</RNText>
        <RNText numberOfLines={1} style={[styles.hint, { color: ink.ink3 }]}>
          {t("mobile.vidro.home.addHint")}
        </RNText>
      </View>
      <View style={styles.grid} onLayout={(e) => setGridW(e.nativeEvent.layout.width)}>
        {all.map((id) => (
          <Option
            key={id}
            id={id}
            width={width}
            on={chosen.includes(id)}
            name={t(`mobile.vidro.home.w.${id}`)}
            line={t(`mobile.vidro.home.sub.${id}`)}
            onPress={() => {
              haptics.selection();
              onChange(toggleWidget(chosen, id));
            }}
          />
        ))}
      </View>
    </Sheet>
  );
}

const Option = memo(function Option({
  id,
  width,
  on,
  name,
  line,
  onPress,
}: {
  id: HomeWidget;
  /** A third of the grid less its gaps, once the grid is measured. */
  width: number | undefined;
  on: boolean;
  name: string;
  line: string;
  onPress: () => void;
}) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      accessibilityLabel={`${name}, ${line}`}
      style={width ? { width } : styles.cell}
    >
      <GlassCard
        radius={18}
        style={[styles.option, on ? chosenRim(scheme === "dark" ? CHOSEN_DARK : CHOSEN_LIGHT) : null]}
      >
        <GlassCard kind="clear" radius={10} style={styles.tile}>
          <Icon name={ICON[id]} size={16} color={ink.ink} />
        </GlassCard>
        <RNText numberOfLines={2} style={[styles.name, { color: ink.ink }]}>
          {name}
        </RNText>
        <RNText numberOfLines={2} style={[styles.line, { color: ink.ink3 }]}>
          {line}
        </RNText>
        {on ? (
          <View style={styles.check}>
            <Icon name="check" size={11} color="#0A0A0A" />
          </View>
        ) : null}
      </GlassCard>
    </Pressable>
  );
});

/**
 * A chosen widget's lime rim (`.opt.chosen`), on every side: the glass's own rim is per side, so one border color
 * alone never showed over it.
 */
const CHOSEN_DARK = "rgba(217, 119, 6, 0.7)";
const CHOSEN_LIGHT = "#B45309";
const chosenRim = (color: string) => ({
  borderWidth: 1.5,
  borderTopColor: color,
  borderRightColor: color,
  borderBottomColor: color,
  borderLeftColor: color,
});

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "baseline", gap: 8, marginBottom: 12 },
  title: { fontFamily: DB_FONTES.titulo800, fontSize: 18, letterSpacing: -0.4 },
  // Capitals drawn by the style, never by changing the translated words (ADR 0122).
  hint: {
    marginLeft: "auto",
    flexShrink: 1,
    fontFamily: DB_FONTES.texto500,
    fontSize: 10,
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
  // Before the grid is measured: about a third.
  cell: { width: "31%" },
  option: { minHeight: 104, paddingVertical: 12, paddingHorizontal: 10, gap: 8 },
  tile: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  name: { fontFamily: DB_FONTES.texto600, fontSize: 12, lineHeight: 16 },
  line: { fontFamily: DB_FONTES.texto400, fontSize: 10.5, lineHeight: 14, marginTop: -6 },
  check: {
    position: "absolute",
    right: 8,
    top: 8,
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: "#D97706",
    alignItems: "center",
    justifyContent: "center",
  },
});
