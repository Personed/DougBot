import { dayLabel } from "@talos/client/lib/format";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native";
import Animated, { type SharedValue, useAnimatedReaction, useAnimatedStyle } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Glass, Text, useTheme } from "@/ui";

/** How long the floating date stays once the list stops (as the web's `DATE_PILL_IDLE_MS`). */
export const DATE_PILL_IDLE_MS = 1200;

/**
 * The day of the messages at the top of the list, floating at its top centre while the person scrolls (as WhatsApp
 * does): "Hoje", "Ontem", a weekday this week, else a date in the person's locale. `shown` fades it and lazy-mounts
 * `<Glass liquid>` only while `shown.value > 0.01` so `expo-glass-effect` stays unmounted at rest; the day lines in
 * the list say it to screen readers.
 */
export function DatePill({ day, shown, top }: { day: string | null; shown: SharedValue<number>; top: number }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const [mounted, setMounted] = useState(false);
  useAnimatedReaction(
    () => shown.value > 0.01,
    (visible, prev) => {
      if (visible !== (prev ?? false)) scheduleOnRN(setMounted, visible);
    },
  );
  const style = useAnimatedStyle(() => ({ opacity: shown.value }));
  if (!day || !mounted) return null;
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.dock, { top }, style]}
    >
      <Glass
        liquid
        interactive={false}
        intensity={55}
        opaque={colors.raised}
        style={[styles.pill, { borderColor: colors.line2 }]}
      >
        <Text variant="footnote" tone="muted" style={styles.text}>
          {dayLabel(t, i18n.language || "en", day)}
        </Text>
      </Glass>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  dock: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  pill: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth },
  text: { fontWeight: "600" },
});
