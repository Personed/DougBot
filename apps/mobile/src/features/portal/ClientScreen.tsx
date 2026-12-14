import type { PortalItem, PortalPlan } from "@talos/client";
import {
  isPortalOff,
  usePortalBoard,
  usePortalOverview,
  usePortalPlan,
  usePortalTasks,
  usePortalToSchedule,
} from "@talos/client";
import {
  portalClientColors,
  portalClientLogos,
  portalClientName,
  portalMonthName,
  portalPostedByMonth,
  portalTaskNumbers,
} from "@talos/client/lib/portal";
import { Stack } from "expo-router";
import { type ReactElement, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  type RefreshControlProps,
  Text as RNText,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DB_FONTES } from "@/brand/tokens";
import { EmptyState, Icon, SkeletonList, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk } from "@/ui/glass-look";
import { goBack } from "@/ui/navigation";
import { PressScale } from "@/ui/PressScale";
import { SCREEN_X } from "@/ui/rhythm";
import { Stage } from "@/ui/Stage";
import { useOrgId, usePullRefresh } from "../shared/hooks";
import { showActionSheet } from "../shared/PickerSheet";
import { RetryLine } from "../shared/TeamSkyEmpty";
import { GlassSegment } from "./glass-parts";
import { usePortalRights, usePortalWords } from "./hooks";
import { cardOfItem, glassBoardPaint, stageDot, toScheduleOf } from "./model";
import { PlanBoard } from "./PlanBoard";
import { PlanCalendar } from "./PlanCalendar";
import { ClientMark, PortalNotice } from "./parts";
import { ScheduleSheet } from "./ScheduleSheet";
import { PostCard, StageBoard } from "./StageBoard";
import { useClientLogo } from "./useClientLogo";
import type { PortalWords } from "./words";

/** The four views the links still open (`?tab=`): the Quadro by stage, the schedule, what was posted, the materials. */
type Tab = "board" | "plan" | "posted" | "materials";
type Section = "plan" | "materials";
type PlanView = "board" | "calendar";

/**
 * One client of the portal (ADR 9001) in the redesign (docs/adr/doug-0057-redesign-vidro-celular.md, rule 14), pushed from the
 * Portal tab: the way back, the client's mark and name with the view in green under it ("Cronograma estratégico") and
 * "···"; then Cronograma | Materiais and, for the schedule, Quadro | Calendário, each a glass switch; then the board as
 * Trello's (glass lists side by side, cards without covers, cards and lists dragged, everything renamed in place:
 * `PlanBoard`) or the month (`PlanCalendar`). "···" holds the rest: the search and a new list over the board, the Quadro
 * by stage (`StageBoard`, cards between To do and In production), what was posted, and "Agendar" while approved posts
 * wait for a date. A card opens its own screen, where every field is edited in place.
 */
