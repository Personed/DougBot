import {
  type AppNotification,
  type Approval,
  keys,
  type NotificationCount,
  type NotificationCounts,
  type PortalItem,
  type Routine,
  useAiStatus,
  useApprovals,
  useDecideProposals,
  useNotificationAction,
  useNotificationBulkPending,
  useNotificationCount,
  useNotifications,
  useProposals,
  useRoutines,
} from "@talos/client";
import { approvalOriginWords } from "@talos/client/lib/approval-origin";
import { approvalDoing } from "@talos/client/lib/approval-words";
import { errorText, restrictionLine } from "@talos/client/lib/errors";
import { upperFirst } from "@talos/client/lib/format";
import { mediaWord } from "@talos/client/lib/media";
import { latestText } from "@talos/client/lib/message-body";
import { canClearAll, canReadAll, teamWatchOf } from "@talos/client/lib/notifications";
import { usageLimitLine } from "@talos/client/lib/person-usage";
import { portalClientName } from "@talos/client/lib/portal";
import { isOpen, proposalWhy } from "@talos/client/lib/proposals";
import { labShape } from "@talos/client/lib/simple-mode";
import { usageCapNoticeLine } from "@talos/client/lib/usage-caps";
import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import type { TFunction } from "i18next";
import { memo, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, RefreshControl, StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, LayoutAnimationConfig, LinearTransition } from "react-native-reanimated";
import { webPathOpensHere } from "@/lib/store";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  Filters,
  type HeaderAction,
  IconButton,
  type IconName,
  LIST_AVATAR,
  LIST_INSET,
  ListRow,
  PersonAvatar,
  PULL_TINT,
  SectionHeader,
  SkeletonList,
  SwipeRow,
  Text,
  useReducedMotion,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { PAGE_X } from "@/ui/rhythm";
import { approvalAction } from "../approvals/logic";
import { approvalHeadline, useApproveNow } from "../approvals/parts";
import type { AskKind } from "../chat/ask-store";
import { ASK_ICON } from "../chat/asks";
import { SeeAllRow } from "../chats/HomeSection";
import { dashboardWaitingCard } from "../dashboards/logic";
import { isDeviceNotice } from "../devices/logic";
import { DeviceNoticeActions, DeviceNoticeCard } from "../devices/notices";
import { notificationHref, notificationWebPath, routineHref } from "../links/logic";
import { openWebPath } from "../links/open-web";
import { useToSchedule } from "../portal/hooks";
import { ScheduleOneSheet } from "../portal/ScheduleOneSheet";
import { clearPresentedPushes } from "../push/stale";
import { ChangeRequestCard } from "../right-hand/SettingsCard";
import { matches } from "../search/logic";
import { AdminAskAdd } from "../shared/AdminAsk";
import { AgentFace, Face } from "../shared/Face";
import { useColors, useDirectory, useOrgId, usePullRefresh, useWhen } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { Tile } from "../shared/parts";
import { useWaitingApprovals } from "../shared/queries";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { RetryLine } from "../shared/TeamSkyEmpty";
import { SmallSearchField } from "../shell/TabScreen";
import { UsageLimitActions } from "../usage/people";
import { DecisionRow } from "./DecisionRow";
import { decisionCount, noticeThumbPath, portalThumbPath } from "./decisions";
import {
  type ActivityFilter,
  activitySections,
  approvalDoingLine,
  type DayGroup,
  DECISION_CHIPS,
  type DecisionChip,
  type DecisionKind,
  decisionKindOf,
  decisionsFor,
  emojisOf,
  joinRequestLine,
  nextRoutine,
  placeOf,
  type SayWords,
  subtitleOf,
  upcomingDay,
  type WaitingCardKind,
  waitingCardOf,
} from "./logic";
import { useNoticeTitle } from "./noticeTitle";

/**
 * Atividade: what waits on you on top as the chat's request cards (who asks, the kind, the exact request, why, and the
 * decision on the card: Aprovar · Recusar, the page's one primary on the first card), or, with nothing waiting, the sky
 * with the team and "Nada esperando você", then the next real event (a routine's next run); then the rest by day as
 * loose rows. Nothing counts down on a request (ADR 0273). How many wait is said once, on the section (the pills
 * carry no counts). Swipe a row right to mark read or unread, left for "Feito" (a toast offers Desfazer). Tapping opens
 * where it happened. Loading: rows of the list's own shape; a load that failed is one gray line over what was kept.
 */
export function ActivityScreen() {
  return (
    // "Pronto para agendar" opens its sheet over the page.
    <SheetHostProvider>
      <ActivityPage />
    </SheetHostProvider>
  );
}

/** What Decisões shows: a kind of decision (Tudo, Aprovar, Conectar, Gastos), or the history (Histórico, Feitas). */
type View_ = DecisionChip | "history" | "done";

const filterOf = (view: View_): ActivityFilter => (view === "history" ? "all" : view === "done" ? "done" : "waiting");

