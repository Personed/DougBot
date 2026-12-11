import {
  type PhoneCallRequest,
  useApi,
  usePhoneCallReadiness,
  usePhoneLine,
  useRequestPhoneCall,
  useSavePhoneLine,
} from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { rightHandOf } from "@talos/client/lib/right-hand";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyboardAvoidingView, Platform, Text as RNText, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DB_FONTES } from "@/brand/tokens";
import { readValue, STORED, writeValue } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import { Button, haptics, useTheme, useToast } from "@/ui";
import { DougLogo } from "@/ui/DougLogo";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk, glassLook } from "@/ui/glass-look";
import { goBack, router } from "@/ui/navigation";
import { PressScale } from "@/ui/PressScale";
import { chatHref } from "../links/logic";
import { useDirectory } from "../shared/hooks";
import { askAsMessage, type CallForm, callProblemOf, callRequestOf, callRouteMissing } from "./logic";

type Mode = CallForm["mode"];

/**
 * Asking Doug for a phone call (the owner's addition to the redesign; docs/adr/doug-0035-phone-calls.md): "Me ligue"
 * (the person's own number, asked once and kept on their account) or "Ligar para alguém" (a number, a name, what it
 * is for). The server says first whether the Doug here can call (`GET …/phone-calls/ready`): only owners and
 * administrators ask, and with no line an owner gets the one-tap setup, everyone else a lay line. The request is the
 * server's (`POST …/phone-calls`, through `@talos/client`); its card shows in the conversation it names. A server
 * with no call route at all gets the same request as a message to Doug, who places the call with his own
 * `phone_call` tool after the person's approval.
 */
