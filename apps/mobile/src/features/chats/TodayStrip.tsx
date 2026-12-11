import { usePortalOverview } from "@talos/client";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text as RNText, ScrollView, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { DB_DARK, DB_FONTES } from "@/brand/tokens";
import { readValueSync, STORED, writeValueSync } from "@/lib/storage";
import { haptics, Icon, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk, glassLook, headerCarbonLook } from "@/ui/glass-look";
import { OPEN_SPRING, useLightMotion, useOpenMotion } from "@/ui/motion/light";
import { router } from "@/ui/navigation";
import { PressScale } from "@/ui/PressScale";
import { PAGE_X, TOUCH } from "@/ui/rhythm";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { useClientChanges, useDecisions } from "../activity/useDecisions";
import { AddWidgetSheet } from "../home/AddWidgetSheet";
import { useHomeWidgets } from "../home/useHomeWidgets";
import { MiniWidgets, useAvailableWidgets, WidgetBody, widgetHref } from "../home/WidgetBodies";
import { widgetsShown } from "../home/widgets";
import { usePortalOn } from "../portal/hooks";
import { useOrgId } from "../shared/hooks";
import { useWorkingNow } from "../shared/queries";
import { useWhatsAppShown } from "../whatsapp/logic";
import { StoppedRow, useStoppedParts } from "./StoppedLine";
import { todaySummary } from "./today";

/** The card's line: a finger's 44, its corner half of it. */
const LINE_H = 44;
/** The round "+" at the row's end. */
const ADD = 40;

/**
 * "Hoje" over Conversas' title (the owner, 4 December 2026): a small card that starts closed, one line of the kit's
 * glass with what it holds in a few words ("● Rosa parou · 4 decisões · 1 alteração ⌄"; the dot amber while something
 * stopped or waits on the person) and a chevron. Opened: what stopped work as a row (its notices whole in a sheet),
 * then the person's own widgets small in a row (the web's home widgets, the same choice kept on the server,
 * `useHomeWidgets`), each opening its place, and the round "+" that chooses which show (`AddWidgetSheet`). Open or
 * closed is remembered on the phone.
 */
export function TodayStrip() {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const light = useLightMotion();
  const moves = useOpenMotion();
  const ink = glassInk(scheme);
  const carbon = headerCarbonLook(scheme);
  const [open, setOpen] = useState(() => readValueSync(STORED.todayOpen) === "1");
  const [choosing, setChoosing] = useState(false);
  const { widgets, defaults, setWidgets } = useHomeWidgets();
  const available = useAvailableWidgets(useWhatsAppShown());
  const shown = useMemo(() => widgetsShown(widgets, available, defaults), [widgets, available, defaults]);
  // What a choice starts from: the row as it shows while the person never chose, else their own list.
  const base = defaults ? shown : widgets;
  const portalClients = usePortalOverview(useOrgId(), usePortalOn()).data?.clients ?? [];
  const stopped = useStoppedParts();
  const decisions = useDecisions();
  const changes = useClientChanges();
  const work = useWorkingNow();
  const summary = todaySummary({
    shown,
    stopped: stopped.parts,
    decisions: decisions.state === "ready" ? decisions.count : 0,
    changes: changes.state === "ready" ? changes.total : 0,
    working: new Set(work.map((w) => w.agentId)).size,
    open,
  });
  // A number and its word never part at a line's end: the summary wraps at a " · ".
  const words = summary.parts.length
    ? summary.parts
        .map((p) =>
          p.kind === "stopped"
            ? p.text
            : t(`mobile.chats.today.${p.kind}`, { count: p.count }).replace(/(\d) /u, "$1 "),
        )
        .join(" · ")
    : // Open, with only what stopped to say: its row below says it, and the line is the card's name.
      open && stopped.parts.length > 0
      ? t("mobile.time.today")
      : t("mobile.vidro.home.nothingWaits");
  const toggle = () => {
    haptics.selection();
    setOpen((was) => {
      writeValueSync(STORED.todayOpen, was ? "0" : "1");
      return !was;
    });
  };
  // The chevron turns as the card opens (UI thread) on the card's own spring, at once with the system's Reduce Motion.
  const turn = useSharedValue(open ? 180 : 0);
  useEffect(() => {
    turn.value = light ? withSpring(open ? 180 : 0, OPEN_SPRING) : open ? 180 : 0;
  }, [open, light, turn]);
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value}deg` }] }));
  const add = glassLook(scheme, "clear");
  return (
    <View style={styles.wrap}>
      <Animated.View layout={moves.slide}>
        <GlassCard kind="card" radius={LINE_H / 2} style={[styles.card, { backgroundColor: carbon.dailyCardFill }]}>
          <PressScale
            to={0.98}
            fill={false}
            onPress={toggle}
            accessibilityRole="button"
            accessibilityLabel={words}
            accessibilityState={{ expanded: open }}
          >
            <View style={styles.line}>
              {/* Amber while something stopped or waits on the person (the only waiting color), else the green. */}
              <View style={[styles.dot, { backgroundColor: summary.calls ? DB_DARK.atencao : "#d8a100" }]} />
              <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[styles.words, { color: ink.ink }]}>
                {words}
              </RNText>
              <Animated.View style={chevron}>
                <Icon name="chev" size={14} color={ink.ink2} />
              </Animated.View>
            </View>
          </PressScale>
          {open ? (
            <Animated.View entering={moves.in} exiting={moves.out} style={styles.inside}>
              {stopped.parts.length > 0 ? <StoppedRow parts={stopped.parts} /> : null}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.row}
                keyboardShouldPersistTaps="handled"
              >
                <MiniWidgets>
                  {shown.map((id) => (
                    <PressScale
                      key={id}
                      to={0.96}
                      fill={false}
                      onPress={() => router.push(widgetHref(id, portalClients) as never)}
                      accessibilityRole="button"
                    >
                      <WidgetBody id={id} lit={false} />
                    </PressScale>
                  ))}
                </MiniWidgets>
                {/* What shows here is the person's: the round "+" opens every widget there is, each put or taken. */}
                <PressScale
                  to={0.9}
                  fill={false}
                  onPress={() => setChoosing(true)}
                  accessibilityRole="button"
                  accessibilityLabel={t("mobile.vidro.home.addWidget")}
                  hitSlop={(TOUCH - ADD) / 2}
                >
                  <View
                    style={[
                      styles.add,
                      { backgroundColor: add.solid, ...add.rim, borderWidth: add.rimWidth, borderRadius: ADD / 2 },
                    ]}
                  >
                    <View>
                      <Icon name="plus" size={16} color={ink.ink2} />
                    </View>
                  </View>
                </PressScale>
              </ScrollView>
            </Animated.View>
          ) : null}
        </GlassCard>
      </Animated.View>
      <AddWidgetSheet
        open={choosing}
        onClose={() => setChoosing(false)}
        chosen={base}
        available={available}
        onChange={setWidgets}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: PAGE_X, paddingTop: 4, paddingBottom: 4 },
  card: { overflow: "hidden" },
  line: {
    minHeight: LINE_H,
    paddingLeft: 16,
    paddingRight: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  // Whole, never cut (rule 17): at a large text size it wraps at a " · " and the card grows.
  words: { flex: 1, minWidth: 0, fontFamily: DB_FONTES.texto500, fontSize: 15, lineHeight: 20 },
  // What it holds, 8 from the card's sides and bottom, 8 apart (rule 8).
  inside: { paddingHorizontal: 8, paddingBottom: 8, gap: 8 },
  row: { gap: 8, alignItems: "center" },
  add: { width: ADD, height: ADD, alignItems: "center", justifyContent: "center" },
});
