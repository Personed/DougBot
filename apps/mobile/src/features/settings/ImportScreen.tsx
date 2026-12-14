import {
  type ImportItemKind,
  type ImportItemResult,
  type ImportSkipReason,
  keys,
  type MigrationBundle,
  useApi,
} from "@talos/client";
import {
  applyInChunks,
  blockedItems,
  bundleOrigin,
  choosable,
  IMPORT_KINDS,
  type ImportFailure,
  importApplyErrorText,
  importFailureText,
  itemId,
  kindsLine,
  picksOf,
} from "@talos/client/lib/import/flow";
import { parsePackage } from "@talos/client/lib/import/index";
import { ImportError, importFileCap, TEXT_PATH } from "@talos/client/lib/import/shared";
import { can, makesAgents } from "@talos/client/lib/permissions";
import { helpUrl } from "@talos/client/lib/server";
import { useQueryClient } from "@tanstack/react-query";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import type { TFunction } from "i18next";
import { Fragment, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { appHeaders, readCookie } from "@/lib/auth";
import { openLink } from "@/lib/open-link";
import { useOrg } from "@/providers/org";
import { Button, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, type IconName, useToast } from "@/ui";
import { Note } from "../ai/parts";
import { useColors } from "../shared/hooks";
import { errorHaptic, successHaptic } from "../shared/parts";
import { exportFileName } from "./logic";
import { Gap, SettingsPage } from "./parts";

const KIND_ICON: Record<ImportItemKind, IconName> = {
  agent: "agent",
  skill: "sparkle",
  channel: "hash",
  routine: "routines",
  note: "book",
};

const isOffline = (error: unknown) => error instanceof TypeError && /network|fetch|offline/i.test(error.message);

function whyText(t: TFunction, kind: ImportItemKind, reason: ImportSkipReason) {
  if (reason === "exists" && kind === "skill") return t("onboarding.import.whyExists.skill");
  if (reason === "exists" && kind === "channel") return t("onboarding.import.whyExists.channel");
  return t(`onboarding.import.why.${reason}`);
}

/**
 * Importar e exportar (who creates agents; the export, who manages them): export this workspace as a JSON file, or
 * pick an export `.json` file on the device, preview what will be created or updated via dry run, choose items and
 * apply natively.
 */
export function ImportScreen() {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { orgId, org } = useOrg();
  // Bringing agents in is `create_agents`; the workspace as a file holds every agent, so it is who manages them.
  const allowed = can(org, "create_agents");
  const mayExport = can(org, "manage_agents");
  const mayImport = makesAgents(org);

  const [exporting, setExporting] = useState(false);
  const [phase, setPhase] = useState<"idle" | "reading" | "planning" | "applying">("idle");
  const [planned, setPlanned] = useState<{
    fileName: string;
    bundle: MigrationBundle;
    items: ImportItemResult[];
  } | null>(null);
  const [pick, setPick] = useState<Set<string>>(() => new Set());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [report, setReport] = useState<ImportItemResult[] | null>(null);
  const [failure, setFailure] = useState<ImportFailure | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const doneRef = useRef(new Map<string, ImportItemResult>());

  const download = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      if (!(await Sharing.isAvailableAsync())) throw new Error("sharing unavailable");
      const name = exportFileName(new Date());
      const dir = new Directory(Paths.cache, "export");
      dir.create({ intermediates: true, idempotent: true });
      const file = new File(dir, name);
      if (file.exists) file.delete();
      const done = await File.downloadFileAsync(api.imports.exportUrl(orgId), file, {
        headers: appHeaders(await readCookie()),
        idempotent: true,
      });
      successHaptic();
      // On iOS the name already carries the extension; a MIME type there would add a second one.
      await Sharing.shareAsync(
        done.uri,
        Platform.OS === "android" ? { mimeType: "application/json", dialogTitle: name } : {},
      );
    } catch {
      toast({ title: t("mobile.settings.import.failed"), icon: "x" });
    } finally {
      setExporting(false);
    }
  };

  const resetImport = () => {
    doneRef.current = new Map();
    setPlanned(null);
    setPick(new Set());
    setReport(null);
    setFailure(null);
    setApplyError(null);
    setProgress(null);
    setPhase("idle");
  };

  const pickImportFile = async () => {
    if (phase !== "idle") return;
    setFailure(null);
    setApplyError(null);
    const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
    const picked = res.canceled ? null : res.assets[0];
    if (!picked) return;

    let step: ImportFailure["step"] = "read";
    setPhase("reading");
    try {
      const cap = importFileCap(picked.name);
      if (picked.size != null && picked.size > cap) {
        throw new ImportError("tooLarge", { kind: "file", have: picked.size, max: cap, name: picked.name });
      }
      if (!TEXT_PATH.test(picked.name)) {
        throw new ImportError("unknown");
      }
      const text = await new File(picked.uri).text();
      step = "plan";
      const modelList = await qc.fetchQuery({ queryKey: keys.models, queryFn: () => api.agents.models() });
      step = "parse";
      const parsed = parsePackage(
        [{ name: picked.name, text, ...(picked.size != null ? { size: picked.size } : {}) }],
        {
          models: modelList.models.map((m) => m.id),
        },
      );
      step = "plan";
      setPhase("planning");
      const plan = await api.imports.apply(orgId, { bundle: parsed.bundle, dryRun: true });
      doneRef.current = new Map();
      setPlanned({ fileName: picked.name, bundle: parsed.bundle, items: plan.items });
      setPick(new Set(plan.items.filter(choosable).map(itemId)));
      setReport(null);
    } catch (cause) {
      errorHaptic();
      setFailure({ from: "files", step, cause });
    } finally {
      setPhase("idle");
    }
  };

  const toggleItem = (id: string) => {
    setPick((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const blocked = planned ? blockedItems(planned.bundle, planned.items, pick) : new Map<string, ImportSkipReason>();
  const chosenIds = planned ? picksOf(planned.items, pick, blocked) : [];

  const applyImport = async () => {
    if (!planned || chosenIds.length === 0 || phase !== "idle") return;
    setApplyError(null);
    setPhase("applying");
    setProgress({ done: 0, total: chosenIds.length });
    try {
      const applied = await applyInChunks(
        api,
        orgId,
        { bundle: planned.bundle, pick: chosenIds },
        doneRef.current,
        (n) => setProgress({ done: n, total: chosenIds.length }),
      );
      setReport(applied);
      const arrived = applied.filter((i) => i.action === "create" || i.action === "update").length;
      const skippedCount = applied.filter((i) => i.action === "skip").length;
      successHaptic();
      toast({
        title:
          skippedCount === 0
            ? t("onboarding.import.report.title")
            : t("onboarding.import.report.partial", { done: arrived, total: applied.length }),
        icon: "check",
      });
    } catch (error) {
      errorHaptic();
      setApplyError(importApplyErrorText(t, error, isOffline));
    } finally {
      setProgress(null);
      setPhase("idle");
      void qc.invalidateQueries({ queryKey: keys.org(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
    }
  };

  const busy = phase !== "idle";
  const sameWorkspace =
    planned !== null &&
    (planned.bundle.source.ref === `talos:${orgId}` || planned.bundle.source.ref === `agenteschat:${orgId}`);
  const origin = planned ? bundleOrigin(planned.bundle) : null;
  const anyChoosable = planned ? planned.items.some(choosable) : false;
  const allUnchanged = planned
    ? planned.items.length > 0 && planned.items.every((i) => i.action === "unchanged")
    : false;

  const confirmButton =
    planned && !report && mayImport ? (
      <Button
        variant="primary"
        wide
        label={
          progress ? t("onboarding.import.applying", progress) : t("onboarding.import.go", { count: chosenIds.length })
        }
        loading={phase === "applying"}
        disabled={chosenIds.length === 0 || busy}
        onPress={() => void applyImport()}
      />
    ) : undefined;

  return (
    <SettingsPage title={t("settings.section.import")} locked={phase === "applying"} bottom={confirmButton}>
      <GroupedFooter>{t("settings.sectionText.import")}</GroupedFooter>
      {!allowed ? (
        <View style={styles.note}>
          <Note icon="lock">{t("settings.readOnly")}</Note>
        </View>
      ) : (
        <>
          {mayExport && !planned ? (
            <>
              <GroupedHeader>{t("settings.import.exportTitle")}</GroupedHeader>
              <GroupedList>
                <GroupedRow
                  icon="down"
                  label={exporting ? t("mobile.settings.import.preparing") : t("settings.import.download")}
                  disabled={exporting}
                  onPress={() => void download()}
                />
                <GroupedRow
                  icon="help"
                  label={t("settings.import.whatsIn")}
                  chevron
                  onPress={() => openLink(helpUrl("import", i18n.language, "export"))}
                />
              </GroupedList>
              <GroupedFooter>{t("settings.import.neverLine")}</GroupedFooter>
            </>
          ) : null}

          {mayImport ? (
            <>
              <GroupedHeader>{t("settings.import.title")}</GroupedHeader>

              {!planned ? (
                <>
                  <GroupedList>
                    <GroupedRow
                      icon="archive"
                      label={
                        phase === "planning"
                          ? t("onboarding.import.planning")
                          : phase === "reading"
                            ? t("onboarding.import.reading")
                            : t("shell.importAgents")
                      }
                      sub={t("onboarding.import.fileLabel")}
                      chevron={!busy}
                      disabled={busy}
                      onPress={() => void pickImportFile()}
                    />
                  </GroupedList>
                  {phase === "reading" || phase === "planning" ? (
                    <ActivityIndicator color={c.muted} style={styles.loading} />
                  ) : null}
                  {failure ? (
                    <View style={styles.note}>
                      <Note icon="x">
                        {importFailureText(t, failure, isOffline, can(org, "manage_connectors"), i18n.language)}
                      </Note>
                    </View>
                  ) : null}
                </>
              ) : report ? (
                <ImportReportView report={report} fileName={planned.fileName} onAnother={resetImport} />
              ) : (
                <>
                  <GroupedList>
                    <GroupedRow
                      icon="file"
                      label={planned.fileName}
                      sub={
                        origin?.app
                          ? t("onboarding.import.from", { app: origin.app })
                          : t("onboarding.import.fromOther")
                      }
                    />
                    <GroupedRow
                      icon="undo"
                      label={t("onboarding.import.change")}
                      disabled={busy}
                      onPress={resetImport}
                    />
                  </GroupedList>

                  {sameWorkspace ? (
                    <View style={styles.note}>
                      <Note icon="info">{t("onboarding.import.sameWorkspace")}</Note>
                    </View>
                  ) : null}

                  {!anyChoosable ? (
                    <View style={styles.note}>
                      <Note icon="info">
                        {allUnchanged ? t("onboarding.import.nothingNew") : t("onboarding.import.nothingToBring")}
                      </Note>
                    </View>
                  ) : null}

                  {IMPORT_KINDS.map((kind) => {
                    const items = planned.items.filter((i) => i.kind === kind);
                    if (items.length === 0) return null;
                    return (
                      <Fragment key={kind}>
                        <GroupedHeader>{t(`onboarding.import.groups.${kind}`)}</GroupedHeader>
                        <GroupedList>
                          {items.map((item) => {
                            const id = itemId(item);
                            const canPick = choosable(item);
                            const blockedReason = blocked.get(id);
                            const statusText = blockedReason
                              ? whyText(t, item.kind, blockedReason)
                              : item.action === "skip"
                                ? item.reason
                                  ? whyText(t, item.kind, item.reason)
                                  : t("onboarding.import.status.skip")
                                : item.action === "unchanged"
                                  ? t("onboarding.import.status.unchanged")
                                  : item.action === "update"
                                    ? item.reason === "exists"
                                      ? t("onboarding.import.status.join")
                                      : t("onboarding.import.status.update")
                                    : item.renamedTo
                                      ? t("onboarding.import.renamed", { handle: item.renamedTo })
                                      : undefined;
                            return (
                              <GroupedRow
                                key={id}
                                icon={KIND_ICON[item.kind]}
                                label={item.label}
                                labelLines={2}
                                {...(statusText ? { sub: statusText, subLines: 2 } : {})}
                                {...(canPick
                                  ? {
                                      checked: pick.has(id) && !blockedReason,
                                      disabled: busy || Boolean(blockedReason),
                                      faint: Boolean(blockedReason),
                                      onPress: () => toggleItem(id),
                                    }
                                  : { faint: true })}
                              />
                            );
                          })}
                        </GroupedList>
                      </Fragment>
                    );
                  })}

                  {applyError ? (
                    <View style={styles.note}>
                      <Note icon="x">{applyError}</Note>
                    </View>
                  ) : null}
                </>
              )}
            </>
          ) : null}
        </>
      )}
    </SettingsPage>
  );
}

function ImportReportView({
  report,
  fileName,
  onAnother,
}: {
  report: ImportItemResult[];
  fileName: string;
  onAnother: () => void;
}) {
  const { t } = useTranslation();
  const arrived = report.filter((i) => i.action === "create" || i.action === "update");
  const skipped = report.filter((i) => i.action === "skip");
  const summary = kindsLine(t, (kind) => arrived.filter((i) => i.kind === kind).length);

  return (
    <>
      <GroupedList>
        <GroupedRow
          icon="check"
          label={
            skipped.length === 0
              ? t("onboarding.import.report.title")
              : t("onboarding.import.report.partial", { done: arrived.length, total: report.length })
          }
          sub={summary || fileName}
          subLines={2}
        />
      </GroupedList>
      {skipped.length > 0 ? (
        <>
          <GroupedHeader>{t("onboarding.import.report.notCame")}</GroupedHeader>
          <GroupedList>
            {skipped.map((item) => (
              <GroupedRow
                key={itemId(item)}
                icon={KIND_ICON[item.kind]}
                label={item.label}
                sub={item.reason ? whyText(t, item.kind, item.reason) : t("onboarding.import.status.skip")}
                subLines={2}
                faint
              />
            ))}
          </GroupedList>
        </>
      ) : null}
      <Gap />
      <GroupedList>
        <GroupedRow icon="undo" label={t("onboarding.import.report.another")} onPress={onAnother} />
      </GroupedList>
    </>
  );
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: 4, paddingTop: 10 },
  loading: { marginTop: 16 },
});
