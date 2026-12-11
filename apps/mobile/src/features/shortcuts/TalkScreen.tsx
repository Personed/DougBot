import { type DirectMessage, keys, useApi, useLiveVoice, useSettings } from "@talos/client";
import { mayAsk } from "@talos/client/lib/audience";
import { errorText } from "@talos/client/lib/errors";
import { rightHandOf } from "@talos/client/lib/right-hand";
import { useQueryClient } from "@tanstack/react-query";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import { type Href, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, AppState, Linking, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { signedInServers, usePlace } from "@/lib/server";
import { useOrg } from "@/providers/org";
import { Button, Text, useTheme } from "@/ui";
import { DougFace } from "@/ui/motion/DougFace";
import { router } from "@/ui/navigation";
import { useCalls } from "../call/CallProvider";
import { chatHref } from "../links/logic";
import { openWorkspace } from "../server";
import { useDirectory } from "../shared/hooks";
import { goBack } from "../shared/parts";
import { requestDictation } from "../voice/dictation-request";
import { useVoiceAllowed } from "../voice/useVoiceAllowed";
import { useVoiceCredits } from "../voice/useVoiceCredits";
import { cachedDm, type TalkBlock, type TalkMode, talkGoal, talkPlan, talkReady } from "./logic";
import { dropTalk, pressTalk, trustTalk, waitingTalk } from "./pending";
import { useTalkAgents, useTalkSettings } from "./store";

/** Past this without an answer from the server, the screen says so and offers to try again. */
const GIVE_UP_MS = 12_000;

type Stop = TalkBlock | "off" | "gone" | "confirm" | "failed";

/** Resolves once the app is in front: iOS gives the microphone only then (a press also arrives a moment before). */
function inFront(): Promise<void> {
  if (AppState.currentState === "active") return Promise.resolve();
  return new Promise((done) => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") return;
      sub.remove();
      done();
    });
  });
}

/**
 * "Falar com o agente" (docs/adr/doug-0126-talk-from-the-button.md): between a button outside the app and the agent's
 * conversation, already talking or dictating. A press the system or a button of this phone made starts by itself; a
 * link any site could have opened waits here for a tap. Whatever is in the way is said, with its way out: never just
 * the app open. Dictation waits for nothing live voice needs (docs/adr/doug-0155-iphone-action-button-dictation.md):
 * the workspace's voice messages, this person's allowance and the DM, read from what the phone has when it can.
 */
export function TalkScreen() {
  const { n } = useLocalSearchParams<{ n?: string }>();
  // A press that arrives over another one's screen is its own from the start.
  return <Press key={n ?? ""} n={n} />;
}

