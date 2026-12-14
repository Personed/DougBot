import {
  type AppNotification,
  useArtifactsWeek,
  useOverview,
  usePortalOverview,
  useRoutines,
  useVideoReviews,
  useWorkingRuns,
} from "@talos/client";
import { cleanNotificationApprovalTitle, isCodeApprovalTitle } from "@talos/client/lib/approval-lead";
import { formatTime } from "@talos/client/lib/format";
import { portalClientName, portalCountWords } from "@talos/client/lib/portal";
import { LinearGradient } from "expo-linear-gradient";
import { createContext, memo, type ReactNode, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text as RNText, StyleSheet, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk, headerCarbonLook } from "@/ui/glass-look";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { Thumb } from "../activity/DecisionRow";
import { noticeThumbPath } from "../activity/decisions";
import { useNoticeTitle } from "../activity/noticeTitle";
import { useClientChanges, useDecisions } from "../activity/useDecisions";
import { todayGlance } from "../calendar/agenda";
import { useAgenda } from "../calendar/hooks";
import { type ToolShown, useAllTools } from "../chats/AllSheet";
import { adjustmentsHref } from "../chats/glance";
import { usePortalOn } from "../portal/hooks";
import { AgentFace } from "../shared/Face";
import { useDirectory, useOrgId } from "../shared/hooks";
import { useWorkingNow } from "../shared/queries";
import { type HomeWidget, widgetChoices } from "./widgets";

/** A widget's height (rule 11: compact, about 144). */
export const WIDGET_H = 144;
/** A small widget's corner: the strip's 22 less the 8 around it (rounded inside rounded). */
const MINI_RADIUS = 14;

const LIME = ["#FBBF24", "#D97706", "#B45309"] as const;
/** The week's seven days, oldest first, as keys. */
const DAYS = ["d6", "d5", "d4", "d3", "d2", "d1", "d0"] as const;

interface FrameProps {
  label: string;
  /** Something waits: the small green dot before the label. */
  hot?: boolean;
  /** The big number or word, and the small words after it. */
  big: string;
  small?: string;
  /** The widget that leads the row gets the lit corner. */
  lit?: boolean;
  children?: ReactNode;
}

/**
 * The same widgets small (Conversas' "Hoje" opened, the owner on 4 December 2026): each one's label and figure on a
 * low glass card in a row, no foot. Every widget below reads its own data as it does on the row, so the two never say
 * different numbers.
 */
const Mini = createContext(false);
export function MiniWidgets({ children }: { children: ReactNode }) {
  return <Mini.Provider value>{children}</Mini.Provider>;
}

/** The widget's glass, its tiny label, its big figure, and what it is about at its foot (`.wd` of the mockup). */
export const WidgetFrame = memo(function WidgetFrame({
  label,
  hot = false,
  big,
  small,
  lit = false,
  children,
}: FrameProps) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const mini = useContext(Mini);
  if (mini)
    return (
      // A step under the strip's own glass (`plate`), so the small cards stand apart from it while letting the top
      // ambient glow read softly behind them.
      <GlassCard
        kind="plate"
        radius={MINI_RADIUS}
        style={[styles.mini, { backgroundColor: headerCarbonLook(scheme).miniCardFill }]}
      >
        <View style={styles.head}>
          {hot ? <View style={[styles.hot, { backgroundColor: scheme === "dark" ? "#D97706" : "#d8a100" }]} /> : null}
          <RNText numberOfLines={1} maxFontSizeMultiplier={1.2} style={[styles.miniLabel, { color: ink.label }]}>
            {label.toUpperCase()}
          </RNText>
        </View>
        <RNText numberOfLines={1} maxFontSizeMultiplier={1.15} style={[styles.miniBig, { color: ink.ink }]}>
          {big}
          {small ? <RNText style={[styles.miniSmall, { color: ink.ink2 }]}>{` ${small}`}</RNText> : null}
        </RNText>
      </GlassCard>
    );
  return (
    <GlassCard radius={24} lit={lit} style={styles.card}>
      <View style={styles.head}>
        {hot ? <View style={[styles.hot, { backgroundColor: scheme === "dark" ? "#D97706" : "#d8a100" }]} /> : null}
        <RNText numberOfLines={1} maxFontSizeMultiplier={1.2} style={[styles.label, { color: ink.label }]}>
          {label.toUpperCase()}
        </RNText>
      </View>
      <RNText numberOfLines={1} maxFontSizeMultiplier={1.15} style={[styles.big, { color: ink.ink }]}>
        {big}
        {small ? <RNText style={[styles.small, { color: ink.ink2 }]}>{` ${small}`}</RNText> : null}
      </RNText>
      <View style={styles.foot}>{children}</View>
    </GlassCard>
  );
});

