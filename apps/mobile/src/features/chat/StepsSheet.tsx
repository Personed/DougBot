import { type Approval, type LiveRun, useApprovals } from "@talos/client";
import { approvalForCall, asOfNow } from "@talos/client/lib/approval-card";
import { simpleScreens } from "@talos/client/lib/simple-mode";
import { formatDuration, toolItemsLive, toolPhrase } from "@talos/client/lib/work";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text as RNText, StyleSheet, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { useOrg } from "@/providers/org";
import { Button, Segmented, Sheet, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { AgentFace } from "../shared/Face";
import { useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { type PlanStep, planTimeline, stepsTimeline, type TimelineStep } from "./steps-timeline";
import { TurnTools } from "./ToolCalls";
import { turnItems } from "./turn";

type Tab = "now" | "files";

/**
 * A working agent's steps, opened from the working line's "ver" (rule 12 of the redesign, the `passos` mockup): what
 * it was asked and since when, then Agora (its steps in plain words on a timeline: done, now, next), Tela (its screen)
 * and Arquivos (where what it makes lands), and Parar and Dar uma ideia. Its steps stay backstage until someone asks.
 */
export function StepsSheet({
  run,
  agentId,
  agentName,
  open,
  onClose,
  about,
  onStop,
  onIdea,
  plan,
}: {
  run: LiveRun | undefined;
  agentId: string;
  agentName: string;
  open: boolean;
  /** A long work's plan (the server's `work.steps`): the timeline draws it, done, now and next, with details. */
  plan?: readonly PlanStep[] | null;
  onClose: () => void;
  /** What it was asked, as the line's stop menu says it. */
  about?: string | undefined;
  /** "Parar": the person may stop this run. */
  onStop?: (() => void) | undefined;
  /** "Dar uma ideia": the field takes the focus, and what is sent reaches the run while it works (ADR 0029). */
  onIdea?: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const [tab, setTab] = useState<Tab>("now");
  const { org } = useOrg();
  const dir = useDirectory();
  const { data: approvals } = useApprovals(org?.id ?? "");
  // Simple screens (doug-0046): the steps in words alone (`toolPhrase`), no tool name, nothing a call ran or got.
  const simple = !org || simpleScreens(org);
  // A long work's own plan when it has one (the agent's steps with what each found); a run's calls otherwise.
  const linked = new Map<string, Approval>();
  const liveCalls = new Map((run?.work ?? []).flatMap((w) => (w.kind === "call" ? [[w.id, w] as const] : [])));
  const calls = run
    ? stepsTimeline(
        toolItemsLive(run.work ?? [], run.status === "failed", false),
        (line) => toolPhrase(t, line, i18n.language || "pt-BR", true),
        (line) => {
          const approval = approvalForCall(approvals, run.runId, liveCalls.get(line.key));
          if (approval) linked.set(line.key, asOfNow(approval));
          return [
            t(`places.run.callState.${line.refusal ? "refused" : line.state}`),
            line.ms === null ? null : formatDuration(t, line.ms),
          ]
            .filter(Boolean)
            .join(" · ");
        },
      )
    : [];
  const steps = plan?.length ? planTimeline(plan) : calls;
  const since = run?.startedAt ?? run?.workingSince;
  const minutes = since ? Math.max(0, Math.floor((Date.now() - since) / 60_000)) : null;
  const when =
    run?.status === "waiting_approval"
      ? t("places.run.callState.waiting")
      : minutes === null
        ? agentName
        : minutes < 1
          ? t("mobile.vidro.chat.startedNow", { name: agentName })
          : t("mobile.vidro.chat.startedAgo", { name: agentName, count: minutes });
  const close = (then?: () => void) => {
    onClose();
    if (then) setTimeout(then, 0);
  };
  const openApproval = (id: string) => close(() => router.push({ pathname: "/approval/[id]", params: { id } }));
  return (
    <Sheet open={open && Boolean(run)} onClose={onClose}>
      <View style={styles.sheet}>
        <View style={styles.head}>
          <AgentFace agentId={agentId} size={40} live={false} />
          <View style={styles.headWords}>
            <RNText numberOfLines={2} style={[styles.title, { color: ink.ink }]}>
              {about || t("mobile.vidro.chat.stepsTitle")}
            </RNText>
            <RNText numberOfLines={1} style={[styles.sub, { color: ink.ink3 }]}>
              {when}
            </RNText>
          </View>
        </View>
        <Segmented
          wide
          value={tab}
          onChange={(v) => setTab(v as Tab)}
          items={[
            { key: "now", label: t("mobile.vidro.chat.tabNow") },
            { key: "files", label: t("mobile.vidro.chat.tabFiles") },
          ]}
        />
        {tab === "now" && simple ? (
          <Timeline steps={steps} />
        ) : tab === "now" && run ? (
          // Technical screens keep the reply's own block, already open (doug-0046: the steps one tap behind the line).
          <TurnTools
            open
            items={turnItems(run)}
            agentName={agentName}
            color={agentLook(dir.agentById.get(agentId)).color}
          />
        ) : (
          <GlassCard radius={20} style={styles.panel}>
            <RNText style={[styles.panelWords, { color: ink.ink2 }]}>{t("mobile.vidro.chat.filesText")}</RNText>
            <Button
              variant="secondary"
              size="sm"
              label={t("mobile.vidro.chat.filesOpen")}
              onPress={() => close(() => router.push("/drive"))}
            />
          </GlassCard>
        )}
        {tab === "now"
          ? calls.map((call) => {
              const approval = linked.get(call.key);
              if (!approval) return null;
              return (
                <View key={call.key} style={styles.panel}>
                  <RNText style={[styles.panelWords, { color: ink.ink2 }]}>{call.label}</RNText>
                  <RNText accessibilityLiveRegion="polite" style={[styles.stepHint, { color: ink.ink3 }]}>
                    {approval.status === "pending"
                      ? t("places.run.callState.waiting")
                      : t(`approvals.status.${approval.status}`)}
                  </RNText>
                  <Button
                    variant="secondary"
                    size="sm"
                    label={t("approval.seeRequest")}
                    onPress={() => openApproval(approval.id)}
                  />
                </View>
              );
            })
          : null}
        {onStop || onIdea ? (
          <View style={styles.actions}>
            {onStop ? (
              <View style={styles.action}>
                <Button variant="secondary" wide label={t("mobile.vidro.chat.stop")} onPress={() => close(onStop)} />
              </View>
            ) : null}
            {onIdea ? (
              <View style={styles.action}>
                <Button variant="secondary" wide label={t("mobile.vidro.chat.idea")} onPress={() => close(onIdea)} />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </Sheet>
  );
}

/** The steps on a line (`.tl`): a lime rule fading down, a dot per step (done ✓, now lit, next hollow). */
const Timeline = memo(function Timeline({ steps }: { steps: TimelineStep[] }) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const dark = scheme === "dark";
  const lime = dark ? "#D97706" : "#d8a100";
  return (
    <View style={styles.timeline}>
      {steps.map((s, i) => (
        <View key={s.key} style={styles.step}>
          <View style={styles.rail}>
            {i < steps.length - 1 ? (
              <View style={[styles.rule, { backgroundColor: s.state === "done" ? lime : ink.hair }]} />
            ) : null}
            <View
              style={[
                styles.dot,
                s.state === "done"
                  ? {
                      backgroundColor: dark ? "#2a2208" : "#ECFCD0",
                      borderColor: dark ? "rgba(217, 119, 6, 0.4)" : "transparent",
                    }
                  : s.state === "now"
                    ? { backgroundColor: dark ? "#111111" : "#FFFFFF", borderColor: lime, borderWidth: 1.5 }
                    : { backgroundColor: dark ? "#111111" : "#FFFFFF", borderColor: ink.hair },
              ]}
            >
              {s.state === "done" ? (
                <RNText style={[styles.check, { color: dark ? "#D97706" : "#92400e" }]}>✓</RNText>
              ) : s.state === "now" ? (
                <View style={[styles.nowDot, { backgroundColor: lime }]} />
              ) : null}
            </View>
          </View>
          <View style={styles.stepWords}>
            <RNText style={[styles.stepTitle, { color: s.state === "next" ? ink.ink3 : ink.ink }]}>{s.label}</RNText>
            {s.hint ? <RNText style={[styles.stepHint, { color: ink.ink3 }]}>{s.hint}</RNText> : null}
          </View>
        </View>
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  sheet: { gap: 14, paddingBottom: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  headWords: { flex: 1, minWidth: 0 },
  title: { fontFamily: DB_FONTES.titulo800, fontSize: 18, lineHeight: 23, letterSpacing: -0.4 },
  sub: { fontFamily: DB_FONTES.texto400, fontSize: 12.5, lineHeight: 17 },
  timeline: { paddingTop: 2 },
  step: { flexDirection: "row", gap: 12, minHeight: 44 },
  rail: { width: 22, alignItems: "center" },
  rule: { position: "absolute", top: 22, bottom: -4, width: 1.5 },
  dot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
  },
  nowDot: { width: 8, height: 8, borderRadius: 4 },
  check: { fontSize: 10, fontWeight: "700", lineHeight: 12 },
  stepWords: { flex: 1, minWidth: 0, paddingBottom: 10 },
  stepTitle: { fontFamily: DB_FONTES.texto500, fontSize: 15, lineHeight: 20 },
  stepHint: { fontFamily: DB_FONTES.texto400, fontSize: 12.5, lineHeight: 17 },
  panel: { padding: 16, gap: 12 },
  panelWords: { fontFamily: DB_FONTES.texto400, fontSize: 14, lineHeight: 20 },
  actions: { flexDirection: "row", gap: 8 },
  action: { flex: 1 },
});
