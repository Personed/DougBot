import { useAiAccounts, usePlanUsage } from "@talos/client";
import { groupUsageAccounts } from "@talos/client/lib/plan-usage";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Svg, { Circle, G } from "react-native-svg";
import { useOrg } from "@/providers/org";
import { Glass, ICON_BUTTON_SIZE, ProviderLogo, usePlateEdge, useTheme } from "@/ui";
import { glassInk } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { PressScale } from "@/ui/PressScale";
import {
  ringStrokeDashoffset,
  ringToneColor,
  selectHeaderUsage,
  USAGE_RING_GEOMETRY,
  USAGE_RING_HIT_SLOP,
  usageRingWords,
} from "./usage-ring";

const BOX = ICON_BUTTON_SIZE;
const CENTER = BOX / 2;
const OUTER_R = USAGE_RING_GEOMETRY.outerR;
const INNER_R = USAGE_RING_GEOMETRY.innerR;

/**
 * Compact 40x40 concentric AI-usage ring in the top-right header bar showing the tightest active plan's primary +
 * secondary windows around its provider mark. Tapping opens its glance as a sheet (`UsageSheet`; the owner, 4 December
 * 2026), whose "Ver tudo" leads to `/usage`. Renders nothing when no plan accounts exist.
 */
export function HeaderUsageRing() {
  const { orgId } = useOrg();
  if (!orgId) return null;
  return <HeaderUsageRingInner orgId={orgId} />;
}

function HeaderUsageRingInner({ orgId }: { orgId: string }) {
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const edge = usePlateEdge();
  const ink = glassInk(scheme);
  const w = usageRingWords(i18n.language);

  const usage = usePlanUsage(orgId);
  const mine = useAiAccounts(orgId);

  const summary = useMemo(() => {
    if (!usage.data?.accounts.length) return null;
    const grouped = groupUsageAccounts(usage.data.accounts, mine.data);
    return selectHeaderUsage(grouped);
  }, [usage.data, mine.data]);

  if (!summary) return null;

  const tone = ringToneColor(summary.level, scheme);
  const trackColor = scheme === "dark" ? "rgba(255, 255, 255, 0.12)" : "rgba(13, 14, 12, 0.11)";
  const outer = ringStrokeDashoffset(summary.outerPercent, OUTER_R);
  const inner = summary.innerPercent !== null ? ringStrokeDashoffset(summary.innerPercent, INNER_R) : null;

  return (
    <PressScale
      to={0.9}
      onPress={() => router.push("/usage-sheet")}
      accessibilityRole="button"
      accessibilityLabel={w.a11y(summary.brand, Math.round(summary.outerPercent))}
      hitSlop={USAGE_RING_HIT_SLOP}
      style={styles.button}
      contentStyle={styles.buttonIn}
    >
      <Glass liquid intensity={40} style={[styles.plate, edge]}>
        <View style={[StyleSheet.absoluteFill, styles.ringLayer]} pointerEvents="none">
          <Svg width={BOX} height={BOX} viewBox={`0 0 ${BOX} ${BOX}`} pointerEvents="none">
            <Circle
              cx={CENTER}
              cy={CENTER}
              r={OUTER_R}
              stroke={trackColor}
              strokeWidth={USAGE_RING_GEOMETRY.outerStroke}
              fill="none"
            />
            {inner ? (
              <Circle
                cx={CENTER}
                cy={CENTER}
                r={INNER_R}
                stroke={trackColor}
                strokeWidth={USAGE_RING_GEOMETRY.innerStroke}
                fill="none"
              />
            ) : null}
            <G rotation={-90} originX={CENTER} originY={CENTER}>
              {summary.outerPercent > 0 ? (
                <Circle
                  cx={CENTER}
                  cy={CENTER}
                  r={OUTER_R}
                  stroke={tone}
                  strokeWidth={USAGE_RING_GEOMETRY.outerStroke}
                  strokeDasharray={`${outer.circumference} ${outer.circumference}`}
                  strokeDashoffset={outer.dashOffset}
                  strokeLinecap="round"
                  fill="none"
                />
              ) : null}
              {inner && summary.innerPercent !== null && summary.innerPercent > 0 ? (
                <Circle
                  cx={CENTER}
                  cy={CENTER}
                  r={INNER_R}
                  stroke={ink.ink2}
                  strokeWidth={USAGE_RING_GEOMETRY.innerStroke}
                  strokeDasharray={`${inner.circumference} ${inner.circumference}`}
                  strokeDashoffset={inner.dashOffset}
                  strokeLinecap="round"
                  fill="none"
                />
              ) : null}
            </G>
          </Svg>
        </View>
        <View style={styles.logoWrap} pointerEvents="none">
          <ProviderLogo id={summary.markId} size="xs" />
        </View>
      </Glass>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  button: {
    width: BOX,
    height: BOX,
    borderRadius: BOX / 2,
  },
  buttonIn: {
    flex: 1,
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  plate: {
    flex: 1,
    width: "100%",
    height: "100%",
    borderRadius: BOX / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  ringLayer: {
    alignItems: "center",
    justifyContent: "center",
  },
  logoWrap: {
    width: 14,
    height: 14,
    alignItems: "center",
    justifyContent: "center",
  },
});