function ActivityPage() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  // `?filter=waiting`: opened from Conversas' "Esperando você" (Tudo; each visit with it does). `all` and `done` open
  // the history as before.
  const params = useLocalSearchParams<{ filter?: string; at?: string }>();
  // The lab's shape (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26, §3): this place is Notificações, the
  // history alone; a decision is made on its card in the conversation, which a notice opens.
  const lab = labShape(useOrg().org);
  const [view, setView] = useState<View_>(
    params.filter === "all" || (lab && params.filter !== "done")
      ? "history"
      : params.filter === "done"
        ? "done"
        : "all",
  );
  const asked = params.filter === "waiting" ? (params.at ?? "link") : null;
  useEffect(() => {
    if (asked) setView(lab ? "history" : "all");
  }, [asked, lab]);
  const filter = filterOf(view);
  const list = useNotifications(orgId, filter);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const counts = list.data?.pages[0]?.counts;
  const { waiting, days } = activitySections(items, filter);
  // The same count the home's Decisões widget shows (`decisionCount`): one read, one number.
  const waitingCount = decisionCount(waiting, counts);
  useBadgeAgrees(orgId, list.data ? waitingCount : null);
  const chip: DecisionChip = view === "history" || view === "done" ? "all" : view;
  // Procurar in place: the decisions and the history whose words hold what is typed.
  const [query, setQuery] = useState("");
  const said = (n: (typeof items)[number]) => matches(query, n.latest.title, n.latest.text, n.latest.quote);
  // An idea the team can take shows once, under "Ideias do time" (the `dec` mockup), never also as a decision.
  const ideas = useProposals(orgId).data;
  const listed = new Set((ideas ?? []).filter((p) => isOpen(p) && p.canDecide).map((p) => p.id));
  const shown = decisionsFor(waiting, chip)
    .filter(said)
    .filter((n) => !(n.source.proposalId && listed.has(n.source.proposalId)));
  // Approved posts ready to schedule (the portal's, for who may schedule): their own rows.
  const toSchedule = useToSchedule().items;
  const pull = usePullRefresh(list.refetch);
  const unreadCount = useNotificationCount(orgId).data?.unread;
  const readAll = useReadAll(filter, counts, unreadCount);
  const clearAll = useClearAll(filter, counts, items);
  // The requests behind approval rows, by id: a row says what the agent wants to do once its request is known.
  const approvals = useApprovals(orgId).data;
  const approvalById = useMemo(() => new Map((approvals ?? []).map((a) => [a.id, a])), [approvals]);
  const reduced = useReducedMotion();
  // A decision taken while the page shows fades out and the rest close up; a new one fades in.
  const cardMotion = reduced ? {} : { entering: CARD_IN, exiting: CARD_OUT, layout: LinearTransition };
  // Tudo says how many only once the list came: while it loads or after it failed, the word alone (never "Tudo · 0").
  const chipLabel = (c: DecisionChip) =>
    c === "all"
      ? list.data
        ? t("mobile.vidro.places.chipAll", { count: waitingCount })
        : t("mobile.vidro.places.chip.all")
      : t(`mobile.vidro.places.chip.${c}`);
  const deciding = view !== "done" && !lab;
  const inHistory = view === "history" || view === "done";
  const failed = list.isError && !list.data;
  // While words are typed only what they find shows: the page's other rows wait for "Cancelar".
  const asIs = !query.trim();
  return (
    // Pushed from the top bar's button (the owner, 4 December 2026: out of the tab bar), with its way back; the small
    // title and the small search beside it (rule 5), "Limpar tudo" in the bar.
    <PushedLargeTitle
      title={lab ? t("notifications.title") : t("mobile.vidro.place.decisions")}
      keyboard
      aside={<SmallSearchField value={query} onChangeText={setQuery} placeholder={t("mobile.vidro.search")} />}
      {...(clearAll
        ? {
            right: (
              <IconButton
                icon={clearAll.icon}
                label={clearAll.label}
                disabled={clearAll.disabled ?? false}
                onPress={clearAll.onPress}
              />
            ),
          }
        : {})}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={PULL_TINT} />}
    >
      <Filters
        items={
          lab
            ? // Notificações: everything, or what is done.
              [
                { key: "history", label: t("mobile.vidro.places.chip.history") },
                { key: "done", label: t("mobile.activity.filter.done") },
              ]
            : inHistory
              ? // In the history: the way back to the decisions, and the history's own two views.
                [
                  { key: "all", label: chipLabel("all") },
                  { key: "history", label: t("mobile.vidro.places.chip.history"), divider: true },
                  { key: "done", label: t("mobile.activity.filter.done") },
                ]
              : // The mock's four chips; only Tudo says how many: the kinds are a way to look, not more numbers.
                DECISION_CHIPS.map((c) => ({ key: c, label: chipLabel(c) }))
        }
        value={view}
        onChange={(key) => setView(key as View_)}
      />
      {asIs && readAll ? (
        <View style={styles.bulkBar}>
          <Button
            variant="secondary"
            size="sm"
            label={t("notifications.readAll")}
            disabled={readAll.disabled}
            onPress={readAll.onPress}
          />
        </View>
      ) : null}
      {deciding && shown.length > 0 ? (
        <LayoutAnimationConfig skipEntering skipExiting>
          <View style={styles.cards}>
            {shown.map((n, i) => (
              <Animated.View key={n.id} {...cardMotion}>
                {isDeviceNotice(n.kind) ? <DeviceNoticeCard item={n} first={i === 0} /> : <DecisionView item={n} />}
              </Animated.View>
            ))}
          </View>
        </LayoutAnimationConfig>
      ) : list.isLoading ? (
        <SkeletonList rows={4} />
      ) : failed ? (
        <RetryLine onRetry={() => void list.refetch()} />
      ) : deciding && !asIs ? (
        <EmptyState size="inline" title={t("mobile.find.nothing", { q: query.trim() })} />
      ) : deciding ? (
        // Nothing needs a decision of this kind; posts to schedule still do, so the clear sky waits for those too.
        toSchedule.length === 0 || chip !== "all" ? (
          chip === "all" ? (
            <AllClear />
          ) : (
            <EmptyState size="inline" title={t("mobile.vidro.places.noneOfKind")} />
          )
        ) : null
      ) : days.length === 0 ? (
        // Notificações lists what waits above the days: its line only when nothing shows at all (it said "Nada
        // concluído" over four requests waiting).
        lab && view === "history" ? (
          waiting.filter(said).length > 0 ? null : (
            <EmptyState
              size="inline"
              title={asIs ? t("mobile.activity.empty") : t("mobile.find.nothing", { q: query.trim() })}
            />
          )
        ) : (
          <EmptyState size="inline" title={t("mobile.activity.noneDone")} />
        )
      ) : null}
      {/* Approved posts ready to schedule: a tap opens the day and time. */}
      {asIs && deciding && (chip === "all" || chip === "approve") && !list.isLoading ? (
        <ToSchedule items={toSchedule} />
      ) : null}
      {/* What the team suggests: ideas to turn into the agents' way of working. */}
      {asIs && deciding && chip === "all" && !list.isLoading ? <TeamIdeas /> : null}
      {/* The history a tap away, under what waits (the chips keep the mock's four). */}
      {asIs && !inHistory && !lab && !list.isLoading && !failed ? (
        <SeeAllRow label={t("mobile.vidro.places.seeHistory")} onPress={() => setView("history")} />
      ) : null}
      {/* Kept rows under a load that failed: the line says so, what loaded stays readable. */}
      {list.isError && list.data && !list.isLoading ? <RetryLine onRetry={() => void list.refetch()} /> : null}
      {/* Notificações: what waits on the person first, each row opening its card in the conversation. */}
      {lab && view === "history" && waiting.filter(said).length > 0 ? (
        <View>
          <SectionHeader title={t("lab.home.waiting")} />
          {waiting.filter(said).map((n, i) => (
            <ActivityRow
              key={n.id}
              item={n}
              approval={
                n.kind === "approval" && n.source.approvalId ? approvalById.get(n.source.approvalId) : undefined
              }
              divider={i > 0}
            />
          ))}
        </View>
      ) : null}
      {days.map(([group, groupItems]) => (
        <View key={group}>
          <SectionHeader title={t(`mobile.activity.day.${group satisfies DayGroup}`)} />
          {/* Loose rows on the page, as Conversas' (no card around them). */}
          {groupItems.filter(said).map((n, i) => (
            <ActivityRow
              key={n.id}
              item={n}
              approval={
                n.kind === "approval" && n.source.approvalId ? approvalById.get(n.source.approvalId) : undefined
              }
              divider={i > 0}
            />
          ))}
        </View>
      ))}
      {list.hasNextPage && (!deciding || lab) ? (
        <Pressable
          onPress={() => void list.fetchNextPage()}
          accessibilityRole="button"
          style={({ pressed }) => [styles.more, pressed && styles.morePressed]}
        >
          <Text variant="small" tone="muted">
            {t("mobile.activity.more")}
          </Text>
        </Pressable>
      ) : null}
    </PushedLargeTitle>
  );
}

