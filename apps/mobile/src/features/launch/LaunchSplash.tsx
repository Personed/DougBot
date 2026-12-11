import { Canvas, Fill, ImageShader, Shader, type SkImage } from "@shopify/react-native-skia";
import { useClientLook } from "@talos/client";
import { productName } from "@talos/client/lib/client-custom";
import { LinearGradient } from "expo-linear-gradient";
import { useNetworkState } from "expo-network";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { DB_FONTES } from "@/brand/tokens";
import { TAB_LOGO, TOP_GAP, TOP_ROW, tabHeaderHeight } from "@/features/shell/TabScreen";
import { Text } from "@/ui";
import { DougFace } from "@/ui/motion/DougFace";
import { playEntrance, useLightMotion } from "@/ui/motion/light";
import { VIDRO_ORB_REFRACT_SHADER, VIDRO_ORB_SHADER } from "@/ui/motion/vidro-lima";
import { getVidroEffect } from "@/ui/motion/vidro-skia";
import { LOGO_SIDE } from "@/ui/stage/stage-logic";
import { useReducedMotion, useTheme } from "@/ui/theme";
import { SectionErrorBoundary } from "../shared/SectionErrorBoundary";
import { type BackdropViewRef, captureBackdropOnce } from "./backdrop-ref";
import { CURTAIN, curtainExit, curtainFrame, launchOrbFrame } from "./curtain";
import { type LaunchPhase, launchWords } from "./launch-words";
import { LAUNCH, waitLine } from "./logic";

/** The header's logo the curtain glides toward (`TabTop`'s `TAB_LOGO` at the page's side, centered in `TOP_ROW`). */
const HEADER_LOGO = TAB_LOGO;
const SPLASH_HEAD = CURTAIN.splashHead;
const CURTAIN_EASE = Easing.bezier(0.4, 0, 0.2, 1);

const CURTAIN_FILL = {
  darkLime: ["#F59E0B", "#D97706", "#B45309"] as const,
  lightLime: ["#FEF3C7", "#F59E0B", "#B45309"] as const,
  darkWait: ["#141615", "#09090B", "#050505"] as const,
  lightWait: ["#FAFAFA", "#F4F4F5", "#E4E4E7"] as const,
};

export interface LaunchSplashProps {
  /** The session and the organization are known: it may leave once minimum curtain timing finishes. */
  ready: boolean;
  /** The brand fonts are in (kept for callers). */
  fontsReady: boolean;
  /** Its first frame is up: the native launch image can go. */
  onShown: () => void;
  /** It is gone. */
  onDone: () => void;
  /** Shown at the bottom when waiting on the person (e.g. unreachable server actions). */
  waiting?: ReactNode;
  /** Doug's eyes closed while retrying/idle on server-down state. */
  eyesClosed?: boolean;
  /** Kept for callers. */
  dusk?: boolean;
  /** Signed in on a tab screen (kept for callers). */
  toHeader?: boolean;
  /** Current loading stage label while connecting. */
  phase?: LaunchPhase;
  /** Whether Conversas opens with an Update Hero card at top (curtain morphs onto its height). */
  hasUpdateHero?: boolean;
  /** Root mounted app view captured once right before contraction for genuine lens refraction. */
  backdropRef?: BackdropViewRef;
  /** A press of a button outside the app waits (docs/adr/doug-0155-iphone-action-button-dictation.md): leave at once. */
  hurry?: boolean;
}

/**
 * Vidro Lima Curtain entrance: starts full-screen matching the native launch frame with alive blinking Doug
 * and subtle bottom-pinned status ("Carregando seus servidores" -> "Conectando ao servidor"), then slides
 * upward on the GPU via `translateY` with static rounded bottom corners — either off-screen with zero sliver
 * under the status bar or cross-dissolving into the Update Hero. Reduced motion uses a quiet cross-fade.
 */
