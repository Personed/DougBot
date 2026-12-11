import { PRESS_RIM } from "@talos/ui/motion/micro";
import { createContext, useContext } from "react";
import { StyleSheet } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle } from "react-native-reanimated";

/**
 * How far the press around a card is down (0 up … 1 down), from the nearest `PressScale`: a glass card inside one
 * brightens its rim as it is pressed (docs/adr/doug-0060-animations.md), with no change at the call sites.
 */
export const PressDepth = createContext<SharedValue<number> | null>(null);

/**
 * The bright rim a pressed glass card shows: a white border over its own, fading in with the press (opacity only, on
 * the UI thread). Nothing outside a `PressScale`.
 */
export function PressRim({ radius, scheme }: { radius: number; scheme: "light" | "dark" }) {
  const depth = useContext(PressDepth);
  const style = useAnimatedStyle(() => ({ opacity: depth ? depth.value * PRESS_RIM : 0 }));
  if (!depth) return null;
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        {
          borderRadius: radius,
          borderWidth: scheme === "dark" ? 1 : 1.5,
          borderColor: scheme === "dark" ? "rgba(255, 255, 255, 0.55)" : "rgba(255, 255, 255, 0.95)",
        },
        style,
      ]}
    />
  );
}
