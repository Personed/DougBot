import { type Issue, keys, type Message, useApi, useApprovals, useChannels, type WorkView } from "@talos/client";
import { workApproval } from "@talos/client/lib/approval-card";
import { managesAgent } from "@talos/client/lib/audience";
import { heldBack } from "@talos/client/lib/issues";
import {
  blockedText,
  type WorkTone,
  workChatLine,
  workIsOver,
  workLine,
  workPlanProgress,
} from "@talos/client/lib/long-work";
import { can } from "@talos/client/lib/permissions";
import { calmChat } from "@talos/client/lib/simple-mode";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { useOrg, useOrgMaybe } from "@/providers/org";
import { haptics, LineIcon, PixelOrbit, Text, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { chatHref } from "../links/logic";
import { useColors, useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { tapHaptic, useSurface } from "../shared/parts";
import { ApprovalInline } from "./cards";
import { RowPartContext, useCardTop } from "./look";
import { ProofLine } from "./ProofLine";
import { PlanSteps } from "./ReplyCard";

/** The conversation's list scrolls to one of its messages (false: it doesn't show it). */
export const JumpToMessageContext = createContext<((messageId: string) => boolean) | null>(null);

/** Loaded message IDs in the open conversation, so anchor cards never duplicate approvals already in the chat. */
export const SeenMessagesContext = createContext<ReadonlySet<string> | undefined>(undefined);

/** Redraws a live work's minutes every half minute. */
function useNow(live: boolean) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, [live]);
  return now;
}

/** Shared hooks and actions for a long work on mobile. */
function useWorkActions(work: WorkView, inUpdatesThread = false) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const meId = useMeId();
  const dir = useDirectory();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const live = work.status === "live" || work.status === "queued";
  const now = useNow(live);
  const agent = dir.agentById.get(work.agentId);
  const org = useOrgMaybe()?.org;
  const stop = useMutation({
    mutationFn: (runId: string) => api.agents.cancelRun(orgId, runId),
    onError: () => toast({ title: t("work.stopFailed"), icon: "info" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["org", orgId, "channel", work.channelId] }),
  });
  const ctx = {
    locale: i18n.language || "pt-BR",
    now,
    meId,
    agentName: agent?.name ?? "",
    nameOf: (id: string) => dir.memberById.get(id)?.name ?? null,
    agentNameOf: (id: string) => dir.anyAgent(id)?.name,
    canStop: managesAgent(agent) || agent?.ownerUserId === meId || work.requestedByUserId === meId,
    inUpdatesThread,
    // Calm chat (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04): no line but a failure.
    calm: calmChat(org),
  };
  return { t, meId, stop, ctx };
}

/** Where a work was asked (`homeThreadId` or main timeline), on its open question, report, or anchor. */
const originHref = (work: WorkView) =>
  chatHref(work.channelId, work.homeThreadId, work.question?.messageId ?? work.resultMessageId ?? work.anchorMessageId);

/** Legacy thread href when a work still has human replies inside its anchor thread. */
const threadHref = (work: WorkView) =>
  chatHref(work.channelId, work.threadId ?? work.anchorMessageId, work.question?.messageId);

/**
 * Calm chat's working line names the task its long work is on (ADR 0121 addendum 2026-12-11): "Trabalhando em Subir a
 * versão · há 6 min", then its #N and Parar, beside the dots. No message says it moved.
 */
