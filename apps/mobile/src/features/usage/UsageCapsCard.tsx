import {
  type UsageCapBucketTotals,
  type UsageCapLimits,
  type UsageCapState,
  type UsageCapStops,
  useAgents,
  useAgentUsageCaps,
  useSetAgentUsageCaps,
  useSetUsageCaps,
  useUsageCaps,
  useWorkspaceUsesApi,
} from "@talos/client";
import { upcomingAt } from "@talos/client/lib/format";
import { can } from "@talos/client/lib/permissions";
import { usageShown } from "@talos/client/lib/plan-usage";
import {
  CAP_FIELDS,
  capFormFromLimits,
  capLevelOf,
  capPeriodLabel,
  capProgressLine,
  capResetLine,
  capsShowMoney,
  capTotalsSummary,
  parseCapForm,
  sameCapForm,
  type UsageCapFormValues,
} from "@talos/client/lib/usage-caps";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, StyleSheet, TextInput, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, fieldText, Segmented, Text, useTheme, useToast } from "@/ui";
import { useErrorToast } from "../shared/hooks";
import { Meter, UsageCard } from "./parts";

interface SharedCapsCardProps {
  title: string;
  subtitle?: string;
  money: boolean;
  canEdit: boolean;
  stops: UsageCapStops;
  savedLimits: UsageCapLimits;
  states: UsageCapState[];
  totals: UsageCapBucketTotals;
  showStops: boolean;
  workspaceBlocking?: UsageCapState | null;
  saving: boolean;
  onSave: (next: { stops: UsageCapStops; limits: UsageCapLimits }) => Promise<unknown>;
}

