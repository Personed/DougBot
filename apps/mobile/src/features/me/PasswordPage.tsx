import { keys, useApi, useMe } from "@talos/client";
import { errorCode, errorText, REAUTH_SIGN_IN } from "@talos/client/lib/errors";
import { humanCheckHeaders, withHumanCheck } from "@talos/client/lib/human-check";
import { passwordState } from "@talos/client/lib/text";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { authClient, readCookie } from "@/lib/auth";
import { Button, GroupedFooter, haptics, Locked, SCREEN_X, Text, useToast } from "@/ui";
import { PasswordField } from "@/ui/auth/PasswordField";
import { Shake } from "@/ui/auth/Shake";
import { rememberSignIn, SocialButtons, useSocialProviders } from "@/ui/auth/SocialButtons";
import { useHumanCheck } from "../auth/HumanCheck";
import { CheckCancelled, refusalOf, refusalText } from "../auth/human-check";
import { SheetHeader } from "../new/parts";
import { useColors } from "../shared/hooks";
import { goBack } from "../shared/parts";
import { Page } from "./parts";

export interface SignInAgainState {
  email: string;
  hasPassword: boolean;
  providers: ReturnType<typeof useSocialProviders>;
  callbackURL: string;
  currentPassword: string;
  setCurrentPassword: (next: string) => void;
  pending: boolean;
  wrong: boolean;
  error: string | null;
  setError: (next: string | null) => void;
  clearError: () => void;
  signInWithPassword: () => Promise<void>;
  finishProviderSignIn: () => Promise<void>;
  overlay: ReactNode;
}

/**
 * State for signing in again in place (when a password or an email change needs a sign-in from the last 10 minutes,
 * `REAUTH_SIGN_IN`), without signing out or leaving the app. `overlay` holds the bot check's WebView at the screen's
 * root so a challenge sheet rises over the whole screen.
 */
