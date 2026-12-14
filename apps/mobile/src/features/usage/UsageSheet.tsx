import { useAiAccounts, useAiLimits, usePlanUsage } from "@talos/client";
import { namesText, upperFirst } from "@talos/client/lib/format";
import {
  accountName,
  accountOwner,
  accountShares,
  groupUsageAccounts,
  planMeterText,
  servesText,
} from "@talos/client/lib/plan-usage";
import { planName } from "@talos/client/lib/plans";
import {
  modelQuota,
  PLAN_ALMOST,
  planLevel,
  planLine,
  planState,
  planWindowSections,
  planWindows,
} from "@talos/ui/plan-state";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, ProviderLogo, SheetScreen, Text } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { GlassMenu, GlassMenuRow } from "@/ui/GlassMenu";
import { router } from "@/ui/navigation";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory } from "../shared/hooks";
import { goBack } from "../shared/parts";
import { Meter, PlanModels, Tag, usePlanTone } from "./parts";
import { coverOf, shareFact, tightestAccount } from "./sheet-logic";

/** The face beside an agent's name in "Quem está usando agora". */
const FACE = 28;

/** Closes the sheet, then opens what was asked over the screen behind it (as the settings sheet does). */
const leave = (href: string) => {
  goBack();
  setTimeout(() => router.push(href as never), 0);
};

/**
 * The usage ring's sheet (the owner's pass of 4 December 2026, docs/adr/doug-0045-simple-mode.md): a glance before
 * the page of settings. The account closest to its limit, whose it is, where it stands in words ("No limite até
 * 21:54. Claude 2 está cobrindo.") and its windows as bars in the brand's colors with when each renews; who is using
 * it now, each face with its part of the window, never tokens; the other accounts one short line each; "Ver tudo"
 * opens IA e uso. Half the screen at first (the system's sheet), all of it pulled up.
 */
