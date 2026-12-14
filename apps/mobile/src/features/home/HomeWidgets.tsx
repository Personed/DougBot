import { usePortalOverview } from "@talos/client";
import { LinearGradient } from "expo-linear-gradient";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text as RNText, StyleSheet, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  Easing,
  interpolate,
  interpolateColor,
  type SharedValue,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { DB_FONTES } from "@/brand/tokens";
import { recordAction } from "@/lib/breadcrumbs";
import { uiThreadCaught } from "@/lib/ui-thread-errors";
import { haptics, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { PressScale } from "@/ui/PressScale";
import { SCREEN_X } from "@/ui/rhythm";
import { usePortalOn } from "../portal/hooks";
import { useOrgId } from "../shared/hooks";
import { useWhatsAppShown } from "../whatsapp/logic";
import { AddWidgetSheet } from "./AddWidgetSheet";
import { useHomeWidgets } from "./useHomeWidgets";
import { useAvailableWidgets, WIDGET_H, WidgetBody, widgetHref } from "./WidgetBodies";
import { dropIndex, type HomeWidget, moveWidget, widgetPages, widgetsShown } from "./widgets";

const SIDE = SCREEN_X;
const PAGE_GAP = 12;
const PAIR_GAP = 10;
/** Room above and beside the widgets while editing, so each one's "−" is never cut (rule 11). */
const EDIT_ROOM = 12;

/**
 * The home's widgets (rule 11): a row that swipes sideways a page at a time, two widgets to a page, page dots under it
 * that stretch as it moves (UI thread). Holding a widget edits the row: they jiggle, each gets a "−", a widget held and
 * dragged moves among the others, "+ Widget" opens the sheet of every widget there is and "Pronto" ends it. The choice
 * is each person's (`useHomeWidgets`).
 */
export function HomeWidgets() {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const { reducedMotion, scheme } = useTheme();
  const ink = glassInk(scheme);
  const { widgets, defaults, setWidgets } = useHomeWidgets();
  const available = useAvailableWidgets(useWhatsAppShown());
  const shown = useMemo(() => widgetsShown(widgets, available, defaults), [widgets, available, defaults]);
  // What an edit starts from: the row as it shows while the person never chose (the defaults with what took a missing
  // one's place, Time agora for Alterações without the portal), else their own list, whatever of it can't show here.
  const base = defaults ? shown : widgets;
  const pages = widgetPages(shown);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const pageW = width - SIDE * 2;
  const cellW = (pageW - PAIR_GAP) / 2;
  const x = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    // Never throws (`ui-thread-errors.ts`). A finite number only, as the vertical roots do: the dots divide by the
    // page's step and interpolate with it.
    try {
      const offset = e?.contentOffset?.x;
      x.value = typeof offset === "number" && Number.isFinite(offset) ? offset : 0;
    } catch (error) {
      uiThreadCaught("scroll:HomeWidgets", error);
    }
  });
  const portalClients = usePortalOverview(useOrgId(), usePortalOn()).data?.clients ?? [];

  const startEditing = useCallback(() => {
    haptics.medium();
    recordAction("HomeWidgets", "edit_start");
    setEditing(true);
  }, []);
  const remove = useCallback(
    (id: HomeWidget) => {
      haptics.selection();
      recordAction("HomeWidgets", "remove");
      setWidgets(base.filter((w) => w !== id));
    },
    [base, setWidgets],
  );
  const move = useCallback(
    (id: HomeWidget, dx: number) => {
      const from = shown.indexOf(id);
      const to = dropIndex(from, dx, cellW + PAIR_GAP, shown.length);
      if (to === from) return;
      haptics.selection();
      recordAction("HomeWidgets", "reorder");
      // Moved among what shows, kept in place among the rest of the person's list.
      const target = shown[to];
      setWidgets(
        moveWidget(base, id, target ? base.filter((w) => w !== id).indexOf(target) + (to > from ? 1 : 0) : base.length),
      );
    },
    [shown, base, setWidgets, cellW],
  );
  const moveBy = useCallback(
    (id: HomeWidget, delta: -1 | 1) => {
      const from = shown.indexOf(id);
      const to = Math.max(0, Math.min(shown.length - 1, from + delta));
      if (from < 0 || to === from) return;
      haptics.selection();
      recordAction("HomeWidgets", "reorder");
      const target = shown[to];
      setWidgets(
        moveWidget(base, id, target ? base.filter((w) => w !== id).indexOf(target) + (to > from ? 1 : 0) : base.length),
      );
    },
    [shown, base, setWidgets],
  );
  const open = useCallback(
    (id: HomeWidget) => {
      recordAction("HomeWidgets", "open_widget");
      router.push(widgetHref(id, portalClients) as never);
    },
    [portalClients],
  );
  const add = useCallback(() => {
    recordAction("HomeWidgets", "add_widget_open");
    setAdding(true);
  }, []);

  return (
    <View>
      {editing ? (
        <View style={styles.editBar}>
          <PressScale onPress={add} accessibilityRole="button" accessibilityLabel={t("mobile.vidro.home.addWidget")}>
            <GlassCard kind="clear" radius={999} style={styles.pill}>
              <RNText style={[styles.pillWords, { color: ink.ink }]}>{`+ ${t("mobile.vidro.home.widget")}`}</RNText>
            </GlassCard>
          </PressScale>
          <RNText numberOfLines={1} maxFontSizeMultiplier={1.2} style={[styles.editHint, { color: ink.ink3 }]}>
            {t("mobile.vidro.home.dragToOrder")}
          </RNText>
          <PressScale
            onPress={() => setEditing(false)}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.vidro.home.done")}
          >
            <Chrome label={t("mobile.vidro.home.done")} />
          </PressScale>
        </View>
      ) : null}
      {shown.length === 0 ? (
        <View style={styles.emptyRow}>
          <PressScale onPress={add} accessibilityRole="button" accessibilityLabel={t("mobile.vidro.home.addWidget")}>
            <GlassCard kind="clear" radius={22} style={styles.empty}>
              <RNText style={[styles.pillWords, { color: ink.ink2 }]}>{`+ ${t("mobile.vidro.home.widget")}`}</RNText>
            </GlassCard>
          </PressScale>
        </View>
      ) : (
        <Animated.ScrollView
          horizontal
          onScroll={onScroll}
          scrollEventThrottle={16}
          showsHorizontalScrollIndicator={false}
          snapToInterval={pageW + PAGE_GAP}
          decelerationRate="fast"
          disableIntervalMomentum
          contentContainerStyle={[styles.track, editing ? styles.trackEditing : null]}
        >
          {pages.map((page, p) => (
            <View key={page.join(":")} style={[styles.page, { width: pageW }]}>
              {page.map((id, i) => (
                <Cell
                  key={id}
                  id={id}
                  width={cellW}
                  lit={p === 0 && i === 0}
                  index={p * 2 + i}
                  total={shown.length}
                  editing={editing}
                  still={reducedMotion}
                  onOpen={open}
                  onHold={startEditing}
                  onRemove={remove}
                  onMove={move}
                  onMoveBy={moveBy}
                  holdLabel={t("mobile.vidro.home.hold")}
                  moveUpLabel={t("mobile.dashboards.organize.up")}
                  moveDownLabel={t("mobile.dashboards.organize.down")}
                  removeLabel={t("mobile.vidro.home.remove", { name: t(`mobile.vidro.home.w.${id}`) })}
                />
              ))}
            </View>
          ))}
        </Animated.ScrollView>
      )}
      {pages.length > 1 ? <PageDots count={pages.length} x={x} step={pageW + PAGE_GAP} /> : null}
      <AddWidgetSheet
        open={adding}
        onClose={() => setAdding(false)}
        chosen={base}
        available={available}
        onChange={setWidgets}
      />
    </View>
  );
}