/** Each kind's square on its row, where no face or picture leads it. */
const DECISION_ICON: Record<DecisionKind, IconName> = {
  approve: "checkc",
  connect: "plug",
  spend: "coin",
  other: "chat",
};

/** An approval that spends money (ads, a payment, a budget): the coin, as Gastos' own decisions. */
const spends = (request: { scope?: string | null; tool?: string | null } | undefined) =>
  /spend|pay|charge|budget|billing/i.test(`${request?.scope ?? ""} ${request?.tool ?? ""}`);

/**
 * One thing waiting on you, as Decisões' glass row: who asks or the kind's square, the exact request, who · where ·
 * when (or the time left), and the decision at the right: Aprovar in green where it is decided here, else the way
 * to it (Conectar, Responder, Ver) in clear glass. The whole row opens where it is decided, with the why and the rest.
 * A limit keeps its choices under the row.
 */
function DecisionView({ item: n }: { item: AppNotification }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const when = useWhen();
  const act = useNotificationAction(orgId);
  const card = waitingCardOf(n);
  // A widget's alert, or an agent asking to publish a dashboard (ADR 0135): its own word, line and "Open".
  const dash = dashboardWaitingCard(n, t as unknown as (key: string, values?: Record<string, unknown>) => string);
  // A request's title in words, from the request itself (the notification keeps the tool's raw title).
  const waitingApprovals = useWaitingApprovals();
  const request = waitingApprovals.find((a) => a.id === n.source.approvalId);
  // One notification per approval card: how many on it still wait for you.
  const onCard = request?.messageId ? waitingApprovals.filter((a) => a.messageId === request.messageId).length : 0;
  // Decided here when it stands for one request this person may decide; a card of several opens where they are, and
  // money going out is seen on its own screen before it is approved ("Ver", the `dec` mockup's R$ 40).
  const decidable = card.kind === "approval" && request?.canDecide && onCard <= 1 && !spends(request) ? request : null;
  // Someone asking to join: who asked (the first names, how many in all), with their faces.
  const join = card.kind === "join" ? joinRequestLine(t, n) : null;
  const notice = useNoticeTitle(n);
  // What the right hand found (ADR 0177 §1): the problem in the reader's language, and its way out on the button.
  const found = teamWatchOf(n);
  const title =
    card.kind === "approval" && request
      ? [
          // What goes out by its own name ('Post "Cacau e canela"'), as the conversation's card says it.
          approvalHeadline(t, request, i18n.language),
          onCard > 1 ? t("approval.all.waitingCount", { count: onCard }) : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : join
        ? join.text
        : card.kind === "limit" || found
          ? notice.title
          : (dash?.title ?? card.title);
  // A routine's trouble opens the routine; the computer being ready, Connect an AI while no agent has one.
  const ai = useAiStatus(orgId, n.kind === "computer_ready").data;
  // The lab's shape: an approval or a proposal opens its card in the conversation.
  const href = notificationHref(n, ai, { inConversation: labShape(useOrg().org) });
  // Only external billing off iOS (`store-rules.ts`) or operator-only `company_request` has no native screen.
  const rawWeb = href ? null : notificationWebPath(n, orgId);
  const web = rawWeb && webPathOpensHere(rawWeb) ? rawWeb : null;
  const actor = n.actors[0];
  const who = actor ? { type: actor.type === "agent" ? "agent" : "person", id: actor.id } : null;
  const name = dir.nameOf(who);
  const kind = dash ? { icon: "chart" as const, label: dash.kind } : kindOf(t, card.kind, n.source.screen);
  // When it was asked (an approval: when the agent asked), never a countdown (ADR 0273).
  const asked = card.kind === "approval" ? (request?.createdAt ?? n.createdAt) : n.updatedAt;
  const place = placeOf(n);
  const decision = decisionKindOf(n.kind);
  const button = found?.act
    ? (t as unknown as (key: string) => string)(found.act)
    : dash
      ? t("mobile.activityNow.open")
      : decision === "connect"
        ? t("mobile.vidro.places.connect")
        : card.kind === "approval"
          ? // A request decided on its own screen (several on one card, or one only its screen shows): "Ver".
            t("mobile.vidro.places.see")
          : t(`mobile.activityNow.${card.action}`);
  const open = () => {
    if (n.readAt === null) act.mutate({ type: "read", item: n, read: true });
    if (href) router.push(href);
    else if (web) openWebPath(web);
  };
  // A person who asks leads with their face; the people asking to join with theirs; anything else the kind's square.
  const leading =
    who && who.type !== "agent" ? (
      <Face who={who} size={52} live={false} radius={16} />
    ) : join ? (
      <View style={[styles.faces, styles.square]}>
        {join.faces.map((face, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two names at most, and two people can share one
          <View key={`${i}-${face}`} style={i > 0 ? styles.overlap : undefined}>
            <PersonAvatar name={face} size={join.faces.length > 1 ? 32 : 52} />
          </View>
        ))}
      </View>
    ) : undefined;
  // A request says who asks and what it is about ("Rosa · Café Aurora · amanhã 10h", the mockups' row); the rest who
  // and where, and when it arrived.
  const about =
    card.kind === "approval" || decision === "connect" ? (n.latest.detail ?? request?.detail ?? null) : null;
  const sub = (about ? [name, about] : [name, place, when.short(asked)]).filter(Boolean).join(" · ");
  const action = decidable ? (
    <ApproveHere approval={decidable} />
  ) : (href || web) && card.kind !== "limit" ? (
    <Button variant="secondary" size="sm" label={button} onPress={open} />
  ) : null;
  return (
    <DecisionRow
      {...(leading
        ? { leading }
        : { icon: decision === "other" ? kind.icon : spends(request) ? "coin" : DECISION_ICON[decision] })}
      // A decision about a file (a live file's conversation, a piece to review): its picture, the icon without one.
      thumb={leading ? null : noticeThumbPath(orgId, n)}
      title={title || kind.label}
      sub={sub}
      action={action}
      {...(href || web ? { onPress: open } : {})}
      accessibilityLabel={[name, kind.label, title].filter(Boolean).join(", ")}
    >
      {card.kind === "limit" ? (
        <>
          <Text variant="footnote" tone="muted">
            {usageLimitLine(t, n)}
          </Text>
          <UsageLimitActions n={n} />
        </>
      ) : null}
    </DecisionRow>
  );
}

/**
 * Each kind in the chat request card's words and icons ("Pede sua aprovação" with the shield, "Pergunta", "Precisa de
 * você no navegador" or "no computador"); what the chat never asks keeps Atividade's (Membros, Limite).
 */
function kindOf(t: TFunction, kind: WaitingCardKind, screen?: string): { icon: IconName; label: string } {
  const ask: AskKind | null =
    kind === "approval" || kind === "question" || kind === "secret"
      ? kind
      : kind === "browser"
        ? screen === "desktop"
          ? "desktop"
          : "browser"
        : null;
  if (ask) return { icon: ASK_ICON[ask], label: t(`ask.kind.${ask}`) };
  return { icon: OWN_ICON[kind as keyof typeof OWN_ICON], label: t(`mobile.activityNow.kind.${kind}`) };
}

const OWN_ICON = { join: "members", limit: "chart" } as const;

/**
 * The request's decision at the row's end: Aprovar in green, decided here. A high-risk one is held to approve on the
 * request's own screen ("Ver"), where Recusar and the reasons are too.
 */
function ApproveHere({ approval: a }: { approval: Approval }) {
  const { t } = useTranslation();
  const { approve, pending, high } = useApproveNow(a);
  if (high)
    return (
      <Button
        variant="secondary"
        size="sm"
        label={t("mobile.vidro.places.see")}
        onPress={() => router.push(`/approval/${a.id}`)}
      />
    );
  return (
    <Button
      variant="primary"
      size="sm"
      label={approvalAction(a) === "draft" ? t("approval.approve.draft") : t("mobile.approval.approve")}
      disabled={pending}
      onPress={() => approve()}
    />
  );
}

/**
 * Nothing waits on you, right on the page: the sky with the team on its horizon, "Nada esperando você" and one calm
 * line (no card, no button), then the next real event as one line (a routine's next run: its agent, its name and
 * when), which opens the routine; the history follows within the first thumb.
 */
function AllClear() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const deleting = Boolean(useOrg().org?.deletion);
  const dir = useDirectory();
  const routines = useRoutines(orgId);
  // Being deleted, its routines' slots pass: none is next (the server says so too, once the list is read again).
  const next = useMemo(() => (deleting ? null : nextRoutine<Routine>(routines.data ?? [])), [deleting, routines.data]);
  const nextAgent = next ? dir.agentById.get(next.agentId) : undefined;
  const when = useWhen();
  const date = next?.nextRunAt ? nextRunWords(t, when, next.nextRunAt) : null;
  const reduced = useReducedMotion();
  // The last card decided: the clear page fades in where the cards were.
  return (
    <Animated.View entering={reduced ? undefined : FadeIn.duration(160)}>
      {/* Nobody waiting on you: the Doug asleep (docs/adr/doug-0060-animations.md). */}
      <EmptyState
        size="panel"
        doug="sleeping"
        title={t("mobile.activityNow.clear.title")}
        subtitle={t("mobile.activityNow.clear.text")}
      />
      {/* The next run as a row of the list below it: who, the routine's name on one line, and when. */}
      {next ? (
        <>
          <SectionHeader title={t("routines.panel.nexts")} />
          <ListRow
            onPress={() => router.push(routineHref(next.id))}
            accessibilityRole="button"
            leading={
              nextAgent ? (
                <AgentFace agentId={nextAgent.id} size={LIST_AVATAR - 2} live={false} />
              ) : (
                <Tile icon="clock" size={LIST_AVATAR} />
              )
            }
            title={next.name}
            sub={
              date
                ? nextAgent
                  ? t("mobile.activityNow.next.routineOf", { agent: nextAgent.name, when: date })
                  : t("mobile.activityNow.next.routine", { when: date })
                : null
            }
            subLines={1}
          />
        </>
      ) : null}
    </Animated.View>
  );
}