export function useSignInAgainState({
  callbackURL = "/",
  onSignedIn,
}: {
  callbackURL?: string;
  onSignedIn: () => void | Promise<void>;
}): SignInAgainState {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe().data;
  const account = useRef(me?.user.id);
  account.current ??= me?.user.id;
  const email = me?.user.email ?? "";
  const hasPassword = me?.user.hasPassword !== false;
  const providers = useSocialProviders();
  const human = useHumanCheck(hasPassword ? "sign-in" : null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [wrong, setWrong] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finishProviderSignIn = async () => {
    await readCookie();
    const session = (await authClient().getSession()).data;
    await qc.invalidateQueries({ queryKey: keys.me });
    if (account.current && session?.user?.id && session.user.id !== account.current) {
      toast({ title: t("mobile.delete.otherAccount"), icon: "x" });
      return;
    }
    await onSignedIn();
  };

  const signInWithPassword = async () => {
    if (!email || !currentPassword || pending) return;
    setPending(true);
    setError(null);
    setWrong(false);
    try {
      const refused = await withHumanCheck(human.check, async (token) =>
        refusalOf(
          await authClient().signIn.email({
            email: email.trim(),
            password: currentPassword,
            fetchOptions: { headers: humanCheckHeaders(token) },
          }),
        ),
      );
      if (refused) {
        haptics.warning();
        if (refused.status === 401) {
          setWrong(true);
          setCurrentPassword("");
          setError(t("auth.flow.wrong"));
        } else {
          setError(refused.status ? refusalText(t, refused) : t("mobile.auth.errors.network"));
        }
        return;
      }
      haptics.success();
      rememberSignIn("email");
      setCurrentPassword("");
      await finishProviderSignIn();
    } catch (e) {
      if (e instanceof CheckCancelled) return;
      const network = e instanceof TypeError && /network|fetch/i.test(e.message);
      setError(t(network ? "mobile.auth.errors.network" : "mobile.auth.errors.generic"));
    } finally {
      setPending(false);
    }
  };

  return {
    email,
    hasPassword,
    providers,
    callbackURL,
    currentPassword,
    setCurrentPassword: (next) => {
      setCurrentPassword(next);
      setWrong(false);
      setError(null);
    },
    pending,
    wrong,
    error,
    setError,
    clearError: () => {
      setWrong(false);
      setError(null);
    },
    signInWithPassword,
    finishProviderSignIn,
    overlay: human.view,
  };
}

/**
 * Native re-authentication inside an account screen: the current password when the account has one, and the server's
 * social providers (Apple natively on iOS, Google and GitHub through the system auth session).
 */
export function SignInAgain({ state }: { state: SignInAgainState }) {
  const { t } = useTranslation();
  if (!state.hasPassword && state.providers.length === 0) {
    return (
      <Text variant="footnote" tone="muted">
        {t("auth.flow.noPasswordLead")}
      </Text>
    );
  }
  return (
    <View style={styles.reauth}>
      {state.hasPassword ? (
        <>
          <Locked when={state.pending} keepKeyboard>
            <Shake when={state.wrong}>
              <PasswordField
                label={t("proof.password")}
                value={state.currentPassword}
                onChangeText={state.setCurrentPassword}
                autoFocus={false}
                onSubmitEditing={() => void state.signInWithPassword()}
              />
            </Shake>
          </Locked>
          <Button
            variant="primary"
            wide
            label={t("proof.signInButton")}
            loading={state.pending}
            disabled={!state.currentPassword || state.pending}
            onPress={() => void state.signInWithPassword()}
          />
        </>
      ) : null}
      {state.error ? (
        <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">
          {state.error}
        </Text>
      ) : null}
      {state.providers.length > 0 ? (
        <Locked when={state.pending}>
          <SocialButtons
            providers={state.providers}
            divider={state.hasPassword}
            callbackURL={state.callbackURL}
            onError={state.setError}
            onSignedIn={() => void state.finishProviderSignIn()}
          />
        </Locked>
      ) : null}
    </View>
  );
}

/**
 * Adicionar uma senha / Criar uma senha nova (Você › Conta, and deletion screens on servers without email): mirrors
 * `AddPasswordDialog` on the web (ADR 0158). Saving requires a sign-in from the last 10 minutes (`REAUTH_SIGN_IN`);
 * when the session is older, `SignInAgain` refreshes it in place and immediately saves the password. `onClose`: shown
 * inside a modal (the first run's Apagar conta), with its own back bar instead of `PushedHeader`.
 */
export function PasswordPage({ onClose }: { onClose?: () => void } = {}) {
  const { t } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe().data;
  // Only `false` means none, matching the row in Conta and the web's `AddPasswordDialog`.
  const replaces = me?.user.hasPassword !== false;
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reauth, setReauth] = useState(false);
  const ok = passwordState(password) === "ok";
  const leave = () => (onClose ? onClose() : goBack());

  const save = async () => {
    if (saving || !ok) return;
    setSaving(true);
    setError(null);
    try {
      await api.account.addPassword(password);
      await qc.invalidateQueries({ queryKey: keys.me });
      toast({ title: t(replaces ? "shell.newPasswordSaved" : "shell.addPasswordSaved") });
      leave();
    } catch (e) {
      const stale = errorCode(e) === REAUTH_SIGN_IN;
      setReauth(stale);
      setError(stale ? t(replaces ? "shell.newPasswordReauth" : "shell.addPasswordReauth") : errorText(t, e));
    } finally {
      setSaving(false);
    }
  };

  const signInAgain = useSignInAgainState({
    callbackURL: onClose ? "/" : "/me/password",
    onSignedIn: async () => {
      setReauth(false);
      setError(null);
      await save();
    },
  });

  const title = t(replaces ? "shell.newPassword" : "shell.addPassword");
  const body = (
    <View style={styles.form}>
      <View>
        <PasswordField
          fresh
          label={t("shell.addPasswordLabel")}
          value={password}
          onChangeText={(next) => {
            setPassword(next);
            setError(null);
            signInAgain.clearError();
          }}
          onSubmitEditing={() => {
            if (!reauth) void save();
          }}
        />
        <GroupedFooter>{t(replaces ? "shell.newPasswordHint" : "shell.addPasswordHint")}</GroupedFooter>
      </View>
      {error ? (
        <Text variant="footnote" tone="danger" style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      {reauth ? (
        <SignInAgain state={signInAgain} />
      ) : (
        <Button
          variant="primary"
          wide
          label={t("auth.reset.save")}
          loading={saving}
          disabled={!ok || saving}
          onPress={() => void save()}
        />
      )}
    </View>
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
          <Locked when={saving}>{body}</Locked>
        </ScrollView>
        {signInAgain.overlay}
      </View>
    );
  }

  return (
    <View style={styles.fill}>
      <Page
        title={title}
        {...(reauth
          ? {}
          : {
              action: {
                label: t("auth.reset.save"),
                disabled: !ok || saving,
                onPress: () => void save(),
              },
            })}
        locked={saving}
      >
        {body}
      </Page>
      {signInAgain.overlay}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sheetBar: { paddingHorizontal: SCREEN_X },
  sheetBody: { paddingHorizontal: SCREEN_X, paddingTop: 4 },
  form: { gap: 16, paddingTop: 8 },
  error: { paddingHorizontal: 6 },
  reauth: { gap: 12 },
});