/** "Pronto": the mockup's silver chrome button (dark), clear glass in light. */
function Chrome({ label }: { label: string }) {
  const { scheme } = useTheme();
  if (scheme === "light")
    return (
      <GlassCard kind="clear" radius={999} style={styles.pill}>
        <RNText style={[styles.pillWords, styles.bold, { color: "#0D0E0C" }]}>{label}</RNText>
      </GlassCard>
    );
  return (
    <LinearGradient colors={["#F6F8FA", "#AEB5BD"]} style={[styles.pill, styles.chrome]}>
      <RNText style={[styles.pillWords, styles.bold, { color: "#0A0A0A" }]}>{label}</RNText>
    </LinearGradient>
  );
}

interface CellProps {
  id: HomeWidget;
  width: number;
  lit: boolean;
  index: number;
  total: number;
  editing: boolean;
  still: boolean;
  onOpen: (id: HomeWidget) => void;
  onHold: () => void;
  onRemove: (id: HomeWidget) => void;
  onMove: (id: HomeWidget, dx: number) => void;
  onMoveBy: (id: HomeWidget, delta: -1 | 1) => void;
  holdLabel: string;
  moveUpLabel: string;
  moveDownLabel: string;
  removeLabel: string;
}

/**
 * One widget: a tap opens what it shows, a hold starts editing. Editing, it jiggles (each a little out of step), shows
 * its "−", and a hold then drag moves it (Gesture Handler and Reanimated, all on the UI thread until it lands).
 */
