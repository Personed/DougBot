import { useAiLimits, usePrefetchMessages } from "@talos/client";
import { threadWorkState, threadWorkTone, threadWorkWord, workTime } from "@talos/client/lib/agent-work";
import { formatInt } from "@talos/client/lib/format";
import { previewBody } from "@talos/client/lib/message-body";
import { agentFaceWord } from "@talos/client/lib/presence";
import { modeKey } from "@talos/client/lib/workspace-mode";
import { LinearGradient } from "expo-linear-gradient";
import { Link } from "expo-router";
import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Text as RNText, StyleSheet, View } from "react-native";
import { DB_FONTES, dbTokens } from "@/brand/tokens";
import { TAB_BADGE } from "@/lib/nav";
import { useOrg } from "@/providers/org";
import { COMPACT_AVATAR, CONVO_MAX_SCALE, LineIcon, ListRow, PixelOrbit, Text, useConvoPreview } from "@/ui";
import { glassBox, glassInk, glassLook } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { PressScale } from "@/ui/PressScale";
import { useTheme } from "@/ui/theme";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { workTitle } from "../agents/work";
import type { RowAction } from "../categories/menus";
import { agentIntro } from "../chat/intent";
import { WaitMark } from "../chat/WaitMark";
import { chatHref } from "../links/logic";
import { botColor } from "../shared/bot-color";
import { AgentFace, Face } from "../shared/Face";
import { useColors, useDirectory, useNow, useWhen } from "../shared/hooks";
import { agentLook, displayCase } from "../shared/logic";
import { useAgentWorkLine, usePresenceOf } from "../status/hooks";
import { agentDmWorkDisplay, type ConversationRow, type LastLine, rowBadge, threadRowLines } from "./logic";
import { ChannelFace, RowFace } from "./RowFace";
import { type PauseReason, rowStatus, stoppedByLimit } from "./row-status";

export { ChannelFace };

import type { AgentRowState } from "./now";

/** The orbit before what an agent does: the preview line's own height, so it reads as a word of it. */
const ORBIT = 16;

/**
 * One conversation in the list, in the shared
 * `ListRow`: the agent's living body (moving while it works), a person's face, or the tile of a channel;
 * the name and the time; the last line ("Nome: …", one line, cut where it runs out: the conversation has the
 * rest, and the list stays one row per conversation). An agent's row says what matters instead
 * (`agent`): it waits on your ok (amber, "espera seu ok · PR #128"), it waits for its offline computer
 * (dozing, "Esperando o MacBook Air"), or what it is doing with the pixel orbit. Unread: bold name, darker time and preview, the count. Threads and missions
 * add a faint line with what and where ("Missão · #canal"): a mission shows its agent, its state
 * and items ("Esperando você · 4 de 9 itens") and what waits on you in it; a thread shows the face and the
 * line of its last reply. `live`: the agent moves (the first rows only). A person's face carries the presence badge
 * (ADR 0084; no status emoji in the list); an agent's doesn't, its row says in words what it does. An agent with a
 * line says it in place of its last message. No hairlines: the rows stand apart by their air (`ListRow` `compact`).
 */