function Press({ n }: { n: string | undefined }) {
  const { t, i18n } = useTranslation();
  const { colors: c } = useTheme();
  const insets = useSafeAreaInsets();
  const api = useApi();
  const qc = useQueryClient();
  const calls = useCalls();
  const place = usePlace();
  const { orgId, org, orgs, setOrgId } = useOrg();
  const dir = useDirectory();
  const settings = useTalkSettings();
  const known = useTalkAgents();
  const voice = useLiveVoice(orgId);
  const workspace = useSettings(orgId);
  const credits = useVoiceCredits();
  // Read once for this screen: the press doesn't change under it, only whether it is trusted.
  const [press] = useState(() => waitingTalk());
  const [trusted, setTrusted] = useState(press?.trusted ?? false);
  const [mode, setMode] = useState<TalkMode | null>(null);
  const [stop, setStop] = useState<Stop | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  const busy = useRef(false);

  const ask = press ? { ...press.ask, ...(mode ? { mode } : {}) } : null;
  const goal = ask
    ? talkGoal(ask, settings, { place, orgId, orgIds: orgs.map((o) => o.id) }, known, signedInServers())
    : null;
  const there = goal && goal !== "off" && goal !== "gone" ? goal : null;
  const here = there !== null && there.place === place && there.orgId === orgId;
  const agent = !here
    ? undefined
    : there.agentId
      ? dir.agentById.get(there.agentId)
      : (rightHandOf(dir.agents) ?? dir.agents.find((a) => mayAsk(org, a)));
  const name =
    agent?.name ??
    (there?.agentId ? known.find((a) => a.id === there.agentId)?.name : undefined) ??
    t("mobile.shortcuts.yourAgent");
  const dictation = workspace.data ? Boolean(workspace.data.voiceAvailable && workspace.data.voiceMessages) : null;
  const allowance = useVoiceAllowed(orgId, here);
  // What the press will do as far as is known now: a voice press with voice off goes to dictation.
  const voiceNow: "ok" | "off" | null = !calls
    ? "off"
    : voice.data
      ? voice.data.state === "off"
        ? "off"
        : "ok"
      : null;
  const planned = there
    ? talkPlan({
        mode: there.mode,
        agent: "ok",
        voice: voiceNow,
        dictation,
        allowed: allowance.allowed,
        mic: "granted",
      }).mode
    : null;
  const ready =
    there !== null &&
    talkReady({
      mode: there.mode,
      here,
      agents: !dir.loading,
      settings: !workspace.isPending,
      voice: !voice.isPending,
      allowed: !allowance.pending,
    });

  /** The agent's DM: the one this phone already has opens at once; else the server opens it. */
  const dmWith = useCallback(
    async (inOrg: string, agentId: string) =>
      cachedDm(qc.getQueryData<DirectMessage[]>(keys.dms(inOrg)), agentId) ??
      (await api.dms.open(inOrg, { agentId })).channelId,
    [api, qc],
  );

  const leave = useCallback((href: Href) => {
    dropTalk();
    router.replace(href);
  }, []);

  // Nothing waits (an old link in the history): home, not an empty screen.
  useEffect(() => {
    if (!press || (n && String(press.id) !== n && !waitingTalk())) router.replace("/");
  }, [press, n]);

  // The workspace or the account it is about comes first; this screen (or the next one mounted there) goes on.
  const wantedPlace = trusted && there ? there.place : null;
  const wantedOrg = trusted && there ? there.orgId : null;
  useEffect(() => {
    if (!wantedPlace || !wantedOrg) return;
    if (wantedPlace !== place) void openWorkspace(wantedPlace, wantedOrg);
    else if (wantedOrg !== orgId) setOrgId(wantedOrg);
  }, [wantedPlace, wantedOrg, place, orgId, setOrgId]);

  // The server doesn't answer: said, with a way to try again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new round starts the wait again
  useEffect(() => {
    if (!trusted || ready || stop) return;
    const timer = setTimeout(() => setStop("offline"), GIVE_UP_MS);
    return () => clearTimeout(timer);
  }, [trusted, ready, stop, round]);

  const start = useCallback(async () => {
    if (!there || !press || busy.current) return;
    busy.current = true;
    try {
      await inFront();
      let mic = await getRecordingPermissionsAsync();
      const plan = talkPlan({
        mode: there.mode,
        agent: !agent ? "gone" : mayAsk(org, agent) ? "ok" : "locked",
        voice: voiceNow,
        dictation,
        allowed: allowance.allowed,
        mic: mic.granted ? "granted" : mic.canAskAgain ? "ask" : "blocked",
      });
      if (plan.block) {
        setStop(plan.block);
        return;
      }
      if (!mic.granted) mic = await requestRecordingPermissionsAsync();
      if (!mic.granted) {
        setStop("mic-blocked");
        return;
      }
      if (!agent) return;
      const channelId = await dmWith(there.orgId, agent.id);
      dropTalk(press.id);
      // Dictation needs no call; with none on this phone, `talkPlan` already sent a voice press to dictation.
      if (plan.mode === "voice" && calls)
        calls.callAgent(agent.id, channelId, agent.name, { stay: true, speaker: true });
      else requestDictation(channelId);
      // Back to that conversation if it is already open under this screen, else in this screen's place.
      router.dismissTo(chatHref(channelId) as Href);
    } catch (e) {
      setError(e);
      setStop("failed");
    } finally {
      busy.current = false;
    }
  }, [there, press, agent, org, voiceNow, dictation, allowance.allowed, calls, dmWith]);
  const run = useRef(start);
  run.current = start;

  // biome-ignore lint/correctness/useExhaustiveDependencies: once everything is known, and again on each new round
  useEffect(() => {
    if (trusted && ready && !stop) void run.current();
  }, [trusted, ready, stop, round, there?.mode]);

  // Back from the phone's settings with the microphone allowed: it goes on by itself.
  useEffect(() => {
    if (stop !== "mic-blocked") return;
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") return;
      void getRecordingPermissionsAsync().then((p) => {
        if (p.granted) setStop(null);
      });
    });
    return () => sub.remove();
  }, [stop]);

  const shown: Stop | null = goal === "off" || goal === "gone" ? goal : !trusted ? "confirm" : stop;
  const again = () => {
    setStop(null);
    setError(null);
    setRound((r) => r + 1);
    void voice.refetch();
    void workspace.refetch();
    allowance.refetch();
  };
  const write = async () => {
    if (!agent || !there) return leave("/");
    try {
      leave(chatHref(await dmWith(there.orgId, agent.id)) as Href);
    } catch {
      leave("/");
    }
  };
  const asMode = (next: TalkMode) => {
    setMode(next);
    again();
  };

  // Dictating says so: "Calling" is only ever a call.
  const dictating = (planned ?? there?.mode) === "dictate";
  if (!shown) {
    const line = t(dictating ? "mobile.shortcuts.dictating" : "mobile.shortcuts.starting", { name });
    return (
      <View style={[styles.screen, styles.center, { backgroundColor: c.bg }]}>
        <ActivityIndicator color={c.muted} accessibilityLabel={line} />
        <Text variant="body" tone="muted" style={styles.words}>
          {line}
        </Text>
      </View>
    );
  }

  const k = `mobile.shortcuts.stop.${shown === "confirm" && there?.mode === "dictate" ? "confirmDictate" : STOP_KEY[shown]}`;
  const toShortcuts = { label: t("mobile.shortcuts.open"), run: () => leave("/me/shortcuts" as Href) };
  const toWrite = { label: t("mobile.shortcuts.write"), run: () => void write() };
  // Dictation waiting only for credits says so, with the way to add them where this phone may.
  const noCredits = shown === "dictate-off" ? credits : null;
  const addCredits = noCredits?.add;
  const acts: Record<Stop, { label: string; run: () => void }[]> = {
    confirm: [
      {
        label: t(there?.mode === "dictate" ? "mobile.shortcuts.startDictate" : "mobile.shortcuts.startTalk"),
        run: () => {
          if (!press) return;
          // Taken again if it was dropped meanwhile: the tap is the person's.
          if (!waitingTalk()) pressTalk(press.ask, true);
          trustTalk(press.id);
          setTrusted(true);
        },
      },
      { label: t("mobile.common.cancel"), run: () => leave("/") },
    ],
    off: [toShortcuts],
    gone: [toShortcuts],
    "agent-gone": [toShortcuts],
    "agent-locked": [toShortcuts],
    "voice-off": [
      ...(dictation === true
        ? [{ label: t("mobile.shortcuts.startDictate"), run: () => asMode("dictate") }]
        : [toWrite]),
      ...(voice.data?.editable
        ? [{ label: t("mobile.shortcuts.turnOnVoice"), run: () => leave("/settings/voice" as Href) }]
        : dictation === true
          ? [toWrite]
          : []),
    ],
    "dictate-off": [...(addCredits ? [{ label: t("wallet.add"), run: addCredits }] : []), toWrite],
    "dictate-limit": [toWrite],
    "mic-blocked": [{ label: t("voice.openSettings"), run: () => void Linking.openSettings() }, toWrite],
    offline: [
      { label: t("common.retry"), run: again },
      { label: t("mobile.common.cancel"), run: () => leave("/") },
    ],
    failed: [{ label: t("common.retry"), run: again }, toWrite],
  };
  return (
    <View
      style={[
        styles.screen,
        styles.center,
        { backgroundColor: c.bg, paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 },
      ]}
    >
      <DougFace face={shown === "confirm" ? "idle" : "surprised"} size={88} />
      <View style={styles.text}>
        <Text variant="title2" style={styles.words} accessibilityRole="header">
          {noCredits?.title ?? t(`${k}.title`, { name })}
        </Text>
        <Text variant="body" tone="muted" style={styles.words}>
          {shown === "failed" ? errorText(t, error, i18n.language) : (noCredits?.body ?? t(`${k}.body`, { name }))}
        </Text>
      </View>
      <View style={styles.acts}>
        {acts[shown].map((a, i) => (
          <Button key={a.label} variant={i === 0 ? "primary" : "secondary"} wide label={a.label} onPress={a.run} />
        ))}
      </View>
      {shown === "confirm" ? null : (
        <Button
          variant="ghost"
          label={t("common.close")}
          onPress={() => {
            dropTalk();
            goBack();
          }}
        />
      )}
    </View>
  );
}

/** A stop's words, by key (keys have no dashes). */
const STOP_KEY: Record<Stop, string> = {
  confirm: "confirm",
  off: "off",
  gone: "gone",
  "agent-gone": "agentGone",
  "agent-locked": "agentLocked",
  "voice-off": "voiceOff",
  "dictate-off": "dictateOff",
  "dictate-limit": "dictateLimit",
  "mic-blocked": "micBlocked",
  offline: "offline",
  failed: "failed",
};

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 24, gap: 24 },
  center: { alignItems: "center", justifyContent: "center" },
  text: { gap: 8, alignSelf: "stretch" },
  words: { textAlign: "center" },
  acts: { gap: 8, alignSelf: "stretch" },
});