/** The badge of the tab reads the same number as the section: the inbox's count, set from what this page loaded. */
function useBadgeAgrees(orgId: string, waiting: number | null) {
  const qc = useQueryClient();
  useEffect(() => {
    if (waiting === null) return;
    qc.setQueryData<NotificationCount>(keys.notificationCount(orgId), (prev) =>
      prev && prev.waiting !== waiting ? { ...prev, waiting } : prev,
    );
  }, [qc, orgId, waiting]);
}

/**
 * "Pronto para agendar" (ADR 9001, addendum 2026-11-17): approved posts nobody scheduled yet, the longest waiting
 * first, for who may schedule them. A row says the post and "Publicação aprovada, toque para agendar"; a tap opens
 * the day and time (`ScheduleOneSheet`). Its count is the one the tab's badge adds.
 */
function ToSchedule({ items }: { items: PortalItem[] }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const sheet = useSheet();
  if (items.length === 0) return null;
  return (
    <View>
      <SectionHeader title={t("mobile.toSchedule.title")} count={items.length} />
      <View style={styles.cards}>
        {items.map((item) => {
          const pick = () => sheet.open(<ScheduleOneSheet item={item} />);
          return (
            <DecisionRow
              key={`${item.client}:${item.id}`}
              icon="calendar"
              // The post's own cover (its Review piece's through a bridge), the calendar until it loads or with none.
              thumb={portalThumbPath(orgId, item)}
              title={item.title || t("mobile.toSchedule.untitled")}
              sub={`${portalClientName(item.client)} · ${t("mobile.vidro.places.approvedShort")}`}
              action={<Button variant="secondary" size="sm" label={t("mobile.vidro.places.schedule")} onPress={pick} />}
              onPress={pick}
            />
          );
        })}
      </View>
    </View>
  );
}