export const ConversationRowView = memo(function ConversationRowView({
  row: r,
  live = false,
  agent,
  onHold,
  holdLabel,
  onStart,
  meta,
  fresh = false,
  onOpen,
  pinned = false,
  holdActions,
  divider = false,
}: {
  row: ConversationRow;
  live?: boolean;
  /** A thin line over it, from its words' edge: every row of a list but its first (the owner's reference). */
  divider?: boolean;
  /** An agent DM: it waits on you, or what it is doing (from `agentRowState`). */
  agent?: AgentRowState;
  /** A row on the home: its menu (Fixar no topo, a channel's Mover para…), given the row. */
  onHold?: (row: ConversationRow) => void;
  /** On top of its section ("Fixar no topo"): said to screen readers; the order shows it, no mark. */
  pinned?: boolean;
  /** What the long press does, for screen readers. */
  holdLabel?: string;
  /** An agent with no conversation yet (`channelId: ""`): opens one with it, given the agent (stable, memoized row). */
  onStart?: (agentId: string) => void;
  /** In the time's place: the right hand's label (ADR 0137). */
  meta?: string;
  /** Not opened yet on this phone: the dot. */
  fresh?: boolean;
  /** Told when the row opens its conversation. */
  onOpen?: () => void;
  /** The long press's actions for iOS's own menu under the preview (`onHold`'s sheet elsewhere). */
  holdActions?: (row: ConversationRow) => RowAction[];
}) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const c = useColors();
  // The redesign (rule 12): work under way reads in the brand's green, as words.
  const { scheme } = useTheme();
  const liveInk = glassInk(scheme).green;
  const when = useWhen();
  const presenceOf = usePresenceOf();
  const { org } = useOrg();
  const avatar = COMPACT_AVATAR;
  const aiLimits = useAiLimits(org?.id ?? "").data?.alerts;
  // The second line's size, grown by the person's text size (`useConvoPreview`).
  const PREVIEW = useConvoPreview();
  const lastText = (last: LastLine | null) => {
    if (!last) return { who: "", text: "" };
    const who = last.name || (last.author ? dir.nameOf(last.author) : "");
    return { who, text: previewBody(t, last.text, last.meta ?? null, last.mediaKind) };
  };
  const agentDm = r.kind === "dm" && r.with.type === "agent";
  /**
   * A DM with nothing in it yet: who the agent is (as its first conversation says), or a word to start. A personal
   * workspace's agent is there for its person, not on a team (ADR 0159).
   */
  const introLine = (): string => {
    if (r.kind !== "dm") return "";
    const a = agentDm ? dir.agentById.get(r.with.id) : undefined;
    if (!a) return t("mobile.chats.sayHi", { name: r.with.name });
    const intro = agentIntro(a);
    return intro.kind === "what"
      ? intro.text
      : intro.kind === "role"
        ? t(modeKey(org, "mobile.chat.intent.roleIntro"), { role: intro.role })
        : t("mobile.chat.intent.noIntro");
  };
  const agentState = agentDm ? (agent ?? null) : null;
  // Presence and line (ADR 0084): the agent's from its work, the person's as they set it.
  const agentShown = r.kind === "dm" && agentDm ? presenceOf.agent(r.with.id) : null;
  const personShown = r.kind === "dm" && !agentDm ? presenceOf.person(r.with.id) : null;
  const agentLine = agentShown?.line ?? null;
  const presenceWord = agentShown
    ? agentFaceWord(t, agentShown.presence)
    : personShown
      ? t(`presence.${personShown.presence}`)
      : null;
  // Waiting for its offline computer: dozing, no working orbit (its run only waits).
  const away = agentState?.kind === "computer";
  const dmDisplay =
    r.kind === "dm" && agentDm
      ? agentDmWorkDisplay({
          away,
          rowWorking: r.working,
          agentStateKind: agentState?.kind ?? null,
          work: agentShown?.work,
          statusKind: agentShown?.status?.status?.kind,
        })
      : null;
  // Its work for me, workspace-wide (ADR 0084 addendum): whom it helps, where, what waits on me, how long.
  // A routine at work keeps the last message as subtitle; only the working face shows.
  const work = useAgentWorkLine(dmDisplay?.showWorkLine && r.kind === "dm" ? r.with.id : null);
  const working = dmDisplay ? dmDisplay.faceWorking : r.kind === "channel" || away ? false : r.working;
  const subtitleWorking = dmDisplay ? dmDisplay.subtitleWorking : working;
  const showAgentLine = dmDisplay ? dmDisplay.showAgentLine : working;
  const waitingOnMe = agentState?.kind === "waiting" || work?.tone === "you";
  const lines = r.kind === "thread" || r.kind === "mission" ? threadRowLines(r, dir.nameOf) : null;
  // The faint line of a thread or mission: what it is and where ("Missão · #canal").
  const placeLine = lines
    ? [t(lines.kind === "mission" ? "mobile.chats.mission" : "mobile.chats.thread"), lines.where]
        .filter(Boolean)
        .join(" · ")
    : null;
  const own = rowBadge(r);
  const badge = lines ? lines.badge : own.count;
  const mention = !lines && own.mention;
  const agentRole = agentDm ? dir.agentById.get(r.with.id)?.role?.trim() || null : null;
  const badgeOnAvatar = badge > 0;
  const leading =
    r.kind === "dm" || r.kind === "channel" ? (
      // No presence badge while the unread count sits on the face's corner.
      <RowFace
        row={r}
        live={live}
        mode={away ? "sleep" : working ? "run" : "idle"}
        asking={waitingOnMe}
        presence={!badgeOnAvatar}
      />
    ) : r.kind === "mission" && r.mission ? (
      <AgentFace
        agentId={r.mission.agentId}
        channelId={r.channelId}
        size={avatar - 2}
        mode={working ? "run" : "idle"}
        live={live}
      />
    ) : (
      <Face who={r.face} channelId={r.channelId} size={r.face.type === "agent" ? avatar - 2 : avatar} live={live} />
    );
  // A thread on a GIF or a sticker has no words of its own to title it (ADR 0091).
  const name =
    r.kind === "channel"
      ? (r.displayName ?? r.name)
      : r.kind === "dm"
        ? r.with.type === "agent"
          ? displayCase(r.with.name)
          : r.with.name
        : r.title || t("mobile.chat.thread");
  // Whose orbit: the DM's agent, or the mission's.
  const orbitAgent = r.kind === "dm" ? r.with.id : r.kind === "mission" ? r.mission?.agentId : null;
  const orbitColor = agentLook(orbitAgent ? dir.agentById.get(orbitAgent) : undefined).color;

  // A thread's work, as the chip under its root says it: one state, and how long (ADR 0084 addendum).
  const now = useNow(60_000);
  const threadState = r.kind === "thread" && !r.closed ? threadWorkState(r) : null;
  let line: ReactNode = null;
  let label: string;
  if (r.kind === "thread" && threadState) {
    const word = threadWorkWord(t, threadState, { at: r.laterAt, locale: i18n.language, now });
    const tone = threadWorkTone(threadState);
    // A return says when it comes, never for how long.
    const held = threadState === "later" ? null : workTime(i18n.language, r.since, now);
    label = [word, held].filter(Boolean).join(" · ");
    line = (
      <View style={styles.work}>
        {tone === "working" ? (
          <PixelOrbit color={agentLook(dir.agentById.get(r.worker ?? "")).color} size={ORBIT} />
        ) : tone === "you" ? (
          <WaitMark size={8} still />
        ) : (
          <LineIcon name="clock" size={15} color={c.faint} variant="small" text={PREVIEW} />
        )}
        <Text
          variant="small"
          tone="muted"
          numberOfLines={1}
          maxFontSizeMultiplier={CONVO_MAX_SCALE}
          style={[PREVIEW, styles.shrink]}
        >
          <Text
            variant="small"
            tone={tone === "working" ? "ink2" : "muted"}
            style={[
              PREVIEW,
              styles.em,
              tone === "you" ? { color: c.amber } : tone === "working" ? { color: liveInk } : null,
            ]}
          >
            {word}
          </Text>
          {held ? ` · ${held}` : ""}
        </Text>
      </View>
    );
  } else if (lines?.state && lines.progress) {
    const progress = t("mobile.chats.missionProgress", lines.progress);
    const state = t(`mobile.chats.missionState.${lines.state}`);
    const lead = lines.state === "working" || lines.state === "waiting";
    label = `${state} · ${progress}`;
    line = (
      <View style={styles.work}>
        {/* The state is words in the state's color: the orbit for work, amber for what waits on you; no icon. */}
        {lines.state === "working" ? <PixelOrbit color={orbitColor} size={ORBIT} /> : null}
        <Text
          variant="small"
          tone="muted"
          numberOfLines={1}
          maxFontSizeMultiplier={CONVO_MAX_SCALE}
          style={[PREVIEW, styles.shrink]}
        >
          <Text
            variant="small"
            tone={lead ? "ink2" : "muted"}
            maxFontSizeMultiplier={CONVO_MAX_SCALE}
            style={[PREVIEW, lead ? styles.em : null, lines.state === "waiting" ? { color: c.amber } : null]}
          >
            {state}
          </Text>
          {` · ${progress}`}
        </Text>
      </View>
    );
  } else if (work) {
    // The same line as the web's lists: the orbit at work, amber what waits on me, the clock for a wait elsewhere.
    label = [work.text, work.time].filter(Boolean).join(" · ");
    line = (
      <View style={styles.work}>
        {work.tone === "working" ? (
          <PixelOrbit color={orbitColor} size={ORBIT} />
        ) : work.tone === "neutral" ? (
          <LineIcon name="clock" size={15} color={c.faint} variant="small" text={PREVIEW} />
        ) : null}
        <Text
          variant="small"
          tone="muted"
          numberOfLines={1}
          maxFontSizeMultiplier={CONVO_MAX_SCALE}
          style={[PREVIEW, styles.shrink]}
        >
          <Text
            variant="small"
            tone={work.tone === "working" ? "ink2" : "muted"}
            style={[
              PREVIEW,
              styles.em,
              work.tone === "you" ? { color: c.amber } : work.tone === "working" ? { color: liveInk } : null,
            ]}
          >
            {work.text}
          </Text>
          {work.time ? ` · ${work.time}` : ""}
        </Text>
      </View>
    );
  } else if (agentState?.kind === "waiting") {
    const verb = t(`mobile.homeNow.rowWait.${agentState.wait}`);
    label = [verb, agentState.title].filter(Boolean).join(" · ");
    line = (
      <View style={styles.work}>
        <Text
          variant="small"
          tone="muted"
          numberOfLines={1}
          maxFontSizeMultiplier={CONVO_MAX_SCALE}
          style={[PREVIEW, styles.shrink]}
        >
          <Text
            variant="small"
            maxFontSizeMultiplier={CONVO_MAX_SCALE}
            style={[PREVIEW, styles.em, { color: c.amber }]}
          >
            {verb}
          </Text>
          {agentState.title ? ` · ${agentState.title}` : ""}
        </Text>
      </View>
    );
  } else if (agentState?.kind === "computer") {
    label = t("mobile.outage.rowWaiting", { computer: agentState.computer });
    line = (
      <View style={styles.work}>
        <LineIcon name="clock" size={15} color={c.muted} variant="small" text={PREVIEW} />
        <Text
          variant="small"
          tone="muted"
          numberOfLines={1}
          maxFontSizeMultiplier={CONVO_MAX_SCALE}
          style={[PREVIEW, styles.shrink]}
        >
          {label}
        </Text>
      </View>
    );
  } else if (agentLine && showAgentLine) {
    // Its own line, or the one picked for its run, in place of the last message while it works (a line kept with
    // `minutes` after the run ended doesn't hide its reply).
    label = agentLine.text;
    line = (
      <View style={styles.work}>
        {subtitleWorking ? <PixelOrbit color={orbitColor} size={ORBIT} /> : null}
        <Text
          variant="small"
          tone="ink2"
          numberOfLines={1}
          maxFontSizeMultiplier={CONVO_MAX_SCALE}
          style={[PREVIEW, styles.em, styles.shrink]}
        >
          {agentLine.text}
        </Text>
      </View>
    );
  } else if (subtitleWorking && r.kind !== "mission") {
    const doing = agentState?.kind === "working" ? workTitle(t, agentState.work) : "";
    label = doing ? t("mobile.homeNow.doingLabel", { what: doing }) : t("mobile.chats.working");
    line = (
      <View style={styles.work}>
        <PixelOrbit color={orbitColor} size={ORBIT} />
        <Text
          variant="small"
          tone="ink2"
          numberOfLines={1}
          maxFontSizeMultiplier={CONVO_MAX_SCALE}
          style={[PREVIEW, styles.em, styles.shrink, { color: liveInk }]}
        >
          {doing || t("mobile.chats.working")}
        </Text>
      </View>
    );
  } else {
    const last = lastText(r.last);
    const text =
      r.kind === "channel" ? last.text || r.topic || t("mobile.chats.channelEmpty") : r.last ? last.text : introLine();
    // In a DM the other side's own words need no "Ada:" before them (the row is already Ada's).
    const theirs = r.kind === "dm" && r.last?.author?.type === r.with.type && r.last.author.id === r.with.id;
    const lead = theirs ? "" : last.who;
    label = lead ? `${lead}: ${text}` : text;
    // One quiet line, the same tone read or unread (the bold name, the green time and the count say what is new);
    // who wrote it a shade nearer the ink, never heavier than the words. A last message with no words to show (a voice
    // message an older server sends bare) leaves no empty line under the name: the name sits in the row's middle.
    line = !text ? null : (
      <Text variant="small" tone="muted" numberOfLines={1} maxFontSizeMultiplier={CONVO_MAX_SCALE} style={PREVIEW}>
        {lead ? (
          <Text variant="small" tone="ink2" maxFontSizeMultiplier={CONVO_MAX_SCALE} style={PREVIEW}>
            {`${lead}: `}
          </Text>
        ) : null}
        {text}
      </Text>
    );
  }
  // What the row says at its right (the owner's reference of 4 December 2026): the action waiting on you, why it
  // stopped, how far its planned work is, or "OK"; only from what the app knows (`rowStatus`).
  const statusLine = agentShown?.status?.status ?? null;
  const status = agentDm
    ? rowStatus({
        state: agentState ?? undefined,
        limited: r.kind === "dm" && stoppedByLimit(aiLimits).has(r.with.id),
        line:
          agentShown?.work?.state === "outage"
            ? { by: "auto", kind: "provider_down", text: null, quota: agentShown.work.quota }
            : statusLine
              ? { by: statusLine.by, kind: statusLine.kind, text: statusLine.text, quota: statusLine.quota }
              : null,
        working: Boolean(agentShown?.status?.working ?? r.working),
      })
    : null;
  if (status?.kind === "action") {
    // The line says it waits on you, quietly; the button at the right is the action itself.
    const waits = t(`mobile.homeNow.rowWaitLine.${status.wait}`);
    label = [waits, agentState?.kind === "waiting" ? agentState.title : null].filter(Boolean).join(" · ");
    line = (
      <Text variant="small" tone="muted" numberOfLines={1} maxFontSizeMultiplier={CONVO_MAX_SCALE} style={PREVIEW}>
        {waits}
      </Text>
    );
  } else if (status?.kind === "paused") {
    label = pausedWords(t, status.reason, status.computer);
    line = <PausedTag text={label} />;
  } else if (status?.kind === "ok" && statusLine?.text) {
    label = statusLine.text;
    line = (
      <Text variant="small" tone="muted" numberOfLines={1} maxFontSizeMultiplier={CONVO_MAX_SCALE} style={PREVIEW}>
        {statusLine.text}
      </Text>
    );
  }
  if (r.kind === "thread" && r.closed) label = `${t("mobile.chats.closed")}, ${label}`;

  const starts = Boolean(onStart && r.kind === "dm");
  const href = r.channelId
    ? chatHref(r.channelId, r.kind === "thread" || r.kind === "mission" ? r.threadId : null)
    : null;
  const open = () => {
    onOpen?.();
    if (onStart && r.kind === "dm") onStart(r.with.id);
    else if (href) router.push(href);
  };
  // The finger down on a conversation already asks for its messages: they are on their way (or here) by the time
  // its screen slides in. A thread loads its own replies; a page asked for a moment ago isn't asked for again.
  const prefetch = usePrefetchMessages(org?.id ?? "");
  const warm = () => {
    if (org && r.channelId && r.kind !== "thread" && r.kind !== "mission") prefetch(r.channelId);
  };
  // iOS's own long press: the conversation itself in the system preview (tapping it opens it), with the row's
  // actions (Pin to the top, a channel's Move to…) in the system menu under it. An agent with no conversation yet
  // peeks at its profile instead, with Talk first; a tap on its row still starts the conversation. Android keeps the
  // plain press and the long press's sheet.
  const peekHref = starts && r.kind === "dm" ? (`/agent/${r.with.id}` as const) : href;
  const peeks = Platform.OS === "ios" && peekHref !== null;
  const a11y = [
    name,
    meta ?? null,
    presenceWord,
    personShown?.status?.text ?? null,
    placeLine,
    label,
    r.at ? when.short(r.at) : null,
    r.unread > 0 ? t("mobile.chats.unreadLabel", { count: r.unread }) : null,
    mention ? t("shell.unreadMentions", { count: badge }) : null,
    pinned ? t("sidebarPins.pinned") : null,
    lines?.kind === "mission" && badge > 0
      ? t("mobile.tabs.withCount", { label: t("mobile.home.waiting"), count: badge })
      : null,
  ]
    .filter(Boolean)
    .join(", ");

  const row = (press: () => void) => (
    <ListRow
      onPress={press}
      onPressIn={warm}
      {...(onHold && !peeks
        ? {
            onLongPress: () => onHold(r),
            delayLongPress: 380,
            accessibilityActions: [{ name: "menu", label: holdLabel ?? name }],
            onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => {
              if (e.nativeEvent.actionName === "menu") onHold(r);
            },
          }
        : {})}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      compact
      divider={divider}
      unread={r.unread > 0}
      leading={leading}
      avatarBadge={badgeOnAvatar ? <UnreadPill value={badge} mention={mention} /> : null}
      title={name}
      titleRole={agentRole}
      time={meta ?? (r.at ? when.short(r.at) : null)}
      pinned={pinned}
      dot={fresh && badge === 0}
      over={
        // A closed thread isn't marked here: it goes to the end of its list, and screen readers hear it.
        placeLine ? (
          <Text variant="footnote" tone="faint" numberOfLines={1}>
            {placeLine}
          </Text>
        ) : null
      }
      sub={line}
      trailing={
        status?.kind === "action" ? (
          <ActionPill
            label={
              status.label ??
              t(
                status.wait === "question"
                  ? "mobile.activityNow.answer"
                  : status.wait === "mission"
                    ? "mobile.activityNow.review"
                    : "mobile.activityNow.kind.approval",
              )
            }
            onPress={() => (status.href ? router.push(status.href) : open())}
          />
        ) : status?.kind === "progress" ? (
          <ProgressMeter
            percent={status.percent}
            color={botColor(agentLook(orbitAgent ? dir.agentById.get(orbitAgent) : undefined))}
          />
        ) : status?.kind === "ok" ? (
          <OkMark />
        ) : null
      }
    />
  );
  if (!peeks || !peekHref) return row(open);
  const actions = holdActions?.(r) ?? [];
  return (
    <Link href={peekHref} asChild>
      <Link.Trigger>
        {/* A row that starts a conversation keeps its own press; the link only serves its preview. */}
        <RowTrigger row={row} onOpen={onOpen} own={starts ? open : undefined} />
      </Link.Trigger>
      <Link.Preview />
      {starts || actions.length > 0 ? (
        <Link.Menu>
          {starts ? (
            <Link.MenuAction icon="bubble.left" onPress={open}>
              {t("mobile.agent.talk")}
            </Link.MenuAction>
          ) : null}
          {actions.map((a) => (
            <Link.MenuAction key={a.key} icon={a.symbol} onPress={a.run}>
              {a.label}
            </Link.MenuAction>
          ))}
        </Link.Menu>
      ) : null}
    </Link>
  );
});