/** The widget's foot: a mark, then a bold line and a quiet one, over a hairline (`.mrow`). */
function FootRow({ mark, title, line }: { mark?: ReactNode; title: string; line?: string }) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  return (
    <View style={[styles.row, { borderTopColor: ink.hair }]}>
      {mark}
      <View style={styles.rowWords}>
        <RNText
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={[styles.rowTitle, { color: ink.ink }]}
        >
          {title}
        </RNText>
        {line ? (
          <RNText
            numberOfLines={1}
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
            style={[styles.rowLine, { color: ink.ink3 }]}
          >
            {line}
          </RNText>
        ) : null}
      </View>
    </View>
  );
}

/** A client's initial in a silver disc (`.cini`). */
function Initial({ name }: { name: string }) {
  const { scheme } = useTheme();
  return (
    <LinearGradient
      colors={scheme === "dark" ? ["#FAFAFA", "#A1A1AA"] : ["#FFFFFF", "#D4D4D8"]}
      start={{ x: 0.15, y: 0 }}
      end={{ x: 0.85, y: 1 }}
      style={styles.initial}
    >
      <RNText style={styles.initialText}>{(Array.from(name.trim())[0] ?? "?").toUpperCase()}</RNText>
    </LinearGradient>
  );
}

/** A thin lime progress bar (`.prog`), `share` between 0 and 1. */
function Progress({ share }: { share: number }) {
  const { scheme } = useTheme();
  return (
    <View
      style={[
        styles.track,
        { backgroundColor: scheme === "dark" ? "rgba(255, 255, 255, 0.08)" : "rgba(13, 14, 12, 0.08)" },
      ]}
    >
      <LinearGradient
        colors={LIME}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={[styles.fill, { width: `${Math.round(Math.max(0.04, Math.min(1, share)) * 100)}%` }]}
      />
    </View>
  );
}

// ── One component per widget: each reads only what it shows, and only while it is on the row. ──

function Decisions({ lit }: { lit: boolean }) {
  const { t } = useTranslation();
  // The Decisões tab's own read (`useDecisions`): the two always say the same number.
  const { waiting, count, state } = useDecisions();
  const first = waiting[0];
  return (
    <WidgetFrame
      label={t("mobile.vidro.home.w.decisions")}
      hot={state === "ready" && count > 0}
      big={state === "ready" ? String(count) : "—"}
      small={t("mobile.vidro.home.waiting")}
      lit={lit}
    >
      {state === "error" ? (
        <FootRow title={t("mobile.vidro.home.readFailed")} />
      ) : state === "loading" ? null : first ? (
        <FirstDecision n={first} />
      ) : (
        <FootRow title={t("mobile.vidro.home.nothingWaits")} />
      )}
    </WidgetFrame>
  );
}

/**
 * The first decision as the mockups' widget says it (`.mrow`): what it is ('Post “Cacau e canela”'), who asks and
 * when or where ("Rosa · amanhã 10h"), with the thing's own picture when it has one (the post's cover), else who asks.
 */
function FirstDecision({ n }: { n: AppNotification }) {
  const { t } = useTranslation();
  const { title } = useNoticeTitle(n);
  const dir = useDirectory();
  const orgId = useOrgId();
  const actor = n.actors[0];
  const who = actor ? dir.nameOf({ type: actor.type === "agent" ? "agent" : "person", id: actor.id }) : undefined;
  const rawWhat =
    n.kind === "approval" && isCodeApprovalTitle(n.latest.title)
      ? (cleanNotificationApprovalTitle(n.latest.title, n.latest.text) ?? t("approval.titles.run_code"))
      : n.latest.title;
  const what = n.kind === "approval" && rawWhat ? rawWhat : title;
  const line = [who, n.kind === "approval" ? n.latest.detail : null].filter(Boolean).join(" · ");
  const thumb = noticeThumbPath(orgId, n);
  return (
    <FootRow
      mark={
        thumb ? (
          <View style={styles.thumb}>
            <Thumb path={thumb} />
          </View>
        ) : actor?.type === "agent" ? (
          <AgentFace agentId={actor.id} size={30} live={false} />
        ) : undefined
      }
      title={what}
      {...(line ? { line } : {})}
    />
  );
}