/** Ideas on Decisões' page before "Ver todas": the few that wait on this person. */
const IDEAS_SHOWN = 3;

/**
 * "Ideias do time": what the agents propose to change in how they work (their proposals) that this person decides,
 * each a glass row with Aceitar; the row opens the full list, where the rest and Recusar are.
 */
function TeamIdeas() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const proposals = useProposals(orgId);
  const decide = useDecideProposals(orgId);
  const toast = useToast();
  const open = (proposals.data ?? []).filter((p) => isOpen(p) && p.canDecide);
  if (open.length === 0) return null;
  return (
    <View>
      <SectionHeader
        title={t("mobile.vidro.places.ideas")}
        {...(open.length > IDEAS_SHOWN
          ? { action: { label: t("mobile.vidro.places.seeAll"), onPress: () => router.push("/proposals") } }
          : {})}
      />
      <View style={styles.cards}>
        {open.slice(0, IDEAS_SHOWN).map((p) => {
          const agent = dir.agentById.get(p.proposedByAgentId ?? p.agentId)?.name;
          return (
            <DecisionRow
              key={p.id}
              icon="sparkle"
              title={p.title}
              sub={[agent, proposalWhy(t, p)].filter(Boolean).join(" · ")}
              onPress={() => router.push("/proposals")}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  label={t("mobile.vidro.places.accept")}
                  disabled={decide.isPending}
                  onPress={() =>
                    decide.mutate(
                      { ids: [p.id], decision: "accept" },
                      { onError: (e) => toast({ title: errorText(t, e), icon: "x" }) },
                    )
                  }
                />
              }
            />
          );
        })}
      </View>
    </View>
  );
}

