import { usePrefetchMessages } from "@talos/client";
import { formatInt } from "@talos/client/lib/format";
import { previewBody } from "@talos/client/lib/message-body";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { Text as RNText, StyleSheet, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { useOrg } from "@/providers/org";
import {
  CHROME_MAX_SCALE,
  CONVO_MAX_SCALE,
  Glass,
  Icon,
  PixelOrbit,
  PressScale,
  SCREEN_X,
  usePlateEdge,
  useTheme,
} from "@/ui";
import { glassInk } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { workTitle } from "../agents/work";
import { chatHref } from "../links/logic";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useWhen } from "../shared/hooks";
import { agentLook, displayCase } from "../shared/logic";
import { useAgentWorkLine, usePresenceOf } from "../status/hooks";
import { agentDmWorkDisplay, type ConversationRow } from "./logic";
import type { AgentRowState } from "./now";
import {
  PINNED_DOUG_AVATAR,
  PINNED_DOUG_MIN_HEIGHT,
  PINNED_DOUG_RADIUS,
  pinnedDougSurface,
  pinnedDougWords,
} from "./pinned-doug";

export interface PinnedDougCardProps {
  row: Extract<ConversationRow, { kind: "dm" }>;
  agent?: AgentRowState;
  onStart?: (agentId: string) => void;
  onHold?: (row: ConversationRow) => void;
  holdLabel?: string;
}

/**
 * Compact green-tinted Liquid Glass card pinning the right-hand agent (Doug) as the #1 conversation at the top of
 * Conversas. Shows Doug's live avatar, "Braço direito" pin tag, 1-line live status or latest preview, short time,
 * and lime unread pill.
 */