function Changes({ lit }: { lit: boolean }) {
  const { t } = useTranslation();
  // The portal's overview, the bridge's or the embedded portal's: the posts clients asked to change (`changesOf`).
  const { total, asking, state } = useClientChanges();
  const first = asking[0];
  return (
    <WidgetFrame
      label={t("mobile.vidro.home.w.changes")}
      hot={state === "ready" && total > 0}
      big={state === "ready" ? String(total) : "—"}
      small={t("mobile.vidro.home.fromClients")}
      lit={lit}
    >
      {state === "error" ? (
        <FootRow title={t("mobile.vidro.home.readFailed")} />
      ) : state === "loading" ? null : first ? (
        <FootRow
          mark={<Initial name={portalClientName(first.client)} />}
          title={portalClientName(first.client)}
          line={t("mobile.vidro.home.requests", { count: first.count })}
        />
      ) : (
        <FootRow title={t("mobile.vidro.home.noRequests")} />
      )}
    </WidgetFrame>
  );
}

function Working({ lit }: { lit: boolean }) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const dir = useDirectory();
  const work = useWorkingNow();
  // Until the runs came, no number (never a "0" that turns into 3).
  const ready = useWorkingRuns(useOrgId()).data !== undefined;
  const first = work[0];
  const name = first ? (dir.anyAgent(first.agentId)?.name ?? "") : "";
  const share = first?.plan && first.plan.total > 0 ? first.plan.done / first.plan.total : 0.5;
  return (
    <WidgetFrame
      label={t("mobile.vidro.home.w.working")}
      big={ready ? String(work.length) : "—"}
      small={t("mobile.vidro.home.working")}
      lit={lit}
    >
      {!ready ? null : first ? (
        <View style={[styles.row, styles.rowWork]}>
          <AgentFace agentId={first.agentId} size={22} live={false} />
          <View style={styles.rowWords}>
            <RNText numberOfLines={1} style={[styles.rowTitle, { color: glassInk(scheme).ink }]}>
              {name}
            </RNText>
            <Progress share={share} />
          </View>
        </View>
      ) : (
        <FootRow title={t("mobile.vidro.home.nobodyWorking")} />
      )}
    </WidgetFrame>
  );
}

function Portal({ lit }: { lit: boolean }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const overview = usePortalOverview(orgId, true).data;
  const clients = overview?.clients ?? [];
  const waiting = clients.reduce((n, c) => n + (c.counts.approval ?? 0), 0);
  const first = clients.find((c) => (c.counts.approval ?? 0) > 0);
  return (
    <WidgetFrame
      label={t("mobile.vidro.home.w.portal")}
      hot={waiting > 0}
      big={overview ? String(waiting) : "—"}
      small={t("mobile.vidro.home.toApprove")}
      lit={lit}
    >
      {!overview ? null : first ? (
        <FootRow
          mark={<Initial name={portalClientName(first.client)} />}
          title={portalClientName(first.client)}
          line={t("mobile.vidro.home.withClient")}
        />
      ) : (
        <FootRow title={portalCountWords(t, clients)} />
      )}
    </WidgetFrame>
  );
}

function Review({ lit }: { lit: boolean }) {
  const { t } = useTranslation();
  const all = useVideoReviews(useOrgId()).data;
  const reviews = (all ?? []).filter((r) => r.status === "in_review");
  const first = reviews[0];
  return (
    <WidgetFrame
      label={t("mobile.vidro.home.w.review")}
      hot={reviews.length > 0}
      big={all ? String(reviews.length) : "—"}
      small={t("mobile.vidro.home.toSee")}
      lit={lit}
    >
      {all ? <FootRow title={first ? first.title : t("mobile.vidro.home.noVideos")} /> : null}
    </WidgetFrame>
  );
}

function Deliveries({ lit }: { lit: boolean }) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  // The seven days counted on the server, the web's number: a busy week is counted whole.
  const days = useArtifactsWeek(useOrgId(), "agents").data;
  const bars = days ?? [0, 0, 0, 0, 0, 0, 0];
  const total = bars.reduce((a, b) => a + b, 0);
  const top = Math.max(1, ...bars);
  return (
    <WidgetFrame
      label={t("mobile.vidro.home.w.deliveries")}
      big={days ? String(total) : "—"}
      small={t("mobile.vidro.home.thisWeek")}
      lit={lit}
    >
      <View style={styles.bars} accessibilityElementsHidden importantForAccessibility="no">
        {bars
          .map((n, i) => ({ n, key: DAYS[i] ?? "d" }))
          .map(({ n, key }) =>
            n > 0 ? (
              <LinearGradient
                key={key}
                colors={LIME}
                style={[styles.bar, { height: `${Math.round((n / top) * 100)}%` }]}
              />
            ) : (
              <View
                key={key}
                style={[
                  styles.bar,
                  styles.barEmpty,
                  { backgroundColor: scheme === "dark" ? "rgba(255, 255, 255, 0.08)" : "rgba(13, 14, 12, 0.08)" },
                ]}
              />
            ),
          )}
      </View>
    </WidgetFrame>
  );
}

