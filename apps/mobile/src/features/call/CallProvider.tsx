import { keys, type LiveVoiceRoom, useApi, useMe } from "@talos/client";
import type { FloorAgent } from "@talos/client/lib/live-floor";
import { playSound } from "@talos/client/lib/sounds";
import { useQueryClient } from "@tanstack/react-query";
import { BlurView } from "expo-blur";
import { usePathname } from "expo-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { haptics, Icon, Text, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { GlassFill } from "@/ui/GlassFill";
import { barTint, glassInk, glassLook } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { useReducedMotion } from "@/ui/theme";
import { blurHere, useReducedTransparency } from "@/ui/transparency";
import { chatHref } from "../links/logic";
import { Face } from "../shared/Face";
import { useConnection, useDirectory, useOrgId } from "../shared/hooks";
import { carCall } from "./active";
import { speechLanguage } from "./language";
import { CALL_BAR_H, callBarRoom, callBarShown, callLevel, elapsedText } from "./logic";
import { PhoneAgentCall } from "./phone-agent-call";
import { PhoneRoom } from "./phone-room";
import { useCallActivity } from "./useCallActivity";
import { GlassDisc } from "./VoiceOrb";

/**
 * Voice calls in the phone app (docs/adr/doug-0006-live-voice.md, the phone app): the call on now (a room in a
 * conversation, or a call with one agent from its DM), the bar that keeps it in reach while the person moves around the
 * app, and the card that rings when someone calls them in (`live.ring`).
 */

export type ActiveCall =
  | { kind: "room"; call: PhoneRoom; channelId: string; title: string }
  | { kind: "agent"; call: PhoneAgentCall; channelId: string; title: string };

interface CallApi {
  current: ActiveCall | null;
  startRoom(
    channelId: string,
    title: string,
    agentIds: string[],
    options?: { topic?: string | null; invite?: string[] },
  ): void;
  /**
   * `stay`: the conversation is where the call is had (its bar over the composer), so the call's own screen doesn't
   * open. `speaker`: the phone is in the hand, not at the ear (a button outside the app started it).
   */
  callAgent(agentId: string, channelId: string, title: string, options?: { stay?: boolean; speaker?: boolean }): void;
  /** Leaves (or hangs up) the call on now. */
  hangUp(): void;
}

const CallContext = createContext<CallApi | null>(null);
export const useCalls = () => useContext(CallContext);

const RING_MS = 45_000;

interface Ring {
  roomId: string;
  channelId: string;
  channelName: string | null;
  byName: string;
  byUserId: string;
}