export function CalmWorkTask({ work }: { work: WorkView }) {
  const c = useColors();
  const { t, stop, ctx } = useWorkActions(work);
  // The technical view's reading of the same work, for its clock, task and stop.
  const view = workChatLine(t, work, { ...ctx, calm: false });
  const title = work.title.trim();
  const [before = "", after = ""] = t("work.chat.doingTitled", { title: "\u0000" }).split("\u0000");
  const number = view.task?.number;
  return (
    <View style={styles.calmTask}>
      <Text variant="small" tone="muted" numberOfLines={1} style={styles.calmTaskText}>
        {title ? (
          <>
            {before}
            <Text variant="small" style={[styles.calmTaskTitle, { color: c.ink }]}>
              {title}
            </Text>
            {after}
          </>
        ) : (
          t("work.chat.doing")
        )}
        {view.meta ? ` · ${view.meta}` : ""}
      </Text>
      {number !== undefined && view.task && (
        <Action label={view.task.label} onPress={() => router.push(`/issues/${number}`)} />
      )}
      {view.stop && (
        <Action
          label={t("work.stop")}
          danger
          disabled={stop.isPending}
          onPress={() => stop.mutate(view.stop?.runId as string)}
        />
      )}
    </View>
  );
}

/** At most this many actions on an issue card's summary line. */
const MAX_ACTIONS = 3;

/** Full summary card used on the Task screen (`IssueWorkLine`). */
function Line({
  work,
  onOpenChat,
  below,
  inUpdatesThread,
}: {
  work: WorkView;
  onOpenChat?: () => void;
  below?: ReactNode;
  inUpdatesThread?: boolean;
}) {
  const c = useColors();
  const surface = useSurface();
  const cardTop = useCardTop();
  const inBody = useContext(RowPartContext) !== null;
  const { stop, ctx, t } = useWorkActions(work, inUpdatesThread);
  const view = workLine(t, work, ctx);
  const jump = useContext(JumpToMessageContext);
  const mark =
    view.tone === "done"
      ? { icon: "check" as const, color: c.ok }
      : view.tone === "failed"
        ? { icon: "x" as const, color: c.danger }
        : view.tone === "stopped"
          ? { icon: "pause" as const, color: c.muted }
          : { icon: "clock" as const, color: c.warn };
  const seeResult = (messageId: string) => {
    if (!jump?.(messageId)) router.push(chatHref(work.channelId, work.homeThreadId, messageId));
  };
  const all: { key: string; rank: number; node: ReactNode }[] = [];
  if (onOpenChat) {
    all.push({
      key: "chat",
      rank: 3,
      node: <Action key="chat" label={t("work.chat.seeInChat")} onPress={onOpenChat} />,
    });
  }
  if (view.task) {
    const number = view.task.number;
    all.push({
      key: "task",
      rank: 2,
      node: <Action key="task" label={view.task.label} onPress={() => router.push(`/issues/${number}`)} />,
    });
  }
  if (view.result) {
    const messageId = view.result.messageId;
    all.push({
      key: "result",
      rank: 1,
      node: <Action key="result" label={view.result.label} onPress={() => seeResult(messageId)} />,
    });
  }
  if (view.stop) {
    const runId = view.stop.runId;
    all.push({
      key: "stop",
      rank: 0,
      node: (
        <Action
          key="stop"
          label={t("work.stop")}
          danger
          disabled={stop.isPending}
          onPress={() => {
            haptics.firm();
            stop.mutate(runId);
          }}
        />
      ),
    });
  }
  const kept = new Set(
    [...all]
      .sort((a, b) => a.rank - b.rank)
      .slice(0, MAX_ACTIONS)
      .map((a) => a.key),
  );
  const actions = all.filter((a) => kept.has(a.key)).map((a) => a.node);
  return (
    <View
      style={[
        styles.line,
        inBody ? [styles.inBody, { backgroundColor: c.raised, borderColor: c.line2 }] : surface,
        cardTop,
      ]}
      accessibilityRole="summary"
    >
      <View style={styles.mark}>
        {view.tone === "working" ? (
          <LineIcon variant="small" size={12} mark>
            <PixelOrbit color="sky" size={12} />
          </LineIcon>
        ) : (
          <LineIcon variant="small" name={mark.icon} size={12} color={mark.color} />
        )}
      </View>
      <View style={styles.body}>
        <Text variant="small" tone="ink2">
          {view.text}
        </Text>
        {view.question ? (
          <Text variant="small" tone="ink" numberOfLines={2}>
            {view.question.text}
          </Text>
        ) : null}
        {view.update ? (
          <Text variant="small" tone="muted">
            {view.update}
          </Text>
        ) : null}
        {actions.length > 0 ? <View style={styles.actions}>{actions}</View> : null}
        {below}
      </View>
    </View>
  );
}

