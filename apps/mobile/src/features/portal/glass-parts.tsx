import { memo } from "react";
import { Pressable, Text as RNText, ScrollView, StyleSheet, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { DB_FONTES } from "@/brand/tokens";
import { haptics, useTheme } from "@/ui";
import { GlassFill } from "@/ui/GlassFill";
import { glassInk, glassLook } from "@/ui/glass-look";
import { SCREEN_X } from "@/ui/rhythm";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";

/**
 * Small pieces the redesign's portal, board and Revisão share (docs/adr/doug-0057-redesign-vidro-celular.md): the filter chips
 * (`.chip`, the chosen one in green), the segmented switch (`.vt`), and the progress ring of a client. Static views,
 * no blur: they sit in scrolling lists.
 */

export interface GlassChipItem {
  key: string;
  label: string;
  count?: number;
}

/** A row of chips that scrolls sideways when it doesn't fit: the chosen one green (glass in light), the rest clear. */
export function GlassChips({
  items,
  value,
  onChange,
}: {
  items: readonly GlassChipItem[];
  value: string;
  onChange: (key: string) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.chips}
      accessibilityRole="tablist"
    >
      {items.map((item) => (
        <GlassChip key={item.key} item={item} on={item.key === value} onPress={onChange} />
      ))}
    </ScrollView>
  );
}

const GlassChip = memo(function GlassChip({
  item,
  on,
  onPress,
}: {
  item: GlassChipItem;
  on: boolean;
  onPress: (key: string) => void;
}) {
  const { scheme } = useTheme();
  const look = glassLook(scheme, on ? "green" : "clear");
  const ink = glassInk(scheme);
  const label = item.count ? `${item.label} · ${item.count}` : item.label;
  return (
    <Pressable
      onPress={() => {
        if (on) return;
        haptics.selection();
        onPress(item.key);
      }}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
      accessibilityLabel={label}
      hitSlop={{ top: 7, bottom: 7 }}
      style={[styles.chip, { ...look.rim, borderWidth: look.rimWidth }]}
    >
      <GlassFill look={look} />
      <RNText
        maxFontSizeMultiplier={CHROME_MAX_SCALE}
        style={[styles.chipWord, { color: on ? look.ink : ink.ink2 }, on ? styles.chipOn : null]}
      >
        {label}
      </RNText>
    </Pressable>
  );
});

/** Two or three choices on one glass plate (`.vt`): the chosen one lifted in clear glass. */
export function GlassSegment<K extends string>({
  items,
  value,
  onChange,
}: {
  items: readonly { key: K; label: string }[];
  value: K | null;
  onChange: (key: K) => void;
}) {
  const { scheme } = useTheme();
  const plate = glassLook(scheme, "card");
  const chosen = glassLook(scheme, "clear");
  const ink = glassInk(scheme);
  return (
    <View style={[styles.segment, { ...plate.rim, borderWidth: plate.rimWidth }]} accessibilityRole="tablist">
      <GlassFill look={plate} />
      {items.map((item) => {
        const on = item.key === value;
        return (
          <Pressable
            key={item.key}
            onPress={() => {
              if (on) return;
              haptics.selection();
              onChange(item.key);
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={item.label}
            hitSlop={{ top: 6, bottom: 6 }}
            style={[styles.segItem, on ? { ...chosen.rim, borderWidth: chosen.rimWidth } : styles.segOff]}
          >
            {on ? <GlassFill look={chosen} /> : null}
            <RNText
              numberOfLines={1}
              maxFontSizeMultiplier={CHROME_MAX_SCALE}
              style={[styles.segWord, { color: on ? ink.ink : ink.ink2 }]}
            >
              {item.label}
            </RNText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A client's progress: its approved share as a lime arc round a faint track, the percent inside. */
export const ProgressRing = memo(function ProgressRing({ share, size = 46 }: { share: number; size?: number }) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  // The mock's `.ring2`: a 3.5 stroke on a radius 4 inside the box, so "100%" sits clear of the arc.
  const stroke = 3.5;
  const r = size / 2 - 4;
  const length = 2 * Math.PI * r;
  const pct = Math.round(Math.min(1, Math.max(0, share)) * 100);
  const full = pct >= 100;
  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no">
      <Svg width={size} height={size}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={scheme === "dark" ? "rgba(255, 255, 255, 0.08)" : "rgba(13, 14, 12, 0.08)"}
          strokeWidth={stroke}
          fill="none"
        />
        {pct > 0 ? (
          <Circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            stroke={scheme === "dark" ? "#D97706" : "#d8a100"}
            strokeWidth={stroke}
            strokeLinecap="round"
            fill="none"
            strokeDasharray={`${(length * pct) / 100} ${length}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
            opacity={full ? 1 : 0.95}
          />
        ) : null}
      </Svg>
      <View style={[StyleSheet.absoluteFill, styles.ringWords]}>
        <RNText maxFontSizeMultiplier={1.1} style={[styles.ringWord, { color: ink.ink }]}>{`${pct}%`}</RNText>
      </View>
    </View>
  );
});

/** A section's small heading (`.lbl`): spaced capitals, quiet. */
export function GlassLabel({ children, inset = 0 }: { children: string; inset?: number }) {
  const { scheme } = useTheme();
  // Every label starts 22 from the screen's edge: inside a column already padded by `inset`, only the rest.
  return (
    <RNText
      accessibilityRole="header"
      style={[styles.label, { paddingHorizontal: 22 - inset, color: glassInk(scheme).ink3 }]}
    >
      {children.toLocaleUpperCase()}
    </RNText>
  );
}

const styles = StyleSheet.create({
  chips: { gap: 6, paddingHorizontal: SCREEN_X, paddingBottom: 12 },
  chip: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, overflow: "hidden" },
  chipWord: { fontFamily: DB_FONTES.texto400, fontSize: 12, lineHeight: 16 },
  chipOn: { fontFamily: DB_FONTES.texto600 },
  segment: { flexDirection: "row", borderRadius: 12, padding: 3, overflow: "hidden" },
  segItem: { borderRadius: 9, paddingHorizontal: 11, paddingVertical: 6, overflow: "hidden" },
  segOff: { borderWidth: 1, borderColor: "transparent" },
  segWord: { fontFamily: DB_FONTES.texto500, fontSize: 12.5, lineHeight: 16 },
  ringWords: { alignItems: "center", justifyContent: "center" },
  ringWord: { fontFamily: DB_FONTES.titulo500, fontSize: 12 },
  label: {
    fontFamily: DB_FONTES.texto500,
    fontSize: 10.5,
    letterSpacing: 1.5,
    paddingHorizontal: 22,
    paddingTop: 14,
    paddingBottom: 8,
  },
});
