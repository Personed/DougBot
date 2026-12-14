import {
  ApiError,
  type PhoneCall,
  type PhoneCallMeta,
  useApi,
  useEndPhoneCall,
  usePhoneCall,
  useTakeOverPhoneCall,
} from "@talos/client";
import { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text as RNText, StyleSheet, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { appHeaders, lastCookie } from "@/lib/auth";
import { useOrg } from "@/providers/org";
import { Button, haptics, Icon, PressScale, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk, glassLook } from "@/ui/glass-look";
import { VoicePlayer } from "../voice/VoicePlayer";
import { callOver, callProblemOf } from "./logic";

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

/**
 * A phone call in the conversation (`meta.phoneCall`, docs/adr/doug-0035-phone-calls.md):
 * shows live status + ticking MM:SS clock, streaming conversation bubbles, Take over (bridged to your phone)
 * and End call buttons while active, and an inline recording player + transcript once ended.
 */
export const PhoneCallCard = memo(function PhoneCallCard({ call }: { call: PhoneCallMeta }) {
  const { orgId } = useOrg();
  const query = usePhoneCall(orgId, call.id);
  if (!query.data || (query.error instanceof ApiError && query.error.status === 404)) return null;
  return <CallCardView call={query.data} name={call.name} />;
});

export function CallCardView({ call, name }: { call: PhoneCall; name: string | null }) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const api = useApi();
  const { orgId } = useOrg();
  const endCall = useEndPhoneCall(orgId, call.id);
  const takeOver = useTakeOverPhoneCall(orgId, call.id);

  const [open, setOpen] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [ctrlError, setCtrlError] = useState<string | null>(null);

  const live = !callOver(call.status);
  const green = glassLook(scheme, "green");
  const who = name ? `${name} · ${call.to}` : call.to;
  const minutes = call.seconds ? Math.max(1, Math.round(call.seconds / 60)) : 0;

  useEffect(() => {
    if (!live) return;
    const anchor = Date.parse(call.answeredAt ?? call.createdAt) || Date.now();
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - anchor) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [live, call.answeredAt, call.createdAt]);

  const recordingUrl =
    call.status === "ended" && call.hasRecording && api.phoneCalls?.recordingUrl
      ? api.phoneCalls.recordingUrl(orgId, call.id)
      : null;

  const loadRecording = useCallback(async () => {
    if (!recordingUrl) return "gone" as const;
    return { uri: recordingUrl, headers: appHeaders(lastCookie()) };
  }, [recordingUrl]);

  const statusText = (() => {
    const base = t(`mobile.vidro.phone.status.${call.status}`);
    if (live) return `${base} · ${formatClock(elapsed)}`;
    return minutes > 0 ? `${base} · ${t("mobile.vidro.phone.minutes", { count: minutes })}` : base;
  })();

  const speakerLabel = (w: "agent" | "person" | "owner") =>
    w === "agent"
      ? t("mobile.vidro.phone.agent")
      : w === "owner"
        ? t("mobile.vidro.phone.youLabel")
        : (name ?? t("mobile.vidro.phone.person"));

  const onEnd = () => {
    setCtrlError(null);
    haptics.selection();
    endCall.mutate(undefined, {
      onError: (e) => setCtrlError(t(`mobile.vidro.phone.${callProblemOf(e)}`)),
    });
  };

  const onTakeOver = () => {
    setCtrlError(null);
    haptics.selection();
    takeOver.mutate(
      { mode: "phone" },
      {
        onError: (e) => setCtrlError(t(`mobile.vidro.phone.${callProblemOf(e)}`)),
      },
    );
  };

  return (
    <GlassCard radius={22} lit={live} style={styles.card}>
      <View style={styles.head}>
        <View
          style={[styles.mark, live ? { backgroundColor: green.solid } : { borderWidth: 1, borderColor: ink.hair }]}
        >
          <Icon name="handset" size={18} color={live ? green.ink : ink.ink2} />
        </View>
        <View style={styles.words}>
          <RNText numberOfLines={1} style={[styles.title, { color: ink.ink }]}>
            {t("mobile.vidro.phone.to", { who })}
          </RNText>
          <RNText numberOfLines={1} style={[styles.line, { color: live ? ink.green : ink.ink3 }]}>
            {statusText}
          </RNText>
          {call.fromNumber ? (
            <RNText numberOfLines={1} style={[styles.fromLine, { color: ink.ink3 }]}>
              {t("mobile.vidro.phone.fromLine", { number: call.fromNumber })}
            </RNText>
          ) : null}
        </View>
      </View>

      {live && call.lines.length > 0 ? (
        <View style={styles.chat}>
          {call.lines.slice(-6).map((l, i) => {
            const mine = l.who === "agent" || l.who === "owner";
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: streamed call lines append in chronological order
              <View key={i} style={[styles.msgRow, mine ? styles.msgMine : styles.msgThem]}>
                <GlassCard kind={mine ? "own" : "clear"} radius={16} style={styles.msgBubble}>
                  <RNText style={[styles.msgWho, { color: mine ? ink.green : ink.ink3 }]}>{speakerLabel(l.who)}</RNText>
                  <RNText style={[styles.said, { color: ink.ink }]}>{l.text}</RNText>
                </GlassCard>
              </View>
            );
          })}
        </View>
      ) : null}

      {recordingUrl ? (
        <VoicePlayer
          id={`phone-${call.id}`}
          durationMs={(call.seconds ?? 0) * 1000}
          levels={null}
          mine={false}
          framed
          load={loadRecording}
          title={who}
        />
      ) : null}

      {!live && call.lines.length > 0 ? (
        <>
          <Pressable onPress={() => setOpen((o) => !o)} accessibilityRole="button" hitSlop={12}>
            <RNText style={[styles.toggle, { color: ink.ink2 }]}>
              {open ? t("mobile.vidro.phone.hideTranscript") : t("mobile.vidro.phone.showTranscript")}
            </RNText>
          </Pressable>
          {open ? (
            <View style={[styles.transcript, { borderTopColor: ink.hair }]}>
              {call.lines.map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a transcript's lines never move
                <RNText key={i} style={[styles.said, { color: ink.ink }]}>
                  <RNText
                    style={[styles.saidWho, { color: l.who === "agent" || l.who === "owner" ? ink.green : ink.ink3 }]}
                  >
                    {speakerLabel(l.who)}
                    {": "}
                  </RNText>
                  {l.text}
                </RNText>
              ))}
            </View>
          ) : null}
        </>
      ) : null}

      {live && (call.canTakeOver || call.canEnd) ? (
        <View style={styles.actions}>
          {call.canTakeOver ? (
            <Button
              variant="secondary"
              size="card"
              label={t("mobile.vidro.phone.takeOver")}
              loading={takeOver.isPending}
              onPress={onTakeOver}
            />
          ) : null}
          {call.canEnd ? (
            <PressScale
              onPress={onEnd}
              disabled={endCall.isPending}
              accessibilityRole="button"
              accessibilityLabel={t("mobile.vidro.phone.endCall")}
              hitSlop={{ top: 6, bottom: 6 }}
              contentStyle={styles.endIn}
              style={[
                styles.endBtn,
                { backgroundColor: scheme === "dark" ? "#C42B30" : "#B82228", opacity: endCall.isPending ? 0.6 : 1 },
              ]}
            >
              <RNText style={styles.endLabel}>{t("mobile.vidro.phone.endCall")}</RNText>
            </PressScale>
          ) : null}
        </View>
      ) : null}

      {ctrlError ? (
        <RNText style={[styles.err, { color: scheme === "dark" ? "#FF8A8A" : "#C42B30" }]}>{ctrlError}</RNText>
      ) : null}
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  card: { padding: 12, gap: 8, marginTop: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 11 },
  mark: { width: 40, height: 40, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0 },
  title: { fontFamily: DB_FONTES.texto600, fontSize: 14.5, lineHeight: 19 },
  line: { fontFamily: DB_FONTES.texto500, fontSize: 12.5, lineHeight: 17, fontVariant: ["tabular-nums"] },
  fromLine: { fontFamily: DB_FONTES.texto400, fontSize: 11.5, lineHeight: 16 },
  chat: { gap: 6, paddingTop: 2 },
  msgRow: { flexDirection: "row" },
  msgMine: { justifyContent: "flex-end" },
  msgThem: { justifyContent: "flex-start" },
  msgBubble: { maxWidth: "86%", paddingHorizontal: 10, paddingVertical: 7, gap: 2 },
  msgWho: { fontFamily: DB_FONTES.texto600, fontSize: 11, lineHeight: 14 },
  toggle: { fontFamily: DB_FONTES.texto600, fontSize: 13 },
  transcript: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 6 },
  said: { fontFamily: DB_FONTES.texto400, fontSize: 13.5, lineHeight: 19 },
  saidWho: { fontFamily: DB_FONTES.texto600 },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingTop: 2 },
  endBtn: { height: 32, borderRadius: 16 },
  endIn: { alignItems: "center", justifyContent: "center", paddingHorizontal: 14 },
  endLabel: { fontFamily: DB_FONTES.texto600, fontSize: 13, color: "#FFFFFF" },
  err: { fontFamily: DB_FONTES.texto500, fontSize: 12.5, lineHeight: 17 },
});
