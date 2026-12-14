import { Canvas, Group, Path, Skia, usePathValue } from "@shopify/react-native-skia";
import {
  CHECK_DRAW_MS,
  CONFETTI_COLORS,
  CONFETTI_MS,
  CONFETTI_PIECES,
  checkDrawn,
  confettiPiece,
} from "@talos/ui/motion/micro";
import { useEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { Easing, useDerivedValue, useSharedValue, withTiming } from "react-native-reanimated";
import { Icon } from "./Icon";
import { useReducedMotion } from "./theme";

/** Room around the check for the confetti (points each side). */
const REACH = 40;

/**
 * The check of a request you just approved (docs/adr/doug-0060-animations.md): it draws itself once, the stroke running
 * from the short arm to the long one; an important approval (`burst`: a merge, a deploy, a payment…) throws a few
 * pieces of lime confetti that fall and fade. Drawn by Skia on the UI thread. Reduced motion: only the check. `tone`
 * is kept for the callers.
 */
export function SparkCheck({
  size,
  color,
  burst = false,
}: {
  size: number;
  color: string;
  tone?: string | null;
  burst?: boolean;
}) {
  const reduced = useReducedMotion();
  const ms = useSharedValue(0);
  useEffect(() => {
    if (reduced) return;
    ms.value = withTiming(burst ? CONFETTI_MS : CHECK_DRAW_MS, {
      duration: burst ? CONFETTI_MS : CHECK_DRAW_MS,
      easing: Easing.linear,
    });
  }, [reduced, burst, ms]);
  const check = useMemo(() => {
    const k = size / 24;
    const at = (x: number, y: number) => `${x * k} ${y * k}`;
    return Skia.Path.MakeFromSVGString(`M${at(5, 12.5)}L${at(9.5, 17)}L${at(19, 7.5)}`);
  }, [size]);
  const drawn = useDerivedValue(() => checkDrawn(ms.value));
  const piece = Math.max(2.5, size * 0.22);
  const box = size + REACH * 2;
  const confetti = (tone: number) =>
    // biome-ignore lint/correctness/useHookAtTopLevel: called a fixed three times, in order, every render
    usePathValue((p) => {
      "worklet";
      for (let i = tone; i < CONFETTI_PIECES; i += CONFETTI_COLORS.length) {
        const c = confettiPiece(i, ms.value);
        if (c.opacity <= 0) continue;
        const cx = box / 2 + c.x;
        const cy = box / 2 + c.y;
        const a = (c.rotate * Math.PI) / 180;
        const hx = (piece / 2) * Math.cos(a);
        const hy = (piece / 2) * Math.sin(a);
        const kx = (-piece / 4) * Math.sin(a);
        const ky = (piece / 4) * Math.cos(a);
        p.moveTo(cx - hx - kx, cy - hy - ky);
        p.lineTo(cx + hx - kx, cy + hy - ky);
        p.lineTo(cx + hx + kx, cy + hy + ky);
        p.lineTo(cx - hx + kx, cy - hy + ky);
        p.close();
      }
    });
  const pieces = [confetti(0), confetti(1), confetti(2)];
  const fade = useDerivedValue(() => confettiPiece(0, ms.value).opacity);
  if (reduced || !check) {
    return (
      <View style={{ width: size, height: size }}>
        <Icon name="check" size={size} color={color} />
      </View>
    );
  }
  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no">
      <Canvas style={[styles.canvas, { width: box, height: box, left: -REACH, top: -REACH }]} pointerEvents="none">
        {burst ? (
          <Group opacity={fade}>
            {pieces.map((path, i) => (
              <Path key={CONFETTI_COLORS[i]} path={path} color={CONFETTI_COLORS[i]} />
            ))}
          </Group>
        ) : null}
        <Group transform={[{ translateX: REACH }, { translateY: REACH }]}>
          <Path
            path={check}
            style="stroke"
            strokeWidth={Math.max(1.6, size / 10)}
            strokeCap="round"
            strokeJoin="round"
            color={color}
            start={0}
            end={drawn}
          />
        </Group>
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({ canvas: { position: "absolute" } });