export function LaunchSplash({
  ready,
  onShown,
  onDone,
  waiting,
  eyesClosed,
  toHeader = true,
  phase = "servers",
  hasUpdateHero = false,
  backdropRef,
  hurry = false,
}: LaunchSplashProps) {
  const { t, i18n } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const reduced = useReducedMotion();
  // Light motion (doug-0147's addendum): his greeting blink and the curtain's fade out run while the app keeps still.
  const light = useLightMotion();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const product = productName(useClientLook(), "TALOS");
  const network = useNetworkState();
  const offline = network.isConnected === false || network.isInternetReachable === false;
  const words = launchWords(i18n.language);
  const orbEffect = getVidroEffect("vidro-orb", VIDRO_ORB_SHADER);
  const orbRefractEffect = getVidroEffect("vidro-orb-refract", VIDRO_ORB_REFRACT_SHADER);
  const [bgImage, setBgImage] = useState<SkImage | null>(null);
  const bgImageRef = useRef<SkImage | null>(null);

  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), LAUNCH.lineAfter * 1000);
    return () => clearTimeout(timer);
  }, []);

  const [leaving, setLeaving] = useState(false);
  const asking = Boolean(waiting) && !leaving;
  const lateLine = leaving || asking ? null : waitLine(late, offline);
  const statusText = lateLine
    ? t(`mobile.splash.${lateLine}`)
    : !leaving && !asking
      ? phase === "servers"
        ? words.servers
        : phase === "connecting"
          ? words.connecting
          : ""
      : "";

  // Cache the last active status string so it fades smoothly during exit instead of snapping blank.
  const [shownStatus, setShownStatus] = useState(statusText);
  useEffect(() => {
    if (asking) {
      setShownStatus("");
      return;
    }
    if (statusText) setShownStatus(statusText);
  }, [asking, statusText]);

  const headerLogoY = insets.top + TOP_GAP + (TOP_ROW - HEADER_LOGO) / 2;
  const dougMinCenterY = headerLogoY + SPLASH_HEAD / 2;
  const heroTargetH = Math.min(height, tabHeaderHeight(insets.top) + 238);
  const curtainTotalHeight = height + CURTAIN.heroRadius;
  const raise = height * (0.5 - LAUNCH.waitingAgent);
  const dockX = toHeader ? 16 + HEADER_LOGO / 2 : width / 2;
  const dockY = toHeader ? headerLogoY + HEADER_LOGO / 2 : height * 0.5;
  const dockSize = toHeader ? HEADER_LOGO : LOGO_SIDE;
  const useOrbMorph = Boolean(orbEffect) && !asking && !reduced && !hurry && !hasUpdateHero && width > 0 && height > 0;
  const orbMorphRef = useRef(useOrbMorph);
  orbMorphRef.current = useOrbMorph;
  const hurryRef = useRef(hurry);
  hurryRef.current = hurry;

  const mountedAtRef = useRef(Date.now());
  const exitStarted = useRef(false);
  const finishedRef = useRef(false);
  const exitProgress = useSharedValue(0);
  const up = useSharedValue(0);
  const lineIn = useSharedValue(0);
  const gradientIn = useSharedValue(0);
  const greetingBlink = useSharedValue(0);
  const dougDrive = useMemo(() => ({ blink: greetingBlink }), [greetingBlink]);

  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    doneRef.current();
  }, []);

  const backdropRefLatest = useRef(backdropRef);
  backdropRefLatest.current = backdropRef;
  const refractEffectRef = useRef(orbRefractEffect);
  refractEffectRef.current = orbRefractEffect;

  useEffect(() => {
    const prev = bgImageRef.current;
    bgImageRef.current = bgImage;
    if (prev && prev !== bgImage) {
      try {
        prev.dispose();
      } catch {}
    }
  }, [bgImage]);

  useEffect(
    () => () => {
      cancelAnimation(exitProgress);
      cancelAnimation(up);
      cancelAnimation(lineIn);
      if (bgImageRef.current) {
        try {
          bgImageRef.current.dispose();
        } catch {}
        bgImageRef.current = null;
      }
    },
    [exitProgress, up, lineIn],
  );

  useEffect(() => {
    if (reduced) {
      gradientIn.value = 1;
      return;
    }
    gradientIn.value = withTiming(1, { duration: CURTAIN.handoverMs });
    return () => cancelAnimation(gradientIn);
  }, [reduced, gradientIn]);

  const sleepyFace = Boolean(offline || eyesClosed) && !leaving;

  useEffect(() => {
    if (!light || asking || sleepyFace) return;
    greetingBlink.value = withDelay(
      CURTAIN.greetingBlinkDelayMs,
      withSequence(
        withTiming(1, { duration: 70, reduceMotion: ReduceMotion.Never }),
        withTiming(0, { duration: 85, reduceMotion: ReduceMotion.Never }),
      ),
      ReduceMotion.Never,
    );
    // Cut short (the server panel, no network), a cancelled blink would hold the eyes where it stopped.
    return () => {
      cancelAnimation(greetingBlink);
      greetingBlink.value = 0;
    };
  }, [light, asking, sleepyFace, greetingBlink]);

  useEffect(() => {
    if (leaving) return;
    lineIn.value = withTiming(statusText ? 1 : 0, { duration: reduced ? 0 : 260 });
  }, [statusText, leaving, lineIn, reduced]);

  useEffect(() => {
    if (leaving || ready) return;
    up.value = withTiming(asking ? 1 : 0, {
      duration: reduced ? 0 : 420,
      easing: Easing.inOut(Easing.cubic),
    });
  }, [asking, leaving, ready, reduced, up]);

  useEffect(() => {
    if (!ready || exitStarted.current) return;
    const readyAt = Date.now();
    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    let snapPromise: Promise<SkImage | null> | null = null;

    const startExit = () => {
      if (cancelled || exitStarted.current) return;
      exitStarted.current = true;
      if (snapPromise) {
        void snapPromise.then((snap) => {
          if (cancelled) {
            if (snap) {
              try {
                snap.dispose();
              } catch {}
            }
            return;
          }
          if (snap) setBgImage(snap);
          setLeaving(true);
        });
        return;
      }
      setLeaving(true);
    };

    // Let `(app)` commit two frames behind the opaque curtain, capture the backdrop in parallel with `waitMs`,
    // and start the crystal orb contraction without losing a 3x Retina Metal snapshot to a tight deadline.
    raf1 = requestAnimationFrame(() => {
      if (cancelled) return;
      raf2 = requestAnimationFrame(() => {
        if (cancelled) return;
        if (orbMorphRef.current && refractEffectRef.current && backdropRefLatest.current?.current) {
          snapPromise = captureBackdropOnce(backdropRefLatest.current, 350);
          void snapPromise.then((snap) => {
            if (cancelled && snap) {
              try {
                snap.dispose();
              } catch {}
            }
          });
        }
        const { waitMs } = curtainExit({
          reduced,
          morph: orbMorphRef.current,
          hurry: hurryRef.current,
          sinceMount: Date.now() - mountedAtRef.current,
          sinceReady: Date.now() - readyAt,
        });
        if (waitMs <= 0) startExit();
        else timer = setTimeout(startExit, waitMs);
      });
    });

    return () => {
      cancelled = true;
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [ready, reduced]);

  // The exit clock starts a frame after React commits `leaving`, so the easing is seen from its first frame. In an
  // effect of its own: `ready` flipping back in that frame must not cancel it, as nothing would start it again and the
  // curtain would stay up for good.
  // The pages come in under the curtain as it goes (light motion, doug-0147's addendum 2026-12-07).
  useEffect(() => {
    if (leaving) playEntrance();
  }, [leaving]);
  useEffect(() => {
    if (!leaving) return;
    const rafExit = requestAnimationFrame(() => {
      const morph = orbMorphRef.current;
      const { exitMs } = curtainExit({ reduced, morph, hurry: hurryRef.current, sinceMount: 0, sinceReady: 0 });
      exitProgress.value = withTiming(
        1,
        {
          duration: exitMs,
          easing: reduced || morph || hurryRef.current ? Easing.linear : CURTAIN_EASE,
          // The still curtain still fades out (`CALM` would end it at once, a cut); the pages come in under it.
          reduceMotion: ReduceMotion.Never,
        },
        (finished) => {
          if (finished) scheduleOnRN(finish);
        },
      );
    });
    return () => cancelAnimationFrame(rafExit);
  }, [leaving, reduced, exitProgress, finish]);

  const frame = useDerivedValue(() =>
    curtainFrame(exitProgress.value, height, heroTargetH, hasUpdateHero, reduced, dougMinCenterY, raise * up.value),
  );
  const orbFrame = useDerivedValue(() =>
    launchOrbFrame(exitProgress.value, width, height, dockX, dockY, dockSize, reduced),
  );
  const isDark = scheme === "dark" ? 1 : 0;
  const orbUniforms = useDerivedValue(() => ({
    uSize: [width, height],
    uCenter: [orbFrame.value.cx, orbFrame.value.cy],
    uRadius: orbFrame.value.radius,
    uCornerRatio: orbFrame.value.cornerRatio,
    uDark: isDark,
    uOpacity: orbFrame.value.orbOpacity,
    uHandover: gradientIn.value,
    uTint: [0.612, 0.98, 0.02] as [number, number, number],
  }));
  const orbRefractUniforms = useDerivedValue(() => ({
    uSize: [width, height],
    uCenter: [orbFrame.value.cx, orbFrame.value.cy],
    uRadius: orbFrame.value.radius,
    uCornerRatio: orbFrame.value.cornerRatio,
    uGlassBody: orbFrame.value.glassBody,
    uRefraction: 1.0,
    uChroma: 1.0,
    uSquash: orbFrame.value.squash,
    uDark: isDark,
    uOpacity: orbFrame.value.orbOpacity,
    uTint: [0.612, 0.98, 0.02] as [number, number, number],
  }));

  const curtainStyle = useAnimatedStyle(() => ({
    opacity: frame.value.curtainOpacity,
    transform: [{ translateY: frame.value.curtainTranslateY }],
  }));

  const gradientStyle = useAnimatedStyle(() => ({
    opacity: gradientIn.value,
  }));

  const brandStackStyle = useAnimatedStyle(() => ({
    opacity: frame.value.contentOpacity,
    transform: [{ translateY: frame.value.dougTranslateY }, { scale: frame.value.dougScale }],
  }));

  const orbHeadStyle = useAnimatedStyle(() => ({
    opacity: orbFrame.value.dougOpacity,
    transform: [
      { translateX: orbFrame.value.dougTranslateX },
      { translateY: orbFrame.value.dougTranslateY },
      { rotate: `${orbFrame.value.peekDeg}deg` },
      { scale: orbFrame.value.dougScale },
    ],
  }));

  const orbStatusStyle = useAnimatedStyle(() => ({
    opacity: lineIn.value * orbFrame.value.statusOpacity,
  }));

  const statusStyle = useAnimatedStyle(() => ({
    opacity: lineIn.value * frame.value.statusOpacity,
  }));

  const panelStyle = useAnimatedStyle(() => ({
    opacity: up.value * frame.value.curtainOpacity,
  }));

  const shownOnce = useRef(false);
  const onLayout = () => {
    if (shownOnce.current) return;
    shownOnce.current = true;
    requestAnimationFrame(onShown);
  };

  const gradientColors = asking
    ? scheme === "dark"
      ? CURTAIN_FILL.darkWait
      : CURTAIN_FILL.lightWait
    : scheme === "dark"
      ? CURTAIN_FILL.darkLime
      : CURTAIN_FILL.lightLime;

  const baseColor = asking ? (scheme === "dark" ? "#09090B" : "#F4F4F5") : "#D97706";
  const statusColor = asking ? c.muted : "rgba(66, 55, 0, 0.78)";

  return (
    <View
      style={[StyleSheet.absoluteFill, styles.root]}
      pointerEvents={leaving ? "none" : "auto"}
      onLayout={onLayout}
      accessible={!asking}
      accessibilityLabel={statusText ? `${product}. ${statusText}` : product}
      accessibilityLiveRegion="polite"
    >
      {useOrbMorph && orbEffect ? (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
            <Fill>
              {bgImage && orbRefractEffect ? (
                <Shader source={orbRefractEffect} uniforms={orbRefractUniforms}>
                  <ImageShader image={bgImage} fit="fill" rect={{ x: 0, y: 0, width, height }} />
                </Shader>
              ) : (
                <Shader source={orbEffect} uniforms={orbUniforms} />
              )}
            </Fill>
          </Canvas>
          <Animated.View
            style={[styles.orbHead, { left: (width - SPLASH_HEAD) / 2, top: (height - SPLASH_HEAD) / 2 }, orbHeadStyle]}
          >
            <SectionErrorBoundary component="DougWalkStage" silent>
              <DougFace
                art="head"
                size={SPLASH_HEAD}
                surface={asking ? "auto" : "light"}
                alive={!reduced}
                drive={dougDrive}
                face={sleepyFace ? "sleeping" : "idle"}
              />
            </SectionErrorBoundary>
          </Animated.View>
          <Animated.View
            style={[styles.statusWrap, { bottom: insets.bottom + 28 }, orbStatusStyle]}
            pointerEvents="none"
          >
            <Text variant="subhead" style={[styles.statusLine, { color: statusColor }]}>
              {shownStatus}
            </Text>
          </Animated.View>
        </View>
      ) : (
        <Animated.View
          style={[styles.curtain, { height: curtainTotalHeight, backgroundColor: baseColor }, curtainStyle]}
          pointerEvents="none"
        >
          <Animated.View style={[StyleSheet.absoluteFill, gradientStyle]} pointerEvents="none">
            <LinearGradient
              colors={gradientColors}
              locations={[0, 0.52, 1]}
              start={{ x: 0.15, y: 0 }}
              end={{ x: 0.85, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>
          <View style={[styles.stage, { height }]}>
            <Animated.View style={brandStackStyle}>
              <SectionErrorBoundary component="DougWalkStage" silent>
                <DougFace
                  art="head"
                  size={SPLASH_HEAD}
                  surface={asking ? "auto" : "light"}
                  alive={!reduced}
                  drive={dougDrive}
                  face={sleepyFace ? "sleeping" : "idle"}
                />
              </SectionErrorBoundary>
            </Animated.View>
            <Animated.View
              style={[styles.statusWrap, { bottom: insets.bottom + 28 }, statusStyle]}
              pointerEvents="none"
            >
              <Text variant="subhead" style={[styles.statusLine, { color: statusColor }]}>
                {shownStatus}
              </Text>
            </Animated.View>
          </View>
          <View
            style={[
              styles.specularRim,
              { backgroundColor: asking ? "rgba(255, 255, 255, 0.1)" : "rgba(255, 255, 255, 0.55)" },
            ]}
          />
        </Animated.View>
      )}

      {waiting ? (
        <Animated.View
          style={[styles.panel, { paddingBottom: insets.bottom + 24 }, panelStyle]}
          pointerEvents={asking ? "auto" : "none"}
        >
          {waiting}
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    overflow: "hidden",
  },
  orbHead: {
    position: "absolute",
    width: SPLASH_HEAD,
    height: SPLASH_HEAD,
    alignItems: "center",
    justifyContent: "center",
  },
  curtain: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    borderBottomLeftRadius: CURTAIN.heroRadius,
    borderBottomRightRadius: CURTAIN.heroRadius,
    overflow: "hidden",
  },
  stage: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  specularRim: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 1.5,
  },
  statusWrap: {
    position: "absolute",
    left: 24,
    right: 24,
    minHeight: 20,
    alignItems: "center",
  },
  statusLine: {
    textAlign: "center",
    fontFamily: DB_FONTES.texto500,
    fontWeight: "500",
  },
  panel: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 24,
  },
});
