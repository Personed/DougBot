import { ApiError, type AppAccess, type PersonalTokenInput, useAppActions } from "@talos/client";
import { settingsFrozen } from "@talos/client/lib/deletion";
import { errorCode, errorText, REAUTH_SIGN_IN } from "@talos/client/lib/errors";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, View } from "react-native";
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
} from "@/ui";
import { Note } from "../ai/parts";
import { useColors } from "../shared/hooks";
import { errorHaptic, goBack, successHaptic } from "../shared/parts";
import { CommandBlock, Gap, SettingsPage } from "./parts";

type Validity = "30" | "90" | "365" | "none";

const ACCESS_LEVELS: readonly AppAccess[] = ["manage", "write", "read"];
const VALIDITIES: readonly Validity[] = ["30", "90", "365", "none"];

const daysOf = (validity: Validity): PersonalTokenInput["expiresInDays"] =>
  validity === "none" ? null : (Number(validity) as 30 | 90 | 365);

/**
 * Configurações › Apps de IA › Criar token (ADR 0119): name, access level and expiry, then the one-time token in a
 * copyable block with the shown-once warning.
 */
export function AppTokenScreen() {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const { orgId, org } = useOrg();
  const { createToken } = useAppActions(orgId);
  const [name, setName] = useState("");
  const [access, setAccess] = useState<AppAccess>("write");
  const [validity, setValidity] = useState<Validity>("90");
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (secret) {
    return (
      <SettingsPage
        title={t("apps.tokens.createdTitle")}
        bottom={<Button variant="primary" wide label={t("apps.tokens.done")} onPress={goBack} />}
      >
        <View style={styles.note}>
          <Note icon="info">{t("apps.tokens.once")}</Note>
        </View>
        <Gap />
        <CommandBlock command={secret} copiedTitle={t("apps.tokens.copied")} />
        <GroupedFooter>{t("apps.tokens.use")}</GroupedFooter>
      </SettingsPage>
    );
  }

  const clean = name.trim();
  const submit = () => {
    if (!clean || createToken.isPending) return;
    setError(null);
    createToken.mutate(
      { name: clean, access, expiresInDays: daysOf(validity) },
      {
        onSuccess: (created) => {
          successHaptic();
          setSecret(created.secret);
        },
        onError: (err) => {
          errorHaptic();
          setError(
            errorCode(err) === REAUTH_SIGN_IN
              ? t("apps.tokens.reauth")
              : err instanceof ApiError && err.code === "token_limit"
                ? t("apps.tokens.limit")
                : errorText(t, err, i18n.language),
          );
        },
      },
    );
  };

  return (
    <SettingsPage
      title={t("apps.tokens.create")}
      locked={createToken.isPending}
      frozen={settingsFrozen(org, "apps")}
      bottom={
        <Button
          variant="primary"
          wide
          label={t("apps.tokens.create")}
          loading={createToken.isPending}
          disabled={!clean || createToken.isPending}
          onPress={submit}
        />
      }
    >
      <GroupedFooter>{t("apps.tokens.text")}</GroupedFooter>
      <GroupedHeader>{t("apps.tokens.name")}</GroupedHeader>
      <GroupedList>
        <GroupedField label={t("apps.tokens.name")}>
          <TextInput
            value={name}
            onChangeText={(value) => {
              setName(value);
              setError(null);
            }}
            maxLength={60}
            placeholder={t("apps.tokens.namePlaceholder")}
            placeholderTextColor={c.faint}
            accessibilityLabel={t("apps.tokens.name")}
            autoCapitalize="sentences"
            returnKeyType="done"
            onSubmitEditing={submit}
            style={[styles.input, { color: c.ink }]}
          />
        </GroupedField>
      </GroupedList>
      <GroupedHeader>{t("apps.tokens.access")}</GroupedHeader>
      <GroupedList>
        {ACCESS_LEVELS.map((level) => (
          <GroupedRow
            key={level}
            label={t(`apps.consent.${level}`)}
            sub={t(`apps.consent.${level}Help`)}
            subLines={3}
            media
            checked={access === level}
            onPress={() => setAccess(level)}
          />
        ))}
      </GroupedList>
      <GroupedHeader>{t("apps.tokens.validity")}</GroupedHeader>
      <GroupedList>
        {VALIDITIES.map((option) => (
          <GroupedRow
            key={option}
            label={t(`apps.tokens.days.${option}`)}
            checked={validity === option}
            onPress={() => {
              setValidity(option);
              setError(null);
            }}
          />
        ))}
      </GroupedList>
      {error ? (
        <View style={styles.note}>
          <Note icon="x">{error}</Note>
        </View>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  input: { flex: 1, paddingVertical: GROUPED_ROW.tallPadY, paddingHorizontal: 0, ...fieldText("callout") },
  note: { paddingHorizontal: 4, paddingTop: 12 },
});