function AiUsage({ lit }: { lit: boolean }) {
  const { t } = useTranslation();
  const used = useOverview(useOrgId()).data?.budgetUsedPercent;
  const share = typeof used === "number" ? used / 100 : 0;
  return (
    <WidgetFrame
      label={t("mobile.vidro.home.w.aiUsage")}
      big={typeof used === "number" ? `${Math.round(used)}%` : "…"}
      small={t("mobile.vidro.home.ofPlan")}
      lit={lit}
    >
      <View style={styles.meterRoom}>
        <Progress share={share} />
      </View>
    </WidgetFrame>
  );
}

function CountOf({
  tool,
  label,
  small,
  empty,
  lit,
}: {
  tool: ToolShown | undefined;
  label: string;
  small: string;
  empty: string;
  lit: boolean;
}) {
  const count = tool?.count ?? 0;
  return (
    <WidgetFrame label={label} hot={count > 0} big={String(count)} small={small} lit={lit}>
      <FootRow title={count > 0 ? (tool?.label ?? "") : empty} />
    </WidgetFrame>
  );
}

function WhatsApp({ lit }: { lit: boolean }) {
  const { t } = useTranslation();
  const tool = useAllTools({ whatsappCount: true }).tools.find((x) => x.key === "whatsapp");
  return (
    <CountOf
      tool={tool}
      label={t("mobile.vidro.home.w.whatsapp")}
      small={t("mobile.vidro.home.newChats")}
      empty={t("mobile.vidro.home.allRead")}
      lit={lit}
    />
  );
}

function Tasks({ lit }: { lit: boolean }) {
  const { t } = useTranslation();
  const tool = useAllTools({ whatsappCount: false }).tools.find((x) => x.key === "issues");
  return (
    <CountOf
      tool={tool}
      label={t("mobile.vidro.home.w.tasks")}
      small={t("mobile.vidro.home.withYou")}
      empty={t("mobile.vidro.home.noTasks")}
      lit={lit}
    />
  );
}

function Routines({ lit }: { lit: boolean }) {
  const { t } = useTranslation();
  const data = useRoutines(useOrgId()).data;
  const on = (data ?? []).filter((r) => !r.pausedReason);
  return (
    <WidgetFrame
      label={t("mobile.vidro.home.w.routines")}
      big={data ? String(on.length) : "—"}
      small={t("mobile.vidro.home.automatic")}
      lit={lit}
    >
      {data ? <FootRow title={on[0]?.name ?? t("mobile.vidro.home.noRoutines")} /> : null}
    </WidgetFrame>
  );
}

/**
 * Agenda de hoje (the mockup's second page): how many things today holds, and the next one still to come, its time
 * and name over who it belongs to or what it is about ("10:00 Aurora" / "Doug faz a ata").
 */
function Agenda({ lit }: { lit: boolean }) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const { query, scheduleItems, today } = useAgenda();
  const glance = useMemo(
    () => (query.data ? todayGlance(scheduleItems, today, new Date()) : null),
    [query.data, scheduleItems, today],
  );
  const next = glance?.next?.item;
  const at = glance?.next?.at;
  const owner = next ? (next.owners?.[0] ?? next.owner) : undefined;
  const about = next?.description?.split("\n")[0]?.trim() || (owner ? dir.nameOf(owner) : "");
  const when = next && at ? (next.allDay ? t("calendar.allDay") : formatTime(i18n.language, at.toISOString())) : "";
  return (
    <WidgetFrame
      label={t("mobile.vidro.home.w.agenda")}
      big={glance ? String(glance.count) : "—"}
      {...(glance ? { small: t("mobile.vidro.agenda.events", { count: glance.count }) } : {})}
      lit={lit}
    >
      {next ? (
        <FootRow title={`${when} ${next.title}`} {...(about ? { line: about } : {})} />
      ) : glance ? (
        <FootRow title={t("mobile.vidro.agenda.nothingToday")} />
      ) : null}
    </WidgetFrame>
  );
}

