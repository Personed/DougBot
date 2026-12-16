import {
  type AgentQuestion,
  type Approval,
  type ThreadInfo,
  useApi,
  useApproval,
  useApprovals,
  useCardApprovals,
  useDecideApproval,
  useDecideApprovals,
} from "@talos/client";
import { choiceLetter, questionParts, questionWaitsOn } from "@talos/client/lib/agent-questions";
import { threadWorkState, threadWorkTone, threadWorkWord, WORK_TICK_MS, workTime } from "@talos/client/lib/agent-work";
import {
  approvalCardItems,
  approvalLine,
  approvalRuns,
  approveAllScope,
  approveAlwaysAlso,
  approveAlwaysOn,
  asOfNow,
  itemOwnWords,
  type LinePlace,
  runKeys,
} from "@talos/client/lib/approval-card";
import { editableOf } from "@talos/client/lib/approval-draft";
import { aheadPhase, approvalEndedAt } from "@talos/client/lib/approval-kind";
import { approvalLeadRest } from "@talos/client/lib/approval-lead";
import { approvalWhy } from "@talos/client/lib/approval-origin";
import { approvalChange } from "@talos/client/lib/approval-review";
import {
  alwaysRoutineName,
  approvalAskLine,
  approvalGroupWaitsFor,
  approvalReason,
  approvalWaitsFor,
  decisionOutcome,
} from "@talos/client/lib/approval-words";
import { joinNames, nextLabel, whenAt } from "@talos/client/lib/format";
import { agentGrammar } from "@talos/client/lib/grammar";
import { MAX_MESSAGE_LENGTH } from "@talos/client/lib/message-length";
import { postDraftsOf } from "@talos/client/lib/post-drafts";
import { calmChat } from "@talos/client/lib/simple-mode";
import { unreadReplies } from "@talos/client/lib/unread-threads";
import { importantApproval } from "@talos/ui/motion/micro";
import { type ComponentRef, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useOrgMaybe } from "@/providers/org";
import {
  Button,
  Count,
  Icon,
  LineIcon,
  PixelOrbit,
  SlideButton,
  Text,
  useReducedMotion,
  useTheme,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { ApprovalDraftPreview, useMobileDraftButton } from "../approvals/ApprovalDraftSheet";
import { approvalAction, approvalRisk, approveAlwaysToast } from "../approvals/logic";
import { PostDraftsAsk } from "../approvals/PostDraftCards";
import {
  ApprovalAheadLine,
  ApprovalChangePreview,
  ApprovalMark,
  ApprovalPreview,
  ApprovalWarningLine,
  ApproveAlwaysButton,
  ApproveAlwaysInfo,
  approvalHeadline,
  hasApprovalPreview,
  useApprovalWhere,
  useApproveNow,
  useCancelAhead,
  useRefuseApproval,
} from "../approvals/parts";
import { chatHref } from "../links/logic";
import { Face } from "../shared/Face";
import { useColors, useDirectory, useMeId, useNow, useOrgId, useWhen } from "../shared/hooks";
import { agentLook, genderOf } from "../shared/logic";
import { PromptForm } from "../shared/PromptForm";
import { successHaptic, tapHaptic, useSurface } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import { type AskAnswer, AskCard, AskFoot, AskResult, useAskStore, WHERE_MARK, WhereLine } from "./asks";
import { calmCardSurface } from "./bubble-glass";
import { markName, parseInline, threadFaces } from "./logic";
import { Spans } from "./MessageSpans";
import { WaitMark } from "./WaitMark";

/**
 * The cards inside a message: the approval it asks for, an agent's question and a change
 * it proposes (each the request card, `asks.tsx`), and the link to its thread. Its tools are `ToolCalls.tsx`.
 */

// ── Approval ─────────────────────────────────────────────────────────────────

/**
 * An approval in the conversation: the request card (`ApprovalAsk`), waiting or decided (the same card then says
 * how it ended where its buttons were). Requests the agent asked later in this conversation join its card
 * (`messageId`): then one card lists them all (`ApprovalGroupAsk`).
 */
export function ApprovalInline({ approvalId, messageId }: { approvalId: string; messageId: string }) {
  const orgId = useOrgId();
  const approval = useApproval(orgId, approvalId);
  const approvals = useApprovals(orgId);
  // Older than the list reaches: its card's requests by the card (the list holds everything newer than the first).
  const card = useCardApprovals(
    orgId,
    messageId,
    approvals.isSuccess && !approvals.data.some((x) => x.id === approvalId),
  );
  const a = approval.data;
  if (!a) return null;
  const items = approvalCardItems([...(approvals.data ?? []), ...(card.data ?? [])], messageId, a).map((x) =>
    asOfNow(x),
  );
  // Posts and direct messages drafted on a social network: drawn side by side as the posts they will be (doug-0140).
  const drafts = postDraftsOf(items.length > 1 ? items : [a]);
  if (drafts) return <PostDraftsAsk items={drafts} />;
  if (items.length > 1) return <ApprovalGroupAsk items={items} />;
  return <ApprovalAsk approval={a} />;
}

/** Approvals whose burst already played: a pill scrolling back into view, or remounted, stays quiet. */
const celebrated = new Set<string>();
/** How fresh a decision still bursts: the card turning into the pill, not an old one loading. */
const CELEBRATE_MS = 10_000;

/** The agent's color when I approved this one just now and it hasn't burst yet; null otherwise. */
function celebrationFor(a: Approval, meId: string | null, color: string): string | null {
  if (a.status !== "approved" || !meId || a.decidedByUserId !== meId || !a.decidedAt) return null;
  if (celebrated.has(a.id) || Date.now() - new Date(a.decidedAt).getTime() > CELEBRATE_MS) return null;
  celebrated.add(a.id);
  return color;
}

/**
 * How one request ended, for its card's result line: who decided ("Approved by you") and when (the card's one time
 * once decided: the message's own leaves it; an expired one by its deadline, as the web dates it), in its state's
 * color; when it goes out if approved ahead and the reason under it, and "Cancel" while one approved ahead can still be
 * withdrawn. Null while it waits.
 */
function useApprovalAnswer(a: Approval): AskAnswer | null {
  const { t, i18n } = useTranslation();
  const meId = useMeId();
  const dir = useDirectory();
  const when = useWhen();
  const cancelAhead = useCancelAhead();
  // Approved by me a moment ago (the card answered on screen): the check bursts once in the agent's tones.
  const celebrate = useRef<string | null>(null);
  if (a.status === "pending") return null;
  celebrate.current ??= celebrationFor(a, meId, agentLook(dir.anyAgent(a.agentId)).color);
  const scheduled = aheadPhase(a) === "scheduled" && a.runAt;
  const lines = [
    scheduled ? t("approval.ahead.scheduled", { when: nextLabel(i18n.language, scheduled) }) : null,
    a.reason ? t("approval.reasonLine", { reason: a.reason }) : null,
  ].filter((x): x is string => Boolean(x));
  const endedAt = approvalEndedAt(a);
  return {
    done: a.status === "approved",
    refused: a.status === "refused",
    words: decisionOutcome(t, a, meId, (id) => dir.memberById.get(id)?.name),
    celebrate: celebrate.current,
    burst: Boolean(celebrate.current) && importantApproval(a.tool),
    time: endedAt ? when.short(endedAt) : undefined,
    note: lines.join("\n") || null,
    actions:
      scheduled && a.canCancel ? (
        <Button
          variant="ghost"
          size="card"
          label={t("approval.ahead.cancel")}
          loading={cancelAhead.pending}
          onPress={() => cancelAhead.cancel(a.id)}
        />
      ) : null,
  };
}

/**
 * Several requests of one agent in one conversation on one card, with no kind line, as the card of one (each request's
 * title says what it asks). Waiting requests of one kind in a row fold into one run (`approvalRuns`: "3 pedidos de Ada
 * para Executar sql") with "Aprovar todos", "Aprovar sempre" where its kind offers it and "Recusar todos", unfolding into
 * each; a card that is one run is that run, its buttons in the strip. Otherwise each request is a block across the
 * card's width with its own buttons under its words while it waits, its title and how it ended once decided
 * (`ApprovalGroupItem`), then "Aprovar tudo" / "Recusar todos" over the ones listed now (held when any is high risk); no
 * deadline counts down on it. Someone who may decide only some reads that "Aprovar tudo" covers only those. One time on
 * the card at any moment (`dated`): while anything waits, when it was asked, on the top line, a decided request's
 * result line saying no time; once every request ended with a time of its own, each result line says it, as the card
 * of one's does, and the asked time leaves (`ended="dated"`). When to ask, for its agent, is on each request's screen
 * ("Ver pedido"), never on the card.
 */
function ApprovalGroupAsk({ items }: { items: Approval[] }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const c = useColors();
  const toast = useToast();
  const asks = useAskStore();
  const one = useDecideApproval(orgId);
  const all = useDecideApprovals(orgId);
  // Which runs are unfolded, by `runKeys`: one stays open while its requests are decided, the card reshaping or not.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const first = items[0];
  if (!first) return null;
  const name = dir.agentById.get(first.agentId)?.name ?? "";
  const g = genderOf(name);
  const waiting = items.filter((a) => a.status === "pending");
  // Every request ended with a time of its own (an expired one by its deadline): each result line says it, and the
  // asked time leaves the top line. Until then the asked time is the card's one time, and no result line says one
  // (a request that ended with none keeps it so too: a card always says when, once).
  const dated = waiting.length === 0 && items.every((a) => approvalEndedAt(a) !== null);
  const { ids, waiting: count, blocked } = approveAllScope(items);
  const ownerId = first.ownerUserId ?? dir.agentById.get(first.agentId)?.ownerUserId ?? null;
  const owner = approvalGroupWaitsFor(items, ownerId ? dir.memberById.get(ownerId)?.name : undefined);
  const leadItem = waiting[0] ?? first;
  const always = approveAlwaysOn(items);
  const runs = approvalRuns(items);
  const keys = runKeys(runs);
  const line = approvalLine(items);
  const [only] = runs;
  const single = runs.length === 1 && only && only.length > 1 ? only : null;
  const busy = one.isPending || all.isPending;
  const failed = () => toast({ title: t("mobile.app.failed"), icon: "x" });
  const settle = (list: string[]) => {
    for (const id of list) asks?.settle(id);
  };
  const decideMany = (list: string[], decision: "approve" | "refuse") =>
    all.mutate(
      { ids: list, decision },
      {
        onSuccess: () => {
          settle(list);
          if (decision === "approve") {
            successHaptic();
            toast({
              title: t("mobile.approval.approved"),
              subtitle: t(`mobile.approval.approvedSub${g}`, { name }),
              agentId: first.agentId,
            });
          }
        },
        onError: failed,
      },
    );
  const approveOne = (a: Approval) =>
    one.mutate({ id: a.id, decision: "approve" }, { onSuccess: () => asks?.settle(a.id), onError: failed });
  // "Aprovar sempre" approves the like ones waiting beside it too (`approveAlwaysAlso`).
  const approveAlways = (a: Approval) =>
    one.mutate(
      { id: a.id, decision: "approve", always: true },
      {
        onSuccess: () => {
          asks?.settle(a.id);
          const also = approveAlwaysAlso(items, a);
          if (also.length) all.mutate({ ids: also, decision: "approve" }, { onSuccess: () => settle(also) });
          toast({ ...approveAlwaysToast(t, name, alwaysRoutineName(t, a)), agentId: a.agentId });
        },
        onError: failed,
      },
    );
  const toggle = (id = "") => {
    setOpened((o) => {
      const next = new Set(o);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  const head = (run: Approval[]) =>
    t("approval.run.head", {
      count: run.length,
      name,
      what: run[0] ? approvalHeadline(t, run[0], i18n.language) : "",
    });
  const item = (a: Approval, inRun: boolean, divider: boolean) => (
    <ApprovalGroupItem
      key={a.id}
      divider={divider}
      approval={a}
      lead={leadItem}
      name={name}
      always={!inRun && always.has(a.id)}
      place={line.get(a.id)}
      timed={dated}
      busy={busy}
      onApprove={() => approveOne(a)}
      onAlways={() => approveAlways(a)}
    />
  );
  // A run's "Aprovar sempre": its first request that offers it, which I may decide.
  const alwaysLead = (list: Approval[]) => list.find((a) => always.has(a.id) && a.canDecide);
  // A run's or the card's decision, in one row of buttons; on a run, "Aprovar sempre" with its ⓘ (what it covers, under
  // the row while open).
  const decideParts = (
    list: Approval[],
    label: string,
    run: boolean,
    info?: { button: ReactNode; text: ReactNode },
  ) => {
    const scope = approveAllScope(list).ids;
    if (scope.length < 2) return null;
    const high = list.some((a) => scope.includes(a.id) && approvalRisk(a) === "high");
    const lead = run ? alwaysLead(list) : undefined;
    return {
      acts: (
        <View style={styles.itemActs}>
          {high ? (
            <SlideButton
              size="card"
              label={t("approval.draft.slideAll")}
              pending={busy}
              onConfirm={() => decideMany(scope, "approve")}
            />
          ) : (
            <Button
              variant="primary"
              size="card"
              icon="check"
              label={label}
              disabled={busy}
              onPress={() => decideMany(scope, "approve")}
            />
          )}
          {lead ? <ApproveAlwaysButton approval={lead} disabled={busy} onPress={() => approveAlways(lead)} /> : null}
          {lead ? info?.button : null}
          <Button
            variant="secondary"
            size="card"
            label={t("approval.all.refuse")}
            disabled={busy}
            onPress={() => decideMany(scope, "refuse")}
          />
        </View>
      ),
      hint: lead ? info?.text : null,
    };
  };
  const decide = (list: Approval[], label: string, run: boolean) => (
    <ApproveAlwaysInfo approval={run ? alwaysLead(list) : undefined} name={name}>
      {(info) => {
        const parts = decideParts(list, label, run, info);
        return parts ? (
          <>
            {parts.acts}
            {parts.hint}
          </>
        ) : null;
      }}
    </ApproveAlwaysInfo>
  );
  // A lone request, or a run of one kind among others: its head and "Ver cada um" over its own buttons (never beside
  // them), then each of its requests while unfolded.
  const runBlock = (run: Approval[], i: number) => {
    const [lead] = run;
    if (!lead) return null;
    if (run.length < 2) return item(lead, false, true);
    const key = keys[i] ?? lead.id;
    const open = opened.has(key);
    return (
      <ApproveAlwaysInfo key={key} approval={alwaysLead(run)} name={name}>
        {(info) => {
          const parts = decideParts(run, t("approval.run.approve"), true, info);
          return (
            <View style={[styles.item, styles.divided, { borderTopColor: c.line2 }]}>
              <View>
                <Text variant="subhead" tone="ink" style={styles.bold}>
                  {head(run)}
                </Text>
                <Pressable
                  onPress={() => {
                    tapHaptic();
                    toggle(key);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open }}
                  // An 18-point line: the slop gives "Show" the 44 a finger needs.
                  hitSlop={{ top: 13, bottom: 13, left: 6, right: 6 }}
                  style={({ pressed }) => [styles.runMore, pressed && styles.pressed]}
                >
                  <Text variant="footnote" tone="ink2" style={styles.bold}>
                    {t("approval.run.show")}
                  </Text>
                  <View style={open ? styles.flip : undefined}>
                    <Icon name="chev" size={13} color={c.muted} />
                  </View>
                </Pressable>
              </View>
              {parts?.acts}
              {parts?.hint ?? null}
              {open ? <View style={styles.nested}>{run.map((a) => item(a, true, true))}</View> : null}
            </View>
          );
        }}
      </ApproveAlwaysInfo>
    );
  };
  const partial =
    blocked > 0 && ids.length > 0 ? (
      <Text variant="footnote" tone="muted">
        {t("approval.all.partial", { mine: ids.length, count, who: owner ?? t("approval.all.partialAdmin") })}
      </Text>
    ) : null;
  // The card's own decision only over two or more: with one left, its own buttons are the decision.
  const decidesAll = approveAllScope(single ?? items).ids.length > 1;
  return (
    <AskCard
      id={first.id}
      kind="approval"
      // No kind line: each request's title says what it asks, as on the card of one (`ApprovalAsk`).
      headless
      agentId={first.agentId}
      waitsFor={ids.length > 0 ? "you" : owner ? t("ask.waitingFor", { name: owner }) : null}
      // Every request decided: the same card, each item saying how it ended (and when, once `dated`), and no foot.
      ended={waiting.length === 0 && (dated ? "dated" : true)}
      lead={approvalWhy(leadItem) ?? approvalAskLine(t, ids.length > 0, waiting.length || items.length)}
      // No mark beside a run or a request: each request names the service it goes through on its own line of where it
      // acts (`ApprovalGroupItem`).
      well={
        single
          ? {
              title: head(single),
              more: {
                label: t("approval.run.show"),
                content: <View style={styles.nested}>{single.map((a) => item(a, true, true))}</View>,
                open: opened.has(keys[0] ?? ""),
                onToggle: () => toggle(keys[0]),
              },
            }
          : undefined
      }
      body={
        single ? (
          partial
        ) : (
          <>
            <View style={styles.items}>{runs.map(runBlock)}</View>
            {/* From the card's edge, as its words: the blocks above reach past it for their hairlines. */}
            {partial}
          </>
        )
      }
      foot={
        decidesAll ? (
          <AskFoot>
            {single ? decide(single, t("approval.run.approve"), true) : decide(items, t("approval.all.approve"), false)}
          </AskFoot>
        ) : undefined
      }
    />
  );
}

/**
 * One request on a shared card, a block across the card's whole width from its edge (no mark beside it, and never a
 * column beside its buttons, which squeezed its words to a letter or two a line): its title, as the card of one request
 * words it; where it acts as that card says it (`useApprovalWhere`: only for a connector, its mark at the text's size
 * and the place in words, never the values it runs with); its own why and origin where they differ from the card's
 * lead; when it runs, when approved ahead. Its words open its screen ("Ver pedido", with when to ask for its agent);
 * its own buttons stand under them while it waits ("Aprovar sempre" on the first of its kind). Decided, it folds as the
 * card of one request does (`useApprovalAnswer`): its title and one line of how it ended in that state's color, with
 * when only once that is the card's one time (`timed`), then what can still be done about it.
 */
function ApprovalGroupItem({
  divider,
  approval: a,
  lead,
  name,
  always,
  place,
  timed,
  busy,
  onApprove,
  onAlways,
}: {
  /** A hairline above it: every item but the card's first. */
  divider: boolean;
  approval: Approval;
  lead: Approval;
  name: string;
  always: boolean;
  /** Where it stands on the card: an approved one runs after what the agent asked before it (`approvalLine`). */
  place: LinePlace | undefined;
  /**
   * Decided, its result line says when it ended: only once every request on the card ended with a time of its own.
   * Until then the card's top line says when it was asked, its one time.
   */
  timed: boolean;
  busy: boolean;
  onApprove: () => void;
  onAlways: () => void;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const reduced = useReducedMotion();
  const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  // The card of one request's title and where (only what the title doesn't say), from the same helpers.
  const title = approvalHeadline(t, a, i18n.language);
  const where = useApprovalWhere(a, title);
  const answer = useApprovalAnswer(a);
  const own = itemOwnWords(a, lead);
  const ownWhy = own.why ? approvalLeadRest({ why: own.why }, title, own.why) : null;
  // "Recusar" asks once, in the system's alert, as the card of one request does.
  const { refuse, pending: refusing } = useRefuseApproval(a);
  if (answer) {
    // Replaced by the agent's newer request for the same action (on the card under it), its title quiet too.
    const replaced = a.status === "canceled" && Boolean(a.supersededById);
    // Approved, but a request asked before it was refused or ran out, or it waits behind an earlier request.
    const waitsLine =
      !replaced && place?.waitsOn
        ? t("approval.line.after", {
            title: `${approvalHeadline(t, place.waitsOn, i18n.language)} (${t("approvals.position", { n: place.waitsOnAt, total: place.count })})`,
          })
        : !replaced && a.result?.notRunAfter
          ? t("approval.line.notRun")
          : null;
    // When it ended only as the card's one time (`timed`).
    const said = timed ? answer : { ...answer, time: undefined };
    const extraNote = [waitsLine, said.note].filter(Boolean).join("\n") || null;
    return (
      <View style={[styles.item, divider && [styles.divided, { borderTopColor: c.line2 }], styles.itemDone]}>
        <Text variant="subhead" tone={replaced ? "muted" : "ink"} style={replaced ? undefined : styles.bold}>
          {title}
        </Text>
        {/* Decided while the card shows: how it ended fades in under its title. */}
        <Animated.View entering={reduced ? undefined : FadeIn.duration(160)}>
          <AskResult answer={extraNote !== said.note ? { ...said, note: extraNote } : said} />
        </Animated.View>
      </View>
    );
  }
  return (
    <ApproveAlwaysInfo approval={a.canDecide && always ? a : undefined} name={name}>
      {(info) => (
        <View style={[styles.item, divider && [styles.divided, { borderTopColor: c.line2 }]]}>
          {/* Its words across the card's whole width, read whole (code drawn as code); a tap opens its screen. */}
          <Pressable
            onPress={() => router.push(`/approval/${a.id}`)}
            accessibilityRole="button"
            accessibilityHint={t("approval.seeRequest")}
            style={({ pressed }) => [styles.itemWords, pressed && styles.pressed]}
          >
            {/* The chevron after the title, on its first line: it opens a screen. */}
            <View style={styles.itemTitle}>
              <Text variant="subhead" tone="ink" style={[styles.bold, styles.shrink]}>
                {title}
              </Text>
              <LineIcon variant="subhead" name="right" size={13} color={c.faint} />
            </View>
            {where.card ? (
              <WhereLine
                where={where.card}
                mark={where.marked ? <ApprovalMark approval={a} size={WHERE_MARK} bare /> : null}
              />
            ) : null}
            {ownWhy ? (
              <Text variant="footnote" tone="ink2">
                <Spans inline={parseInline(ownWhy)} />
              </Text>
            ) : null}
            {own.origin ? (
              <Text variant="footnote" tone="muted">
                {tt(own.origin.key, own.origin.values)}
              </Text>
            ) : null}
            <ApprovalAheadLine approval={a} />
          </Pressable>
          {/* Its own decision under its words, never beside them. */}
          {a.canDecide ? (
            <View style={styles.itemActs}>
              {approvalRisk(a) === "high" ? (
                <SlideButton
                  size="card"
                  label={t("approvals.slide")}
                  pending={busy}
                  disabled={refusing}
                  onConfirm={onApprove}
                />
              ) : (
                <Button
                  variant="primary"
                  size="card"
                  label={t("mobile.approval.approve")}
                  disabled={busy || refusing}
                  onPress={onApprove}
                />
              )}
              {always ? <ApproveAlwaysButton approval={a} disabled={busy || refusing} onPress={onAlways} /> : null}
              {info.button}
              <Button
                variant="secondary"
                size="card"
                label={t("mobile.approval.refuse")}
                disabled={busy || refusing}
                onPress={refuse}
              />
            </View>
          ) : null}
          {info.text}
        </View>
      )}
    </ApproveAlwaysInfo>
  );
}

/**
 * An approval in the conversation, as the request card in the order it is read (ADR 0273), with no kind line: its top
 * line only who asks (where the look names it on the card) and when it was asked; the action as the title; where it
 * acts, only for a connector and only what the title doesn't say (after its mark at the text's size); the agent's why
 * in three lines; its one warning when it has one; what will change (the text it writes, as the app draws messages, or
 * the email as it goes); "Ver pedido ›" pushing the request's screen, where when to ask for its agent is changed; then
 * "Aprovar" (held for a second when the risk is high) beside "Recusar". No deadline counts down on it. Who can't decide
 * reads who it waits for. Decided, it folds to its title and how it ended in that state's color, with when: the card's
 * one time then.
 */
function ApprovalAsk({ approval: a }: { approval: Approval }) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const asks = useAskStore();
  const ownerId = a.ownerUserId ?? dir.agentById.get(a.agentId)?.ownerUserId ?? null;
  const owner = approvalWaitsFor(a, ownerId ? dir.memberById.get(ownerId)?.name : undefined);
  // The same approving as Atividade's card: the haptic, the toast saying what follows; refusing asks once, in the
  // system's alert, with the reason optional.
  const { approve, pending, high } = useApproveNow(a, () => asks?.settle(a.id));
  const { refuse, pending: refusing } = useRefuseApproval(a, () => asks?.settle(a.id));
  const answer = useApprovalAnswer(a);
  const draft = useMobileDraftButton(a);
  const title = approvalHeadline(t, a, i18n.language);
  const where = useApprovalWhere(a, title);
  const decided = Boolean(answer);
  const editable = decided ? null : editableOf(a);
  const change = decided ? null : approvalChange(a);
  // What will change: the text it writes, else an email or a message as it goes (with editable draft preview when offered); nothing once decided.
  const basePreview = decided ? undefined : change ? (
    <ApprovalChangePreview change={change} />
  ) : hasApprovalPreview(a) ? (
    <ApprovalPreview approval={a} />
  ) : undefined;
  const preview =
    !decided && !change && editable ? (
      <ApprovalDraftPreview approval={a} read={basePreview} disabled={pending || refusing} />
    ) : (
      basePreview
    );
  // Nothing at the foot for who can't decide when its top line says who it waits for.
  const footShown = a.canDecide || !owner;
  return (
    <AskCard
      id={a.id}
      kind="approval"
      // No kind line: the title says what it asks.
      headless
      agentId={a.agentId}
      waitsFor={a.canDecide ? "you" : owner ? t("ask.waitingFor", { name: owner }) : null}
      answer={answer}
      // The action as its title; where it acts only for a connector and only when the title doesn't say it, after its
      // mark at the text's size, or with its name when it has no mark of its own (never a monogram on a tile). The app's
      // own tools and a mailbox: no "where", no mark.
      heading={{
        title,
        where: where.card,
        mark: where.marked ? <ApprovalMark approval={a} size={WHERE_MARK} bare /> : null,
      }}
      // The agent's why only (its marks kept: code drawn as code), never a generic line under the head.
      lead={decided ? "" : (approvalReason(t, a) ?? approvalLeadRest(a, title) ?? "")}
      notice={<ApprovalWarningLine approval={a} />}
      preview={preview}
      body={!decided && aheadPhase(a) === "asking" && a.runAt ? <ApprovalAheadLine approval={a} /> : undefined}
      see={{ label: t("approval.seeRequest"), onPress: () => router.push(`/approval/${a.id}`) }}
      foot={
        footShown ? (
          <AskFoot>
            {a.canDecide ? (
              // "Approve" and "Refuse", the same two words as everywhere the request shows; "Always approve" is a
              // switch on the request's screen, not a third button here.
              <View style={styles.itemActs}>
                {high ? (
                  <SlideButton
                    size="card"
                    label={draft.edited ? draft.slideLabel : t("approvals.slide")}
                    pending={pending}
                    disabled={refusing || draft.blocked}
                    onConfirm={() => approve()}
                  />
                ) : (
                  <Button
                    variant="primary"
                    size="card"
                    label={
                      draft.edited
                        ? draft.label
                        : approvalAction(a) === "draft"
                          ? t("approval.approve.draft")
                          : t("mobile.approval.approve")
                    }
                    disabled={pending || refusing || draft.blocked}
                    onPress={() => approve()}
                  />
                )}
                <Button
                  variant="secondary"
                  size="card"
                  label={t("mobile.approval.refuse")}
                  disabled={pending || refusing}
                  onPress={refuse}
                />
              </View>
            ) : (
              // No one named to wait for: who can decide it, in the buttons' place.
              <Text variant="small" tone="muted">
                {t("approval.waitingAdmin")}
              </Text>
            )}
          </AskFoot>
        ) : undefined
      }
    />
  );
}

// ── Question (ask_user) ──────────────────────────────────────────────────────

/**
 * An agent's question (`ask_user`, `meta.question`) as the request card: the question, then the choices as
 * full-width rows and "Outra resposta" for a free answer beside them; with no choices, just Responder. Once
 * answered, the same card with the answer where the choices were. Anyone in the conversation may answer, unless it is for one person: then
 * everyone else reads who it waits for, and nothing to press.
 */
export function QuestionCard({ question }: { question: AgentQuestion }) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const meId = useMeId();
  const dir = useDirectory();
  const c = useColors();
  const toast = useToast();
  const sheet = useSheet();
  const asks = useAskStore();
  const [answered, setAnswered] = useState<AgentQuestion | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const calm = calmChat(useOrgMaybe()?.org);
  const q = answered ?? question;
  const choices = q.choices ?? [];
  // Refused because it ended (someone answered, its run stopped): the card closes here, even if no event came.
  const [ended, setEnded] = useState(false);
  const refused = (err: unknown, failed: string) => {
    if ((err as { status?: number }).status !== 409) return toast({ title: failed, icon: "x" });
    asks?.settle(q.id);
    setEnded(true);
    setAnswered({ ...q, status: "answered", answer: null, answeredByUserId: null });
  };

  const answer = (input: { choice: string } | { text: string }) => {
    setPicking("choice" in input ? input.choice : null);
    return api.questions
      .answer(orgId, q.id, input)
      .then((res) => {
        tapHaptic();
        asks?.settle(q.id);
        setAnswered({ ...res, answer: res.answer ?? ("choice" in input ? input.choice : input.text) });
      })
      .catch((err: unknown) => refused(err, t("mobile.app.failed")))
      .finally(() => setPicking(null));
  };
  const [skipping, setSkipping] = useState(false);
  const skip = () => {
    setSkipping(true);
    api.questions
      .dismiss(orgId, q.id)
      .then((res) => {
        asks?.settle(q.id);
        setAnswered(res);
      })
      .catch((err: unknown) => refused(err, t("question.skipFailed")))
      .finally(() => setSkipping(false));
  };
  const busy = picking !== null || skipping;

  // Answered, or closed with no answer: the same card, the question still its words, and who answered what where
  // the choices were.
  if (q.status === "answered") {
    const who = q.answeredByUserId && q.answeredByUserId !== meId ? dir.memberById.get(q.answeredByUserId)?.name : null;
    const said = markName(q.answer ?? "");
    return (
      <AskCard
        id={q.id}
        kind="question"
        agentId={q.agentId}
        waitsFor={null}
        lead={q.text}
        answer={{
          done: q.answer !== null && !q.withdrawn && !q.dismissed,
          words: q.withdrawn
            ? t("question.withdrawn", agentGrammar(dir.anyAgent(q.agentId)?.name ?? t("channel.unknownAgent")))
            : q.dismissed
              ? who
                ? t("question.dismissed", { name: who })
                : t("question.dismissedByYou")
              : q.answer === null
                ? t(ended ? "mobile.chat.question.taken" : "mobile.chat.question.closed")
                : who
                  ? t("mobile.chat.question.answered", { name: who, answer: said })
                  : t("mobile.chat.question.answeredByYou", { answer: said }),
          time: q.answeredAt ? whenAt(t, i18n.language, q.answeredAt) : undefined,
        }}
      />
    );
  }
  // A free answer in a sheet: "Outra resposta" beside the choices, or the question's only button.
  const write = () =>
    sheet.open(
      <PromptForm
        title={q.text}
        placeholder={t("mobile.chat.question.placeholder")}
        submitLabel={t("mobile.app.send")}
        limit={{ max: MAX_MESSAGE_LENGTH, fix: t("mobile.choices.tooLongFix") }}
        onSubmit={(text) => answer({ text }).then(() => sheet.close())}
      />,
    );
  if (!questionWaitsOn(q, meId)) {
    const person = dir.memberById.get(q.requestedForUserId ?? "")?.name ?? t("channel.unknownPerson");
    return (
      <AskCard
        id={q.id}
        kind="question"
        agentId={q.agentId}
        waitsFor={t("ask.waitingFor", { name: person })}
        lead={q.text}
      />
    );
  }
  // Calm chat (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04): its words, lettered choices,
  // a ×, and a row that opens the free answer's sheet, as on the web. A message in the chat answers it only when it
  // quotes the card (docs/adr/doug-0152-task-scoped-cards.md): anything else is a new request beside the waiting task.
  if (calm)
    return (
      <CalmQuestion
        id={q.id}
        text={q.text}
        choices={choices}
        busy={busy}
        picking={picking}
        skipping={skipping}
        onPick={(choice) => void answer({ choice })}
        onSkip={skip}
        onWrite={write}
      />
    );
  return (
    <AskCard
      id={q.id}
      kind="question"
      agentId={q.agentId}
      waitsFor="you"
      lead={q.text}
      foot={
        <AskFoot>
          {choices.length > 0 ? (
            <View style={styles.opts}>
              {choices.map((choice) => {
                const on = picking === choice;
                return (
                  <Pressable
                    key={choice}
                    disabled={busy}
                    onPress={() => void answer({ choice })}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on, disabled: busy }}
                    style={({ pressed }) => [
                      styles.opt,
                      { backgroundColor: on ? c.ink : c.sunken },
                      pressed && styles.optPressed,
                    ]}
                  >
                    <Text variant="callout" style={[styles.optText, { color: on ? c.bg : c.ink }]}>
                      {choice}
                    </Text>
                  </Pressable>
                );
              })}
              <Pressable
                disabled={busy}
                onPress={write}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.opt,
                  styles.other,
                  { borderColor: c.line2 },
                  pressed && styles.optPressed,
                ]}
              >
                <Text variant="callout" tone="muted">
                  {t("ask.otherAnswer")}
                </Text>
              </Pressable>
            </View>
          ) : (
            <Button
              variant="primary"
              size="card"
              wide
              label={t("question.answer")}
              disabled={skipping}
              onPress={write}
            />
          )}
          <Button
            variant="ghost"
            size="card"
            wide
            label={t("question.skip")}
            loading={skipping}
            disabled={picking !== null}
            onPress={skip}
          />
        </AskFoot>
      }
    />
  );
}