/**
 * The row under the link's trigger: the link's press opens the conversation, after the row's own `onOpen`; `own`
 * replaces it (a row that starts a conversation, whose link is only its preview).
 */
function RowTrigger({
  row,
  onOpen,
  own,
  onPress,
}: {
  row: (press: () => void) => ReactNode;
  onOpen?: (() => void) | undefined;
  own?: (() => void) | undefined;
  onPress?: () => void;
}) {
  return row(
    own ??
      (() => {
        onOpen?.();
        onPress?.();
      }),
  );
}

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  work: { flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 },
  em: { fontWeight: "500" },
});

/** A word's first letter up ("esperando você" → "Esperando você"), as the line starts. */

/** Why an agent stopped, as its tag says it ("Em pausa · limite da IA"). */
export function pausedWords(
  t: (key: string, options?: Record<string, unknown>) => string,
  reason: PauseReason,
  computer?: string,
) {
  return reason === "computer"
    ? t("mobile.chats.paused.computer", { computer: computer ?? "" })
    : t(`mobile.chats.paused.${reason}`);
}

/** An agent that stopped: its reason in the attention's amber, a thin edge around it, in place of its last line. */
function PausedTag({ text }: { text: string }) {
  const { scheme } = useTheme();
  const amber = dbTokens(scheme).atencao;
  return (
    <View style={[statusStyles.tag, { borderColor: `${amber}66`, backgroundColor: `${amber}14` }]}>
      <RNText
        numberOfLines={1}
        maxFontSizeMultiplier={CONVO_MAX_SCALE}
        style={[statusStyles.tagText, { color: amber }]}
      >
        {text}
      </RNText>
    </View>
  );
}