export function ClientScreen({ client, initialTab = "plan" }: { client: string; initialTab?: Tab }) {
  const w = usePortalWords();
  const { t } = useTranslation();
  const orgId = useOrgId();
  const insets = useSafeAreaInsets();
  const ink = glassInk(useTheme().scheme);
  const board = usePortalBoard(orgId, client);
  const plan = usePortalPlan(orgId, client);
  const numbers = portalTaskNumbers(usePortalTasks(orgId).data);
  const [section, setSection] = useState<Section>(initialTab === "materials" ? "materials" : "plan");
  const [view, setView] = useState<PlanView>("board");
  // The Quadro by stage and Postados are "···"'s: shown over the switches until one of them is picked again.
  const [extra, setExtra] = useState<"stages" | "posted" | null>(
    initialTab === "board" ? "stages" : initialTab === "posted" ? "posted" : null,
  );
  const [tools, setTools] = useState(false);
  const [newListAt, setNewListAt] = useState(0);
  const { changes } = usePortalRights();
  // Approved posts nobody released yet, this client's: "Agendar" in "···" and on the Quadro's approved cards.
  const toSchedule = toScheduleOf(usePortalToSchedule(orgId, changes).data?.items, client);
  const [scheduling, setScheduling] = useState<{ open: boolean; start: PortalItem | null }>({
    open: false,
    start: null,
  });
  const openSchedule = (start: PortalItem | null) => setScheduling({ open: true, start });
  const pull = usePullRefresh(() => Promise.all([board.refetch(), plan.refetch()]));
  const off = isPortalOff(board.error);
  const posted = board.data?.items.posted.length ?? 0;
  const lists = extra === null;
  const shown = lists ? plan : board;
  const refresh = <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />;
  const subtitle = t(`mobile.vidro.board.subtitle.${extra ?? section}`);
  const pickSection = (next: Section) => {
    setExtra(null);
    setSection(next);
  };
  const menu = () =>
    showActionSheet(portalClientName(client), [
      ...(extra === null && view === "board"
        ? [
            {
              label: tools ? t("mobile.vidro.board.hideSearch") : t("mobile.vidro.board.search"),
              icon: "search" as const,
              onPress: () => setTools((x) => !x),
            },
            ...(changes
              ? [{ label: w.newList, icon: "plus" as const, onPress: () => setNewListAt((n) => n + 1) }]
              : []),
          ]
        : []),
      extra === "stages"
        ? { label: t("mobile.vidro.board.toPlan"), icon: "calendar" as const, onPress: () => setExtra(null) }
        : { label: t("mobile.vidro.board.byStage"), icon: "list" as const, onPress: () => setExtra("stages") },
      extra === "posted"
        ? { label: t("mobile.vidro.board.toPlan"), icon: "calendar" as const, onPress: () => setExtra(null) }
        : {
            label: posted > 0 ? t("mobile.vidro.board.postedCount", { count: posted }) : w.tabs.posted,
            icon: "check" as const,
            onPress: () => setExtra("posted"),
          },
      ...(changes && toSchedule.length > 0
        ? [
            {
              label: t("mobile.vidro.board.schedule", { count: toSchedule.length }),
              icon: "clock" as const,
              onPress: () => openSchedule(null),
            },
          ]
        : []),
    ]);
  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <Stack.Screen options={{ headerShown: false }} />
      <Stage />
      <KeyboardAvoidingView
        style={styles.screen}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={insets.top}
      >
        <ClientHead client={client} subtitle={subtitle} onMore={menu} />
        <View style={styles.switches}>
          <GlassSegment
            value={extra === null ? section : null}
            onChange={pickSection}
            items={[
              { key: "plan", label: t("mobile.vidro.board.section.plan") },
              { key: "materials", label: t("mobile.vidro.board.section.materials") },
            ]}
          />
          {section === "plan" && extra === null ? (
            <GlassSegment
              value={view}
              onChange={setView}
              items={[
                { key: "board", label: t("mobile.vidro.board.view.board") },
                { key: "calendar", label: t("mobile.vidro.board.view.calendar") },
              ]}
            />
          ) : null}
        </View>
        {off ? (
          <EmptyState size="page" icon="check" title={w.off} subtitle={w.offText} />
        ) : shown.isLoading ? (
          <View style={styles.in}>
            <SkeletonList rows={5} />
          </View>
        ) : !shown.data ? (
          <View style={styles.in}>
            <RetryLine onRetry={() => void shown.refetch()} />
          </View>
        ) : lists && plan.data ? (
          <View style={styles.screen}>
            <PortalNotice state={plan.data.state} />
            {section === "materials" ? (
              <RNText style={[styles.intro, { color: ink.ink3 }]}>{w.materialsIntro}</RNText>
            ) : null}
            {section === "plan" && view === "calendar" ? (
              <PlanCalendar client={client} plan={plan.data} numbers={numbers} />
            ) : (
              <PlanBoard
                key={section}
                client={client}
                plan={plan.data}
                section={section}
                numbers={numbers}
                refreshing={pull.refreshing}
                onRefresh={pull.onRefresh}
                showTools={tools}
                newListAt={newListAt}
              />
            )}
          </View>
        ) : extra === "stages" && board.data ? (
          <View style={styles.screen}>
            <PortalNotice state={board.data.state} />
            <StageBoard
              client={client}
              board={board.data}
              plan={plan.data}
              numbers={numbers}
              refreshing={pull.refreshing}
              onRefresh={pull.onRefresh}
              onSchedule={changes ? openSchedule : null}
            />
          </View>
        ) : board.data ? (
          <Posted
            w={w}
            client={client}
            items={board.data.items.posted}
            plan={plan.data}
            numbers={numbers}
            refresh={refresh}
          />
        ) : null}
      </KeyboardAvoidingView>
      {changes ? (
        <ScheduleSheet
          open={scheduling.open}
          items={toSchedule}
          start={scheduling.start}
          onClose={() => setScheduling((x) => ({ ...x, open: false }))}
        />
      ) : null}
    </View>
  );
}

/**
 * The redesign's head over a board: back, the client's mark and name, what this view is in green under it, and "···"
 * in a round glass plate.
 */
