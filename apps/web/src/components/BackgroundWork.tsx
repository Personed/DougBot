import { type Issue, keys, type Message, useApprovals, useChannels, useMembers, type WorkView } from "@talos/client";
import { approvalCardItems, asOfNow, cardDeadline, workApproval } from "@talos/client/lib/approval-card";
import { managesAgent } from "@talos/client/lib/audience";
import { heldBack } from "@talos/client/lib/issues";
import {
  type WorkChatLineView,
  workChatLine,
  workIsOver,
  workLine,
  workLineText,
  workPlanProgress,
} from "@talos/client/lib/long-work";
import { can } from "@talos/client/lib/permissions";
import { calmChat } from "@talos/client/lib/simple-mode";
import { Icon, Spinner, WorkLine, WorkLineAction, WorkPlan } from "@talos/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useChannelActions } from "@/components/channel-actions";
import { useInPlace } from "@/components/InPlace";
import { useNow } from "@/components/missions/mission-panel";
import { useOrg } from "@/components/org-context";
import { ProofLine } from "@/components/ProofLine";
import { SeenMessagesContext } from "@/components/seen-messages-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { useExpired } from "./RequestCard";

export { SeenMessagesContext };

const LazyApprovalAsk = lazy(() => import("@/components/ApprovalAsk").then((m) => ({ default: m.ApprovalAsk })));
const LazyApprovalGroupAsk = lazy(() =>
  import("@/components/ApprovalAsk").then((m) => ({ default: m.ApprovalGroupAsk })),
);

/** Hook resolving i18n, relative timer ticks, permissions, and stop action for a long work. */
function useWorkActions(work: WorkView, inUpdatesThread = false) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const live = work.status === "live" || work.status === "queued";
  const now = new Date(useNow(live, 30_000));
  const agent = dir.agentById.get(work.agentId);
  const canStop = managesAgent(agent) || agent?.ownerUserId === me.user.id || work.requestedByUserId === me.user.id;
  const stop = useMutation({
    mutationFn: (runId: string) => api.agents.cancelRun(org.id, runId),
    onError: () => toast.show(t("work.stopFailed"), "error"),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["org", org.id, "channel", work.channelId] }),
  });
  const ctx = {
    locale: i18n.language,
    now,
    meId: me.user.id,
    agentName: agent?.name ?? t("channel.unknownAgent"),
    nameOf: (id: string) => dir.memberById.get(id)?.name ?? null,
    agentNameOf: (id: string) => dir.anyAgent(id)?.name,
    canStop,
    inUpdatesThread,
    // Calm chat (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04): no line but a failure.
    calm: calmChat(org),
  };
  return { t, org, agent, stop, ctx };
}

/** Open the task dialog in place when inside a conversation, falling back to full-page task route. */
function useOpenTask(work: WorkView) {
  const { org } = useOrg();
  const inPlace = useInPlace();
  const navigate = useNavigate();
  return () => {
    if (!work.issue) return;
    if (inPlace) {
      inPlace.issue(work.issue.number);
      return;
    }
    void navigate({
      to: "/org/$orgId/issues/$number",
      params: { orgId: org.id, number: String(work.issue.number) },
    });
  };
}

/**
 * Quiet inline status line under a long work's anchor (ADR doug-0101): no framed background box, discreet `#N`
 * opening the task dialog in place, legacy thread fallback only when people actually replied there, and zero duplicate
 * approval cards when the approval already lives in the open conversation.
 */
export function MessageWorkLine({
  message,
  replyCount = 0,
  inThread,
  seenMessageIds,
}: {
  message: Message;
  replyCount?: number;
  inThread?: boolean;
  seenMessageIds?: ReadonlySet<string>;
}) {
  const ctxSeen = useContext(SeenMessagesContext);
  const work = message.longWork;
  if (!work) return null;
  return (
    <>
      <AnchorWorkLine message={message} work={work} replyCount={replyCount} inThread={Boolean(inThread)} />
      {!inThread && <WorkApproval work={work} excludeMessageIds={seenMessageIds ?? ctxSeen} />}
    </>
  );
}

/**
 * Fallback inline approval under the anchor only when the approval card is not already loaded in the open
 * conversation (e.g. legacy works created inside the anchor thread).
 */