export function PhoneCallSheet() {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const safe = useSafeAreaInsets();
  const toast = useToast();
  const api = useApi();
  const { org, orgId } = useOrg();
  const dir = useDirectory();
  const params = useLocalSearchParams<{ mode?: string; channelId?: string; agentId?: string }>();
  const [mode, setMode] = useState<Mode>(params.mode === "someone" ? "someone" : "me");
  const ready = usePhoneCallReadiness(orgId);
  // A server with no call route (an older one): the line and the rule as the phone knows them, and the message way.
  const legacy = ready.isError && callRouteMissing(ready.error);
  const line = usePhoneLine(orgId);
  const request = useRequestPhoneCall(orgId);
  const [mine, setMine] = useState("");
  const [number, setNumber] = useState("");
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // The person's own number: the one the server keeps, else (an older server) the one this phone kept.
  const kept = ready.data?.myNumber ?? null;
  useEffect(() => {
    if (kept) {
      setMine((m) => m || kept);
      return;
    }
    if (!legacy) return;
    let alive = true;
    void readValue(STORED.myPhone).then((n) => {
      if (alive && n) setMine((m) => m || n);
    });
    return () => {
      alive = false;
    };
  }, [kept, legacy]);

  const doug = rightHandOf(dir.agents);
  // Who may ask and whether there is a line: the server's word, or (an older server) the workspace's rule and line.
  const state = legacy
    ? !can(org, "administrator")
      ? "not_allowed"
      : line.data?.state === "off"
        ? "no_line"
        : "ready"
    : (ready.data?.state ?? null);
  const canSetUp = legacy ? Boolean(line.data?.editable) : Boolean(ready.data?.canSetUp);

  /** The older server's way: the same request to Doug, in the conversation it was asked from when that is his. */
  const askDoug = async (req: PhoneCallRequest) => {
    const body = askAsMessage(req, null, i18n.language?.startsWith("pt") ? "pt" : "en");
    const here = params.channelId && params.agentId && doug && params.agentId === doug.id ? params.channelId : null;
    const channelId = here ?? (doug ? (await api.dms.open(orgId, { agentId: doug.id })).channelId : null);
    if (!channelId) throw new Error("no doug");
    await api.chat.post(orgId, channelId, { body, clientId: `call-${Date.now()}` });
    return channelId;
  };

  /** After the request: a word, the sheet closes, and the conversation with the call's card opens if it is another. */
  const done = (word: string, channelId: string | null) => {
    haptics.success();
    toast({ title: word, icon: "check" });
    goBack();
    if (channelId && channelId !== params.channelId) setTimeout(() => router.push(chatHref(channelId)), 0);
  };

  const submit = async () => {
    setProblem(null);
    const formed = callRequestOf({ mode, mine, number, name, about, channelId: params.channelId ?? null });
    if ("problem" in formed) return setProblem(t(`mobile.vidro.phone.${formed.problem}`));
    // An older server keeps no number: "Me ligue" needs one typed, kept on this phone.
    if (legacy && formed.request.target === "me" && !formed.request.to)
      return setProblem(t("mobile.vidro.phone.numberNeeded"));
    setBusy(true);
    try {
      if (legacy) {
        if (formed.request.target === "me" && formed.request.to) void writeValue(STORED.myPhone, formed.request.to);
        done(t("mobile.vidro.phone.sentToDoug"), await askDoug(formed.request));
        return;
      }
      const placed = await request.mutateAsync(formed.request);
      done(t("mobile.vidro.phone.asked"), placed.channelId);
    } catch (e) {
      setProblem(t(`mobile.vidro.phone.${callProblemOf(e)}`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.fill}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.sheet, { paddingBottom: Math.max(safe.bottom, 16) + 16 }]}
      >
        <View style={styles.head}>
          <DougLogo size={40} />
          <View style={styles.headWords}>
            <RNText style={[styles.title, { color: ink.ink }]}>{t("mobile.vidro.phone.title")}</RNText>
            <RNText style={[styles.lead, { color: ink.ink3 }]}>{t("mobile.vidro.phone.lead")}</RNText>
          </View>
        </View>
        {state === null ? (
          ready.isError ? (
            <GlassCard radius={18} style={styles.notice}>
              <RNText style={[styles.noticeText, { color: ink.ink2 }]}>{t("mobile.vidro.phone.unreachable")}</RNText>
              <Button
                variant="secondary"
                size="sm"
                label={t("mobile.common.retry")}
                onPress={() => void ready.refetch()}
              />
            </GlassCard>
          ) : (
            <Notice text={t("mobile.vidro.phone.checking")} />
          )
        ) : state === "not_allowed" ? (
          <Notice text={t("mobile.vidro.phone.notAllowed")} />
        ) : state === "no_line" ? (
          canSetUp ? (
            <LineSetup />
          ) : (
            <Notice
              text={t("common.joinSentences", {
                a: t("mobile.vidro.phone.noLine"),
                b: t("mobile.vidro.phone.noLineAsk"),
              })}
            />
          )
        ) : (
          <>
            <Segment mode={mode} onChange={setMode} />
            {mode === "me" ? (
              <Field
                label={t("mobile.vidro.phone.myNumber")}
                hint={t("mobile.vidro.phone.myNumberHint")}
                value={mine}
                onChange={setMine}
                phone
              />
            ) : (
              <>
                <Field label={t("mobile.vidro.phone.number")} value={number} onChange={setNumber} phone />
                <Field label={t("mobile.vidro.phone.name")} value={name} onChange={setName} />
              </>
            )}
            <Field
              label={mode === "me" ? t("mobile.vidro.phone.purposeMe") : t("mobile.vidro.phone.purpose")}
              value={about}
              onChange={setAbout}
              multiline
            />
            {mode === "someone" && ready.data?.myNumber && ready.data.myNumberVerified && ready.data.useMyNumber ? (
              <RNText style={[styles.hint, { color: ink.ink3 }]}>
                {number.replace(/[^\d+]/g, "").startsWith("+55")
                  ? t("mobile.vidro.phone.callerIdBrazil", { line: ready.data.fromNumber || "Doug" })
                  : t("mobile.vidro.phone.callerIdMine", { number: ready.data.myNumber })}
              </RNText>
            ) : null}
            {problem ? (
              <RNText style={[styles.problem, { color: scheme === "dark" ? "#FF8A8A" : "#C42B30" }]}>{problem}</RNText>
            ) : null}
            <Button
              variant="primary"
              label={t("mobile.vidro.phone.ask")}
              onPress={() => void submit()}
              loading={busy}
              wide
            />
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Notice({ text }: { text: string }) {
  const { scheme } = useTheme();
  return (
    <GlassCard radius={18} style={styles.notice}>
      <RNText style={[styles.noticeText, { color: glassInk(scheme).ink2 }]}>{text}</RNText>
    </GlassCard>
  );
}

/** "Me ligue" | "Ligar para alguém": the mockup's segmented glass (`.seg`), the chosen side in clear glass. */
function Segment({ mode, onChange }: { mode: Mode; onChange: (m: Mode) => void }) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const clear = glassLook(scheme, "clear");
  return (
    <GlassCard radius={14} style={styles.seg}>
      {(["me", "someone"] as const).map((m) => (
        <PressScale
          key={m}
          onPress={() => {
            haptics.selection();
            onChange(m);
          }}
          accessibilityRole="tab"
          accessibilityState={{ selected: mode === m }}
          style={styles.segCell}
        >
          <View
            style={[
              styles.segFace,
              mode === m
                ? {
                    ...clear.rim,
                    borderWidth: clear.rimWidth,
                    backgroundColor: scheme === "dark" ? "rgba(255, 255, 255, 0.12)" : "rgba(255, 255, 255, 0.85)",
                  }
                : null,
            ]}
          >
            <RNText style={[styles.segWords, { color: mode === m ? ink.ink : ink.ink2 }]}>
              {m === "me" ? t("mobile.vidro.phone.me") : t("mobile.vidro.phone.someone")}
            </RNText>
          </View>
        </PressScale>
      ))}
    </GlassCard>
  );
}

function Field({
  label,
  hint,
  value,
  onChange,
  phone = false,
  multiline = false,
  secret = false,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  phone?: boolean;
  multiline?: boolean;
  secret?: boolean;
}) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  return (
    <View style={styles.field}>
      <GlassCard radius={16} style={styles.fieldBox}>
        <RNText style={[styles.fieldLabel, { color: ink.ink3 }]}>{label.toUpperCase()}</RNText>
        <TextInput
          value={value}
          onChangeText={onChange}
          accessibilityLabel={label}
          keyboardType={phone ? "phone-pad" : "default"}
          autoComplete={phone ? "tel" : "off"}
          secureTextEntry={secret}
          autoCapitalize={phone || secret ? "none" : "sentences"}
          multiline={multiline}
          keyboardAppearance={scheme}
          placeholderTextColor={ink.ink3}
          selectionColor={scheme === "dark" ? "#F59E0B" : "#92400e"}
          style={[styles.input, multiline ? styles.inputTall : null, { color: ink.ink }]}
        />
      </GlassCard>
      {hint ? <RNText style={[styles.hint, { color: ink.ink3 }]}>{hint}</RNText> : null}
    </View>
  );
}

/** The one-tap setup an owner gets when there is no line: their line's address and key, connected here. */
function LineSetup() {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const { orgId } = useOrg();
  const save = useSavePhoneLine(orgId);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  return (
    <GlassCard radius={22} lit style={styles.setup}>
      <RNText style={[styles.setupTitle, { color: ink.ink }]}>{t("mobile.vidro.phone.setupTitle")}</RNText>
      <RNText style={[styles.lead, { color: ink.ink2 }]}>{t("mobile.vidro.phone.setupText")}</RNText>
      <Field label={t("mobile.vidro.phone.lineUrl")} value={url} onChange={setUrl} />
      <Field label={t("mobile.vidro.phone.lineToken")} value={token} onChange={setToken} secret />
      {save.isError ? (
        <RNText style={[styles.problem, { color: scheme === "dark" ? "#FF8A8A" : "#C42B30" }]}>
          {t("mobile.vidro.phone.connectFailed")}
        </RNText>
      ) : null}
      <Button
        variant="primary"
        label={t("mobile.vidro.phone.connect")}
        onPress={() => save.mutate({ url: url.trim(), token: token.trim() })}
        loading={save.isPending}
        disabled={!url.trim() || !token.trim()}
        wide
      />
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sheet: { paddingHorizontal: 18, paddingTop: 24, gap: 14 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  headWords: { flex: 1, minWidth: 0 },
  title: { fontFamily: DB_FONTES.titulo800, fontSize: 19, lineHeight: 24, letterSpacing: -0.4 },
  lead: { fontFamily: DB_FONTES.texto400, fontSize: 13, lineHeight: 18 },
  notice: { padding: 16 },
  noticeText: { fontFamily: DB_FONTES.texto400, fontSize: 14, lineHeight: 20 },
  seg: { flexDirection: "row", padding: 4 },
  segCell: { flex: 1 },
  segFace: { borderRadius: 10, paddingVertical: 8, alignItems: "center" },
  segWords: { fontFamily: DB_FONTES.texto600, fontSize: 13 },
  field: { gap: 4 },
  fieldBox: { paddingHorizontal: 12, paddingTop: 9, paddingBottom: 6 },
  fieldLabel: { fontFamily: DB_FONTES.texto500, fontSize: 10.5, letterSpacing: 0.6 },
  input: { fontFamily: DB_FONTES.texto500, fontSize: 15, paddingVertical: 4, minHeight: 28 },
  inputTall: { minHeight: 64, textAlignVertical: "top" },
  hint: { fontFamily: DB_FONTES.texto400, fontSize: 12, paddingHorizontal: 4 },
  problem: { fontFamily: DB_FONTES.texto500, fontSize: 13, lineHeight: 18 },
  setup: { padding: 16, gap: 12 },
  setupTitle: { fontFamily: DB_FONTES.titulo800, fontSize: 16 },
});
