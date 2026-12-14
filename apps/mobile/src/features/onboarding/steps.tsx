import type { Agent, TeamTemplate } from "@talos/client";
import { useApplyTeamTemplate, useRoutines } from "@talos/client";
import { planHoldPhoneLine } from "@talos/client/lib/no-ai";
import { type CompanyAnswers, firstJob } from "@talos/client/lib/onboarding";
import { BUSINESS_TYPES, teamFailureText } from "@talos/client/lib/team-plan";
import * as DocumentPicker from "expo-document-picker";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import {
  AgentAvatar,
  Button,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Icon,
  LineIcon,
  Locked,
  MEDIA_ROW,
  MediaRow,
  SkeletonList,
  Text,
  useTheme,
} from "@/ui";
import { AuthField } from "@/ui/auth/AuthField";
import { CENTER } from "@/ui/auth/AuthScaffold";
import { fullLook } from "../agents/edit";
import { TeamRows } from "../right-hand/TeamCard";
import { chooseAction } from "../settings/parts";
import { tapHaptic } from "../shared/parts";
import { TextArea } from "../shared/TextArea";
import { stepFailedText } from "./logic";

/*
 * The onboarding's steps (ADR 0162, docs/adr/doug-0042-onboarding-curto.md), as on the web, in the phone's own lists:
 * the company's fields under its name, its team, and, where it waits for its first plan, the plan in words only.
 */

function Failed({ text }: { text: string }) {
  return (
    <Text variant="small" tone="danger" accessibilityRole="alert" style={CENTER}>
      {text}
    </Text>
  );
}

/** A file picked on the company step, sent to the Drive once the workspace exists: React Native's FormData part. */
export interface PickedFile {
  uri: string;
  name: string;
  type: string;
}

/** At most this many files on the company step, as on the web: the rest wait for the Drive. */
const COMPANY_FILES_MAX = 10;

/**
 * The company step's own fields under the name (docs/adr/doug-0042-onboarding-curto.md), as on the web: the business
 * types to pick one and a sentence ("Outra coisa" asks for it), its site or Instagram, and "Anexar arquivos
 * (opcional)", files from the phone the step's Continue sends to the Drive. Saved together as the workspace's context
 * (`companyContext`), which every agent reads. Controlled by the flow, whose one button saves the name and these.
 */
