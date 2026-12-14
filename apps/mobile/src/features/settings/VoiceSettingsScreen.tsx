import {
  type Agent,
  type LiveVoiceEngine,
  useAgents,
  useLiveVoice,
  useRemoveLiveVoiceKey,
  useSaveCallNotes,
  useSaveLiveVoiceKey,
  useSetLiveVoiceEngine,
  useSetLiveVoiceLimit,
  useUpdateAgent,
} from "@talos/client";
import { managesAgent } from "@talos/client/lib/audience";
import { settingsFrozen } from "@talos/client/lib/deletion";
import { errorText } from "@talos/client/lib/errors";
import { agentVoiceOf, VOICE_FIELD, voiceLabelOf } from "@talos/client/lib/live-voices";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, StyleSheet, TextInput, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  fieldText,
  GROUPED_ROW,
  GroupedField,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { Note, OpenPage, PasteField, Step, StepsCard } from "../ai/parts";
import { AgentFace } from "../shared/Face";
import { useColors, useErrorToast, useMeId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { errorHaptic, Loaded, successHaptic } from "../shared/parts";
import { TextArea } from "../shared/TextArea";
import { voiceOptions } from "../shared/voice-options";
import { useWalletService } from "../wallet/hooks";
import { priceWords, voiceWallet, WALLET_HREF } from "../wallet/logic";
import { confirmAction, Gap, SettingsPage } from "./parts";

const OPENAI_KEYS = "https://platform.openai.com/api-keys";
const KEY_MIN = 20;

/**
 * Configurações › Voz (ADR doug-0006, doug-0036): choose the calls engine (House voice in credits vs GPT-Live on the
 * workspace's key), configure the monthly credit limit or GPT-Live API key, edit workspace call notes, and pick each
 * agent's voice.
 */
export function VoiceSettingsScreen() {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const toast = useToast();
  const { orgId, org } = useOrg();
  const voice = useLiveVoice(orgId);
  const saveKey = useSaveLiveVoiceKey(orgId);
  const removeKey = useRemoveLiveVoiceKey(orgId);
  const setEngine = useSetLiveVoiceEngine(orgId);
  const setLimit = useSetLiveVoiceLimit(orgId);
  const saveNotes = useSaveCallNotes(orgId);
  const agents = useAgents(orgId);
  // Where Doug Wallet answers for GPT-Live, it says so first and the key becomes the advanced way (doug-0135 §9).
  const walletService = useWalletService("gpt-live");

  const [steps, setSteps] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [limitDraft, setLimitDraft] = useState("");
  const [limitError, setLimitError] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState("");

  const view = voice.data;
  const savedLimit = view?.house?.monthlyCredits ?? null;
  const savedNotes = view?.callNotes ?? "";

  useEffect(() => {
    setLimitDraft(savedLimit === null ? "" : String(savedLimit));
  }, [savedLimit]);

  useEffect(() => {
    setNotesDraft(savedNotes);
  }, [savedNotes]);

  const title = t("settings.section.voice");

  if (!view) {
    return (
      <SettingsPage title={title}>
        {voice.isError ? (
          <View style={styles.note}>
            <Note icon="x">{t("common.loadFailed")}</Note>
          </View>
        ) : (
          <ActivityIndicator color={c.muted} style={styles.loading} />
        )}
      </SettingsPage>
    );
  }

  const engine: LiveVoiceEngine = view.engine ?? "gpt-live";
  const house = engine === "house";
  const gemini = engine === "gemini";
  // The house voice and Gemini Live carry their audio through the server: GPT-Live's key rows don't apply.
  const wallet = voiceWallet(walletService, house || gemini);
  const on = view.state === "ok" || wallet === "pays";
  const walletPrice = walletService ? priceWords(t, walletService.price, i18n.language) : null;
  const editable = view.editable;
  const team = (agents.data ?? []).filter((a) => !a.former);

  const closeSteps = () => {
    setSteps(false);
    setKeyDraft("");
    setKeyError(null);
  };

  const submitKey = () => {
    const clean = keyDraft.trim();
    if (clean.length < KEY_MIN || saveKey.isPending) return;
    setKeyError(null);
    saveKey.mutate(clean, {
      onSuccess: () => {
        successHaptic();
        closeSteps();
      },
      onError: (err) => {
        errorHaptic();
        setKeyError(errorText(t, err, i18n.language));
      },
    });
  };

  const confirmRemoveKey = () => {
    confirmAction({
      title: t("liveVoice.settings.removeTitle"),
      text: t("liveVoice.settings.removeText"),
      action: t("settings.remove"),
      cancel: t("common.cancel"),
      onConfirm: () =>
        removeKey.mutate(undefined, {
          onSuccess: () => successHaptic(),
          onError: (err) => {
            errorHaptic();
            toast({ title: errorText(t, err, i18n.language), icon: "x" });
          },
        }),
    });
  };

  const changeEngine = (next: LiveVoiceEngine) => {
    if (!editable || next === engine || setEngine.isPending) return;
    setEngineError(null);
    setEngine.mutate(next, {
      onSuccess: () => successHaptic(),
      onError: (err) => {
        errorHaptic();
        setEngineError(errorText(t, err, i18n.language));
      },
    });
  };

  const parsedLimit = limitDraft.trim() === "" ? null : Number(limitDraft);
  const limitValid = parsedLimit === null || (Number.isInteger(parsedLimit) && parsedLimit >= 0);
  const limitChanged = parsedLimit !== savedLimit;

  const submitLimit = () => {
    if (!editable || !limitValid || !limitChanged || setLimit.isPending) return;
    setLimitError(null);
    setLimit.mutate(parsedLimit, {
      onSuccess: () => successHaptic(),
      onError: (err) => {
        errorHaptic();
        setLimitError(errorText(t, err, i18n.language));
      },
    });
  };

  const notesChanged = notesDraft.trim() !== savedNotes.trim();
  const submitNotes = () => {
    if (!editable || !notesChanged || saveNotes.isPending) return;
    saveNotes.mutate(notesDraft, {
      onSuccess: () => successHaptic(),
      onError: (err) => {
        errorHaptic();
        toast({ title: errorText(t, err, i18n.language), icon: "x" });
      },
    });
  };

  const geminiPaidBy = view.gemini?.paidBy ?? "none";
  const geminiHint = t("common.joinSentences", {
    a: t(
      geminiPaidBy === "own"
        ? "liveVoice.settings.geminiOwn"
        : geminiPaidBy === "platform"
          ? "liveVoice.settings.geminiPlatform"
          : geminiPaidBy === "wallet"
            ? "liveVoice.settings.geminiWallet"
            : "liveVoice.settings.geminiNoKey",
    ),
    b: t("liveVoice.settings.geminiPhone"),
  });
  const houseHint =
    view.house?.balance == null
      ? t("liveVoice.settings.houseNoWallet", { perMinute: view.house?.perMinute ?? 0 })
      : t("liveVoice.settings.houseCredits", {
          perMinute: view.house.perMinute,
          balance: view.house.balance,
          minutes: Math.floor(view.house.balance / Math.max(1, view.house.perMinute)),
        });

  return (
    <SettingsPage title={title} frozen={settingsFrozen(org, "voice")}>
      <Loaded>
        <GroupedFooter>{t("liveVoice.settings.lead")}</GroupedFooter>
        {!editable ? (
          <View style={styles.note}>
            <Note icon="lock">{t("settings.readOnly")}</Note>
          </View>
        ) : null}

        <Gap />
        <GroupedList>
          <GroupedRow
            icon="phone"
            label={t("liveVoice.settings.title")}
            value={t(on ? "liveVoice.settings.on" : "liveVoice.settings.off")}
          />
        </GroupedList>

        {view.house || view.gemini ? (
          <>
            <GroupedHeader>{t("liveVoice.settings.engine")}</GroupedHeader>
            <GroupedList>
              {view.house ? (
                <GroupedRow
                  label={t("liveVoice.settings.house")}
                  checked={engine === "house"}
                  disabled={!editable || setEngine.isPending}
                  onPress={() => changeEngine("house")}
                />
              ) : null}
              <GroupedRow
                label={t("liveVoice.settings.gptLive")}
                checked={engine === "gpt-live"}
                disabled={!editable || setEngine.isPending}
                onPress={() => changeEngine("gpt-live")}
              />
              {view.gemini ? (
                <GroupedRow
                  label={t("liveVoice.settings.gemini")}
                  checked={gemini}
                  disabled={!editable || setEngine.isPending}
                  onPress={() => changeEngine("gemini")}
                />
              ) : null}
            </GroupedList>
            {engineError ? (
              <View style={styles.note}>
                <Note icon="x">{engineError}</Note>
              </View>
            ) : (
              <GroupedFooter>
                {house ? houseHint : gemini ? geminiHint : t("liveVoice.settings.gptLiveHint")}
              </GroupedFooter>
            )}
          </>
        ) : null}

        {house && view.house ? (
          <>
            <GroupedHeader>{t("liveVoice.settings.monthly")}</GroupedHeader>
            <GroupedList>
              <GroupedField label={t("liveVoice.settings.monthly")}>
                <TextInput
                  value={limitDraft}
                  onChangeText={(value) => {
                    setLimitDraft(value.replace(/[^\d]/g, ""));
                    setLimitError(null);
                  }}
                  editable={editable && !setLimit.isPending}
                  inputMode="numeric"
                  keyboardType="number-pad"
                  placeholder={t("liveVoice.settings.monthlyNone")}
                  placeholderTextColor={c.faint}
                  accessibilityLabel={t("liveVoice.settings.monthly")}
                  returnKeyType="done"
                  onSubmitEditing={submitLimit}
                  style={[styles.input, { color: c.ink }]}
                />
              </GroupedField>
              {editable ? (
                <GroupedRow
                  icon="check"
                  label={t("common.save")}
                  disabled={!limitValid || !limitChanged || setLimit.isPending}
                  onPress={submitLimit}
                />
              ) : null}
            </GroupedList>
            {limitError ? (
              <View style={styles.note}>
                <Note icon="x">{limitError}</Note>
              </View>
            ) : (
              <GroupedFooter>
                {savedLimit === null
                  ? t("liveVoice.settings.spentNoLimit", { spent: view.house.spentThisMonth })
                  : t("liveVoice.settings.spent", { spent: view.house.spentThisMonth, limit: savedLimit })}
              </GroupedFooter>
            )}
          </>
        ) : null}

        {wallet === "pays" ? (
          <>
            <Gap />
            <GroupedList>
              <GroupedRow
                icon="wallet"
                label={walletPrice ? t("wallet.card.paysPrice", { price: walletPrice }) : t("wallet.card.pays")}
                labelLines={3}
              />
              <GroupedRow
                icon="coin"
                label={t("wallet.card.open")}
                chevron
                onPress={() => router.push(WALLET_HREF as never)}
              />
              {editable && !steps ? (
                <GroupedRow icon="key" label={t("wallet.card.ownKey")} onPress={() => setSteps(true)} />
              ) : null}
            </GroupedList>
          </>
        ) : null}

        {!house && !gemini ? (
          <>
            {wallet === "pays" ? null : <GroupedHeader>{t("settings.keyValue")}</GroupedHeader>}
            {wallet === "pays" ? null : (
              <GroupedList>
                {on ? (
                  <>
                    <GroupedRow
                      icon="key"
                      label={t("settings.keyValue")}
                      {...(view.hint ? { value: t("settings.keyEndsIn", { hint: view.hint }) } : {})}
                    />
                    {editable ? (
                      <GroupedRow icon="pen" label={t("settings.rotate")} onPress={() => setSteps(true)} />
                    ) : null}
                    {editable && !view.sharedKey ? (
                      <GroupedRow
                        icon="trash"
                        label={t("settings.remove")}
                        danger
                        disabled={removeKey.isPending}
                        onPress={confirmRemoveKey}
                      />
                    ) : null}
                  </>
                ) : (
                  <>
                    <GroupedRow label={t("liveVoice.settings.without")} labelLines={3} faint />
                    {editable && !steps ? (
                      <GroupedRow icon="plus" label={t("liveVoice.settings.setUp")} onPress={() => setSteps(true)} />
                    ) : null}
                  </>
                )}
              </GroupedList>
            )}
            {wallet === "own" ? <GroupedFooter>{t("wallet.card.ownKeyUsed")}</GroupedFooter> : null}

            {steps && editable ? (
              <>
                <Gap />
                <StepsCard>
                  <Step
                    n={1}
                    title={t("liveVoice.settings.stepKey")}
                    hint={t("liveVoice.settings.stepKeyHint")}
                    side={
                      <OpenPage
                        href={OPENAI_KEYS}
                        label={t("liveVoice.settings.openSite")}
                        primary={keyDraft.trim() === ""}
                      />
                    }
                  />
                  <Step
                    n={2}
                    title={t("liveVoice.settings.paste")}
                    divider
                    side={
                      <>
                        <Button
                          size="sm"
                          variant="primary"
                          label={t("settings.saveKey")}
                          loading={saveKey.isPending}
                          disabled={keyDraft.trim().length < KEY_MIN || saveKey.isPending}
                          onPress={submitKey}
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          label={t("common.cancel")}
                          disabled={saveKey.isPending}
                          onPress={closeSteps}
                        />
                      </>
                    }
                  >
                    <PasteField
                      value={keyDraft}
                      onChangeText={(value) => {
                        setKeyDraft(value);
                        setKeyError(null);
                      }}
                      onPasted={(value) => {
                        setKeyDraft(value);
                        setKeyError(null);
                      }}
                      label={t("liveVoice.settings.paste")}
                      secret
                      disabled={saveKey.isPending}
                      onSubmit={submitKey}
                    />
                  </Step>
                </StepsCard>
                <View style={styles.note}>
                  <Note icon={keyError ? "x" : "lock"}>{keyError ?? t("liveVoice.settings.sealed")}</Note>
                </View>
              </>
            ) : null}

            {wallet === "pays" ? null : <GroupedFooter>{t("liveVoice.settings.price")}</GroupedFooter>}
          </>
        ) : null}

        {on ? (
          <>
            <GroupedHeader>{t("liveVoice.settings.notesTitle")}</GroupedHeader>
            <TextArea
              value={notesDraft}
              onChangeText={setNotesDraft}
              editable={editable && !saveNotes.isPending}
              maxLength={3000}
              minHeight={96}
              placeholder={t("liveVoice.settings.notesExample")}
              accessibilityLabel={t("liveVoice.settings.notesTitle")}
            />
            {editable && notesChanged ? (
              <View style={styles.saveRow}>
                <Button
                  size="sm"
                  variant="primary"
                  label={t("common.save")}
                  loading={saveNotes.isPending}
                  disabled={saveNotes.isPending}
                  onPress={submitNotes}
                />
              </View>
            ) : null}
            <GroupedFooter>{t("liveVoice.settings.notesLead")}</GroupedFooter>
          </>
        ) : null}

        {on && team.length > 0 ? (
          <>
            <GroupedHeader>{t("liveVoice.settings.voicesTitle")}</GroupedHeader>
            <GroupedList>
              {team.map((agent) => (
                <AgentVoiceRow key={`${agent.id}-${engine}`} agent={agent} engine={engine} />
              ))}
            </GroupedList>
          </>
        ) : null}
      </Loaded>
    </SettingsPage>
  );
}

function AgentVoiceRow({ agent, engine }: { agent: Agent; engine: LiveVoiceEngine }) {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const meId = useMeId();
  const failed = useErrorToast();
  const update = useUpdateAgent(orgId, agent.id);
  const mayEdit = managesAgent(agent) || (meId !== null && agent.ownerUserId === meId);
  const field = VOICE_FIELD[engine];
  const pending = update.isPending ? update.variables?.[field] : undefined;
  const current = pending ?? agentVoiceOf(agent, engine);
  const label = voiceLabelOf(current);

  const choose = async () => {
    if (!mayEdit) return;
    const picked = await pickOne({
      title: t("liveVoice.settings.voiceOf", { name: agent.name }),
      value: current,
      options: voiceOptions(t, engine, i18n.language),
    });
    if (!picked || picked === current) return;
    update.mutate({ [field]: picked }, { onSuccess: () => successHaptic(), onError: failed });
  };

  return (
    <GroupedRow
      leading={<AgentFace agentId={agent.id} size={32} live={false} />}
      label={agent.name}
      {...(agent.role ? { sub: agent.role } : {})}
      value={label}
      chevron={mayEdit}
      disabled={update.isPending}
      onPress={mayEdit ? () => void choose() : undefined}
    />
  );
}

const styles = StyleSheet.create({
  loading: { marginTop: 32 },
  note: { paddingHorizontal: 4, paddingTop: 10 },
  input: { flex: 1, paddingVertical: GROUPED_ROW.tallPadY, paddingHorizontal: 0, ...fieldText("callout") },
  saveRow: { paddingTop: 10, alignItems: "flex-start" },
});