function Action({
  label,
  onPress,
  danger,
  disabled,
}: {
  label: string;
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  const c = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <Text variant="small" style={[styles.action, { color: disabled ? c.faint : danger ? c.danger : c.agent }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Under the agent's anchor message (ADR doug-0101): a quiet inline status row instead of a framed box, with
 * expandable steps, a discreet `#N` link to open the task, and zero duplicate approvals when the approval card
 * is already visible in the open conversation.
 */
export function MessageWorkLine({
  message,
  replyCount = 0,
  seenMessageIds,
}: {
  message: Message;
  replyCount?: number;
  seenMessageIds?: ReadonlySet<string>;
}) {
  const { thread } = useLocalSearchParams<{ thread?: string }>();
  const ctxSeen = useContext(SeenMessagesContext);
  const orgId = useOrgId();
  const qc = useQueryClient();
  const work = message.longWork;
  if (!work) return null;
  const threadId = work.threadId ?? work.anchorMessageId;
  const inside = thread === threadId;
  const hasUpdateReplies =
    inside &&
    Boolean(
      qc
        .getQueryData<Message[]>(keys.thread(orgId, work.channelId, threadId))
        ?.some((x) => (x.meta?.workUpdate as { id?: unknown } | undefined)?.id === work.id),
    );
  return (
    <>
      <AnchorWorkLine
        message={message}
        work={work}
        replyCount={inside ? 0 : replyCount}
        inUpdatesThread={hasUpdateReplies}
        onThread={inside ? undefined : () => router.push(threadHref(work))}
      />
      {!inside && <WorkApproval work={work} excludeMessageIds={seenMessageIds ?? ctxSeen} />}
    </>
  );
}

type MobileColors = ReturnType<typeof useColors>;

function toneMark(tone: WorkTone, c: MobileColors) {
  if (tone === "done") return { icon: "check" as const, color: c.muted };
  if (tone === "failed") return { icon: "x" as const, color: c.danger };
  if (tone === "stopped") return { icon: "pause" as const, color: c.muted };
  if (tone === "working") return { icon: "clock" as const, color: c.ink2 };
  return { icon: "clock" as const, color: c.warn };
}

/** Quiet inline status line under the agent's anchor message. */
function AnchorWorkLine({
  message,
  work,
  replyCount,
  onThread,
  inUpdatesThread,
}: {
  message: Message;
  work: WorkView;
  replyCount: number;
  onThread?: (() => void) | undefined;
  inUpdatesThread?: boolean;
}) {
  const c = useColors();
  const cardTop = useCardTop();
  const [open, setOpen] = useState(false);
  const { stop, ctx, t } = useWorkActions(work, inUpdatesThread);
  const jump = useContext(JumpToMessageContext);
  const view = workChatLine(t, work, ctx);
  const over = workIsOver(work);
  const showLegacyReplies = !ctx.calm && replyCount > 0 && Boolean(onThread);
  const seeResult = (messageId: string) => {
    if (!jump?.(messageId)) router.push(chatHref(work.channelId, work.homeThreadId, messageId));
  };
  if (!view) return null;
  const mark = toneMark(view.tone, c);

  return (
    <View style={[styles.chatWrap, cardTop]} accessibilityRole="summary">
      <View style={styles.chatRow}>
        <View style={styles.chatHead}>
          {view.tone === "working" ? (
            <LineIcon variant="small" size={12} mark>
              <PixelOrbit color="sky" size={12} />
            </LineIcon>
          ) : (
            <LineIcon variant="small" name={mark.icon} size={12} color={mark.color} />
          )}
          <Text
            variant="caption"
            tone={view.tone === "working" || view.tone === "waiting" ? "ink2" : "muted"}
            style={styles.chatText}
          >
            {view.text}
          </Text>
          {view.meta ? (
            <Text variant="caption" tone="muted" style={styles.nowrap}>
              {view.meta}
            </Text>
          ) : null}
        </View>
        {view.stepsLabel && work.plan.length > 0 ? (
          <Pressable
            onPress={() => setOpen((v) => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            hitSlop={{ top: 14, bottom: 14, left: 6, right: 6 }}
            style={({ pressed }) => [styles.chatActBtn, pressed && styles.pressed]}
          >
            <Text variant="caption" tone="muted" style={styles.chatActText}>
              {view.stepsLabel}
            </Text>
            <LineIcon name={open ? "chev" : "right"} size={12} color={c.muted} variant="small" />
          </Pressable>
        ) : null}
        {view.task ? (
          <Pressable
            onPress={() => router.push(`/issues/${view.task?.number}`)}
            accessibilityRole="button"
            accessibilityLabel={view.task.ariaLabel}
            hitSlop={{ top: 14, bottom: 14, left: 6, right: 6 }}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Text variant="caption" tone="muted" style={styles.chatActText}>
              {view.task.label}
            </Text>
          </Pressable>
        ) : null}
        {showLegacyReplies && onThread ? (
          <Pressable
            onPress={onThread}
            accessibilityRole="button"
            hitSlop={{ top: 14, bottom: 14, left: 6, right: 6 }}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Text variant="caption" tone="muted" style={styles.chatActText}>
              {t("threads.line.replies", { count: replyCount })}
            </Text>
          </Pressable>
        ) : null}
        {view.stop ? (
          <Pressable
            onPress={() => {
              haptics.firm();
              stop.mutate(view.stop?.runId as string);
            }}
            disabled={stop.isPending}
            accessibilityRole="button"
            hitSlop={{ top: 14, bottom: 14, left: 6, right: 6 }}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Text variant="caption" style={[styles.chatActText, { color: stop.isPending ? c.faint : c.danger }]}>
              {t("work.stop")}
            </Text>
          </Pressable>
        ) : null}
        {view.result ? (
          <Pressable
            onPress={() => seeResult(view.result?.messageId as string)}
            accessibilityRole="button"
            hitSlop={{ top: 14, bottom: 14, left: 6, right: 6 }}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Text variant="caption" tone="ink2" style={[styles.chatActText, styles.bold]}>
              {view.result.label}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {over ? <ProofLine message={message} /> : null}
      {open && work.plan.length > 0 ? (
        <View style={[styles.chatSteps, { borderTopColor: c.line }]}>
          <PlanSteps plan={work.plan} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Fallback inline approval under the anchor only when its approval message is not already rendered in the open
 * conversation.
 */
function WorkApproval({ work, excludeMessageIds }: { work: WorkView; excludeMessageIds?: ReadonlySet<string> }) {
  const approvals = useApprovals(useOrgId());
  const [shownId, setShownId] = useState<string | null>(null);
  const approval = workApproval(approvals.data, work.runId, shownId, undefined, excludeMessageIds);
  if (approval && approval.id !== shownId) setShownId(approval.id);
  if (!approval?.messageId) return null;
  return <ApprovalInline approvalId={approval.id} messageId={approval.messageId} />;
}

function stripPriority(work: WorkView, meId: string | null): number {
  if (work.state === "waiting_approval" || work.state === "waiting_input") {
    const target =
      (work.state === "waiting_input" ? work.question?.requestedForUserId : null) ?? work.requestedByUserId;
    return meId && target === meId ? 0 : 1;
  }
  if (work.state === "working") return 2;
  return 3;
}

/** Compact strip above the mobile composer while agents work on long tasks in this conversation (ADR doug-0101). */
export function ActiveWorkStrip({
  works,
  onJump,
}: {
  works: readonly WorkView[];
  onJump?: (messageId: string) => void;
}) {
  const meId = useMeId();
  const org = useOrgMaybe()?.org;
  const [expanded, setExpanded] = useState(false);
  // Calm chat (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04): no bar over the composer, the
  // dots in the timeline say an agent is at work and its name in the header opens what it does and its stop.
  if (calmChat(org)) return null;
  const active = works.filter((w) => !workIsOver(w)).sort((a, b) => stripPriority(a, meId) - stripPriority(b, meId));
  if (active.length === 0) return null;
  const shown = expanded ? active : active.slice(0, 1);
  return (
    <View style={styles.stripList}>
      {shown.map((w, idx) => (
        <ActiveWorkStripRow
          key={w.id}
          work={w}
          onJump={onJump}
          extraCount={idx === 0 ? active.length - 1 : 0}
          onToggle={() => setExpanded((v) => !v)}
        />
      ))}
    </View>
  );
}

function ActiveWorkStripRow({
  work,
  onJump,
  extraCount,
  onToggle,
}: {
  work: WorkView;
  onJump?: (messageId: string) => void;
  extraCount: number;
  onToggle: () => void;
}) {
  const c = useColors();
  const { stop, ctx, t } = useWorkActions(work);
  const view = workChatLine(t, work, ctx);
  if (!view) return null;
  const mark = toneMark(view.tone, c);
  return (
    <View style={[styles.stripRow, { backgroundColor: c.raised, borderColor: c.line2 }]}>
      <Pressable
        onPress={() => view.jumpMessageId && onJump?.(view.jumpMessageId)}
        accessibilityRole="button"
        style={({ pressed }) => [styles.stripMain, pressed && styles.pressed]}
      >
        {view.tone === "working" ? (
          <LineIcon variant="small" size={12} mark>
            <PixelOrbit color="sky" size={12} />
          </LineIcon>
        ) : (
          <LineIcon variant="small" name={mark.icon} size={12} color={mark.color} />
        )}
        {ctx.agentName ? (
          <Text variant="caption" tone="ink" style={styles.bold} numberOfLines={1}>
            {ctx.agentName}
          </Text>
        ) : null}
        <Text variant="caption" tone="ink2" style={styles.grow} numberOfLines={1}>
          {view.strip}
        </Text>
        {view.meta ? (
          <Text variant="caption" tone="muted" numberOfLines={1}>
            {view.meta}
          </Text>
        ) : null}
      </Pressable>
      <View style={styles.stripActs}>
        {view.task ? (
          <Pressable
            onPress={() => router.push(`/issues/${view.task?.number}`)}
            accessibilityRole="button"
            accessibilityLabel={view.task.ariaLabel}
            hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Text variant="caption" tone="muted" style={styles.bold}>
              {view.task.label}
            </Text>
          </Pressable>
        ) : null}
        {view.stop ? (
          <Pressable
            onPress={() => {
              haptics.firm();
              stop.mutate(view.stop?.runId as string);
            }}
            disabled={stop.isPending}
            accessibilityRole="button"
            hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Text variant="caption" style={[styles.bold, { color: stop.isPending ? c.faint : c.danger }]}>
              {t("work.stop")}
            </Text>
          </Pressable>
        ) : null}
        {extraCount > 0 ? (
          <Pressable
            onPress={onToggle}
            accessibilityRole="button"
            hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
            style={({ pressed }) => pressed && styles.pressed}
          >
            <Text variant="caption" tone="muted" style={styles.bold}>
              {t("work.chat.stripMore", { count: extraCount })}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/** On a task's screen: the work's line and the agent's plan. */
export function IssueWorkLine({ issue, style }: { issue: Issue; style?: StyleProp<ViewStyle> }) {
  const { t } = useTranslation();
  const c = useColors();
  const work = issue.backgroundWork;
  const blocked = blockedText(t, issue.blocked);
  if (!work && !blocked) return null;
  const progress = work ? workPlanProgress(work) : null;
  return (
    <View style={[styles.block, style]}>
      {blocked ? (
        <Text variant="small" style={[styles.blocked, { backgroundColor: c.warnSoft, color: c.warn }]}>
          {blocked}
        </Text>
      ) : null}
      {work ? (
        <Line
          work={work}
          onOpenChat={() => router.push(originHref(work))}
          below={
            progress ? (
              <View style={styles.plan}>
                <Text variant="caption" tone="faint" style={styles.bold}>
                  {t("work.plan")} · {t("work.planProgress", progress)}
                </Text>
                {work.plan.map((p) => (
                  <View key={p.id} style={styles.step}>
                    <LineIcon
                      name={p.state === "done" ? "check" : p.state === "doing" ? "bolt" : "circle"}
                      size={15}
                      color={p.state === "done" ? c.ok : p.state === "doing" ? c.agent : c.faint}
                      variant="small"
                    />
                    <Text variant="small" tone={p.state === "todo" ? "muted" : "ink2"} style={styles.grow}>
                      {p.text}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null
          }
        />
      ) : null}
    </View>
  );
}

/**
 * Mostrar para todos, for the task's "…" menu: a card a DM or a private channel holds back, for who may show it to the
 * whole workspace (who asked for the work, its creator, an admin). Null when it isn't held back or isn't yours to show.
 */
export function useShareWork(issue: Issue): { share: () => void; pending: boolean } | null {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const meId = useMeId();
  const admin = can(useOrg().org, "manage_agents");
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const channels = useChannels(orgId);
  const share = useMutation({
    mutationFn: () => api.issues.share(orgId, issue.id),
    onSuccess: () => {
      toast({ title: t("work.shared"), icon: "check" });
      void qc.invalidateQueries({ queryKey: ["org", orgId, "issues"] });
    },
    onError: () => toast({ title: t("work.shareFailed"), icon: "info" }),
  });
  const work = issue.backgroundWork;
  const mayShare =
    !work ||
    work.requestedByUserId === meId ||
    (issue.createdBy.type === "person" && issue.createdBy.id === meId) ||
    admin;
  if (!heldBack(issue, channels.data) || !mayShare) return null;
  return {
    share: () => {
      tapHaptic();
      share.mutate();
    },
    pending: share.isPending,
  };
}

const styles = StyleSheet.create({
  calmTask: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1, minWidth: 0 },
  calmTaskText: { flexShrink: 1 },
  calmTaskTitle: { fontWeight: "600" },
  line: {
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 20,
    borderBottomLeftRadius: 6,
  },
  inBody: {
    borderWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    borderBottomRightRadius: 14,
    borderBottomLeftRadius: 6,
  },
  mark: { width: 16, alignItems: "center" },
  body: { flex: 1, minWidth: 0, gap: 4 },
  actions: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 4, marginTop: 4 },
  action: { fontWeight: "600" },
  pressed: { opacity: 0.6 },
  block: { gap: 12 },
  blocked: {
    alignSelf: "flex-start",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: "hidden",
    fontWeight: "600",
  },
  plan: { gap: 6, marginTop: 8 },
  step: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  chatWrap: { gap: 6 },
  chatRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4 },
  chatHead: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 },
  chatText: { flexShrink: 1 },
  nowrap: { flexShrink: 0 },
  chatActBtn: { flexDirection: "row", alignItems: "center", gap: 2 },
  chatActText: { fontWeight: "500" },
  chatSteps: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8 },
  stripList: { gap: 6, marginBottom: 8 },
  stripRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  stripMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 },
  stripActs: { flexDirection: "row", alignItems: "center", gap: 12 },
});