/**
 * An open question in calm chat: the question in bold with a × that skips it, what it found in muted words, the
 * choices as lettered rows, a last row that answers in words on the card (its sheet), and under the card, outside it,
 * that a quote of it in the chat answers it too (docs/adr/doug-0152-task-scoped-cards.md). It tells the conversation
 * where it is while it waits, as `AskCard` does.
 */
function CalmQuestion({
  id,
  text,
  choices,
  busy,
  picking,
  skipping,
  onPick,
  onSkip,
  onWrite,
}: {
  id: string;
  text: string;
  choices: readonly string[];
  busy: boolean;
  picking: string | null;
  skipping: boolean;
  onPick: (choice: string) => void;
  onSkip: () => void;
  onWrite: () => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const { scheme } = useTheme();
  const card = calmCardSurface(scheme);
  const store = useAskStore();
  const slot = useRef<ComponentRef<typeof View>>(null);
  useLayoutEffect(() => {
    const el = slot.current;
    if (!store || !el) return;
    return store.register(id, el);
  }, [store, id]);
  const { title, body } = questionParts(text);
  return (
    <View style={styles.qWrap}>
      <View ref={slot} style={[styles.qCard, { backgroundColor: card.cardBg }, card.cardRim]}>
        <View style={styles.qHead}>
          <Text variant="body" tone="ink" style={styles.qTitle}>
            <Spans inline={parseInline(title)} />
          </Text>
          <Pressable
            onPress={onSkip}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={t("question.skip")}
            accessibilityState={{ disabled: busy, busy: skipping }}
            hitSlop={10}
            style={({ pressed }) => [styles.qSkip, pressed && styles.optPressed]}
          >
            {skipping ? <PixelOrbit color="sky" size={14} /> : <Icon name="x" size={18} color={c.muted} />}
          </Pressable>
        </View>
        {body ? (
          <Text variant="callout" tone="muted">
            <Spans inline={parseInline(body)} />
          </Text>
        ) : null}
        {choices.length > 0 ? (
          <View style={styles.qChoices}>
            {choices.map((choice, i) => (
              <Pressable
                key={choice}
                disabled={busy}
                onPress={() => onPick(choice)}
                accessibilityRole="button"
                accessibilityLabel={choice}
                accessibilityState={{ disabled: busy, busy: picking === choice }}
                style={({ pressed }) => [
                  { backgroundColor: card.choiceBg, borderColor: card.choiceBorder },
                  styles.qChoice,
                  pressed && { backgroundColor: c.sunken },
                ]}
              >
                <View style={[styles.qLetter, { backgroundColor: card.letterBg, borderColor: card.letterBorder }]}>
                  <Text variant="footnote" tone="ink" style={styles.qLetterText}>
                    {choiceLetter(i)}
                  </Text>
                </View>
                <Text variant="callout" tone="ink" style={styles.optText}>
                  {choice}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <Pressable
          disabled={busy}
          onPress={onWrite}
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
          style={({ pressed }) => [
            { backgroundColor: card.choiceBg, borderColor: card.choiceBorder },
            styles.qChoice,
            choices.length === 0 && styles.qOther,
            pressed && { backgroundColor: c.sunken },
          ]}
        >
          <View style={[styles.qLetter, { backgroundColor: card.letterBg, borderColor: card.letterBorder }]}>
            <Icon name="replyTo" size={14} color={c.muted} />
          </View>
          <Text variant="callout" tone="ink" style={styles.optText}>
            {t(choices.length > 0 ? "ask.otherAnswer" : "question.answer")}
          </Text>
        </Pressable>
      </View>
      <Text variant="footnote" tone="muted" style={styles.qHint}>
        {t("question.answerHere")}
      </Text>
    </View>
  );
}

// ── Thread link ──────────────────────────────────────────────────────────────

/** "3 respostas" with who wrote; opens the thread. */
export function ThreadLink({ thread }: { thread: ThreadInfo }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const dir = useDirectory();
  const surface = useSurface();
  const when = useWhen();
  const now = useNow(WORK_TICK_MS);
  const faces = threadFaces(thread.participants, 2);
  const unread = unreadReplies(thread);
  const replies = t("mobile.chat.replies", { count: thread.replyCount });
  // How its work stands, as the web's chip says it (ADR 0084 addendum): one state, and how long in place of the time.
  const state = thread.state === "open" ? threadWorkState(thread) : null;
  const tone = state ? threadWorkTone(state) : null;
  // A return says when it comes ("Retorno às 00:32"), never for how long.
  const held = state && state !== "later" ? workTime(i18n.language, thread.since, now) : null;
  return (
    <Pressable
      onPress={() => router.push(chatHref(thread.channelId, thread.id))}
      accessibilityRole="button"
      accessibilityLabel={unread ? `${replies}. ${t("mobile.chats.unreadLabel", { count: unread })}` : replies}
      accessibilityHint={t("mobile.chat.openThread")}
      // A 36-point link under the message: the slop gives it the 44 a finger needs.
      hitSlop={{ top: 4, bottom: 4 }}
      style={({ pressed }) => [styles.tlink, surface, pressed && styles.pressed]}
    >
      <View style={styles.faces}>
        {faces.map((f, i) => (
          <View key={`${f.type}:${f.id}`} style={i > 0 ? styles.overlap : undefined}>
            <Face who={f} size={20} live={false} />
          </View>
        ))}
      </View>
      {thread.replyCount > 0 ? (
        <>
          <Count value={thread.replyCount} size={15} />
          <Text variant="small" tone="ink2" numberOfLines={1} style={[styles.bold, styles.shrink]}>
            {t("mobile.chat.repliesWord", { count: thread.replyCount })}
          </Text>
          {unread ? <Count value={unread} inverted size={13} max={99} /> : null}
        </>
      ) : (
        <Text variant="small" tone="ink2" style={styles.bold}>
          {t("mobile.chat.thread")}
        </Text>
      )}
      {state ? (
        <View style={styles.tstate}>
          {tone === "working" ? (
            <PixelOrbit color={agentLook(dir.agentById.get(thread.worker ?? "")).color} size={14} />
          ) : tone === "you" ? (
            <WaitMark size={8} still />
          ) : (
            <Icon name="clock" size={14} color={c.faint} />
          )}
          <Text
            variant="small"
            numberOfLines={1}
            style={[styles.bold, { color: tone === "working" ? c.agent : tone === "you" ? c.amberInk : c.muted }]}
          >
            {threadWorkWord(t, state, { at: thread.laterAt, locale: i18n.language, now })}
          </Text>
        </View>
      ) : null}
      <Text variant="small" tone="faint" numberOfLines={1} style={styles.shrink}>
        {thread.state === "closed"
          ? ` · ${t("mobile.chat.closed")}`
          : state
            ? held
              ? ` · ${held}`
              : ""
            : ` · ${when.short(thread.lastActivityAt)}`}
      </Text>
      <Icon name="right" size={15} color={c.faint} />
    </Pressable>
  );
}

/**
 * Under a message of a channel whose agents answer in a thread (ADR 0214 / 0261), before its thread has a reply:
 * "Ada está respondendo na thread", opening it. The thread's own link takes its place with the first reply.
 */
export function ThreadReplyingLink({
  channelId,
  threadId,
  agentIds,
}: {
  channelId: string;
  threadId: string;
  agentIds: string[];
}) {
  const { t } = useTranslation();
  const c = useColors();
  const dir = useDirectory();
  const surface = useSurface();
  const label = t("threads.line.replying", {
    count: agentIds.length,
    names: joinNames(
      agentIds.map((id) => dir.agentById.get(id)?.name ?? ""),
      t,
    ),
  });
  return (
    <Pressable
      onPress={() => router.push(chatHref(channelId, threadId))}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={{ top: 4, bottom: 4 }}
      style={({ pressed }) => [styles.tlink, surface, pressed && styles.pressed]}
    >
      <View style={styles.faces}>
        {agentIds.map((id, i) => (
          <View key={id} style={i > 0 ? styles.overlap : undefined}>
            <Face who={{ type: "agent", id }} size={20} live={false} />
          </View>
        ))}
      </View>
      <Text variant="small" tone="ink2" numberOfLines={1} style={styles.shrink}>
        {label}
      </Text>
      <Icon name="right" size={15} color={c.faint} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Calm chat's question: 16 inside, its corner the rows' 12 plus that 16, every corner alike; the hint outside it.
  qWrap: { alignSelf: "stretch", gap: 8 },
  qCard: { gap: 8, padding: 16, borderRadius: 28, borderWidth: 1, borderCurve: "continuous" },
  qHead: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  qTitle: { flex: 1, fontWeight: "600" },
  qSkip: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  qChoices: { gap: 8, marginTop: 4 },
  // The free answer's row: after the choices by the card's gap, alone 4 more like the list.
  qOther: { marginTop: 4 },
  qChoice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 40,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderCurve: "continuous",
  },
  qLetter: {
    width: 26,
    height: 26,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  qLetterText: { fontWeight: "600" },
  qHint: { paddingHorizontal: 16 },
  grow: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  bold: { fontWeight: "600" },
  // A thread's state beside its count: the mark centred on the words' line, 4 apart.
  tstate: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1 },
  flip: { transform: [{ rotate: "180deg" }] },
  pressed: { opacity: 0.85 },
  origin: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  // Requests sharing one card: blocks edge to edge across the card, each with a hairline above (never a plate in a
  // card), decided ones quieter.
  items: { marginTop: 2, marginHorizontal: -16 },
  // A run's requests, unfolded under it or in the name line's place: the same blocks.
  nested: { marginHorizontal: -16 },
  // A request's or a run's block: its words, then its buttons under them, the card's gap between.
  item: { gap: 8 },
  divided: { paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth },
  itemDone: { opacity: 0.7 },
  // A request's words, the card's whole width from its edge (no mark beside them): its title, where, its why.
  itemWords: { alignSelf: "stretch", gap: 2 },
  // Its title and the chevron after it, on the title's first line.
  itemTitle: { flexDirection: "row", alignItems: "flex-start", gap: 3 },
  // A request's decision: one row under its values, left-aligned, every button the strip's height.
  itemActs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  runMore: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", marginTop: 4 },
  // A question's answers: full-width rows in the card's strip.
  opts: { gap: 8 },
  opt: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
  },
  optText: { flexShrink: 1 },
  optPressed: { transform: [{ scale: 0.98 }] },
  other: { backgroundColor: "transparent", borderWidth: 1 },
  tlink: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 36,
    paddingLeft: 8,
    paddingRight: 12,
    borderRadius: 10,
  },
  faces: { flexDirection: "row", marginRight: 2 },
  overlap: { marginLeft: -6 },
});
