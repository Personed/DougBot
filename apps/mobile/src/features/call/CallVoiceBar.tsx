import { errorText } from "@talos/client/lib/errors";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { Icon, Text, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { AgentFace } from "../shared/Face";
import { requestDictation } from "../voice/dictation-request";
import { type ActiveCall, useAgentCallState, useCalls } from "./CallProvider";
import { GlassDisc } from "./VoiceOrb";
import { voiceState } from "./voice-look";

/**
 * A call with an agent, had in its conversation (docs/adr/doug-0126-talk-from-the-button.md): over the composer, what
 * was just said as bubbles, then who is on and whether it talks or listens, stop, the microphone and end. A tap on the
 * words opens the call's own screen. It takes the place of the bar at the top, which every other screen keeps.
 */
export function CallVoiceBar({ channelId }: { channelId: string }) {
  const current = useCalls()?.current;
  if (current?.kind !== "agent" || current.channelId !== channelId) return null;
  return <Bar active={current} />;
}

const STATE_KEY = {
  connecting: "connecting",
  speaking: "speaking",
  listening: "listening",
  muted: "muted",
  failed: "failed",
} as const;

function Bar({ active }: { active: Extract<ActiveCall, { kind: "agent" }> }) {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const calls = useCalls();
  const s = useAgentCallState(active.call);
  const state = voiceState({
    connecting: s.phase === "connecting",
    failed: s.phase === "failed",
    micOn: s.micOn,
    captionWho: s.caption?.who ?? null,
    level: s.level,
  });
  const failed = state === "failed";
  const status = t(`mobile.shortcuts.bar.${STATE_KEY[state]}`);
  const last = failed ? errorText(t, s.error, i18n.language) : s.lines.at(-1)?.text;
  return (
    <View style={styles.box}>
      {/* The bar says the latest words; the bubbles are the ones before them. */}
      {failed
        ? null
        : s.lines.slice(-3, -1).map((line) => (
            <View key={line.n} style={[styles.row, line.who === "me" ? styles.mine : null]}>
              <GlassCard kind={line.who === "me" ? "clear" : undefined} radius={18} style={styles.bubble}>
                <Text variant="subhead" numberOfLines={3} style={{ color: ink.ink }}>
                  {line.text}
                </Text>
              </GlassCard>
            </View>
          ))}
      <GlassCard radius={22} style={styles.bar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[t("liveVoice.room.open"), active.title, status, last].filter(Boolean).join(", ")}
          onPress={() => router.push("/call")}
          style={styles.main}
        >
          <AgentFace agentId={active.call.agentId} size={32} />
          <View style={styles.words} accessibilityLiveRegion="polite">
            <Text variant="footnote" numberOfLines={1} style={[styles.name, { color: ink.ink }]}>
              {`${active.title} · ${status}`}
            </Text>
            {last ? (
              <Text
                variant="footnote"
                numberOfLines={2}
                tone={failed ? "danger" : undefined}
                style={failed ? null : { color: ink.ink2 }}
              >
                {last}
              </Text>
            ) : null}
          </View>
        </Pressable>
        {failed ? (
          <>
            <GlassDisc
              size={36}
              label={t("mobile.shortcuts.startDictate")}
              onPress={() => {
                calls?.hangUp();
                requestDictation(active.channelId);
              }}
            >
              <Icon name="mic" size={18} color={ink.ink} />
            </GlassDisc>
            <GlassDisc
              size={36}
              label={t("common.retry")}
              onPress={() =>
                calls?.callAgent(active.call.agentId, active.channelId, active.title, { stay: true, speaker: true })
              }
            >
              <Icon name="undo" size={18} color={ink.ink} />
            </GlassDisc>
          </>
        ) : (
          <>
            {state === "speaking" ? (
              <GlassDisc size={36} label={t("mobile.shortcuts.bar.stop")} onPress={() => active.call.hush()}>
                <Icon name="stop" size={16} color={ink.ink} />
              </GlassDisc>
            ) : null}
            <GlassDisc
              size={36}
              on={!s.micOn}
              selected={!s.micOn}
              label={t(s.micOn ? "liveVoice.room.micOff" : "liveVoice.room.micOn")}
              onPress={() => active.call.toggleMic()}
            >
              <Icon name={s.micOn ? "mic" : "micOff"} size={18} color={ink.ink} />
            </GlassDisc>
          </>
        )}
        <GlassDisc size={36} chrome label={t("liveVoice.agentCall.hangUp")} onPress={() => calls?.hangUp()}>
          <Icon name="x" size={18} color="#0A0A0A" />
        </GlassDisc>
      </GlassCard>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 8, paddingBottom: 8 },
  row: { flexDirection: "row" },
  mine: { justifyContent: "flex-end" },
  bubble: { maxWidth: "82%", paddingHorizontal: 12, paddingVertical: 8 },
  bar: { flexDirection: "row", alignItems: "center", gap: 8, padding: 8, minHeight: 56 },
  main: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 40 },
  words: { flex: 1, minWidth: 0 },
  name: { fontWeight: "600" },
});