export const PinnedDougCard = memo(function PinnedDougCard({
  row,
  agent,
  onStart,
  onHold,
  holdLabel,
}: PinnedDougCardProps) {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const ink = glassInk(scheme);
  const surface = pinnedDougSurface(scheme);
  const w = pinnedDougWords(i18n.language);
  const edge = usePlateEdge();
  const dir = useDirectory();
  const when = useWhen();
  const { org } = useOrg();
  const presenceOf = usePresenceOf();
  const prefetch = usePrefetchMessages(org?.id ?? "");

  const agentShown = presenceOf.agent(row.with.id);
  const away = agent?.kind === "computer";
  const dmDisplay = agentDmWorkDisplay({
    away,
    rowWorking: row.working,
    agentStateKind: agent?.kind ?? null,
    work: agentShown?.work,
    statusKind: agentShown?.status?.status?.kind,
  });
  const work = useAgentWorkLine(dmDisplay.showWorkLine ? row.with.id : null);
  const working = dmDisplay.faceWorking;
  const subtitleWorking = dmDisplay.subtitleWorking;
  const showAgentLine = dmDisplay.showAgentLine;
  const waitingOnMe = agent?.kind === "waiting" || work?.tone === "you";

  let subtitleText = w.quietFallback;
  let subtitleTone: "working" | "waiting" | "muted" = "muted";
  let showOrbit = false;

  if (work) {
    subtitleText = [work.text, work.time].filter(Boolean).join(" · ") || w.quietFallback;
    subtitleTone = work.tone === "you" ? "waiting" : work.tone === "working" ? "working" : "muted";
    showOrbit = work.tone === "working";
  } else if (agent?.kind === "waiting") {
    subtitleText = [t(`mobile.homeNow.rowWait.${agent.wait}`), agent.title].filter(Boolean).join(" · ");
    subtitleTone = "waiting";
  } else if (agent?.kind === "computer") {
    subtitleText = t("mobile.outage.rowWaiting", { computer: agent.computer });
  } else if (agentShown?.line && showAgentLine) {
    subtitleText = agentShown.line.text;
    subtitleTone = subtitleWorking ? "working" : "muted";
    showOrbit = subtitleWorking;
  } else if (subtitleWorking) {
    const doing = agent?.kind === "working" ? workTitle(t, agent.work) : "";
    subtitleText = doing || t("mobile.chats.working");
    subtitleTone = "working";
    showOrbit = true;
  } else if (row.last) {
    const preview = previewBody(t, row.last.text, row.last.meta ?? null, row.last.mediaKind);
    if (preview) {
      const theirs = row.last.author?.type === "agent" && row.last.author.id === row.with.id;
      const who = theirs ? "" : row.last.name || (row.last.author ? dir.nameOf(row.last.author) : "");
      subtitleText = who ? `${who}: ${preview}` : preview;
    }
  }

  const name = displayCase(row.with.name);
  const orbitColor = agentLook(dir.agentById.get(row.with.id)).color;
  const timeText = row.at ? when.short(row.at) : null;
  const unreadLabel =
    row.unread > 0
      ? row.unread > 99
        ? `${formatInt(i18n.language, 99)}+`
        : formatInt(i18n.language, row.unread)
      : null;

  const open = () => {
    if (row.channelId) router.push(chatHref(row.channelId));
    else onStart?.(row.with.id);
  };

  const warm = () => {
    if (org && row.channelId) prefetch(row.channelId);
  };

  const subtitleColor = subtitleTone === "waiting" ? c.amber : subtitleTone === "working" ? ink.green : ink.ink2;

  const a11y = [
    name,
    w.tag,
    w.pinnedCue,
    subtitleText,
    timeText,
    row.unread > 0 ? t("mobile.chats.unreadLabel", { count: row.unread }) : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <PressScale
      to={0.98}
      fill={false}
      onPress={open}
      onPressIn={warm}
      {...(onHold
        ? {
            onLongPress: () => onHold(row),
            delayLongPress: 380,
            accessibilityActions: [{ name: "menu", label: holdLabel ?? name }],
            onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => {
              if (e.nativeEvent.actionName === "menu") onHold(row);
            },
          }
        : {})}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      style={styles.wrap}
      contentStyle={styles.pressContent}
    >
      <Glass liquid intensity={34} tint="transparent" opaque={surface.opaque} style={[styles.card, edge, surface.rim]}>
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: surface.tint }]} />
        <View style={styles.row}>
          <AgentFace
            agentId={row.with.id}
            channelId={row.channelId || undefined}
            size={PINNED_DOUG_AVATAR}
            framed={false}
            mode={away ? "sleep" : working ? "run" : "idle"}
            {...(waitingOnMe ? { estado: "pedindo" as const } : {})}
            live
          />
          <View style={styles.middle}>
            <View style={styles.topLine}>
              <RNText
                numberOfLines={1}
                maxFontSizeMultiplier={CONVO_MAX_SCALE}
                style={[styles.name, { color: ink.ink }]}
              >
                {name}
              </RNText>
              <View style={[styles.tag, { backgroundColor: surface.tagBg, borderColor: surface.tagBorder }]}>
                <Icon name="pin" size={10} color={ink.green} />
                <RNText
                  numberOfLines={1}
                  maxFontSizeMultiplier={CHROME_MAX_SCALE}
                  style={[styles.tagText, { color: ink.green }]}
                >
                  {w.tag}
                </RNText>
              </View>
            </View>
            <View style={styles.subLine}>
              {showOrbit ? <PixelOrbit color={orbitColor} size={13} /> : null}
              <RNText
                numberOfLines={1}
                maxFontSizeMultiplier={CONVO_MAX_SCALE}
                style={[styles.subtitle, subtitleTone !== "muted" ? styles.subtitleEm : null, { color: subtitleColor }]}
              >
                {subtitleText}
              </RNText>
            </View>
          </View>
          <View style={styles.right}>
            {timeText ? (
              <RNText
                numberOfLines={1}
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={[styles.time, { color: row.unread > 0 ? ink.green : ink.ink3 }]}
              >
                {timeText}
              </RNText>
            ) : null}
            <View style={styles.trailingBottom}>
              {unreadLabel ? (
                <View style={[styles.unreadPill, { backgroundColor: surface.badgeBg }]}>
                  <RNText
                    maxFontSizeMultiplier={CHROME_MAX_SCALE}
                    style={[styles.unreadText, { color: surface.badgeInk }]}
                  >
                    {unreadLabel}
                  </RNText>
                </View>
              ) : null}
              <Icon name="right" size={13} color={ink.green} />
            </View>
          </View>
        </View>
      </Glass>
    </PressScale>
  );
});

const styles = StyleSheet.create({
  wrap: {
    marginHorizontal: SCREEN_X,
    marginTop: 2,
    marginBottom: 10,
  },
  pressContent: {
    alignItems: "stretch",
  },
  card: {
    minHeight: PINNED_DOUG_MIN_HEIGHT,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: PINNED_DOUG_RADIUS,
    borderWidth: 1,
    overflow: "hidden",
    justifyContent: "center",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  middle: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  topLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  name: {
    fontFamily: DB_FONTES.texto700,
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: -0.2,
    flexShrink: 1,
  },
  tag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  tagText: {
    fontFamily: DB_FONTES.texto600,
    fontSize: 10.5,
    lineHeight: 13,
  },
  subLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
  },
  subtitle: {
    fontFamily: DB_FONTES.texto400,
    fontSize: 13,
    lineHeight: 17,
    flexShrink: 1,
  },
  subtitleEm: {
    fontFamily: DB_FONTES.texto500,
  },
  right: {
    alignItems: "flex-end",
    justifyContent: "center",
    gap: 4,
    flexShrink: 0,
  },
  time: {
    fontFamily: DB_FONTES.codigo500,
    fontSize: 11.5,
    lineHeight: 15,
    fontVariant: ["tabular-nums"],
  },
  trailingBottom: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  unreadPill: {
    minWidth: 19,
    height: 18,
    paddingHorizontal: 6,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  unreadText: {
    fontFamily: DB_FONTES.texto700,
    fontSize: 10.5,
    lineHeight: 13,
    fontVariant: ["tabular-nums"],
  },
});
