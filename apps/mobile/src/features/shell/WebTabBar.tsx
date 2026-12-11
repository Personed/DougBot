import type { BottomTabBarProps } from "expo-router/tabs";
import { useEffect, useState } from "react";
import { type LayoutChangeEvent, Platform, Pressable, Text as RNText, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { DB_FONTES } from "@/brand/tokens";
import { TAB_BADGE } from "@/lib/nav";
import { useReducedMotion, useTheme } from "@/ui";
import { TabGlyphSvg } from "@/ui/TabGlyphSvg";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import {
  type ResolvedPlace,
  TAB_INDICATOR,
  TAB_LIME,
  WEB_TAB_BAR_HEIGHT,
  WEB_TAB_BAR_SIDE_INSET,
  webTabBarBottom,
} from "./places";

export interface WebTabBarProps extends BottomTabBarProps {
  tabs: readonly ResolvedPlace[];
}

const PILL_PAD_X = 5;
const PILL_GAP = 2;
const LENS_SPRING = { damping: 20, stiffness: 240, mass: 1 } as const;

/**
 * Floating translucent bottom tab bar for the phone app's web build (react-native-web / screen harness).
 * Imitates iOS 26's floating glass tab pill with a spring-gliding Vidro Lima refractive active lens at the
 * bottom of the screen, respecting the bottom safe area while reusing shared routes, icons, labels and badges.
 */
export function WebTabBar({ state, emitter, navigateToTab, insets, tabs }: WebTabBarProps) {
  const { scheme, colors } = useTheme();
  const reduced = useReducedMotion();
  const lime = TAB_LIME[scheme];
  const indicator = TAB_INDICATOR[scheme];
  const dark = scheme === "dark";
  const bottom = webTabBarBottom(insets.bottom);
  const badgeRing = dark ? "rgba(24, 26, 25, 0.92)" : "rgba(250, 251, 249, 0.95)";

  const [pillWidth, setPillWidth] = useState(0);
  const activeRouteName = state.routes[state.index]?.name;
  const activeSlot = Math.max(
    0,
    tabs.findIndex((tab) => tab.route === activeRouteName),
  );
  const count = Math.max(1, tabs.length);
  const innerWidth = Math.max(0, pillWidth - PILL_PAD_X * 2 - PILL_GAP * (count - 1));
  const slotWidth = innerWidth / count;
  const targetX = activeSlot * (slotWidth + PILL_GAP);

  const lensX = useSharedValue(targetX);
  useEffect(() => {
    if (pillWidth <= 0) return;
    lensX.value = reduced ? targetX : withSpring(targetX, LENS_SPRING);
  }, [targetX, pillWidth, reduced, lensX]);

  const lensStyle = useAnimatedStyle(() => ({
    opacity: slotWidth > 0 ? 1 : 0,
    width: slotWidth,
    transform: [{ translateX: lensX.value }],
  }));

  const onPillLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (Number.isFinite(w) && w > 0 && Math.abs(w - pillWidth) > 0.5) setPillWidth(w);
  };

  return (
    <View pointerEvents="box-none" style={[styles.wrap, { paddingBottom: bottom }]}>
      <View
        onLayout={onPillLayout}
        accessibilityRole="tablist"
        style={[styles.pill, dark ? styles.pillDark : styles.pillLight, WEB_GLASS_STYLE]}
      >
        {slotWidth > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.lens,
              {
                backgroundColor: indicator,
                borderTopColor: dark ? "rgba(255, 200, 99, 0.34)" : "rgba(190, 160, 0, 0.28)",
                borderColor: dark ? "rgba(217, 119, 6, 0.16)" : "rgba(217, 119, 6, 0.14)",
              },
              lensStyle,
            ]}
          />
        ) : null}
        {tabs.map((tab) => {
          const routeIndex = state.routes.findIndex((r) => r.name === tab.route);
          const route = routeIndex >= 0 ? state.routes[routeIndex] : undefined;
          const focused = routeIndex === state.index;
          const onPress = () => {
            if (!route) return;
            const event = emitter.emit({
              type: "tabPress",
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event.defaultPrevented) {
              navigateToTab(route.key);
            }
          };
          return (
            <Pressable
              key={tab.route}
              onPress={onPress}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              aria-selected={focused}
              accessibilityLabel={tab.a11y ? `${tab.label}, ${tab.a11y}` : tab.label}
              style={({ pressed }) => [
                styles.item,
                focused && slotWidth <= 0 ? { backgroundColor: indicator } : null,
                pressed ? styles.pressed : null,
              ]}
            >
              <View style={styles.iconBox}>
                <TabGlyphSvg glyph={tab.glyph} selected={focused} color={focused ? lime : colors.faint} size={22} />
                {tab.badge ? (
                  <View style={[styles.badge, { backgroundColor: TAB_BADGE.background, borderColor: badgeRing }]}>
                    <RNText
                      numberOfLines={1}
                      maxFontSizeMultiplier={CHROME_MAX_SCALE}
                      style={[styles.badgeText, { color: TAB_BADGE.text }]}
                    >
                      {tab.badge}
                    </RNText>
                  </View>
                ) : null}
              </View>
              <RNText
                numberOfLines={1}
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={[
                  styles.label,
                  focused ? styles.labelSelected : null,
                  { color: focused ? colors.ink : colors.faint },
                ]}
              >
                {tab.label}
              </RNText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const WEB_GLASS_STYLE =
  Platform.OS === "web"
    ? ({
        backdropFilter: "blur(24px) saturate(180%)",
        WebkitBackdropFilter: "blur(24px) saturate(180%)",
      } as object)
    : null;

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: WEB_TAB_BAR_SIDE_INSET,
    alignItems: "center",
  },
  pill: {
    width: "100%",
    maxWidth: 440,
    height: WEB_TAB_BAR_HEIGHT,
    borderRadius: WEB_TAB_BAR_HEIGHT / 2,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 5,
    paddingVertical: 4,
    gap: 2,
  },
  pillDark: {
    backgroundColor: "rgba(24, 26, 25, 0.76)",
    borderColor: "rgba(255, 255, 255, 0.14)",
    ...(Platform.OS === "web"
      ? ({ boxShadow: "0 10px 30px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.10)" } as object)
      : null),
  },
  pillLight: {
    backgroundColor: "rgba(250, 251, 249, 0.82)",
    borderColor: "rgba(13, 14, 12, 0.10)",
    ...(Platform.OS === "web"
      ? ({ boxShadow: "0 8px 24px rgba(13, 14, 12, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.90)" } as object)
      : null),
  },
  item: {
    flex: 1,
    minWidth: 0,
    height: "100%",
    borderRadius: (WEB_TAB_BAR_HEIGHT - 8) / 2,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 2,
    gap: 2,
  },
  lens: {
    position: "absolute",
    left: PILL_PAD_X,
    top: 4,
    bottom: 4,
    borderRadius: (WEB_TAB_BAR_HEIGHT - 8) / 2,
    borderWidth: 1,
  },
  pressed: {
    opacity: 0.78,
  },
  iconBox: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    position: "absolute",
    top: -4,
    right: -10,
    minWidth: 17,
    height: 17,
    borderRadius: 9,
    borderWidth: 1.5,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontFamily: DB_FONTES.titulo700,
    fontSize: 10,
    lineHeight: 12,
    textAlign: "center",
  },
  label: {
    fontFamily: DB_FONTES.texto500,
    fontSize: 10,
    lineHeight: 12,
    letterSpacing: -0.15,
    textAlign: "center",
  },
  labelSelected: {
    fontFamily: DB_FONTES.titulo700,
  },
});