export function CallProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const orgId = useOrgId();
  const me = useMe().data?.user.id ?? "";
  const connection = useConnection();
  const dir = useDirectory();
  const { i18n } = useTranslation();
  const [current, setCurrent] = useState<ActiveCall | null>(null);
  const [ring, setRing] = useState<Ring | null>(null);
  const names = useRef(dir.memberById);
  names.current = dir.memberById;
  const agents = useMemo<FloorAgent[]>(
    () => dir.agents.map((a) => ({ id: a.id, name: a.name, handle: a.handle })),
    [dir.agents],
  );
  const language = speechLanguage(i18n.language);

  const hangUp = useCallback(() => {
    if (!current) return;
    if (current.kind === "room") void current.call.leave();
    else void current.call.stop();
    setCurrent(null);
  }, [current]);

  const startRoom = useCallback<CallApi["startRoom"]>(
    (channelId, title, agentIds, options) => {
      if (current?.kind === "room" && current.channelId === channelId && current.call.getState().phase === "live") {
        router.push("/call");
        return;
      }
      if (current) hangUp();
      carCall.end();
      const call = new PhoneRoom({
        api,
        orgId,
        channelId,
        me,
        agents,
        connection,
        language,
        personName: (id) => names.current.get(id)?.name,
      });
      setCurrent({ kind: "room", call, channelId, title });
      void call.start(agentIds, options);
      router.push("/call");
    },
    [current, hangUp, api, orgId, me, agents, connection, language],
  );

  const callAgent = useCallback<CallApi["callAgent"]>(
    (agentId, channelId, title, options) => {
      const phase = current?.call.getState().phase;
      if (current?.kind === "agent" && current.call.agentId === agentId && phase !== "ended" && phase !== "failed") {
        if (!options?.stay) router.push("/call");
        return;
      }
      if (current) hangUp();
      carCall.end();
      const call = new PhoneAgentCall({ api, orgId, agentId, channelId, language });
      if (options?.speaker) call.setRoute("speaker");
      setCurrent({ kind: "agent", call, channelId, title });
      void call.start();
      if (!options?.stay) router.push("/call");
    },
    [current, hangUp, api, orgId, language],
  );

  useCallActivity(current, hangUp);

  // Keep the active call's agent directory fresh (e.g. if an agent is invited mid-call).
  useEffect(() => {
    if (current?.kind === "room") current.call.setAgents(agents);
  }, [current, agents]);

  // A call that ended leaves the bar.
  const phase = useCallPhase(current);
  useEffect(() => {
    if (phase === "ended") setCurrent(null);
  }, [phase]);

  // A conversation's call starts, changes or ends: its header's button follows at once.
  const qc = useQueryClient();
  useEffect(
    () =>
      connection?.onUserEvent((e) => {
        const event = e as { type: string; room?: LiveVoiceRoom };
        if (event.type !== "live.room" || !event.room) return;
        const room = event.room;
        qc.setQueryData(keys.liveRoom(orgId, room.channelId), room.status === "live" ? room : null);
      }),
    [connection, qc, orgId],
  );

  // Someone called this person into a call: the card rings until they join, say no, or it gives up.
  useEffect(
    () =>
      connection?.onUserEvent((e) => {
        const event = e as { type: string; [key: string]: unknown };
        if (event.type !== "live.ring" || typeof event.channelId !== "string") return;
        setRing({
          roomId: String(event.roomId),
          channelId: event.channelId,
          channelName: typeof event.channelName === "string" ? event.channelName : null,
          byName: typeof event.byName === "string" ? event.byName : "",
          byUserId: typeof event.byUserId === "string" ? event.byUserId : "",
        });
      }),
    [connection],
  );

  const value = useMemo<CallApi>(
    () => ({ current, startRoom, callAgent, hangUp }),
    [current, startRoom, callAgent, hangUp],
  );
  const inThatCall = Boolean(ring && current?.kind === "room" && current.channelId === ring.channelId);
  // The minimized call's strip: the app is laid out under it (its screens read a top inset of zero, the strip already
  // clears the status bar), so the bar never covers a header's buttons.
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const barOn = callBarShown(Boolean(current), phase, pathname, current?.kind === "agent" ? current.channelId : null);
  const room = callBarRoom(barOn, insets.top);
  const under = useMemo(() => (barOn ? { ...insets, top: 0 } : insets), [barOn, insets]);
  return (
    <CallContext.Provider value={value}>
      <View style={[styles.app, { paddingTop: room }]}>
        <SafeAreaInsetsContext.Provider value={under}>{children}</SafeAreaInsetsContext.Provider>
      </View>
      {barOn && current ? <CallBar call={current} onHangUp={hangUp} /> : null}
      {ring && !inThatCall ? (
        <RingCard
          ring={ring}
          onClose={() => setRing(null)}
          onJoin={() => {
            setRing(null);
            router.push(chatHref(ring.channelId, null));
            startRoom(ring.channelId, ring.channelName ? `#${ring.channelName}` : "", []);
          }}
        />
      ) : null}
    </CallContext.Provider>
  );
}

const noop = () => () => {};

/** The call's phase, kept up to date (null with no call). */
export function useCallPhase(current: ActiveCall | null) {
  return useSyncExternalStore(
    current?.call.subscribe ?? noop,
    () => current?.call.getState().phase ?? null,
    () => current?.call.getState().phase ?? null,
  );
}

/** The room's or the agent call's state, kept up to date. */
export function useRoomState(call: PhoneRoom) {
  return useSyncExternalStore(call.subscribe, call.getState, call.getState);
}
export function useAgentCallState(call: PhoneAgentCall) {
  return useSyncExternalStore(call.subscribe, call.getState, call.getState);
}

