import { useRequestServerUpdate } from "@talos/client";
import { howToAlert } from "@talos/client/lib/server-outdated";
import { LinearGradient } from "expo-linear-gradient";
import { useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, BackHandler, Platform, Pressable, StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  FadeIn,
  FadeOut,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DB_FONTES } from "@/brand/tokens";
import { openLink } from "@/lib/open-link";
import { useAppActive } from "@/lib/useAppActive";
import { haptics, Icon, TabFoot, Text, useReducedMotion, useTheme, weights } from "@/ui";
import { glassInk, stageLook } from "@/ui/glass-look";
import { useStillMotion } from "@/ui/motion/still";
import { PressScale } from "@/ui/PressScale";
import { PAGE_X } from "@/ui/rhythm";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { SectionErrorBoundary } from "../shared/SectionErrorBoundary";
import { TabTop, TOP_BOTTOM, tabHeaderHeight, tabRootEnd, useTabScroll } from "../shell/TabScreen";
import {
  HERO_EYE_ROCK_HALF_MS,
  type HeroOverscrollFrame,
  hasUpdateChangelog,
  heroEyeFrame,
  heroOverscroll,
  heroSubtitle,
  heroTopScrim,
  parseChangelogSections,
  type UpdateHeroModel,
  updateHeroWords,
} from "./update-hero";

const HERO_BOTTOM_RADIUS = 30;
const OVERSCROLL_BLEED = 240;

const HERO_LIME = {
  dark: ["#F59E0B", "#D97706", "#B45309"] as const,
  light: ["#ffcd7a", "#fcbf4c", "#f2ad28"] as const,
};

const HERO_INK = "#0A0A0A";
const HERO_MUTED_INK = "rgba(10, 10, 10, 0.72)";
const HERO_SECONDARY_BG = "rgba(10, 10, 10, 0.10)";

const singleBlink = () => {
  return withSequence(
    withTiming(1, { duration: 75, easing: Easing.in(Easing.quad) }),
    withDelay(20, withTiming(0, { duration: 95, easing: Easing.out(Easing.quad) })),
  );
};

interface UpdateHeroEyesProps {
  overscroll: SharedValue<HeroOverscrollFrame>;
  paused?: boolean;
}

/**
 * Giant expressive rocking & blinking Doug eyes centered inside the full-bleed Vidro Lima hero.
 * Driven purely on the UI thread via Reanimated and paused automatically off-screen or with Reduce Motion.
 */
function UpdateHeroEyes({ overscroll, paused = false }: UpdateHeroEyesProps) {
  const reduced = useReducedMotion();
  const appActive = useAppActive();
  const still = useStillMotion(paused || !appActive);

  const rock = useSharedValue(0);
  const blink = useSharedValue(0);

  useEffect(() => {
    if (still) {
      cancelAnimation(rock);
      cancelAnimation(blink);
      rock.value = 0;
      blink.value = 0;
      return;
    }
    rock.value = withSequence(
      withTiming(-1, { duration: HERO_EYE_ROCK_HALF_MS / 2, easing: Easing.inOut(Easing.sin) }),
      withRepeat(withTiming(1, { duration: HERO_EYE_ROCK_HALF_MS, easing: Easing.inOut(Easing.sin) }), -1, true),
    );
    blink.value = withRepeat(
      withSequence(
        withDelay(2600, singleBlink()),
        withDelay(3400, singleBlink()),
        withDelay(110, singleBlink()),
        withDelay(2800, singleBlink()),
      ),
      -1,
      false,
    );
    return () => {
      cancelAnimation(rock);
      cancelAnimation(blink);
    };
  }, [still, rock, blink]);

  const frame = useDerivedValue(() => heroEyeFrame(rock.value, blink.value, overscroll.value.pull, reduced));

  const pairStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: frame.value.translateX },
      { translateY: frame.value.translateY },
      { rotate: `${frame.value.rotateDeg}deg` },
    ],
  }));

  const pillStyle = useAnimatedStyle(() => ({
    transform: [{ scaleX: frame.value.scaleX }, { scaleY: frame.value.scaleY }],
  }));

  return (
    <View
      style={styles.eyeStage}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
    >
      <Animated.View style={[styles.eyePair, pairStyle]}>
        <Animated.View style={[styles.eyePill, pillStyle]} />
        <Animated.View style={[styles.eyePill, pillStyle]} />
      </Animated.View>
    </View>
  );
}

