import { useImportVault, useVault, type VaultImportResult, type VaultScope } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, useToast } from "@/ui";
import { Note } from "../ai/parts";
import { Gap, SettingsPage } from "../settings/parts";
import { useOrgId } from "../shared/hooks";
import { errorHaptic, goBack, MONO, successHaptic } from "../shared/parts";
import { TextArea } from "../shared/TextArea";
import { ScopeRows } from "./parts";

/** The largest CSV file an import takes (matches the server's 2 MB limit). */
const CSV_MAX_BYTES = 2 * 1024 * 1024;

/**
 * "Import passwords" (ADR 0144): pick a browser or password manager `.csv` export (or paste CSV text), preview counts
 * with a server dry run, choose Personal or Team scope when allowed, and confirm to import natively.
 */
export function VaultImportScreen({ scope: asked }: { scope: VaultScope }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const vault = useVault(orgId);
  const importer = useImportVault(orgId);
  const canTeam = vault.data?.canManageTeam ?? false;

  const [chosen, setChosen] = useState<VaultScope>(asked);
  const scope: VaultScope = chosen === "team" && canTeam ? "team" : "personal";
  const [pasted, setPasted] = useState("");
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<VaultImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const count = async (text: string, name: string, targetScope: VaultScope) => {
    setError(null);
    if (new TextEncoder().encode(text).byteLength > CSV_MAX_BYTES) {
      setError(t("vault.import.tooLarge"));
      return;
    }
    try {
      const result = await importer.mutateAsync({ csv: text, scope: targetScope, dryRun: true });
      setCsv(text);
      setFileName(name);
      setPreview(result);
      setPasted("");
    } catch (err) {
      errorHaptic();
      setError(errorText(t, err, i18n.language));
    }
  };

  const pick = async () => {
    if (importer.isPending) return;
    setError(null);
    const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
    const picked = res.canceled ? null : res.assets[0];
    if (!picked) return;
    if ((picked.size ?? 0) > CSV_MAX_BYTES) {
      setError(t("vault.import.tooLarge"));
      return;
    }
    if (!/\.csv$/i.test(picked.name) && picked.mimeType !== "text/csv") {
      setError(t("vault.import.notCsv"));
      return;
    }
    let text: string;
    try {
      text = await new File(picked.uri).text();
    } catch {
      setError(t("vault.import.unreadable"));
      return;
    }
    await count(text, picked.name, scope);
  };

  const pickScope = (next: VaultScope) => {
    setChosen(next);
    if (csv) void count(csv, fileName, next);
  };

  const reset = () => {
    setCsv(null);
    setFileName("");
    setPreview(null);
    setError(null);
  };

  const confirm = () => {
    if (!csv || importer.isPending) return;
    setError(null);
    importer.mutate(
      { csv, scope, dryRun: false },
      {
        onSuccess: (result) => {
          successHaptic();
          setCsv(null);
          toast({ title: t("vault.import.done", { count: result.added + result.updated }), icon: "check" });
          goBack();
        },
        onError: (err) => {
          errorHaptic();
          toast({ title: errorText(t, err, i18n.language), icon: "x" });
        },
      },
    );
  };

  if (!preview || !csv) {
    return (
      <SettingsPage
        title={t("vault.import.title")}
        locked={importer.isPending}
        action={{
          label: t("vault.env.review"),
          onPress: () => void count(pasted, "", scope),
          disabled: pasted.trim() === "" || importer.isPending,
        }}
      >
        <GroupedFooter>{t("vault.import.text")}</GroupedFooter>
        <Gap />
        <GroupedList>
          <GroupedRow
            icon="file"
            label={importer.isPending ? t("vault.import.reading") : t("vault.import.choose")}
            chevron
            disabled={importer.isPending}
            onPress={() => void pick()}
          />
        </GroupedList>
        <GroupedHeader>{t("vault.env.paste")}</GroupedHeader>
        <TextArea
          value={pasted}
          onChangeText={(text) => {
            setPasted(text);
            setError(null);
          }}
          minHeight={120}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          autoComplete="off"
          textContentType="none"
          placeholder={t("vault.import.text")}
          accessibilityLabel={t("vault.env.paste")}
          style={styles.mono}
        />
        {error ? (
          <View style={styles.note}>
            <Note icon="x">{error}</Note>
          </View>
        ) : null}
        <GroupedFooter>{t("vault.import.where")}</GroupedFooter>
      </SettingsPage>
    );
  }

  const skippedTotal = preview.skipped.reduce((n, item) => n + item.count, 0);
  const skippedReasons = preview.skipped.filter((item) => item.count > 0);
  const total = preview.added + preview.updated;

  return (
    <SettingsPage
      title={t("vault.import.title")}
      locked={importer.isPending}
      bottom={
        <Button
          variant="primary"
          wide
          label={t("vault.import.confirm", { count: total })}
          loading={importer.isPending}
          disabled={total === 0 || importer.isPending}
          onPress={confirm}
        />
      }
    >
      <Gap />
      <GroupedList>
        <GroupedRow
          icon="file"
          label={fileName || t(`vault.import.format.${preview.format}`)}
          {...(fileName ? { sub: t(`vault.import.format.${preview.format}`) } : {})}
        />
        <GroupedRow label={t("vault.import.added", { count: preview.added })} value={String(preview.added)} />
        <GroupedRow label={t("vault.import.updated", { count: preview.updated })} value={String(preview.updated)} />
        <GroupedRow label={t("vault.import.skipped", { count: skippedTotal })} value={String(skippedTotal)} />
      </GroupedList>

      {skippedReasons.length > 0 ? (
        <>
          <Gap />
          <GroupedList>
            {skippedReasons.map((item) => (
              <GroupedRow
                key={item.reason}
                icon="x"
                label={t(`vault.import.reason.${item.reason}`, { count: item.count })}
                labelLines={2}
                faint
              />
            ))}
          </GroupedList>
        </>
      ) : null}

      {canTeam ? (
        <ScopeRows scope={scope} onChange={pickScope} canTeam />
      ) : (
        <GroupedFooter>{t("vault.import.asPersonal")}</GroupedFooter>
      )}
      {canTeam ? (
        <GroupedFooter>{scope === "team" ? t("vault.import.asTeam") : t("vault.import.asPersonal")}</GroupedFooter>
      ) : null}

      {error ? (
        <View style={styles.note}>
          <Note icon="x">{error}</Note>
        </View>
      ) : null}

      <View style={styles.note}>
        <Note icon="info">{t("vault.import.deleteFile")}</Note>
      </View>

      <Gap />
      <GroupedList>
        <GroupedRow icon="undo" label={t("vault.import.another")} disabled={importer.isPending} onPress={reset} />
      </GroupedList>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: 4, paddingTop: 12 },
  mono: { fontFamily: MONO, fontSize: 14 },
});