function ClientHead({ client, subtitle, onMore }: { client: string; subtitle: string; onMore: () => void }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const clients = usePortalOverview(orgId).data?.clients;
  const summary = clients?.find((x) => x.client === client);
  const logo = portalClientLogos(clients).get(client);
  const color = portalClientColors(clients).get(client);
  const name = summary?.name || portalClientName(client);
  const { changes } = usePortalRights();
  const e = usePortalWords().clientEdit;
  const logoTo = useClientLogo(client);
  const changeLogo = () =>
    showActionSheet(e.changeLogo, [
      { label: e.choosePicture, icon: "image", onPress: () => void logoTo.fromLibrary() },
      { label: e.chooseFile, icon: "file", onPress: () => void logoTo.fromFiles() },
      ...(logo ? [{ label: e.removePicture, icon: "trash" as const, destructive: true, onPress: logoTo.remove }] : []),
    ]);
  return (
    <View style={styles.head}>
      <Pressable
        onPress={() => goBack("/portal")}
        accessibilityRole="button"
        accessibilityLabel={t("mobile.vidro.board.back")}
        hitSlop={10}
        style={styles.back}
      >
        <Icon name="back" size={22} color={ink.ink} />
      </Pressable>
      {/* Who may change the portal's clients taps the logo to change it (the same as the client's sheet). */}
      <Pressable
        onPress={changes ? changeLogo : undefined}
        disabled={!changes || logoTo.busy}
        accessibilityRole={changes ? "button" : undefined}
        accessibilityLabel={changes ? e.changeLogo : name}
        hitSlop={6}
        style={({ pressed }) => [styles.mark, pressed ? styles.markPressed : null]}
      >
        <ClientMark client={client} logo={logo} color={color} size={32} />
      </Pressable>
      <View style={styles.headWords}>
        <RNText accessibilityRole="header" numberOfLines={1} style={[styles.headName, { color: ink.ink }]}>
          {name}
        </RNText>
        <RNText numberOfLines={1} style={[styles.headSub, { color: ink.green }]}>
          {subtitle}
        </RNText>
      </View>
      <PressScale
        onPress={onMore}
        accessibilityRole="button"
        accessibilityLabel={t("mobile.vidro.board.more")}
        hitSlop={4}
      >
        <GlassCard kind="clear" radius={22} style={styles.more}>
          <Icon name="more" size={19} color={ink.ink} />
        </GlassCard>
      </PressScale>
    </View>
  );
}

/** What went out, newest first under the month it went out, as the board's cards on the board's light. */
function Posted({
  w,
  client,
  items,
  plan,
  numbers,
  refresh,
}: {
  w: PortalWords;
  client: string;
  items: PortalItem[];
  plan: PortalPlan | undefined;
  numbers: Map<string, number>;
  refresh: ReactElement<RefreshControlProps>;
}) {
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const insets = useSafeAreaInsets();
  const paint = glassBoardPaint(scheme === "dark");
  if (items.length === 0) return <EmptyState size="page" icon="check" title={w.noPosted} />;
  return (
    <ScrollView refreshControl={refresh} contentContainerStyle={[styles.posted, { paddingBottom: insets.bottom + 24 }]}>
      {portalPostedByMonth(items).map((group) => (
        <GlassCard key={group.month ?? "none"} radius={20} style={styles.month}>
          <View>
            <View style={styles.monthHead} accessibilityRole="header">
              <View style={[styles.monthDot, { backgroundColor: stageDot("posted", scheme === "dark") }]} />
              <RNText style={[styles.monthName, { color: ink.ink }]}>
                {group.month ? portalMonthName(i18n.language, group.month) : w.noDate}
              </RNText>
              <RNText style={[styles.tabular, styles.monthCount, { color: ink.ink3 }]}>
                {String(group.items.length)}
              </RNText>
            </View>
            <View style={styles.monthCards}>
              {group.items.map((item) => (
                <PostCard
                  key={item.id}
                  w={w}
                  client={client}
                  item={item}
                  card={cardOfItem(plan, item.id)}
                  column="posted"
                  paint={paint}
                  numbers={numbers}
                  posted
                />
              ))}
            </View>
          </View>
        </GlassCard>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  in: { paddingHorizontal: 16, paddingTop: 16, gap: 16 },
  intro: {
    paddingHorizontal: SCREEN_X,
    paddingBottom: 4,
    fontFamily: DB_FONTES.texto400,
    fontSize: 13,
    lineHeight: 18,
  },
  // The mockup's `.ctop`: back, the 32 mark, name and the green line, "···" (44 round) at the end.
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 10,
    paddingRight: 14,
    paddingTop: 2,
    paddingBottom: 12,
  },
  back: { width: 32, height: 44, alignItems: "center", justifyContent: "center" },
  mark: { borderRadius: 10, overflow: "hidden" },
  markPressed: { opacity: 0.7 },
  headWords: { flex: 1, minWidth: 0 },
  headName: { fontFamily: DB_FONTES.titulo800, fontSize: 17, lineHeight: 22, letterSpacing: -0.3 },
  headSub: { fontFamily: DB_FONTES.texto400, fontSize: 12, lineHeight: 16 },
  more: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  // The two switches on one row (`.btop`), the second pushed to the end.
  switches: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  posted: { padding: 16, gap: 12 },
  month: { overflow: "hidden" },
  monthHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 10,
  },
  monthDot: { width: 8, height: 8, borderRadius: 4 },
  monthName: { flex: 1, minWidth: 0, fontFamily: DB_FONTES.titulo800, fontSize: 14.5 },
  monthCount: { fontFamily: DB_FONTES.texto500, fontSize: 12 },
  monthCards: { paddingHorizontal: 8, paddingBottom: 8, gap: 8 },
  tabular: { fontVariant: ["tabular-nums"] },
});