function UsageCapsCardBody({
  title,
  subtitle,
  money,
  canEdit,
  stops: savedStops,
  savedLimits,
  states,
  totals,
  showStops,
  workspaceBlocking,
  saving,
  onSave,
}: SharedCapsCardProps) {
  const { t, i18n } = useTranslation();
  const { colors: c, shadows } = useTheme();
  const toast = useToast();
  const failed = useErrorToast();
  const [stops, setStops] = useState<UsageCapStops>(savedStops);
  const [form, setForm] = useState<UsageCapFormValues>(() => capFormFromLimits(savedLimits));

  useEffect(() => {
    setStops(savedStops);
  }, [savedStops]);

  useEffect(() => {
    setForm(capFormFromLimits(savedLimits));
  }, [savedLimits]);

  const savedForm = capFormFromLimits(savedLimits);
  const parsed = parseCapForm(form, money, savedLimits);
  const dirty = !sameCapForm(form, savedForm) || (showStops && stops !== savedStops);
  const fields = CAP_FIELDS.filter((f) => money || !f.money);
  const summary = capTotalsSummary(t, i18n.language, totals, money);

  return (
    <UsageCard icon="wallet" title={title} footer={t("usageCaps.utcHint")}>
      <View style={styles.stack}>
        {subtitle ? (
          <Text variant="small" tone="muted">
            {subtitle}
          </Text>
        ) : null}

        <View style={styles.totals}>
          <Text variant="small" tone="muted" style={styles.tabular}>
            {summary.today}
          </Text>
          <Text variant="small" tone="muted" style={styles.tabular}>
            {summary.month}
          </Text>
        </View>

        {workspaceBlocking ? (
          <Text variant="small" style={{ color: c.warn }}>
            {t("usageCaps.workspaceBlockedNote", {
              when: upcomingAt(t, i18n.language, workspaceBlocking.resetsAt),
            })}
          </Text>
        ) : null}

        {states.length > 0 ? (
          <View style={styles.meters}>
            {states.map((s) => {
              const label = capPeriodLabel(t, s.period, s.unit);
              const level = capLevelOf(s);
              const tone = level === "limited" ? c.danger : level === "almost" ? c.warn : c.ink;
              return (
                <View key={s.id} style={styles.meterRow}>
                  <View style={styles.rowLine}>
                    <Text variant="small" tone="ink2" style={[styles.grow, styles.bold]}>
                      {label}
                    </Text>
                    <Text variant="small" tone="muted" style={[styles.tabular, level !== "ok" && { color: tone }]}>
                      {capProgressLine(t, i18n.language, s, money)}
                    </Text>
                  </View>
                  <Meter value={Math.min(100, s.percent)} label={label} mark={80} color={tone} />
                  <Text variant="caption" tone="muted">
                    {[
                      level === "limited"
                        ? t("usageCaps.atLimit")
                        : level === "almost"
                          ? t("usageCaps.nearLimit")
                          : null,
                      capResetLine(t, i18n.language, s.resetsAt),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                </View>
              );
            })}
          </View>
        ) : null}

        {canEdit ? (
          <>
            {showStops ? (
              <View style={styles.field}>
                <Text variant="small" tone="ink2" style={styles.bold}>
                  {t("usageCaps.stopsLabel")}
                </Text>
                <Segmented
                  wide="fit"
                  value={stops}
                  onChange={(next) => setStops(next === "everything" ? "everything" : "unattended")}
                  items={[
                    { key: "unattended", label: t("usageCaps.stopsUnattended") },
                    { key: "everything", label: t("usageCaps.stopsEverything") },
                  ]}
                />
                <Text variant="caption" tone="muted">
                  {stops === "everything" ? t("usageCaps.stopsEverythingHelp") : t("usageCaps.stopsUnattendedHelp")}
                </Text>
              </View>
            ) : null}

            {fields.map((f) => {
              const fieldLabel = t(f.labelKey);
              const invalid = !!parsed.invalidFields[f.key];
              return (
                <View key={f.key} style={styles.field}>
                  <Text variant="small" tone="ink2" style={styles.bold}>
                    {fieldLabel}
                  </Text>
                  <TextInput
                    value={form[f.key]}
                    onChangeText={(next) => setForm((prev) => ({ ...prev, [f.key]: next }))}
                    keyboardType={f.integer ? "number-pad" : "decimal-pad"}
                    editable={!saving}
                    placeholder={t("usageCaps.placeholderNone")}
                    placeholderTextColor={c.muted}
                    accessibilityLabel={fieldLabel}
                    style={[
                      styles.input,
                      { color: c.ink, backgroundColor: c.bg, boxShadow: `${shadows.e1}, ${shadows.top}` },
                    ]}
                  />
                  {invalid ? (
                    <Text variant="small" tone="danger">
                      {t("usageCaps.invalid")}
                    </Text>
                  ) : null}
                </View>
              );
            })}

            <View style={styles.start}>
              <Button
                size="sm"
                variant="primary"
                label={t("common.save")}
                disabled={!dirty || !parsed.valid || saving}
                loading={saving}
                onPress={() => {
                  void onSave({ stops, limits: parsed.limits })
                    .then(() => toast({ title: t("usageCaps.saved"), icon: "check" }))
                    .catch(failed);
                }}
              />
            </View>
          </>
        ) : null}
      </View>
    </UsageCard>
  );
}

/** Workspace › Uso: daily and monthly caps in USD or tokens for the workspace. */
export function WorkspaceUsageCapsCard() {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const caps = useUsageCaps(orgId);
  const usesApi = useWorkspaceUsesApi(orgId);
  const save = useSetUsageCaps(orgId);
  const editable = can(org, "configure") && can(org, "view_usage");

  if (caps.isLoading) {
    return editable ? (
      <UsageCard icon="wallet" title={t("usageCaps.title")}>
        <ActivityIndicator />
      </UsageCard>
    ) : null;
  }
  if (!caps.data) return null;

  const wsStates = caps.data.states.filter((s) => s.scope === "workspace");
  if (!caps.data.canEdit && wsStates.length === 0) return null;

  const money = capsShowMoney(caps.data.money, usesApi, caps.data.workspace, wsStates);

  return (
    <UsageCapsCardBody
      title={t("usageCaps.title")}
      subtitle={money ? t("usageCaps.subtitle") : undefined}
      money={money}
      canEdit={caps.data.canEdit}
      stops={caps.data.stops}
      savedLimits={caps.data.workspace}
      states={wsStates}
      totals={caps.data.totals}
      showStops
      saving={save.isPending}
      onSave={({ stops, limits }) => save.mutateAsync({ stops, workspace: limits })}
    />
  );
}

/** Agent › Uso: optional daily and monthly USD/token caps for one agent. */
export function AgentUsageCapsCard({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const caps = useAgentUsageCaps(orgId, agentId);
  const brain = useAgents(orgId).data?.find((a) => a.id === agentId)?.brain;
  const save = useSetAgentUsageCaps(orgId, agentId);
  const editable = can(org, "configure") && can(org, "view_usage");

  if (caps.isLoading) {
    return editable ? (
      <UsageCard icon="wallet" title={t("usageCaps.agentTitle")}>
        <ActivityIndicator />
      </UsageCard>
    ) : null;
  }
  if (!caps.data) return null;
  if (!caps.data.canEdit && caps.data.states.length === 0 && !caps.data.workspaceBlocking) return null;

  // An agent on a plan costs no dollars (ADR 0063 §5).
  const money = capsShowMoney(caps.data.money, usageShown(brain, 0).budget, caps.data.limits, caps.data.states);

  return (
    <UsageCapsCardBody
      title={t("usageCaps.agentTitle")}
      subtitle={t("usageCaps.agentSubtitle")}
      money={money}
      canEdit={caps.data.canEdit}
      stops={caps.data.stops}
      savedLimits={caps.data.limits}
      states={caps.data.states}
      totals={caps.data.totals}
      showStops={false}
      workspaceBlocking={caps.data.workspaceBlocking}
      saving={save.isPending}
      onSave={({ limits }) => save.mutateAsync(limits)}
    />
  );
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  totals: { gap: 2 },
  meters: { gap: 10 },
  meterRow: { gap: 4 },
  rowLine: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  field: { gap: 6 },
  input: { minHeight: 46, borderRadius: 13, paddingHorizontal: 14, paddingVertical: 10, ...fieldText("body") },
  start: { alignSelf: "flex-start", marginTop: 4 },
});
