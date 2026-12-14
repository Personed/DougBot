import { Canvas, Fill, ImageShader, Shader, type SkImage } from "@shopify/react-native-skia";
import { switchFrame, WALK } from "@talos/ui/motion/doug-walk";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { TAB_LOGO, TOP_GAP, TOP_ROW } from "@/features/shell/TabScreen";
import { useOrg } from "@/providers/org";
import { Text } from "@/ui";
import { CALM } from "@/ui/calm";
import { DougLogo } from "@/ui/DougLogo";
import { DougFace } from "@/ui/motion/DougFace";
import { DougWalkStage, type StageBox } from "@/ui/motion/DougWalkStage";
import { playEntrance, useLightMotion } from "@/ui/motion/light";
import { LIGHT } from "@/ui/motion/light-logic";
import { VIDRO_ORB_REFRACT_SHADER, VIDRO_ORB_SHADER } from "@/ui/motion/vidro-lima";
import { getVidroEffect } from "@/ui/motion/vidro-skia";
import { useReducedMotion, useTheme } from "@/ui/theme";
import { OrgAvatar } from "../shared/OrgAvatar";
import { SectionErrorBoundary } from "../shared/SectionErrorBoundary";
import { captureBackdropOnce, getAppBackdropRef } from "./backdrop-ref";
import { CURTAIN, switchOrbFrame } from "./curtain";

/** The tile's side on the curtain. */
const TILE = 96;
/** The curtain stays at least this long, so "Switching workspace" can be read; then the Doug flies home and it goes. */
const SWITCH_MIN_MS = 1100;
const SWITCH_ORB_MS = 1350;
const SPLASH_HEAD = CURTAIN.splashHead;

/**
 * Switching workspaces on the phone (docs/adr/doug-0060-animations.md, addendum 2026-11-29): expands a translucent
 * Vidro Lima crystal orb from the header badge into the center with the workspace name, then condenses smoothly back
 * onto the header badge. Falls back to the walking curtain (`DougWalkStage`) when Reduce Motion is on or Skia shaders
 * are unavailable.
 */
export function WorkspaceSwitch() {
  const { orgId, orgs } = useOrg();
  const last = useRef(orgId);
  const [note, setNote] = useState<{ name: string; at: number } | null>(null);
  useEffect(() => {
    if (last.current && orgId && last.current !== orgId)
      setNote({ name: orgs.find((o) => o.id === orgId)?.name ?? "", at: Date.now() });
    last.current = orgId;
  }, [orgId, orgs]);
  if (!note) return null;
  // While the app keeps still (`CALM`), the light switch: no shader, no walk, no frame clock.
  return CALM ? (
    <SwitchLight key={note.at} name={note.name} onDone={() => setNote(null)} />
  ) : (
    <SwitchCurtain key={note.at} name={note.name} onDone={() => setNote(null)} />
  );
}

/** How long the light switch holds the workspace's name before the pages come in. */
const LIGHT_HOLD_MS = 650;
const LIGHT_MARK = 56;
const LIGHT_EASE = Easing.bezier(...LIGHT.ease);

/**
 * Switching workspaces while the app keeps still (docs/adr/doug-0147-mobile-stability-first.md, addendum 2026-12-07):
 * a sheet of the stage's color with the workspace's mark and name fades in, holds a moment so it can be read, then
 * fades as its words rise away and the new workspace's pages come in under it (`playEntrance`). Opacity and a small
 * rise only, on the UI thread.
 */
function SwitchLight({ name, onDone }: { name: string; onDone: () => void }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const org = useOrg().org;
  const light = useLightMotion();
  const { height } = useWindowDimensions();
  const shown = useSharedValue(0);
  const away = useSharedValue(0);
  const [leaving, setLeaving] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const finish = () => done.current();
    shown.value = withTiming(1, { duration: LIGHT.fadeMs, easing: LIGHT_EASE, reduceMotion: ReduceMotion.Never });
    const timer = setTimeout(() => {
      setLeaving(true);
      playEntrance();
      away.value = 1;
      shown.value = withTiming(
        0,
        { duration: LIGHT.enterMs, easing: LIGHT_EASE, reduceMotion: ReduceMotion.Never },
        (finished) => {
          if (finished) scheduleOnRN(finish);
        },
      );
    }, LIGHT_HOLD_MS);
    return () => {
      clearTimeout(timer);
      cancelAnimation(shown);
    };
  }, [shown, away]);
  const sheet = useAnimatedStyle(() => ({ opacity: shown.value }));
  // Its words come up into place, and leave upward.
  const words = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: light ? (1 - shown.value) * LIGHT.rise * (away.value ? -1 : 1) : 0 }],
  }));
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={leaving ? "none" : "auto"} accessibilityLiveRegion="polite">
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }, sheet]} />
      <Animated.View style={[styles.lightWords, { top: height * 0.4 - LIGHT_MARK / 2 }, words]}>
        {org?.logo ? <OrgAvatar logo={org.logo} size={LIGHT_MARK} /> : <DougLogo size={LIGHT_MARK} />}
        <Text variant="title" style={styles.center}>
          {`${t("mobile.splash.switching")}…`}
        </Text>
        {name ? (
          <Text variant="callout" tone="muted" style={styles.center}>
            {t("mobile.splash.opening", { name })}
          </Text>
        ) : null}
      </Animated.View>
    </View>
  );
}

