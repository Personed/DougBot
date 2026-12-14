import { Canvas, type CanvasRef, Fill, Shader } from "@shopify/react-native-skia";
import { mixHex } from "@talos/ui/agent/engine";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, Pressable, Text as RNText, StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { BUTTON_LABEL, BUTTON_SIZES, type ButtonSize, primaryLook, slopOf } from "./Button";
import { glassLook } from "./glass-look";
import { haptics } from "./haptics";
import { HOLD_LIQUID_SHADER } from "./motion/vidro-lima";
import { getVidroEffect } from "./motion/vidro-skia";
import { systemText } from "./Text";
import { useTheme } from "./theme";
import { weights } from "./type-scale";

export interface HoldButtonProps {
  /** "Segure para aprovar". One label: a shorter one while held would shrink the button under the finger. */
  label: string;
  onConfirm: () => void;
  /** How long to hold (default 700 ms). */
  durationMs?: number;
  /** Not yet: dimmed, and holding does nothing (as `Button`'s). */
  disabled?: boolean;
  /** The button's height and type (default `md`); a request card's footer uses `card`. */
  size?: ButtonSize;
}

const BLEED_X = 64;
const BLEED_Y = 72;

/**
 * Hold to confirm (high-risk approvals): rests as translucent frosted glass with a luminous resting label,
 * fills with a rising liquid Vidro Lima meniscus while held (with animated split-ink label crossover), radiates
 * a pressure caustic halo outside the pill, and emits a confirmation optical burst + success haptic on 100%.
 */