const BODIES: Record<HomeWidget, ((p: { lit: boolean }) => ReactNode) | null> = {
  decisions: Decisions,
  changes: Changes,
  working: Working,
  agenda: Agenda,
  portal: Portal,
  review: Review,
  deliveries: Deliveries,
  aiUsage: AiUsage,
  whatsapp: WhatsApp,
  tasks: Tasks,
  routines: Routines,
};

/** Where a widget's tap goes: the place that holds what it shows. */
export function widgetHref(
  id: HomeWidget,
  portalClients: readonly { client: string; counts: { adjusting?: number } }[],
): string {
  switch (id) {
    case "decisions":
      return "/activity";
    case "changes":
      return adjustmentsHref(portalClients);
    case "working":
      return "/task-manager";
    case "portal":
      return "/portal";
    case "review":
      return "/reviews";
    case "deliveries":
      return "/drive";
    case "aiUsage":
      return "/usage";
    case "whatsapp":
      return "/whatsapp";
    case "tasks":
      return "/issues";
    case "routines":
      return "/routines";
    case "agenda":
      return "/calendar";
  }
}

/** One widget's body by its id. */
export const WidgetBody = memo(function WidgetBody({ id, lit }: { id: HomeWidget; lit: boolean }) {
  const Body = BODIES[id];
  return Body ? <Body lit={lit} /> : null;
});

/** The widgets this workspace can show: the portal's only where it has one, WhatsApp's only where it is on. */
export function useAvailableWidgets(whatsapp: boolean): Set<HomeWidget> {
  const portal = usePortalOn();
  return useMemo(() => {
    // What the workspace can show is the web's rule (`widgetChoices`): without the portal none of its widgets.
    const here = widgetChoices(portal) as readonly string[];
    const all = new Set<HomeWidget>(
      Object.keys(BODIES).filter((k) => BODIES[k as HomeWidget] && here.includes(k)) as HomeWidget[],
    );
    if (!whatsapp) all.delete("whatsapp");
    return all;
  }, [portal, whatsapp]);
}

const styles = StyleSheet.create({
  // The decision's own picture in the widget's row (`.mth`): 30, its corner 8.
  thumb: { width: 30, height: 30, borderRadius: 8, overflow: "hidden" },
  card: { height: WIDGET_H, paddingTop: 11, paddingHorizontal: 13, paddingBottom: 12 },
  // A small widget: wide enough for its label in capitals, low enough that the list stays in sight.
  mini: { minWidth: 100, maxWidth: 176, paddingTop: 10, paddingBottom: 10, paddingHorizontal: 10, gap: 2 },
  miniLabel: { flexShrink: 1, fontFamily: DB_FONTES.texto500, fontSize: 9.5, letterSpacing: 1.1 },
  miniBig: { fontFamily: DB_FONTES.titulo800, fontSize: 24, lineHeight: 30, letterSpacing: -0.9 },
  miniSmall: { fontFamily: DB_FONTES.texto600, fontSize: 12, letterSpacing: 0 },
  head: { flexDirection: "row", alignItems: "center", gap: 6 },
  hot: { width: 5, height: 5, borderRadius: 3 },
  label: { fontFamily: DB_FONTES.texto500, fontSize: 8.5, letterSpacing: 1.2 },
  big: { fontFamily: DB_FONTES.titulo800, fontSize: 36, lineHeight: 40, letterSpacing: -1.6, marginTop: 5 },
  small: { fontFamily: DB_FONTES.texto600, fontSize: 14, letterSpacing: 0 },
  foot: { marginTop: "auto" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  rowWork: { paddingTop: 8 },
  rowWords: { flex: 1, minWidth: 0 },
  rowTitle: { fontFamily: DB_FONTES.texto600, fontSize: 14, lineHeight: 18 },
  rowLine: { fontFamily: DB_FONTES.texto400, fontSize: 12, lineHeight: 16 },
  initial: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  initialText: { fontFamily: DB_FONTES.titulo800, fontSize: 11, color: "#0A0A0A" },
  track: { height: 3, borderRadius: 2, marginTop: 5, overflow: "hidden" },
  fill: { height: "100%", borderRadius: 2 },
  meterRoom: { paddingBottom: 6 },
  bars: { flexDirection: "row", alignItems: "flex-end", gap: 4, height: 40 },
  bar: { flex: 1, borderRadius: 4, minHeight: 4 },
  barEmpty: { height: "18%" },
});