function WorkApproval({ work, excludeMessageIds }: { work: WorkView; excludeMessageIds?: ReadonlySet<string> }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const approvals = useApprovals(org.id);
  const people = useMembers(org.id).data;
  const [shownId, setShownId] = useState<string | null>(null);
  const approval = workApproval(approvals.data, work.runId, shownId, undefined, excludeMessageIds);
  if (approval && approval.id !== shownId) setShownId(approval.id);
  const items = approval?.messageId ? approvalCardItems(approvals.data, approval.messageId, approval) : [];
  useExpired(cardDeadline(items));
  if (!approval) return null;
  const members = new Map((people ?? []).map((m) => [m.userId, m]));
  const agent = dir.anyAgent(approval.agentId);
  if (items.length > 1)
    return (
      <Suspense fallback={null}>
        <LazyApprovalGroupAsk items={items.map((a) => asOfNow(a))} agent={agent} members={members} />
      </Suspense>
    );
  return (
    <Suspense fallback={null}>
      <LazyApprovalAsk approval={approval} agent={agent} members={members} />
    </Suspense>
  );
}

/** Status icon matching the work tone without extra noise. */
function WorkToneMark({ tone }: { tone: WorkChatLineView["tone"] }) {
  if (tone === "working") return <Spinner size={12} />;
  const icon = tone === "done" ? "check" : tone === "failed" ? "close" : tone === "stopped" ? "pause" : "clock";
  return <Icon name={icon} size={14} />;
}