/** When the next run is: "hoje às 18:00", "amanhã às 9:00", "qua, 12 nov às 9:00". */
function nextRunWords(t: TFunction, when: ReturnType<typeof useWhen>, iso: string): string {
  const day = upcomingDay(iso);
  const time = when.time(iso);
  const date =
    day === "today"
      ? t("mobile.activityNow.next.today", { time })
      : day === "tomorrow"
        ? t("mobile.activityNow.next.tomorrow", { time })
        : t("mobile.activityNow.next.later", {
            day: new Intl.DateTimeFormat(when.locale, { weekday: "short", day: "numeric", month: "short" })
              .format(new Date(iso))
              .replace(/\./g, ""),
            time,
          });
  return date;
}

/**
 * "Marcar tudo como lido": marks every visible unread notification in this workspace as read in one tap, zeroes the
 * unread count optimistically (with rollback on error), dismisses stale delivered pushes, and offers Desfazer. Shown
 * only when there is something unread and outside Feitas.
 */
function useReadAll(
  filter: ActivityFilter,
  counts: NotificationCounts | undefined,
  unreadCount: number | undefined,
): { disabled: boolean; onPress: () => void } | null {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const act = useNotificationAction(orgId);
  const busy = useNotificationBulkPending(orgId);
  const toast = useToast();
  if (!canReadAll(filter, counts, unreadCount)) return null;
  const onPress = () =>
    act.mutate(
      { type: "readAll", filter: "all" },
      {
        onSuccess: (res) => {
          void clearPresentedPushes(res.ids);
          if (!res.ids.length) return;
          toast({
            title: t("notifications.toast.readAll", { count: res.ids.length }),
            action: {
              label: t("mobile.activity.undo"),
              onPress: () =>
                act.mutate(
                  { type: "unreadMany", ids: res.ids },
                  { onError: (e) => toast({ title: errorText(t, e), icon: "x" }) },
                ),
            },
          });
        },
        onError: (e) => toast({ title: errorText(t, e), icon: "x" }),
      },
    );
  return { disabled: busy, onPress };
}

/**
 * "Clear all" in the bar, as the web's: everything listed goes to Feitas but what waits on you, and the toast offers
 * Desfazer. Only in Tudo, and only with something to move.
 */
function useClearAll(
  filter: ActivityFilter,
  counts: NotificationCounts | undefined,
  items: AppNotification[],
): HeaderAction | null {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const act = useNotificationAction(orgId);
  const busy = useNotificationBulkPending(orgId);
  const toast = useToast();
  if (!canClearAll(filter, counts, items)) return null;
  const run = () =>
    act.mutate(
      { type: "doneAll", filter: "all" },
      {
        onSuccess: (res) => {
          void clearPresentedPushes(res.ids);
          if (!res.ids.length) return;
          toast({
            title: t("mobile.activity.doneAllToast", { count: res.ids.length }),
            action: {
              label: t("mobile.activity.undo"),
              onPress: () =>
                act.mutate(
                  { type: "undoneMany", ids: res.ids },
                  { onError: (e) => toast({ title: errorText(t, e), icon: "x" }) },
                ),
            },
          });
        },
        onError: (e) => toast({ title: errorText(t, e), icon: "x" }),
      },
    );
  return { icon: "check", sf: "checkmark.circle", label: t("notifications.doneAll"), disabled: busy, onPress: run };
}

/**
 * One item, in Conversas' row: the faces, who did what (the names bold)
 * and when, the snippet and where; a red dot on the right while unread. Swipe right to mark read or unread,
 * left for "Feito"; tapping opens where it happened.
 */