export function UsageSheet() {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const c = useColors();
  const dir = useDirectory();
  const toneOf = usePlanTone();
  const usage = usePlanUsage(orgId);
  const mine = useAiAccounts(orgId);
  const alerts = useAiLimits(orgId).data?.alerts ?? [];
  const text = planMeterText(t, i18n.language);
  const accounts = usage.data ? groupUsageAccounts(usage.data.accounts, mine.data) : [];
  const now = Date.now();
  const tight = tightestAccount(accounts, now);
  // The sheet's one way on, its whole width (ui-polish rule 23).
  const seeAll = (
    <Button variant="secondary" wide label={t("mobile.usageSheet.seeAll")} onPress={() => leave("/usage")} />
  );
  if (!tight?.usage)
    return (
      <SheetScreen>
        {usage.isLoading ? <ActivityIndicator color={c.muted} /> : null}
        {seeAll}
      </SheetScreen>
    );
  const state = planState(tight.usage, now);
  const cover = coverOf(tight, mine.data?.accounts ?? [], alerts, now);
  // Where it stands in its level's tone, then who answers for it in plain ink: each a sentence of its own.
  const sentence = (s: string) => (/[.!?…]$/u.test(s) ? s : `${s}.`);
  const where = state.state === "limited" ? text.limited(state.until) : state.state === "almost" ? text.almost : null;
  const covered = [
    cover.standIn ? t("mobile.usageSheet.covering", { name: cover.standIn }) : null,
    cover.stopped.length > 0
      ? t("aiLimit.stopped", { count: cover.stopped.length, names: namesText(t, cover.stopped, 2) })
      : null,
  ]
    .filter((s): s is string => Boolean(s))
    .map(sentence)
    .join(" ");
  const statusTone = toneOf(planLevel(state.used, state.state === "limited"));
  const whose = [accountOwner(t, tight), servesText(t, tight)].filter(Boolean).join(" · ");
  const shares = accountShares(tight, now);
  const window = shares.window ? text.short(shares.window) : null;
  const others = accounts.filter((a) => a.key !== tight.key);
  return (
    <SheetScreen>
      <GlassCard radius={22} style={styles.card}>
        <View style={styles.head}>
          <ProviderLogo id={tight.provider ?? tight.kind} size="sm" />
          <View style={styles.name}>
            <Text variant="title" tone="ink" accessibilityRole="header">
              {accountName(t, tight)}
            </Text>
            {tight.plan ? <Tag text={planName(tight.plan)} color={c.muted} /> : null}
          </View>
        </View>
        {whose ? (
          <Text variant="small" tone="muted">
            {upperFirst(whose, i18n.language)}
          </Text>
        ) : null}
        {where ? (
          <Text variant="subhead" style={[styles.bold, { color: statusTone }]}>
            {sentence(where)}
          </Text>
        ) : null}
        {covered ? (
          <Text variant="subhead" tone="ink2">
            {covered}
          </Text>
        ) : null}
        {(() => {
          const windows = planWindows(tight.usage, now);
          const sections = planWindowSections(windows);
          const items = sections ?? windows.map((w) => ({ w, group: null as string | null, first: false }));
          return items.map(({ w, group, first }, i) => {
            const level = planLevel(w.used);
            const tone = toneOf(level);
            const quota = modelQuota(w);
            const label = sections && quota ? text.window({ kind: quota.kind }) : text.window(w);
            const groupHeading = sections && first ? text.group?.(group) : null;
            return (
              <View key={`${w.kind}:${w.label ?? i}`} style={styles.window}>
                {groupHeading ? (
                  <Text variant="caption" tone="muted" style={styles.bold}>
                    {groupHeading}
                  </Text>
                ) : null}
                <View style={styles.windowLine}>
                  <Text variant="subhead" tone="ink" style={styles.grow}>
                    {label}
                  </Text>
                  <Text
                    variant="subhead"
                    style={[styles.tabular, styles.bold, { color: level === "ok" ? c.ink : tone }]}
                  >
                    {`${w.used}%`}
                  </Text>
                </View>
                <Meter value={w.used} label={label} mark={PLAN_ALMOST} color={tone} />
                {w.resetsAt ? (
                  <Text variant="caption" tone="muted">
                    {text.resets(w.resetsAt)}
                  </Text>
                ) : null}
              </View>
            );
          });
        })()}
        <PlanModels usage={tight.usage} provider={tight.provider} />
      </GlassCard>
      {shares.shown.length > 0 ? (
        <View style={styles.section}>
          <Text variant="eyebrow">{t("mobile.usageSheet.usingNow")}</Text>
          <GlassMenu>
            {shares.shown.map((a) => {
              const fact = shareFact(t, i18n.language, window, a);
              return (
                <GlassMenuRow
                  key={a.agentId}
                  leading={<AgentFace agentId={a.agentId} size={FACE} live={false} />}
                  label={dir.agentById.get(a.agentId)?.name ?? a.name}
                  strong
                  {...(fact ? { value: fact } : {})}
                  onPress={() => leave(`/agent-usage/${a.agentId}`)}
                />
              );
            })}
          </GlassMenu>
        </View>
      ) : null}
      {others.length > 0 ? (
        <View style={styles.section}>
          <Text variant="eyebrow">{t("mobile.usageSheet.others")}</Text>
          <GlassMenu>
            {others.map((a) => {
              const line = a.usage ? planLine(a.usage, text, now) : null;
              const sub = [
                a.plan ? planName(a.plan) : null,
                line?.top ? `${text.short(line.top)} ${line.top.used}%` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <GlassMenuRow
                  key={a.key}
                  leading={<ProviderLogo id={a.provider ?? a.kind} size="sm" off={a.signedOut} />}
                  label={accountName(t, a)}
                  strong
                  {...(sub ? { sub } : {})}
                  onPress={() => leave("/usage")}
                />
              );
            })}
          </GlassMenu>
        </View>
      ) : null}
      {seeAll}
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 12 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  // The name wraps rather than losing its end, the plan's tag after it.
  name: { flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4 },
  bold: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  grow: { flex: 1 },
  window: { gap: 6 },
  windowLine: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  section: { gap: 8 },
});