export function HoldButton({ label, onConfirm, durationMs = 700, disabled = false, size = "md" }: HoldButtonProps) {
  const theme = useTheme();
  const { t } = useTranslation();
  const look = primaryLook(theme);
  const greenLook = glassLook(theme.scheme, "green");
  const s = BUTTON_SIZES[size];
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [clockOn, setClockOn] = useState(false);

  const fill = useSharedValue(0);
  const press = useSharedValue(0);
  const burst = useSharedValue(0);
  const waveTime = useSharedValue(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirmRef = useRef(onConfirm);
  confirmRef.current = onConfirm;

  const holdEffect = getVidroEffect("hold-liquid", HOLD_LIQUID_SHADER);
  const useShaderFill = Boolean(holdEffect) && !theme.reducedMotion && box.w > 0 && box.h > 0;
  const darkFlag = theme.scheme === "dark" ? 1 : 0;
  const restInk = theme.scheme === "dark" ? "#DEFF8C" : "#595200";

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (idleTimer.current) clearTimeout(idleTimer.current);
      cancelAnimation(fill);
      cancelAnimation(press);
      cancelAnimation(burst);
    },
    [fill, press, burst],
  );

  // Wave clock runs strictly while holding, draining, or bursting (zero idle cost).
  useFrameCallback((frame) => {
    waveTime.value += (frame.timeSincePreviousFrame ?? 16) / 1000;
  }, useShaderFill && clockOn);

  const scheduleClockOff = (ms: number) => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => {
      idleTimer.current = null;
      setClockOn(false);
    }, ms);
  };

  const start = () => {
    if (idleTimer.current) {
      clearTimeout(idleTimer.current);
      idleTimer.current = null;
    }
    setClockOn(true);
    cancelAnimation(burst);
    burst.value = 0;
    haptics.light();
    fill.value = withTiming(1, { duration: durationMs, easing: Easing.linear });
    press.value = theme.reducedMotion ? 1 : withSpring(1, theme.motion.press);
    timer.current = setTimeout(() => {
      timer.current = null;
      press.value = withTiming(0, { duration: 120 });
      fill.value = withTiming(0, { duration: 250 });
      if (!theme.reducedMotion) {
        burst.value = 0.001;
        burst.value = withTiming(1, { duration: 380, easing: Easing.out(Easing.cubic) });
      }
      scheduleClockOff(400);
      haptics.success();
      confirmRef.current();
    }, durationMs);
  };
  const stop = () => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    cancelAnimation(fill);
    fill.value = withTiming(0, { duration: 200, easing: Easing.bezier(0.23, 1, 0.32, 1) });
    press.value = theme.reducedMotion ? 0 : withSpring(0, theme.motion.press);
    scheduleClockOff(220);
  };

  const onLayout = (e: LayoutChangeEvent) => {
    const w = Math.round(e.nativeEvent.layout.width);
    const h = Math.round(e.nativeEvent.layout.height);
    if (w > 0 && h > 0 && (w !== box.w || h !== box.h)) {
      setBox({ w, h });
    }
  };

  const splitClipStyle = useAnimatedStyle(() => ({
    width: Math.max(0, Math.min(box.w, fill.value * box.w)),
  }));
  const fillStyle = useAnimatedStyle(() => ({ transform: [{ scaleX: fill.value }] }));
  const pressStyle = useAnimatedStyle(() => ({ transform: [{ scale: 1 - 0.03 * press.value }] }));
  const { bg } = theme.colors;

  return (
    <Animated.View
      style={[
        {
          minHeight: s.height,
          borderRadius: s.radius,
          alignSelf: "stretch",
          opacity: disabled ? 0.5 : 1,
        },
        pressStyle,
      ]}
    >
      {useShaderFill && holdEffect ? (
        <HoldLiquidCanvas
          w={box.w}
          h={box.h}
          radius={s.radius}
          fill={fill}
          waveTime={waveTime}
          burst={burst}
          darkFlag={darkFlag}
          effect={holdEffect}
        />
      ) : null}
      <Pressable
        onLayout={onLayout}
        onPressIn={start}
        onPressOut={stop}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={t("mobile.a11y.hold")}
        accessibilityState={{ disabled }}
        hitSlop={slopOf(s.height)}
        style={[
          styles.face,
          useShaderFill && holdEffect
            ? { borderRadius: s.radius, paddingHorizontal: s.padding }
            : {
                borderRadius: s.radius,
                paddingHorizontal: s.padding,
                ...greenLook.rim,
                borderWidth: greenLook.rimWidth,
              },
        ]}
      >
        {!(useShaderFill && holdEffect) ? (
          <>
            <LinearGradient
              colors={[mixHex(look.gradient[0], bg, 0.3), mixHex(look.gradient[1], bg, 0.3)] as const}
              style={StyleSheet.absoluteFill}
            />
            <Animated.View
              style={[StyleSheet.absoluteFill, { transformOrigin: "left" }, fillStyle]}
              pointerEvents="none"
            >
              <LinearGradient colors={look.gradient} style={StyleSheet.absoluteFill} />
            </Animated.View>
          </>
        ) : null}
        {/* At the person's text size as any button's words (`BUTTON_LABEL`): beside Recusar at a large size,
            "Segure para aprovar" wraps and the button grows rather than losing its end to "…". */}
        <RNText
          {...BUTTON_LABEL}
          style={[
            systemText(s.text, weights.semibold),
            { color: useShaderFill && holdEffect ? restInk : look.text, flexShrink: 1, textAlign: "center" },
          ]}
        >
          {label}
        </RNText>
        {useShaderFill && holdEffect && box.w > 0 ? (
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.splitClip, splitClipStyle]}
          >
            <View style={[styles.splitInner, { width: box.w, height: box.h, paddingHorizontal: s.padding }]}>
              <RNText
                {...BUTTON_LABEL}
                style={[systemText(s.text, weights.semibold), { color: "#1c1a00", flexShrink: 1, textAlign: "center" }]}
              >
                {label}
              </RNText>
            </View>
          </Animated.View>
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

/** Mounted only after measurement so `ReanimatedRecorder` receives real pill bounds on frame 1 and triggers one post-commit Metal redraw. */
function HoldLiquidCanvas({
  w,
  h,
  radius,
  fill,
  waveTime,
  burst,
  darkFlag,
  effect,
}: {
  w: number;
  h: number;
  radius: number;
  fill: SharedValue<number>;
  waveTime: SharedValue<number>;
  burst: SharedValue<number>;
  darkFlag: number;
  effect: NonNullable<ReturnType<typeof getVidroEffect>>;
}) {
  const canvasRef = useRef<CanvasRef>(null);
  const boxW = useSharedValue(w);
  const boxH = useSharedValue(h);
  const btnR = useSharedValue(radius);
  const darkSv = useSharedValue(darkFlag);

  useEffect(() => {
    boxW.value = w;
    boxH.value = h;
    btnR.value = radius;
    darkSv.value = darkFlag;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        canvasRef.current?.redraw();
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [w, h, radius, darkFlag, boxW, boxH, btnR, darkSv]);

  const holdUniforms = useDerivedValue(() => ({
    uSize: [boxW.value + BLEED_X * 2, boxH.value + BLEED_Y * 2] as [number, number],
    uBtnCenter: [BLEED_X + boxW.value * 0.5, BLEED_Y + boxH.value * 0.5] as [number, number],
    uBtnHalf: [boxW.value * 0.5, boxH.value * 0.5] as [number, number],
    uBtnR: btnR.value,
    uFill: fill.value,
    uTime: waveTime.value,
    uBurst: burst.value,
    uDark: darkSv.value,
  }));

  return (
    <Canvas
      ref={canvasRef}
      pointerEvents="none"
      // One object, never a list: on the web Skia's canvas is a plain element, whose style can't take a list.
      style={StyleSheet.flatten([
        styles.bleedCanvas,
        { left: -BLEED_X, top: -BLEED_Y, width: w + BLEED_X * 2, height: h + BLEED_Y * 2 },
      ])}
    >
      <Fill>
        <Shader source={effect} uniforms={holdUniforms} />
      </Fill>
    </Canvas>
  );
}

const styles = StyleSheet.create({
  bleedCanvas: {
    position: "absolute",
  },
  face: {
    flexGrow: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    overflow: "hidden",
  },
  splitClip: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    overflow: "hidden",
  },
  splitInner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
});