/**
 * What waits on you, as a small button at the row's right: its word and an arrow out ("Publicar ↗"), on the kit's clear
 * glass (its bevel, no shadow), a small control's 30 with the kit's corner (30% of it).
 */
function ActionPill({ label, onPress }: { label: string; onPress: () => void }) {
  const { scheme } = useTheme();
  const glass = glassLook(scheme, "clear");
  return (
    <PressScale
      to={0.94}
      fill={false}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={{ top: 7, bottom: 7, left: 6, right: 6 }}
    >
      <View style={[statusStyles.action, glassBox(glass, ACTION_RADIUS), { backgroundColor: glass.solid }]}>
        <RNText
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          numberOfLines={1}
          style={[statusStyles.actionText, { color: glass.ink }]}
        >
          {`${label} \u2197`}
        </RNText>
      </View>
    </PressScale>
  );
}

/** The action's height and corner: the kit's small control (the chips' 30), its corner 30% of it. */
const ACTION_H = 30;
const ACTION_RADIUS = 9;

/** How far a planned work is: a thin bar in the agent's color and its percent in mono. */
function ProgressMeter({ percent, color }: { percent: number; color: string }) {
  const { colors: c } = useTheme();
  return (
    <View style={statusStyles.progress} accessibilityLabel={`${percent}%`}>
      <View style={[statusStyles.track, { backgroundColor: c.line }]}>
        <View style={[statusStyles.fill, { width: `${percent}%`, backgroundColor: color }]} />
      </View>
      <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[statusStyles.mono, { color: c.muted }]}>
        {`${percent}%`}
      </RNText>
    </View>
  );
}