export function useTick(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** This fork's own words for the call's pill, in Portuguese and English (any other language reads English). */
const BAR_WORDS = {
  pt: { call: "Ligação", back: "Voltar à ligação" },
  en: { call: "Call", back: "Back to the call" },
} as const;

/** The live dot by the name: lime, growing and glowing with the call's voice (UI thread), breathing when quiet. */
function LevelDot({ call }: { call: ActiveCall }) {
  const reduced = useReducedMotion();
  const level = useSyncExternalStore(call.call.subscribe, () => callLevel(call.call.getState()));
  const lv = useSharedValue(level);
  const breath = useSharedValue(0);
  useEffect(() => {
    lv.value = reduced ? level : withTiming(level, { duration: 180 });
  }, [level, reduced, lv]);
  useEffect(() => {
    if (reduced) return;
    breath.value = withRepeat(withTiming(1, { duration: 1300 }), -1, true);
    return () => cancelAnimation(breath);
  }, [reduced, breath]);
  const dot = useAnimatedStyle(() => ({ transform: [{ scale: 0.85 + 0.15 * breath.value + 0.6 * lv.value }] }));
  const halo = useAnimatedStyle(() => ({ opacity: 0.18 + 0.5 * lv.value, transform: [{ scale: 1 + 1.2 * lv.value }] }));
  return (
    <View style={styles.dotBox} accessibilityElementsHidden importantForAccessibility="no">
      <Animated.View style={[styles.dotHalo, halo]} />
      <Animated.View style={[styles.dot, dot]} />
    </View>
  );
}

/**
 * The call in reach while the person moves around the app (the redesign): a real blurred glass pill under the status
 * bar (a fixed layer, so the blur is allowed; an opaque tint on Android and with Reduce Transparency) with the bright
 * rim, the live dot, who and how long, "Voltar à ligação" in clear glass and a chrome glass button that hangs up.
 */
function CallBar({ call, onHangUp }: { call: ActiveCall; onHangUp: () => void }) {
  const { t, i18n } = useTranslation();
  const w = BAR_WORDS[i18n.language?.startsWith("pt") ? "pt" : "en"];
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const card = glassLook(scheme, "card");
  const blurred = blurHere(useReducedTransparency());
  const insets = useSafeAreaInsets();
  const now = useTick();
  const started = useSyncExternalStore(call.call.subscribe, () => call.call.getState().startedAt);
  const open = () => router.push("/call");
  return (
    <View style={[styles.bar, { top: insets.top + 4, ...card.rim, borderWidth: card.rimWidth }]}>
      <View style={[StyleSheet.absoluteFill, styles.barClip]} pointerEvents="none">
        {blurred ? (
          <BlurView intensity={45} tint={scheme === "dark" ? "dark" : "light"} style={StyleSheet.absoluteFill} />
        ) : null}
        <View style={[StyleSheet.absoluteFill, { backgroundColor: barTint(scheme, blurred) }]} />
        <GlassFill look={card} />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t("liveVoice.room.open")}, ${call.title}`}
        onPress={open}
        style={styles.barMain}
      >
        <LevelDot call={call} />
        <Text variant="footnote" style={[styles.barText, { color: ink.ink }]} numberOfLines={1}>
          {`${call.title || w.call} · ${elapsedText(started, now)}`}
        </Text>
        <GlassCard kind="clear" radius={15} style={styles.barBack}>
          <Text variant="footnote" style={[styles.barBackText, { color: ink.ink }]} numberOfLines={1}>
            {w.back}
          </Text>
        </GlassCard>
      </Pressable>
      <GlassDisc size={34} chrome label={t("liveVoice.agentCall.hangUp")} onPress={onHangUp}>
        <View style={styles.down}>
          <Icon name="handset" size={15} color="#0A0A0A" />
        </View>
      </GlassDisc>
    </View>
  );
}

/** "Ana is calling you": rings for a while, with Join and Not now. */
function RingCard({ ring, onJoin, onClose }: { ring: Ring; onJoin: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const { colors: c, shadows } = useTheme();
  const insets = useSafeAreaInsets();
  const dir = useDirectory();
  const name = dir.memberById.get(ring.byUserId)?.name ?? ring.byName;
  useEffect(() => {
    haptics.warning();
    playSound("attention");
    const again = setInterval(() => playSound("attention"), 4000);
    const stop = setTimeout(onClose, RING_MS);
    return () => {
      clearInterval(again);
      clearTimeout(stop);
    };
  }, [onClose]);
  return (
    <View
      accessibilityRole="alert"
      accessibilityLabel={t("liveVoice.ring.title", { name })}
      style={[styles.ring, { bottom: insets.bottom + 12, backgroundColor: c.raised, boxShadow: shadows.e2 }]}
    >
      <Face who={{ type: "person", id: ring.byUserId }} size={40} live={false} />
      <View style={styles.ringText}>
        <Text variant="subhead" numberOfLines={1}>
          {t("liveVoice.ring.title", { name })}
        </Text>
        <Text variant="footnote" tone="faint" numberOfLines={1}>
          {t("liveVoice.ring.where", { channel: ring.channelName ? `#${ring.channelName}` : "" })}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("liveVoice.ring.decline")}
        onPress={onClose}
        style={[styles.round, { backgroundColor: c.sunken }]}
      >
        <Icon name="x" size={20} color={c.ink} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("liveVoice.ring.join")}
        onPress={onJoin}
        style={[styles.round, { backgroundColor: c.green }]}
      >
        <Icon name="handset" size={20} color={c.greenInk} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1 },
  bar: {
    position: "absolute",
    left: 12,
    right: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: CALL_BAR_H,
    paddingLeft: 12,
    paddingRight: 4,
    borderRadius: CALL_BAR_H / 2,
  },
  barClip: { borderRadius: CALL_BAR_H / 2, overflow: "hidden" },
  barMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 9, height: CALL_BAR_H - 2 },
  barText: { flexShrink: 1, fontWeight: "600" },
  barBack: { marginLeft: "auto", height: 30, paddingHorizontal: 12, justifyContent: "center" },
  barBackText: { fontWeight: "600" },
  down: { transform: [{ rotate: "135deg" }] },
  dotBox: { width: 14, height: 14, alignItems: "center", justifyContent: "center" },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#D97706" },
  dotHalo: { position: "absolute", width: 14, height: 14, borderRadius: 7, backgroundColor: "rgba(217, 119, 6, 0.35)" },
  ring: {
    position: "absolute",
    left: 12,
    right: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: 20,
  },
  ringText: { flex: 1, minWidth: 0 },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
});