export function CompanyFields({
  value,
  onChange,
  files,
  onFiles,
}: {
  value: CompanyAnswers;
  onChange: (next: CompanyAnswers) => void;
  /** Files for the Drive; without `onFiles` the step asks for none (the first run, docs/adr/doug-0042-onboarding-curto.md). */
  files?: readonly PickedFile[];
  onFiles?: (next: PickedFile[]) => void;
}) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const other = value.business === "other";
  const pick = async () => {
    const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true });
    if (res.canceled) return;
    const picked = res.assets.map((a) => ({
      uri: a.uri,
      name: a.name,
      type: a.mimeType ?? "application/octet-stream",
    }));
    onFiles?.([...(files ?? []), ...picked].slice(0, COMPANY_FILES_MAX));
  };
  return (
    <>
      <GroupedHeader>{t("onboarding.company.does")}</GroupedHeader>
      <GroupedList>
        {BUSINESS_TYPES.map((b) => (
          <GroupedRow
            key={b}
            label={t(`teamPlan.business.${b}`)}
            checked={b === value.business}
            onPress={() => {
              tapHaptic();
              onChange({ ...value, business: b === value.business ? null : b });
            }}
          />
        ))}
      </GroupedList>
      <GroupedHeader
        {...(other
          ? {}
          : {
              hint: {
                name: t("common.about", { label: t("agentSetup.firstRun.about.line") }),
                text: t("agentSetup.firstRun.about.optional"),
              },
            })}
      >
        {t("agentSetup.firstRun.about.line")}
      </GroupedHeader>
      <TextArea
        value={value.line}
        onChangeText={(line) => onChange({ ...value, line })}
        maxLength={500}
        accessibilityLabel={t("agentSetup.firstRun.about.line")}
        minHeight={88}
        scrollEnabled={false}
      />
      <GroupedHeader>{t("onboarding.company.site")}</GroupedHeader>
      <AuthField
        value={value.site}
        onChangeText={(site) => onChange({ ...value, site })}
        placeholder={t("onboarding.company.sitePlaceholder")}
        accessibilityLabel={t("onboarding.company.site")}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="done"
        maxLength={200}
      />
      {onFiles && files ? (
        <>
          <GroupedHeader>{t("onboarding.company.files")}</GroupedHeader>
          <View style={styles.rows}>
            {value.files.map((name) => (
              <View key={`kept:${name}`} style={[styles.file, { backgroundColor: c.raised, borderColor: c.line2 }]}>
                <Icon name="file" size={16} color={c.muted} />
                <Text variant="small" numberOfLines={1} style={styles.fill}>
                  {name}
                </Text>
                <Text variant="caption" tone="faint">
                  {t("onboarding.company.inDrive")}
                </Text>
                <Pressable
                  onPress={() => onChange({ ...value, files: value.files.filter((f) => f !== name) })}
                  accessibilityRole="button"
                  accessibilityLabel={t("common.removeName", { name })}
                  hitSlop={12}
                >
                  <Icon name="x" size={16} color={c.faint} />
                </Pressable>
              </View>
            ))}
            {files.map((file) => (
              <View key={`new:${file.uri}`} style={[styles.file, { backgroundColor: c.raised, borderColor: c.line2 }]}>
                <Icon name="file" size={16} color={c.muted} />
                <Text variant="small" numberOfLines={1} style={styles.fill}>
                  {file.name}
                </Text>
                <Pressable
                  onPress={() => onFiles(files.filter((f) => f !== file))}
                  accessibilityRole="button"
                  accessibilityLabel={t("common.removeName", { name: file.name })}
                  hitSlop={12}
                >
                  <Icon name="x" size={16} color={c.faint} />
                </Pressable>
              </View>
            ))}
            <Pressable
              onPress={() => void pick()}
              accessibilityRole="button"
              accessibilityLabel={`${t("onboarding.company.filesPick")}. ${t("onboarding.company.filesText")}`}
              style={({ pressed }) => [styles.drop, { borderColor: c.lineStrong }, pressed ? styles.pressed : null]}
            >
              <Icon name="up" size={20} color={c.muted} />
              <View style={styles.fill}>
                <Text variant="subhead" style={styles.bold}>
                  {t("onboarding.company.filesPick")}
                </Text>
                <Text variant="footnote" tone="muted">
                  {t("onboarding.company.filesText")}
                </Text>
              </View>
            </Pressable>
          </View>
        </>
      ) : null}
    </>
  );
}

/**
 * Step 3, "Seu time": the template for the workspace's business (another from its row), made in one tap with no model
 * call. Once the team exists it shows who is in it. Bringing agents from another app instead opens the workspace's
 * import.
 */