/** All is well: "OK" in mono, the brand's green as words. */
function OkMark() {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  return (
    <RNText
      maxFontSizeMultiplier={CHROME_MAX_SCALE}
      style={[statusStyles.mono, statusStyles.ok, { color: glassInk(scheme).green }]}
    >
      {t("mobile.chats.ok")}
    </RNText>
  );
}

const statusStyles = StyleSheet.create({
  tag: {
    alignSelf: "flex-start",
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderRadius: 7,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  tagText: { fontFamily: DB_FONTES.texto500, fontSize: 13, lineHeight: 17 },
  action: { height: ACTION_H, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  actionText: { fontFamily: DB_FONTES.texto600, fontSize: 13, lineHeight: 17 },
  progress: { flexDirection: "row", alignItems: "center", gap: 8 },
  track: { width: 56, height: 3, borderRadius: 2, overflow: "hidden" },
  fill: { height: 3, borderRadius: 2 },
  mono: { fontFamily: DB_FONTES.codigo500, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] },
  ok: { letterSpacing: 0.5 },
});

/**
 * How many are unread, the redesign's pill (`.n`): Geist 11 bold in a 19-point pill, the lime with near-black figures on
 * the dark stage, green glass with deep green figures on the light one; a mention keeps the red. Up to 99, then "99+".
 */
export function UnreadPill({ value, mention }: { value: number; mention: boolean }) {
  const { scheme } = useTheme();
  const { i18n } = useTranslation();
  const label = value > 99 ? `${formatInt(i18n.language, 99)}+` : formatInt(i18n.language, value);
  const light = scheme === "light" && !mention;
  return (
    <View
      style={[
        pillStyles.pill,
        mention
          ? { backgroundColor: TAB_BADGE.background }
          : light
            ? pillStyles.lightRim
            : { backgroundColor: "#D97706" },
      ]}
    >
      {light ? (
        <LinearGradient
          pointerEvents="none"
          colors={LIGHT_PILL}
          locations={[0, 0.55, 1]}
          start={{ x: 0.1, y: 0 }}
          end={{ x: 0.9, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <RNText
        maxFontSizeMultiplier={CHROME_MAX_SCALE}
        style={[pillStyles.figure, { color: mention ? TAB_BADGE.text : light ? "#92400e" : "#0A0A0A" }]}
      >
        {label}
      </RNText>
    </View>
  );
}

/** The light pill's green glass (`body.light .n`). */
const LIGHT_PILL = ["rgba(251, 191, 36, 0.62)", "rgba(217, 119, 6, 0.32)", "rgba(255, 203, 80, 0.5)"] as const;

const pillStyles = StyleSheet.create({
  pill: {
    minWidth: 19,
    height: 19,
    paddingHorizontal: 6,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  lightRim: { borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.7)" },
  figure: { fontFamily: DB_FONTES.texto700, fontSize: 11, lineHeight: 13, fontVariant: ["tabular-nums"] },
});