export interface UpdateHeroProps {
  model: UpdateHeroModel;
  scrollY?: SharedValue<number>;
  onDismiss: () => void;
  notesOpen?: boolean;
  onToggleNotes?: () => void;
  /** Keep top position unshifted when pinned inside the full-screen changelog overlay. */
  pinned?: boolean;
  paused?: boolean;
}

/**
 * Full-bleed vibrant Vidro Lima top hero card at the top of Conversas announcing a new TALOS version:
 * giant rocking & blinking dark Doug eyes, centered title & subtitle, side-by-side dark & tinted pill buttons,
 * and an expandable "Novidades" / "Ocultar" release-notes drawer toggle.
 */
export function UpdateHero({
  model,
  scrollY,
  onDismiss,
  notesOpen: controlledOpen,
  onToggleNotes,
  pinned = false,
  paused = false,
}: UpdateHeroProps) {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const safe = useSafeAreaInsets();
  const dark = scheme === "dark";
  const reduced = useReducedMotion();
  const w = updateHeroWords(i18n.language);
  const requestUpdate = useRequestServerUpdate();
  const [internalOpen, setInternalOpen] = useState(false);

  const open = controlledOpen ?? internalOpen;
  const headerH = tabHeaderHeight(safe.top);
  const scrim = heroTopScrim(headerH - TOP_BOTTOM);
  const overscroll = useDerivedValue(() => heroOverscroll(scrollY ? scrollY.value : 0, reduced));

  const chevTurn = useSharedValue(open ? 180 : 0);
  useEffect(() => {
    chevTurn.value = reduced ? (open ? 180 : 0) : withSpring(open ? 180 : 0, { mass: 1, damping: 20, stiffness: 280 });
  }, [open, reduced, chevTurn]);
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${chevTurn.value}deg` }],
  }));

  const updating = model.state === "requested" || model.state === "updating" || requestUpdate.isPending;
  const failed = model.state === "failed" || requestUpdate.isError;
  const title = w.title(model.version);
  const subtitle = heroSubtitle(w, { updating, failed, ...(model.howTo.pinned ? { pinned: true } : {}) });
  const hasChangelog = hasUpdateChangelog(model);
  const limeColors = dark ? HERO_LIME.dark : HERO_LIME.light;

  const onUpdate = () => {
    haptics.light();
    if (model.canOneClick) {
      requestUpdate.mutate();
      return;
    }
    const how = howToAlert(t, model.howTo);
    const guide = how.guideUrl;
    Alert.alert(how.title, how.message, [
      ...(guide ? [{ text: t("serverOutdated.guide"), onPress: () => openLink(guide) }] : []),
      { text: t("common.close"), style: "cancel" as const },
    ]);
  };

  const onLater = () => {
    haptics.selection();
    onDismiss();
  };

  const handleToggleNotes = () => {
    haptics.selection();
    if (onToggleNotes) {
      onToggleNotes();
      return;
    }
    setInternalOpen((prev) => !prev);
  };

  return (
    <View style={[styles.wrap, { marginTop: pinned ? 0 : -headerH }]}>
      {!pinned ? (
        <View pointerEvents="none" style={[styles.overscrollBleed, { backgroundColor: limeColors[0] }]}>
          {dark ? (
            <View pointerEvents="none" style={[styles.overscrollScrim, { backgroundColor: scrim.colors[0] }]} />
          ) : null}
        </View>
      ) : null}

      <View
        style={[
          styles.card,
          {
            paddingTop: headerH + 6,
            paddingBottom: hasChangelog ? 12 : 20,
          },
        ]}
      >
        <LinearGradient
          colors={limeColors}
          locations={[0, 0.58, 1]}
          start={{ x: 0.15, y: 0 }}
          end={{ x: 0.85, y: 1 }}
          style={StyleSheet.absoluteFill}
        />

        {dark ? (
          <LinearGradient
            pointerEvents="none"
            colors={scrim.colors}
            locations={scrim.locations}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={[styles.darkScrim, { height: scrim.height }]}
          />
        ) : null}

        <SectionErrorBoundary component="UpdateHeroDougFace" silent>
          <UpdateHeroEyes overscroll={overscroll} paused={paused} />
        </SectionErrorBoundary>

        <Text variant="title" style={styles.title} numberOfLines={2}>
          {title}
        </Text>
        <Text variant="footnote" style={styles.subtitle} numberOfLines={2}>
          {subtitle}
        </Text>

        <View style={styles.actionsRow}>
          <PressScale
            onPress={onUpdate}
            disabled={updating}
            accessibilityRole="button"
            accessibilityLabel={updating ? w.updating : w.update}
            hitSlop={4}
            contentStyle={styles.btnIn}
            style={[styles.primaryBtn, { opacity: updating ? 0.65 : 1 }]}
          >
            <Text variant="footnote" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.primaryText}>
              {updating ? w.updating : w.update}
            </Text>
          </PressScale>

          <PressScale
            onPress={onLater}
            accessibilityRole="button"
            accessibilityLabel={w.later}
            hitSlop={4}
            contentStyle={styles.btnIn}
            style={styles.secondaryBtn}
          >
            <Text variant="footnote" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.secondaryText}>
              {w.later}
            </Text>
          </PressScale>
        </View>

        {hasChangelog ? (
          <Pressable
            onPress={handleToggleNotes}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={open ? w.hideNotes : w.whatsNew}
            hitSlop={8}
            style={({ pressed }) => [styles.notesToggle, pressed && styles.pressed]}
          >
            <Text variant="footnote" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.notesToggleText}>
              {open ? w.hideNotes : w.whatsNew}
            </Text>
            <Animated.View style={chevronStyle}>
              <Icon name="chev" size={13} color={HERO_MUTED_INK} />
            </Animated.View>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export interface UpdateHeroChangelogProps {
  model: UpdateHeroModel;
  onClose: () => void;
  onDismiss: () => void;
  paused?: boolean;
}

/**
 * Full-width scrollable release notes view revealed beneath the pinned Vidro Lima hero when "Novidades" expands.
 */
export function UpdateHeroChangelog({ model, onClose, onDismiss, paused = false }: UpdateHeroChangelogProps) {
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const safe = useSafeAreaInsets();
  const foot = useContext(TabFoot);
  const reduced = useReducedMotion();
  const ink = glassInk(scheme);
  const stage = stageLook(scheme);
  const w = updateHeroWords(i18n.language);
  const { y, onScroll } = useTabScroll();

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose]);

  const sections = parseChangelogSections(model.notes, i18n.language);

  return (
    <Animated.View
      entering={reduced ? undefined : FadeIn.duration(180)}
      exiting={reduced ? undefined : FadeOut.duration(150)}
      style={[styles.changelogOverlay, { backgroundColor: stage.base }]}
    >
      <View style={styles.changelogHeroSlot}>
        <UpdateHero
          model={model}
          scrollY={y}
          notesOpen
          pinned
          paused={paused}
          onToggleNotes={onClose}
          onDismiss={onDismiss}
        />
      </View>

      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentInsetAdjustmentBehavior="never"
        style={styles.changelogScroll}
        contentContainerStyle={{
          paddingTop: HERO_BOTTOM_RADIUS + 18,
          paddingHorizontal: PAGE_X,
          paddingBottom: tabRootEnd(Platform.OS, safe.bottom) + (foot?.height ?? 0) + 28,
        }}
      >
        <Text variant="title" style={[styles.changelogHeading, { color: ink.ink }]}>
          {w.changelogTitle(model.version)}
        </Text>

        {model.releaseDate ? (
          <Text variant="footnote" style={[styles.changelogDate, { color: ink.ink3 }]}>
            {model.releaseDate}
          </Text>
        ) : null}

        {sections.length > 0 ? (
          sections.map((section) => (
            <View key={section.key} style={styles.changelogSection}>
              <Text variant="footnote" style={[styles.changelogSectionTitle, { color: ink.ink2 }]}>
                {section.title}
              </Text>
              <View style={styles.changelogItems}>
                {section.items.map((item) => (
                  <View key={`${section.key}:${item}`} style={styles.changelogItem}>
                    <View style={[styles.changelogBullet, { backgroundColor: ink.ink2 }]} />
                    <Text variant="body" style={[styles.changelogItemText, { color: ink.ink }]}>
                      {item}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          ))
        ) : (
          <Text variant="footnote" style={[styles.changelogEmpty, { color: ink.ink2 }]}>
            {w.emptyNotes}
          </Text>
        )}

        {model.howTo.guideUrl ? (
          <Pressable
            onPress={() => {
              haptics.selection();
              openLink(model.howTo.guideUrl as string);
            }}
            accessibilityRole="link"
            accessibilityLabel={w.fullChangelog}
            hitSlop={8}
            style={({ pressed }) => [styles.changelogLink, pressed && styles.pressed]}
          >
            <Text variant="footnote" style={[styles.changelogLinkText, { color: ink.ink2 }]}>
              {w.fullChangelog}
            </Text>
          </Pressable>
        ) : null}
      </Animated.ScrollView>

      <View pointerEvents="box-none" style={styles.changelogTopBar}>
        <TabTop paused={paused} />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "relative",
  },
  overscrollBleed: {
    position: "absolute",
    top: -OVERSCROLL_BLEED,
    left: 0,
    right: 0,
    height: OVERSCROLL_BLEED + 2,
  },
  overscrollScrim: {
    ...StyleSheet.absoluteFill,
  },
  card: {
    borderBottomLeftRadius: HERO_BOTTOM_RADIUS,
    borderBottomRightRadius: HERO_BOTTOM_RADIUS,
    overflow: "hidden",
    paddingHorizontal: 24,
    alignItems: "center",
  },
  darkScrim: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
  eyeStage: {
    width: 96,
    height: 50,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  eyePair: {
    flexDirection: "row",
    alignItems: "center",
    gap: 15,
  },
  eyePill: {
    width: 15,
    height: 40,
    borderRadius: 7.5,
    backgroundColor: HERO_INK,
  },
  title: {
    color: HERO_INK,
    fontFamily: DB_FONTES.titulo800,
    fontWeight: "800",
    fontSize: 20,
    lineHeight: 25,
    letterSpacing: -0.45,
    textAlign: "center",
  },
  subtitle: {
    color: HERO_MUTED_INK,
    fontFamily: DB_FONTES.texto400,
    fontSize: 13.5,
    lineHeight: 18,
    textAlign: "center",
    marginTop: 4,
    maxWidth: 310,
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    marginTop: 16,
  },
  primaryBtn: {
    minHeight: 38,
    minWidth: 108,
    borderRadius: 999,
    backgroundColor: HERO_INK,
    overflow: "hidden",
  },
  secondaryBtn: {
    minHeight: 38,
    minWidth: 96,
    borderRadius: 999,
    backgroundColor: HERO_SECONDARY_BG,
    overflow: "hidden",
  },
  btnIn: {
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 22,
  },
  primaryText: {
    color: "#FFFFFF",
    fontFamily: DB_FONTES.texto700,
    fontWeight: weights.bold,
    fontSize: 14,
  },
  secondaryText: {
    color: HERO_INK,
    fontFamily: DB_FONTES.texto600,
    fontWeight: weights.semibold,
    fontSize: 14,
  },
  notesToggle: {
    marginTop: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  notesToggleText: {
    color: HERO_MUTED_INK,
    fontFamily: DB_FONTES.texto600,
    fontWeight: weights.semibold,
    fontSize: 13,
  },
  pressed: {
    opacity: 0.65,
  },
  changelogOverlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 20,
  },
  changelogHeroSlot: {
    zIndex: 2,
  },
  changelogScroll: {
    flex: 1,
    marginTop: -HERO_BOTTOM_RADIUS,
  },
  changelogTopBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 3,
  },
  changelogHeading: {
    fontFamily: DB_FONTES.titulo800,
    fontWeight: "800",
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.45,
  },
  changelogDate: {
    fontFamily: DB_FONTES.texto400,
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
  changelogSection: {
    marginTop: 20,
  },
  changelogSectionTitle: {
    fontFamily: DB_FONTES.texto600,
    fontWeight: weights.semibold,
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 10,
  },
  changelogItems: {
    gap: 10,
  },
  changelogItem: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  changelogBullet: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    marginTop: 8,
    flexShrink: 0,
  },
  changelogItemText: {
    flex: 1,
    minWidth: 0,
    fontFamily: DB_FONTES.texto400,
    fontSize: 15,
    lineHeight: 22,
  },
  changelogEmpty: {
    marginTop: 18,
    fontFamily: DB_FONTES.texto400,
    fontSize: 14,
    lineHeight: 20,
  },
  changelogLink: {
    marginTop: 28,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  changelogLinkText: {
    fontFamily: DB_FONTES.texto500,
    fontWeight: "500",
    fontSize: 14,
  },
});