export function TeamStep({
  orgId,
  team,
  templates,
  chosen,
  listFailed,
  onRetryList,
  reviewer,
  onPick,
  onContinue,
  onImport,
  leaving,
}: {
  orgId: string;
  team: Agent[];
  templates: TeamTemplate[];
  chosen: TeamTemplate | undefined;
  listFailed: boolean;
  onRetryList: () => void;
  reviewer: string;
  onPick: (templateId: string) => void;
  onContinue: () => void;
  onImport: () => void;
  leaving: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { colors: c } = useTheme();
  // Pending until the team is in the agents' list, when the next step opens: a second tap never makes a second team.
  const use = useApplyTeamTemplate(orgId);
  const [failed, setFailed] = useState<string | null>(null);
  if (team.length > 0)
    return (
      <>
        <View style={styles.rows}>
          {team.map((a, i) => (
            <View key={a.id} style={i > 0 && [styles.divided, { borderTopColor: c.line2 }]}>
              <MediaRow
                face={
                  <AgentAvatar agent={fullLook(a.appearance)} size={MEDIA_ROW.card.face} name={a.name} live={false} />
                }
                name={a.name}
                meta={a.role}
              />
            </View>
          ))}
        </View>
        <View style={styles.action}>
          <Button
            variant="primary"
            wide
            label={t("onboarding.actions.continue")}
            loading={leaving}
            onPress={onContinue}
          />
        </View>
      </>
    );
  const create = () =>
    chosen &&
    use.mutate(
      { templateId: chosen.id, locale: i18n.language, basic: chosen.basic },
      {
        onSuccess: (out) => {
          // A step that failed: its reason here, and the same button tries again.
          if (out.state !== "created")
            return setFailed(out.error ? teamFailureText(t, out.error, i18n.language) : t("mobile.onb.failed"));
          setFailed(null);
        },
        onError: (e) => setFailed(stepFailedText(t, e, i18n.language)),
      },
    );
  return (
    <>
      <Locked when={use.isPending || leaving} style={styles.stack}>
        {chosen ? (
          <>
            {/* The template's name as the row's own line, whole: a value beside a label is cut at half the row. */}
            <View>
              <GroupedHeader>{t("teamPlan.templates.title")}</GroupedHeader>
              <GroupedList>
                <GroupedRow
                  label={chosen.name}
                  labelLines={2}
                  menu
                  onPress={() =>
                    chooseAction(
                      t("teamPlan.templates.title"),
                      templates.map((x) => ({
                        label: x.name,
                        checked: x.id === chosen.id,
                        onPress: () => {
                          onPick(x.id);
                          setFailed(null);
                        },
                      })),
                      t("mobile.common.cancel"),
                    )
                  }
                />
              </GroupedList>
            </View>
            <TeamRows plan={chosen.team} reviewer={reviewer} />
          </>
        ) : listFailed ? (
          <View style={styles.center}>
            <Failed text={t("common.loadFailed")} />
            <Button variant="text" size="sm" label={t("mobile.common.retry")} onPress={onRetryList} />
          </View>
        ) : (
          // The team's shape while the templates load, so nothing moves when they arrive.
          <SkeletonList rows={4} />
        )}
        <View style={styles.start}>
          <Button variant="text" size="sm" label={t("teamPlan.templates.import")} onPress={onImport} />
        </View>
      </Locked>
      {failed ? <Failed text={failed} /> : null}
      <View style={styles.action}>
        <Button
          variant="primary"
          wide
          label={t(failed ? "teamPlan.card.retry" : "teamPlan.templates.create")}
          loading={use.isPending}
          disabled={!chosen || leaving}
          onPress={() => void create()}
        />
      </View>
    </>
  );
}

/**
 * Step 4 on the phone, "Ligue o time" (agentes.chat Cloud, a workspace waiting for its first plan): what each agent
 * does first, then where the plan is chosen, in words only. The phone shows no price, no button and no link to pay
 * (ADR 0079 §6, App Store 3.1.1). The team sleeps on the sky above until then; the way on is the workspace itself,
 * where the hold's banner says the same.
 */
export function PlanStep({
  orgId,
  team,
  mayPay,
  leaving,
  onEnter,
}: {
  orgId: string;
  team: Agent[];
  mayPay: boolean;
  leaving: boolean;
  onEnter: () => void;
}) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const routines = useRoutines(orgId).data;
  return (
    <>
      <View style={styles.stack}>
        <View style={styles.rows}>
          {team.map((a) => (
            <View key={a.id} style={styles.line}>
              <LineIcon name="check" size={15} color={c.muted} variant="small" />
              <Text variant="small" style={styles.fill}>
                <Text variant="small" style={styles.bold}>
                  {a.name}
                </Text>
                {` · ${firstJob(a, routines)}`}
              </Text>
            </View>
          ))}
        </View>
        <Text variant="small" tone="muted">
          {planHoldPhoneLine(t, mayPay, "team")}
        </Text>
      </View>
      <View style={styles.action}>
        <Button variant="primary" wide label={t("mobile.onb.enter")} loading={leaving} onPress={onEnter} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  rows: { gap: 8 },
  // 12 above the hairline (with the rows' gap) and 12 under it.
  divided: { marginTop: 4, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  // An icon on the first line of its words, as the team card's lines.
  line: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  fill: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  start: { alignItems: "flex-start" },
  center: { alignItems: "center", gap: 4 },
  // The step's one action, 16 under what it acts on.
  action: { marginTop: 8 },
  // A file picked on the company step, and the dashed box that picks them (as the old brand step's).
  file: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  drop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 16,
    borderRadius: 14,
    borderWidth: 1.5,
    borderStyle: "dashed",
  },
  pressed: { opacity: 0.6 },
});