const Cell = memo(function Cell({
  id,
  width,
  lit,
  index,
  total,
  editing,
  still,
  onOpen,
  onHold,
  onRemove,
  onMove,
  onMoveBy,
  holdLabel,
  moveUpLabel,
  moveDownLabel,
  removeLabel,
}: CellProps) {
  const { scheme } = useTheme();
  const tilt = useSharedValue(0);
  const dx = useSharedValue(0);
  const dy = useSharedValue(0);
  const lifted = useSharedValue(0);
  useEffect(() => {
    if (editing && !still) {
      // A soft sine swing, each widget at its own pace (130 to 150 ms a side), so the row never ticks in unison.
      const side = { duration: 130 + (index % 3) * 10, easing: Easing.inOut(Easing.sin) };
      tilt.value = withDelay(
        (index % 3) * 70,
        withRepeat(withSequence(withTiming(-1.2, side), withTiming(1.2, side)), -1, true),
      );
    } else {
      cancelAnimation(tilt);
      tilt.value = withTiming(0, { duration: 120 });
    }
  }, [editing, still, index, tilt]);
  const drag = Gesture.Pan()
    .enabled(editing)
    .activateAfterLongPress(180)
    .onStart(() => {
      lifted.value = withSpring(1, { damping: 18, stiffness: 300 });
    })
    .onUpdate((e) => {
      dx.value = e.translationX;
      dy.value = e.translationY;
    })
    .onEnd((e) => {
      // `scheduleOnRN`, from `react-native-worklets`: Reanimated's own `runOnJS` is deprecated and logs on every call.
      scheduleOnRN(onMove, id, e.translationX);
    })
    .onFinalize(() => {
      dx.value = withSpring(0, { damping: 20, stiffness: 260 });
      dy.value = withSpring(0, { damping: 20, stiffness: 260 });
      lifted.value = withSpring(0);
    });
  const moving = useAnimatedStyle(() => ({
    zIndex: lifted.value > 0.01 ? 10 : 0,
    transform: [
      { translateX: dx.value },
      { translateY: dy.value },
      { rotate: `${tilt.value + lifted.value * 3}deg` },
      { scale: 1 + lifted.value * 0.04 },
    ],
  }));
  return (
    <GestureDetector gesture={drag}>
      <Animated.View style={[{ width }, moving]}>
        <Pressable
          onPress={editing ? undefined : () => onOpen(id)}
          onLongPress={editing ? undefined : onHold}
          delayLongPress={420}
          accessibilityRole="button"
          accessibilityHint={editing ? undefined : holdLabel}
          accessibilityActions={[
            ...(!editing ? [{ name: "edit", label: holdLabel }] : []),
            { name: "remove", label: removeLabel },
            ...(index > 0 ? [{ name: "moveEarlier", label: moveUpLabel }] : []),
            ...(index < total - 1 ? [{ name: "moveLater", label: moveDownLabel }] : []),
          ]}
          onAccessibilityAction={(e) => {
            switch (e.nativeEvent.actionName) {
              case "edit":
                onHold();
                break;
              case "remove":
                onRemove(id);
                break;
              case "moveEarlier":
                onMoveBy(id, -1);
                break;
              case "moveLater":
                onMoveBy(id, 1);
                break;
            }
          }}
        >
          <WidgetBody id={id} lit={lit} />
        </Pressable>
        {editing ? (
          <Pressable
            onPress={() => onRemove(id)}
            accessibilityRole="button"
            accessibilityLabel={removeLabel}
            hitSlop={10}
            style={styles.minusSpot}
          >
            <LinearGradient
              colors={scheme === "dark" ? ["#FAFAFA", "#71717A"] : ["#FFFFFF", "#DDE2E6"]}
              start={{ x: 0.15, y: 0 }}
              end={{ x: 0.85, y: 1 }}
              style={[styles.minus, scheme === "light" ? styles.minusLight : null]}
            >
              <RNText style={styles.minusWord}>−</RNText>
            </LinearGradient>
          </Pressable>
        ) : null}
      </Animated.View>
    </GestureDetector>
  );
});