/** Quiet single-row status meta under the agent's anchor message. */
function AnchorWorkLine({
  message,
  work,
  replyCount,
  inThread,
}: {
  message: Message;
  work: WorkView;
  replyCount: number;
  inThread: boolean;
}) {
  const { org } = useOrg();
  const qc = useQueryClient();
  const actions = useChannelActions();
  const [open, setOpen] = useState(false);
  const panelThreadId = work.threadId ?? work.anchorMessageId;
  const hasUpdateReplies =
    inThread &&
    Boolean(
      qc
        .getQueryData<Message[]>(keys.thread(org.id, work.channelId, panelThreadId))
        ?.some((x) => (x.meta?.workUpdate as { id?: unknown } | undefined)?.id === work.id),
    );
  const { t, stop, ctx } = useWorkActions(work, hasUpdateReplies);
  const openTask = useOpenTask(work);
  const view = workChatLine(t, work, ctx);
  const over = workIsOver(work);
  const showLegacyReplies = !ctx.calm && !inThread && replyCount > 0 && Boolean(actions?.openThread && panelThreadId);
  if (!view) return null;

  // The mark has its own column: the words, the actions and what opens under them start on one edge, wrapped or not.
  return (
    <div className={`work-chat-line work-chat-line--${view.tone}`} role="status">
      <span className="work-chat-line__mark" aria-hidden="true">
        <WorkToneMark tone={view.tone} />
      </span>
      <div className="work-chat-line__body">
        <span className="work-chat-line__head">
          <span className="work-chat-line__text">{view.text}</span>
          {view.meta ? <span className="work-chat-line__meta">{view.meta}</span> : null}
        </span>
        <span className="work-chat-line__acts">
          {view.stepsLabel && work.plan.length > 0 && (
            <button
              type="button"
              className="work-chat-line__act"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              <span>{view.stepsLabel}</span>
              <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
            </button>
          )}
          {view.task && (
            <button type="button" className="work-chat-line__act" aria-label={view.task.ariaLabel} onClick={openTask}>
              {view.task.label}
            </button>
          )}
          {showLegacyReplies && (
            <button
              type="button"
              className="work-chat-line__act"
              onClick={() => actions?.openThread?.(panelThreadId, work.question?.messageId ?? undefined)}
            >
              {t("threads.line.replies", { count: replyCount })}
            </button>
          )}
          {view.stop && (
            <button
              type="button"
              className="work-chat-line__act work-chat-line__act--danger"
              disabled={stop.isPending}
              onClick={() => stop.mutate(view.stop?.runId as string)}
            >
              {t("work.stop")}
            </button>
          )}
          {view.result && (
            <button
              type="button"
              className="work-chat-line__act work-chat-line__act--primary"
              onClick={() => actions?.jumpTo?.(view.result?.messageId as string)}
            >
              {view.result.label}
            </button>
          )}
        </span>
        {over && (
          <div className="work-chat-line__proof">
            <ProofLine message={message} />
          </div>
        )}
        {open && work.plan.length > 0 && (
          <div className="work-chat-line__steps">
            <PlanSteps plan={work.plan} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Priority rank for ordering active works in the composer strip (waiting on person first, then live, then queued). */
function stripPriority(work: WorkView, meId: string): number {
  if (work.state === "waiting_approval" || work.state === "waiting_input") {
    const target =
      (work.state === "waiting_input" ? work.question?.requestedForUserId : null) ?? work.requestedByUserId;
    return target === meId ? 0 : 1;
  }
  if (work.state === "working") return 2;
  return 3;
}

/** Compact active-work bar above the composer while agents work on long tasks in this conversation (ADR doug-0101). */
export function ActiveWorkStrip({
  works,
  onJump,
}: {
  works: readonly WorkView[];
  onJump?: (messageId: string) => void;
}) {
  const { org, me } = useOrg();
  const [expanded, setExpanded] = useState(false);
  // Calm chat (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04): no bar over the composer, the
  // dots under the last message say an agent is at work and its name opens what it does and its stop.
  if (calmChat(org)) return null;
  const active = works
    .filter((w) => !workIsOver(w))
    .sort((a, b) => stripPriority(a, me.user.id) - stripPriority(b, me.user.id));
  if (active.length === 0) return null;
  const shown = expanded ? active : active.slice(0, 1);
  return (
    <div className="active-work-strip">
      {shown.map((w, idx) => (
        <ActiveWorkStripRow
          key={w.id}
          work={w}
          onJump={onJump}
          extraCount={idx === 0 ? active.length - 1 : 0}
          expanded={expanded}
          onToggle={() => setExpanded((v) => !v)}
        />
      ))}
    </div>
  );
}

function ActiveWorkStripRow({
  work,
  onJump,
  extraCount,
  expanded,
  onToggle,
}: {
  work: WorkView;
  onJump?: (messageId: string) => void;
  extraCount: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t, stop, ctx } = useWorkActions(work);
  const openTask = useOpenTask(work);
  const view = workChatLine(t, work, ctx);
  if (!view) return null;
  return (
    <div className={`active-work-strip__row active-work-strip__row--${view.tone}`}>
      <span className="active-work-strip__mark" aria-hidden="true">
        <WorkToneMark tone={view.tone} />
      </span>
      <button
        type="button"
        className="active-work-strip__main"
        onClick={() => view.jumpMessageId && onJump?.(view.jumpMessageId)}
      >
        <span className="active-work-strip__agent">{ctx.agentName}</span>
        <span className="active-work-strip__text">{view.strip}</span>
        {view.meta ? <span className="active-work-strip__meta">{view.meta}</span> : null}
      </button>
      <span className="active-work-strip__acts">
        {view.task && (
          <button type="button" className="active-work-strip__act" aria-label={view.task.ariaLabel} onClick={openTask}>
            {view.task.label}
          </button>
        )}
        {view.stop && (
          <button
            type="button"
            className="active-work-strip__act active-work-strip__act--danger"
            disabled={stop.isPending}
            onClick={() => stop.mutate(view.stop?.runId as string)}
          >
            {t("work.stop")}
          </button>
        )}
        {extraCount > 0 && (
          <button type="button" className="active-work-strip__act" aria-expanded={expanded} onClick={onToggle}>
            {t("work.chat.stripMore", { count: extraCount })}
          </button>
        )}
      </span>
    </div>
  );
}

/**
 * Calm chat's working line names the task it is on (ADR 0121 addendum 2026-12-11): "Trabalhando em Subir a versão ·
 * 6 min", the task's #N and Parar, beside the dots under the last message. No message says it moved: the conversation's
 * tabs are where another ask goes. After the person wrote while it works, a new ask waits its turn here, or opens a tab
 * of its own (`onNewTab`, where the conversation has tabs).
 */
export function CalmWorkTask({ work }: { work: WorkView }) {
  const { t, stop, ctx } = useWorkActions(work);
  const openTask = useOpenTask(work);
  // The technical view's reading of the same work, for its clock, task and stop.
  const view = workChatLine(t, work, { ...ctx, calm: false });
  const title = work.title.trim();
  // The title bold wherever the language puts it.
  const [before = "", after = ""] = t("work.chat.doingTitled", { title: "\u0000" }).split("\u0000");
  return (
    <span className="calm-work">
      <span className="calm-work__text">
        {title ? (
          <>
            {before}
            <strong>{title}</strong>
            {after}
          </>
        ) : (
          t("work.chat.doing")
        )}
        {view.meta ? <span className="calm-work__meta"> · {view.meta}</span> : null}
      </span>
      {view.task && (
        <button type="button" className="work-chat-line__act" aria-label={view.task.ariaLabel} onClick={openTask}>
          {view.task.label}
        </button>
      )}
      {view.stop && (
        <button
          type="button"
          className="work-chat-line__act work-chat-line__act--danger"
          disabled={stop.isPending}
          onClick={() => stop.mutate(view.stop?.runId as string)}
        >
          {t("work.stop")}
        </button>
      )}
    </span>
  );
}

/** After the person wrote while it works: a new ask waits its turn, or opens a tab of its own. */
export function CalmWorkAsk({ onNewTab }: { onNewTab: () => void }) {
  const { t } = useTranslation();
  return (
    <span className="calm-work calm-work--ask">
      <span className="calm-work__text">{t("work.chat.askAfter")}</span>
      <button type="button" className="work-chat-line__act work-chat-line__act--primary" onClick={onNewTab}>
        <Icon name="plus" size={14} />
        {t("work.chat.newTab")}
      </button>
    </span>
  );
}

/** The agent's plan in the card: ✓ done, the ring on the step it is on, an empty circle for what's next. */
export function PlanSteps({ plan }: { plan: WorkView["plan"] }) {
  return (
    <ol className="reply-card__plan">
      {plan.map((p) => (
        <li key={p.id} className={`ac-iconline reply-card__plan-step reply-card__plan-step--${p.state}`}>
          <span className="reply-card__plan-mark" aria-hidden="true">
            {p.state === "done" ? <Icon name="check" size={14} /> : p.state === "doing" ? <Spinner size={14} /> : <i />}
          </span>
          <span>{p.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** On a card that tracks long work: its line, the agent's plan, Ver no chat, Parar, Mostrar para todos. */
export function IssueWorkBlock({ issue }: { issue: Issue }) {
  const work = issue.backgroundWork;
  if (!work) return null;
  return <CardBlock issue={issue} work={work} />;
}

function CardBlock({ issue, work }: { issue: Issue; work: WorkView }) {
  const { org, me } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const channels = useChannels(org.id);
  const { stop, ctx, t } = useWorkActions(work);
  const view = workLine(t, work, ctx);
  const progress = workPlanProgress(work);
  const share = useMutation({
    mutationFn: () => api.issues.share(org.id, issue.id),
    onSuccess: () => {
      toast.show(t("work.shared"));
      void qc.invalidateQueries({ queryKey: ["org", org.id, "issues"] });
    },
    onError: () => toast.show(t("work.shareFailed"), "error"),
  });
  const held = heldBack(issue, channels.data);
  const mayShare =
    work.requestedByUserId === me.user.id ||
    (issue.createdBy.type === "person" && issue.createdBy.id === me.user.id) ||
    can(org, "manage_agents");
  const focusId = work.question?.messageId ?? work.resultMessageId ?? work.anchorMessageId;
  const openConversation = () =>
    work.homeThreadId
      ? void navigate({
          to: "/org/$orgId/threads/$threadId",
          params: { orgId: org.id, threadId: work.homeThreadId },
          search: { m: focusId },
        })
      : void navigate({
          to: "/org/$orgId/c/$channelId",
          params: { orgId: org.id, channelId: work.channelId },
          search: { m: focusId },
        });
  return (
    <div className="issue-work-block">
      <WorkLine
        tone={view.tone}
        text={workLineText(view)}
        update={view.update ? `${t("work.lastUpdate")}: ${view.update}` : null}
        question={view.question?.text}
        actions={
          <>
            <WorkLineAction onClick={openConversation}>{t("work.chat.seeInChat")}</WorkLineAction>
            {view.stop && (
              <WorkLineAction danger disabled={stop.isPending} onClick={() => stop.mutate(view.stop?.runId as string)}>
                {t("work.stop")}
              </WorkLineAction>
            )}
            {held && mayShare && (
              <WorkLineAction disabled={share.isPending} onClick={() => share.mutate()}>
                {t("work.shareEveryone")}
              </WorkLineAction>
            )}
          </>
        }
      />
      {work.plan.length > 0 && (
        <WorkPlan
          label={t("work.plan")}
          progress={progress ? t("work.planProgress", progress) : undefined}
          items={work.plan.map((p) => ({ key: p.id, text: p.text, state: p.state }))}
        />
      )}
    </div>
  );
}