function SwitchCurtain({ name, onDone }: { name: string; onDone: () => void }) {
  const reduced = useReducedMotion();
  const orbEffect = getVidroEffect("vidro-orb", VIDRO_ORB_SHADER);
  const orbRefractEffect = getVidroEffect("vidro-orb-refract", VIDRO_ORB_REFRACT_SHADER);
  const useCrystalOrb = !reduced && Boolean(orbRefractEffect || orbEffect);

  if (useCrystalOrb) {
    return <SwitchCrystalOrb name={name} onDone={onDone} orbEffect={orbEffect} orbRefractEffect={orbRefractEffect} />;
  }
  return <SwitchWalkCurtain name={name} onDone={onDone} />;
}

function SwitchCrystalOrb({
  name,
  onDone,
  orbEffect,
  orbRefractEffect,
}: {
  name: string;
  onDone: () => void;
  orbEffect: ReturnType<typeof getVidroEffect>;
  orbRefractEffect: ReturnType<typeof getVidroEffect>;
}) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const progress = useSharedValue(0);
  const [bgImage, setBgImage] = useState<SkImage | null>(null);
  const [started, setStarted] = useState(false);
  const bgImageRef = useRef<SkImage | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const finish = useCallback(() => doneRef.current(), []);

  useEffect(() => {
    const prev = bgImageRef.current;
    bgImageRef.current = bgImage;
    if (prev && prev !== bgImage) {
      try {
        prev.dispose();
      } catch {}
    }
  }, [bgImage]);

  useEffect(() => {
    let alive = true;
    const ref = getAppBackdropRef();
    const capture = async () => {
      if (orbRefractEffect && ref?.current) {
        const snap = await captureBackdropOnce(ref, 280);
        if (alive && snap) setBgImage(snap);
        else if (snap) {
          try {
            snap.dispose();
          } catch {}
        }
      }
      if (alive) setStarted(true);
    };
    void capture();
    return () => {
      alive = false;
      cancelAnimation(progress);
      if (bgImageRef.current) {
        try {
          bgImageRef.current.dispose();
        } catch {}
        bgImageRef.current = null;
      }
    };
  }, [orbRefractEffect, progress]);

  useEffect(() => {
    if (!started) return;
    const raf = requestAnimationFrame(() => {
      progress.value = withTiming(1, { duration: SWITCH_ORB_MS, easing: Easing.linear }, (finished) => {
        if (finished) scheduleOnRN(finish);
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [started, progress, finish]);

  const dockX = 16 + TAB_LOGO / 2;
  const dockY = insets.top + TOP_GAP + (TOP_ROW - TAB_LOGO) / 2 + TAB_LOGO / 2;
  const frame = useDerivedValue(() => switchOrbFrame(progress.value, width, height, dockX, dockY, TAB_LOGO));
  const darkFlag = scheme === "dark" ? 1 : 0;

  const orbUniforms = useDerivedValue(() => ({
    uSize: [width, height],
    uCenter: [frame.value.cx, frame.value.cy],
    uRadius: frame.value.radius,
    uCornerRatio: frame.value.cornerRatio,
    uDark: darkFlag,
    uOpacity: frame.value.orbOpacity,
    uHandover: 1,
    uTint: [0.612, 0.98, 0.02] as [number, number, number],
  }));

  const orbRefractUniforms = useDerivedValue(() => ({
    uSize: [width, height],
    uCenter: [frame.value.cx, frame.value.cy],
    uRadius: frame.value.radius,
    uCornerRatio: frame.value.cornerRatio,
    uGlassBody: frame.value.glassBody,
    uRefraction: 1.0,
    uChroma: 1.0,
    uSquash: frame.value.squash,
    uDark: darkFlag,
    uOpacity: frame.value.orbOpacity,
    uTint: [0.612, 0.98, 0.02] as [number, number, number],
  }));

  const headStyle = useAnimatedStyle(() => ({
    opacity: frame.value.dougOpacity,
    transform: [
      { translateX: frame.value.dougTranslateX },
      { translateY: frame.value.dougTranslateY },
      { rotate: `${frame.value.peekDeg}deg` },
      { scale: frame.value.dougScale },
    ],
  }));

  const wordsStyle = useAnimatedStyle(() => ({
    opacity: frame.value.statusOpacity,
  }));

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" accessibilityLiveRegion="polite">
      <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
        <Fill>
          {bgImage && orbRefractEffect ? (
            <Shader source={orbRefractEffect} uniforms={orbRefractUniforms}>
              <ImageShader image={bgImage} fit="fill" rect={{ x: 0, y: 0, width, height }} />
            </Shader>
          ) : orbEffect ? (
            <Shader source={orbEffect} uniforms={orbUniforms} />
          ) : null}
        </Fill>
      </Canvas>
      <Animated.View
        style={[styles.orbHead, { left: (width - SPLASH_HEAD) / 2, top: height * 0.44 - SPLASH_HEAD / 2 }, headStyle]}
      >
        <SectionErrorBoundary component="DougWalkStage" silent>
          <DougFace art="head" size={SPLASH_HEAD} surface="light" alive={false} face="happy" />
        </SectionErrorBoundary>
      </Animated.View>
      <Animated.View style={[styles.words, { top: height * 0.44 + 104 }, wordsStyle]}>
        <Text variant="title" style={styles.center}>
          {`${t("mobile.splash.switching")}…`}
        </Text>
        {name ? (
          <Text variant="callout" tone="muted" style={styles.center}>
            {t("mobile.splash.opening", { name })}
          </Text>
        ) : null}
      </Animated.View>
    </View>
  );
}

function SwitchWalkCurtain({ name, onDone }: { name: string; onDone: () => void }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const reduced = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const tile: StageBox = { x: width / 2 - TILE / 2, y: height * 0.4 - TILE / 2, size: TILE };

  const clock = useSharedValue(0);
  const exitAt = useSharedValue(-1);
  const sent = useSharedValue(false);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLeaving(true), SWITCH_MIN_MS);
    return () => clearTimeout(timer);
  }, []);
  const leave = useSharedValue(false);
  useEffect(() => {
    leave.value = leaving;
  }, [leaving, leave]);
  useFrameCallback((f) => {
    clock.value += f.timeSincePreviousFrame ?? 16;
    if (leave.value && exitAt.value < 0) exitAt.value = clock.value;
  });
  const frame = useDerivedValue(() => switchFrame(clock.value, exitAt.value < 0 ? null : exitAt.value, reduced));
  const done = useRef(onDone);
  done.current = onDone;
  const finish = () => done.current();
  useAnimatedReaction(
    () => frame.value.done,
    (over) => {
      if (!over || sent.value) return;
      sent.value = true;
      scheduleOnRN(finish);
    },
  );
  const stage = useAnimatedStyle(() => ({ opacity: frame.value.stage }));
  const words = useAnimatedStyle(() => ({ opacity: frame.value.stage }));

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={leaving ? "none" : "auto"} accessibilityLiveRegion="polite">
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }, stage]} />
      <SectionErrorBoundary component="DougWalkStage" silent>
        <DougWalkStage frame={frame} tile={tile} />
      </SectionErrorBoundary>
      <Animated.View style={[styles.words, { top: tile.y + TILE + 24 + TILE * WALK.stepHop }, words]}>
        <Text variant="title" style={styles.center}>
          {`${t("mobile.splash.switching")}…`}
        </Text>
        {name ? (
          <Text variant="callout" tone="muted" style={styles.center}>
            {t("mobile.splash.opening", { name })}
          </Text>
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  orbHead: {
    position: "absolute",
    width: SPLASH_HEAD,
    height: SPLASH_HEAD,
    alignItems: "center",
    justifyContent: "center",
  },
  words: { position: "absolute", left: 24, right: 24, alignItems: "center", gap: 4 },
  lightWords: { position: "absolute", left: 24, right: 24, alignItems: "center", gap: 6 },
  center: { textAlign: "center" },
});