/** The page dots: the one on show stretches to 18 and turns silver, following the swipe (UI thread). */
function PageDots({ count, x, step }: { count: number; x: SharedValue<number>; step: number }) {
  return (
    <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no">
      {Array.from({ length: count }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: one dot per page, in order
        <Dot key={i} i={i} x={x} step={step} />
      ))}
    </View>
  );
}

function Dot({ i, x, step }: { i: number; x: SharedValue<number>; step: number }) {
  const { scheme } = useTheme();
  const off = scheme === "dark" ? "rgba(255, 255, 255, 0.18)" : "rgba(13, 14, 12, 0.15)";
  const on = scheme === "dark" ? "#D4D4D8" : "#A1A1AA";
  const style = useAnimatedStyle(() => {
    // A page's step is its width plus the gap: a layout that hasn't measured yet hands over 0 or a negative one, and
    // `x / 0` is `Infinity` (or `NaN` for 0/0), which `interpolate` carries into the width and the colour it returns.
    // A narrow phone with the largest text can also make it negative. The dot then keeps its resting width.
    if (!(step > 0) || !Number.isFinite(step) || !Number.isFinite(x.value)) return { width: 6, backgroundColor: off };
    const at = interpolate(x.value / step, [i - 1, i, i + 1], [0, 1, 0], "clamp");
    const width = 6 + 12 * at;
    return {
      width: Number.isFinite(width) ? width : 6,
      backgroundColor: interpolateColor(at, [0, 1], [off, on]),
    };
  });
  return <Animated.View style={[styles.dot, style]} />;
}

const styles = StyleSheet.create({
  track: { paddingHorizontal: SIDE, gap: PAGE_GAP, paddingTop: 2, paddingBottom: 4 },
  trackEditing: { paddingTop: EDIT_ROOM, paddingBottom: 8 },
  page: { flexDirection: "row", gap: PAIR_GAP, height: WIDGET_H },
  editBar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: SCREEN_X, paddingBottom: 4 },
  pill: { height: 32, paddingHorizontal: 14, alignItems: "center", justifyContent: "center", borderRadius: 16 },
  chrome: { borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255, 255, 255, 0.6)" },
  pillWords: { fontFamily: DB_FONTES.texto600, fontSize: 13 },
  bold: { fontFamily: DB_FONTES.texto700 },
  // Capitals drawn by the style, never by changing the translated words (ADR 0122).
  editHint: {
    flex: 1,
    textAlign: "center",
    fontFamily: DB_FONTES.texto500,
    fontSize: 10,
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  emptyRow: { paddingHorizontal: SIDE, paddingBottom: 4 },
  empty: { height: 72, alignItems: "center", justifyContent: "center" },
  minusSpot: { position: "absolute", left: -8, top: -8 },
  minus: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  minusLight: { borderWidth: 1, borderColor: "rgba(13, 14, 12, 0.12)" },
  minusWord: { fontFamily: DB_FONTES.titulo800, fontSize: 15, lineHeight: 17, color: "#0A0A0A" },
  dots: { flexDirection: "row", justifyContent: "center", gap: 6, marginTop: 10 },
  dot: { height: 6, borderRadius: 3 },
});
