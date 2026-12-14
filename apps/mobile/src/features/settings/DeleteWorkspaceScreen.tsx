import { ApiError, keys, useApi, useAuthConfig, useDeleteWorkspace, useMe, useResetWorkspace } from "@talos/client";
import { formatTimeLeft } from "@talos/client/lib/actions";
import { deletionProof, proofToSend } from "@talos/client/lib/deletion";
import { errorText } from "@talos/client/lib/errors";
import { typedCode } from "@talos/client/lib/join-requests";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOrgMaybe } from "@/providers/org";
import {
  Button,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  HoldButton,
  Locked,
  SCREEN_X,
  Text,
  useToast,
} from "@/ui";
import { AuthField } from "@/ui/auth/AuthField";
import { PasswordField } from "@/ui/auth/PasswordField";
import { router } from "@/ui/navigation";
import { SheetHeader } from "../new/parts";
import { useColors, useNow } from "../shared/hooks";
import { errorHaptic, goBack } from "../shared/parts";
import { Gap, SettingsPage } from "./parts";

/**
 * Apagar o workspace, the screen after the alert on the workspace's page (owners): what it does, in the grouped
 * list's words (`deleteOrg.goes.*`), then the proof that it's them (ADR 0088 §2: a code emailed to them, or on a
 * server that sends no email their password, added first on `/me/password` for an account without one), and the hold.
 * Done, the app's root shows the workspace as being deleted, with Restore for its owners, so this screen only goes
 * back. The hold is the one deliberate motion here: a linear fill while held, a quick snap back on release. With
 * `reset`, Recomeçar o workspace instead: what goes and what stays, its own code, and back at the root the apps start
 * over once the server says it is done (`org.reset`).
 */
