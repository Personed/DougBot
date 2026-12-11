import { Pressable, StyleSheet, Switch, View } from "react-native";
import { haptics } from "./haptics";
import { Text } from "./Text";
import { useTheme } from "./theme";

export interface ToggleProps {
  value: boolean;
  onChange: (value: boolean) => void;
  /** Shown on the left of the switch (and read by screen readers). */
  label: string;
}

/** A switch in a row with its label: the whole row toggles it. */
export function Toggle({ value, onChange, label }: ToggleProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={() => {
        haptics.selection();
        onChange(!value);
      }}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      style={({ pressed }) => [styles.row, pressed ? { backgroundColor: colors.sunken } : null]}
    >
      <Text variant="body" style={{ flex: 1 }}>
        {label}
      </Text>
      <ToggleSwitch value={value} />
    </Pressable>
  );
}

/** The brand's lime, the switch's track when on (the system draws the rest: knob, motion, haptics' feel). */
const ON = "#f5af16";

/**
 * Only the switch, for rows that bring their own press and label (a sheet action with an icon and a hint): the
 * system's own (UISwitch on iOS, Material's on Android; docs/adr/doug-0070-native-chrome.md, addendum 2026-12-07),
 * shown and moved by the system, the row taking the touch. The row carries `accessibilityRole="switch"` and the
 * checked state, so the switch itself stays out of a screen reader's way.
 */
export function ToggleSwitch({ value }: { value: boolean }) {
  const { scheme } = useTheme();
  const off = scheme === "dark" ? "rgba(255, 255, 255, 0.16)" : "rgba(13, 14, 12, 0.12)";
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Switch value={value} trackColor={{ false: off, true: ON }} ios_backgroundColor={off} thumbColor="#FFFFFF" />
    </View>
  );
}

const styles = StyleSheet.create({
  // A grouped row's 50 pt: 22 of text and 14 above and under it.
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14, paddingHorizontal: 14 },
});