const ActivityRow = memo(function ActivityRow({
  item: n,
  approval,
  divider,
}: {
  item: AppNotification;
  /** An approval row's request, when it is known: the row says what the agent wants to do (ADR 0273). */
  approval?: Approval | undefined;
  divider: boolean;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const c = useColors();
  const when = useWhen();
  const toast = useToast();
  const act = useNotificationAction(orgId);
  const busy = useNotificationBulkPending(orgId);
  // A routine's trouble opens the routine; the computer being ready, Connect an AI while no agent has one.
  const ai = useAiStatus(orgId, n.kind === "computer_ready").data;
  // The lab's shape: an approval or a proposal opens its card in the conversation.
  const href = notificationHref(n, ai, { inConversation: labShape(useOrg().org) });
  // Only external billing off iOS (`store-rules.ts`) or operator-only `company_request` has no native screen.
  const rawWeb = href ? null : notificationWebPath(n, orgId);
  const web = rawWeb && webPathOpensHere(rawWeb) ? rawWeb : null;
  const unread = n.readAt === null;

  // Who did what, as the island says it too; a restriction or several agents' failures go under it.
  const { parts, names, title, restriction, failed } = useNoticeTitle(n);
  // Coded words in the person's language: why a routine paused or failed, who asked for an approval.
  const say: SayWords = (w, otherwise = "") => {
    const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
    return tt(w.key, { ...w.values, defaultValue: w.fallback ? tt(w.fallback) : otherwise });
  };
  // An approval whose request is known says what the agent wants to do: "Ada" over "Quer atualizar …" (ADR 0273),
  // and under it only who asked while nobody watched (its title is that line now).
  const wants = approval ? approvalDoingLine(t, names, approvalDoing(t, approval, i18n.language), i18n.language) : null;
  const origin = wants ? approvalOriginWords({ origin: n.latest.origin }) : null;
  // A GIF or a sticker with no words says which (ADR 0091).
  const line = wants
    ? origin
      ? say(origin)
      : ""
    : subtitleOf(
        n,
        say,
        (kind) => mediaWord(t, kind),
        (l) => latestText(t, l),
      );
  const sub = restriction
    ? restrictionLine(t, restriction.code, restriction.facts)
    : n.kind === "usage_limit"
      ? usageLimitLine(t, n)
      : n.kind === "usage_cap"
        ? usageCapNoticeLine(t, i18n.language, n)
        : // What the right hand found (ADR 0177 §1) is the title itself: nothing under it says it again.
          n.kind === "team_watch"
          ? ""
          : failed
            ? failed.sub
            : // A widget's or routine's name is often its line too: said once ("Assinaturas hoje", not twice).
              [emojisOf(n).join(" "), [...new Set([line, placeOf(n)].filter(Boolean))].join(" · ")]
                .filter(Boolean)
                .join(" ");
  const time = when.short(n.updatedAt);
  // As Conversas' rows: line 1 who (the names alone, one line, the time on their baseline), line 2 what they did and
  // where. A sentence that doesn't open with the names (or has none) is line 1 itself, on one line too.
  const [lead = "", did = ""] = parts;
  const byNames = wants
    ? Boolean(wants.action)
    : !failed && !restriction && parts.length === 2 && lead.trim() === "" && Boolean(names);
  const action = wants ? wants.action : byNames ? upperFirst(did.trim(), i18n.language) : "";
  const second = byNames ? [action, sub].filter(Boolean).join(" · ") : sub;

  // The swipe taps on its own (SwipeRow); VoiceOver's actions call these too.
  const toggleRead = () => {
    if (!busy) act.mutate({ type: "read", item: n, read: unread });
  };
  // In "Feitas" the same swipe moves it back to the inbox. Marked done, a toast offers the way back for a moment.
  const isDone = Boolean(n.doneAt);
  const done = () => {
    if (busy) return;
    act.mutate({ type: "done", item: n, done: !isDone });
    if (!isDone)
      toast({
        title: t("mobile.activity.doneToast"),
        subtitle: title,
        action: { label: t("mobile.activity.undo"), onPress: () => act.mutate({ type: "done", item: n, done: false }) },
      });
  };
  const doneLabel = isDone ? t("mobile.activity.restore") : t("mobile.activity.done");
  const open = () => {
    if (unread) act.mutate({ type: "read", item: n, read: true });
    if (href) router.push(href);
    else if (web) openWebPath(web);
  };
  const faces = n.actors.slice(0, n.count > 1 ? 2 : 1);
  const leading =
    faces.length === 0 ? (
      <Tile icon="bell" size={LIST_AVATAR} />
    ) : faces.length === 1 ? (
      <Face who={faceOf(faces[0])} size={faces[0]?.type === "agent" ? LIST_AVATAR - 2 : LIST_AVATAR} live={false} />
    ) : (
      <View style={styles.stack}>
        <View style={styles.back}>
          <Face who={faceOf(faces[0])} size={STACKED} live={false} />
        </View>
        <View style={[styles.front, { backgroundColor: c.bg, borderRadius: STACKED * 0.3 + 2 }]}>
          <Face who={faceOf(faces[1])} size={STACKED} live={false} />
        </View>
      </View>
    );
  const a11y = [wants?.whole ?? title, sub, time, unread ? t("mobile.activity.unread") : null]
    .filter(Boolean)
    .join(", ");
  return (
    <View>
      <SwipeRow
        // While "Clear all" or its undo is under way, a row doesn't swipe.
        left={
          busy
            ? undefined
            : {
                label: unread ? t("mobile.activity.markRead") : t("mobile.activity.markUnread"),
                icon: unread ? "check" : "bell",
                color: c.agent,
                ink: c.onAgent,
                onAction: toggleRead,
              }
        }
        // On the green, the page's color reads in both themes (white in light, near black on dark's light green).
        right={
          busy
            ? undefined
            : { label: doneLabel, icon: isDone ? "undo" : "archive", color: c.ok, ink: c.bg, onAction: done }
        }
      >
        <View style={{ backgroundColor: c.bg }}>
          <ListRow
            onPress={open}
            accessibilityRole="button"
            accessibilityLabel={a11y}
            accessibilityActions={[
              { name: "read", label: unread ? t("mobile.activity.markRead") : t("mobile.activity.markUnread") },
              { name: "done", label: doneLabel },
            ]}
            onAccessibilityAction={(e) => (e.nativeEvent.actionName === "read" ? toggleRead() : done())}
            dot={unread}
            unread={unread}
            leading={leading}
            title={byNames ? names : (wants?.title ?? title)}
            time={time}
            sub={second || null}
            subLines={restriction ? 0 : undefined}
          />
        </View>
      </SwipeRow>
      {/* A change someone sent with "Pedir a um admin" (ADR 0137): decided on its card, here. */}
      {n.kind === "change_request" ? (
        <View style={styles.change}>
          <ChangeRequestCard n={n} />
        </View>
      ) : null}
      {/* The agent's model left its plan's list: another one chosen from here. */}
      {n.kind === "plan_model_dropped" && href && !n.doneAt ? (
        <View style={styles.change}>
          <Button variant="secondary" size="sm" label={t("mobile.activity.chooseModel")} onPress={open} />
        </View>
      ) : null}
      {/* An agent holds the person's phone: Stop, right here. */}
      {isDeviceNotice(n.kind) ? (
        <View style={styles.change}>
          <DeviceNoticeActions item={n} />
        </View>
      ) : null}
      {/* Someone asks to add an agent to a channel: added right here. */}
      {n.kind === "admin_ask" && n.latest.reason === "channel_agent" && !n.doneAt ? (
        <View style={styles.change}>
          <AdminAskAdd n={n} />
        </View>
      ) : null}
      {/* A person asks for more (ADR 0141): raised or refused right here. */}
      {n.kind === "usage_limit" && n.latest.statusTo === "request" && !n.doneAt ? (
        <View style={styles.change}>
          <UsageLimitActions n={n} />
        </View>
      ) : null}
      {divider ? <View style={[styles.divider, { backgroundColor: c.line2 }]} /> : null}
    </View>
  );
});

/** Two faces share the avatar box (grouped items: reactions, replies). */
const STACKED = 36;
const faceOf = (a: AppNotification["actors"][number] | undefined) =>
  a ? { type: a.type === "agent" ? "agent" : "person", id: a.id } : null;

const styles = StyleSheet.create({
  // Compact bulk action ("Marcar tudo como lido") right under the filter chips, aligned to the screen's margin.
  bulkBar: { flexDirection: "row", alignItems: "center", paddingHorizontal: PAGE_X, paddingTop: 8, paddingBottom: 2 },
  // The decision, then "Mudar quando perguntar" on its own line at the card's words' edge.
  decision: { gap: 4 },
  // Cards 12 apart, at the screen's margin.
  // 12 from the chips to the first card (the mock's `.chips` foot; the row keeps 4 of its own).
  cards: { gap: 12, paddingHorizontal: 16, paddingTop: 8 },
  // A grouped panel at the screen's margin (running work, posts to schedule).
  panel: { paddingHorizontal: 16 },
  change: { paddingHorizontal: 16, paddingBottom: 12 },
  wpressed: { opacity: 0.85 },
  faces: { flexDirection: "row" },
  // The faces of who asks to join, in the row's 52 square.
  square: { width: 52, height: 52, alignItems: "center", justifyContent: "center" },
  overlap: { marginLeft: -6 },
  grow: { flex: 1, minWidth: 0 },
  // Nothing waiting, on the page itself: the sky band edge to edge, its crew, the words, the next event's line.
  // One event line: the 16-point mark on the first line, the words, when at the end.
  stack: { width: LIST_AVATAR, height: LIST_AVATAR },
  back: { position: "absolute", top: 0, left: 0 },
  front: { position: "absolute", right: -2, bottom: -2, padding: 2 },
  bold: { fontWeight: "600" },
  divider: { position: "absolute", top: 0, left: LIST_INSET, right: 0, height: StyleSheet.hairlineWidth },
  more: { alignItems: "center", paddingVertical: 16 },
  morePressed: { opacity: 0.6 },
});

const CARD_IN = FadeIn.duration(160);
const CARD_OUT = FadeOut.duration(120);