export function DeleteWorkspaceScreen({
  reset = false,
  orgId: targetOrgId,
  onClose,
  onDeleted,
  onAddPassword,
}: {
  reset?: boolean;
  orgId?: string;
  /** Shown inside a modal (from Apagar conta during the first run): its own back bar instead of `PushedHeader`. */
  onClose?: () => void;
  onDeleted?: () => void;
  onAddPassword?: () => void;
} = {}) {
  const { t } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const current = useOrgMaybe();
  const me = useMe().data;
  const orgId = targetOrgId ?? current?.orgId ?? "";
  const org = me?.organizations.find((o) => o.id === orgId) ?? (current?.orgId === orgId ? current.org : null);
  const config = useAuthConfig().data;
  const deletion = useDeleteWorkspace(orgId);
  const restart = useResetWorkspace(orgId);
  const remove = reset ? restart : deletion;
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState<{ email: string; resendAt: number } | null>(null);
  const [sending, setSending] = useState(false);
  // Why the proof was refused, under its field.
  const [refused, setRefused] = useState<string | null>(null);
  const proof = deletionProof(config, me?.user.hasPassword);
  const left = sent ? Math.max(0, sent.resendAt - Date.now()) : 0;
  // A repaint every second while the countdown runs; the time itself is read just above.
  useNow(left > 0 ? 1000 : 60_000);
  const toSend = proofToSend(proof, { sent: sent !== null, code, password });
  const name = org?.name ?? "";
  const busy = remove.isPending;

  const codeOut = (email: string, resendIn: number) => setSent({ email, resendAt: Date.now() + resendIn * 1000 });
  const sendCode = async () => {
    if (sending || !orgId) return;
    setSending(true);
    try {
      const r = await (reset ? api.orgs.resetCode(orgId) : api.orgs.deletionCode(orgId));
      codeOut(r.email, r.resendIn);
      setCode("");
      setRefused(null);
    } catch (e) {
      // A code went out a moment ago (another try, another device): that one is still good.
      const retryIn = e instanceof ApiError && e.code === "reauth.code_wait" ? Number(e.params?.retryIn) : 0;
      if (retryIn > 0) codeOut(me?.user.email ?? "", retryIn);
      else setRefused(errorText(t, e));
    } finally {
      setSending(false);
    }
  };

  const confirm = () => {
    if (busy || !toSend.ready || !orgId) return;
    remove.mutate(toSend.input, {
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: keys.accountDeletion });
        if (reset) toast({ title: t("resetOrg.resetting", { name }) });
        if (onDeleted) onDeleted();
        else if (onClose) onClose();
        else if (targetOrgId) goBack();
        // The hold already answered the finger. Back at Conversas, the workspace reads as ever under its notice on top.
        else router.dismissTo("/");
      },
      onError: (e) => {
        errorHaptic();
        const code = e instanceof ApiError ? e.code : "";
        if (code.startsWith("reauth.")) {
          setRefused(errorText(t, e));
          setCode("");
          setPassword("");
        } else
          toast({
            title: errorText(t, e) || t(reset ? "mobile.settings.resetFailed" : "mobile.settings.deleteFailed"),
            icon: "x",
          });
      },
    });
  };

  const title = t(reset ? "resetOrg.row.title" : "deleteOrg.card.title");
  const body = (
    <>
      <Gap />
      <Text variant="body" tone="ink2" style={styles.intro}>
        {reset ? t("resetOrg.row.text") : t("mobile.settings.deleteIntro", { name })}
      </Text>
      <GroupedHeader>{title}</GroupedHeader>
      {reset ? (
        <GroupedList>
          <GroupedRow key="goes" icon="archive" label={t("resetOrg.goes")} labelLines={3} />
          <GroupedRow key="stays" icon="check" label={t("resetOrg.stays")} labelLines={3} />
          <GroupedRow key="fresh" icon="undo" label={t("resetOrg.fresh")} labelLines={3} />
        </GroupedList>
      ) : (
        <GroupedList>
          <GroupedRow key="content" icon="archive" label={t("deleteOrg.goes.content")} labelLines={3} />
          <GroupedRow key="people" icon="members" label={t("deleteOrg.goes.peopleQuiet")} labelLines={3} />
          <GroupedRow key="connectors" icon="join" label={t("deleteOrg.goes.connectors")} labelLines={3} />
        </GroupedList>
      )}
      <GroupedFooter>{t(reset ? "resetOrg.now" : "mobile.settings.deleteFoot")}</GroupedFooter>

      <View style={styles.proof}>
        {proof === "code" && !sent ? (
          <>
            <Text variant="body" tone="ink2">
              {t("proof.willSend", { email: me?.user.email ?? "" })}
            </Text>
            <Button variant="secondary" label={t("proof.send")} loading={sending} onPress={() => void sendCode()} />
          </>
        ) : null}
        {proof === "code" && sent ? (
          <>
            <Locked when={busy || sending}>
              <AuthField
                code
                value={code}
                onChangeText={(value) => {
                  setCode(typedCode(value));
                  setRefused(null);
                }}
                placeholder={t("proof.code")}
                accessibilityLabel={t("proof.code")}
                keyboardType="number-pad"
                textContentType="oneTimeCode"
                autoComplete="one-time-code"
                returnKeyType="done"
              />
            </Locked>
            <Text variant="small" tone="muted">
              {t("proof.sent", { email: sent.email })}
            </Text>
            <Button
              variant="ghost"
              size="sm"
              label={left > 0 ? t("proof.resendIn", { time: formatTimeLeft(left) }) : t("proof.resend")}
              disabled={left > 0 || busy}
              loading={sending}
              onPress={() => void sendCode()}
            />
          </>
        ) : null}
        {proof === "password" ? (
          <Locked when={busy}>
            <PasswordField
              label={t("proof.password")}
              value={password}
              onChangeText={(value) => {
                setPassword(value);
                setRefused(null);
              }}
            />
          </Locked>
        ) : null}
        {proof === "addPassword" ? (
          me?.user.confirmsOnThisMac ? (
            <Text variant="body" tone="ink2">
              {t("mobile.delete.onThisComputer")}
            </Text>
          ) : (
            <>
              <Text variant="body" tone="ink2">
                {t("mobile.delete.addPasswordFirst")}
              </Text>
              <Button
                variant="secondary"
                label={t("shell.addPassword")}
                onPress={() => (onAddPassword ? onAddPassword() : router.push("/me/password"))}
              />
            </>
          )
        ) : null}
        {refused ? (
          <Text variant="small" tone="danger" accessibilityLiveRegion="polite">
            {refused}
          </Text>
        ) : null}
        <HoldButton
          label={t(reset ? "mobile.settings.holdReset" : "mobile.settings.holdDelete")}
          disabled={!toSend.ready || busy}
          onConfirm={confirm}
        />
      </View>
    </>
  );

  if (onClose) {
    return (
      <View style={[styles.fill, { backgroundColor: c.grouped, paddingTop: Math.max(insets.top, 14) }]}>
        <View style={styles.sheetBar}>
          <SheetHeader icon="back" title={title} onPress={onClose} />
        </View>
        <ScrollView
          style={styles.fill}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={[styles.sheetBody, { paddingBottom: 24 + insets.bottom }]}
        >
          <Locked when={busy}>{body}</Locked>
        </ScrollView>
      </View>
    );
  }

  return (
    <SettingsPage title={title} locked={busy}>
      {body}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sheetBar: { paddingHorizontal: SCREEN_X },
  sheetBody: { paddingHorizontal: SCREEN_X, paddingTop: 4 },
  intro: { paddingHorizontal: SCREEN_X },
  proof: { gap: 12, paddingTop: 24 },
});
