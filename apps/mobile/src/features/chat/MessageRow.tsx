import {
  browserHandoffOf,
  browserTrailOf,
  desktopTrailOf,
  keys,
  type Message,
  type MessageReceipt,
  phoneCallOf,
  type ReplyRef,
  type RunConsultation,
  reviewWords,
  type ScreenKind,
  type ThreadInfo,
  useApi,
  useConsultations,
  useContinuedRun,
  useReactions,
  useRoles,
  useToggleReaction,
  useWaiting,
} from "@talos/client";
import { actionCardOf, costlyProposalOf, stretchCardOf } from "@talos/client/lib/action-cards";
import { foldTalk, TALK_LINE_CHARS, talksToAgent } from "@talos/client/lib/agent-talk";
import { answerCardsOf, answerSourcesOf } from "@talos/client/lib/answers";
import { APP_BRANDS } from "@talos/client/lib/apps";
import { managesAgent } from "@talos/client/lib/audience";
import { channelRefsOf } from "@talos/client/lib/channel-refs";
import { type RunPosition, runAround } from "@talos/client/lib/chat";
import { mineOnRight } from "@talos/client/lib/chat-look";
import { choiceReplyLine } from "@talos/client/lib/choices";
import type { RelayedAnswer } from "@talos/client/lib/consult-group";
import { agentsByAnyHandle } from "@talos/client/lib/directory";
import {
  CONTINUE_ERRORS,
  errorCode,
  errorText,
  filesTextOnlyOf,
  runErrorText,
  sendFailureText,
  sendNeedsEdit,
} from "@talos/client/lib/errors";
import { mentionsReader } from "@talos/client/lib/everyone";
import { feedbackOfferOf } from "@talos/client/lib/feedback-offer";
import { agentGrammar } from "@talos/client/lib/grammar";
import { issueWorkOf } from "@talos/client/lib/issues";
import { workAnchorBody, workContinuable, workIsOver } from "@talos/client/lib/long-work";
import { brainUnavailableOf, messageToolOff } from "@talos/client/lib/machine-outages";
import { hasWideBlock } from "@talos/client/lib/markdown";
import { isMediaAfterReply, messageMediaOf } from "@talos/client/lib/media";
import { memberRoleColor } from "@talos/client/lib/member-groups";
import { serverBody } from "@talos/client/lib/message-body";
import { missionSetupOf } from "@talos/client/lib/missions";
import { isStandInLine, noAiCardOf } from "@talos/client/lib/no-ai";
import { isTalkerReply, routineReportText, talkerWaited } from "@talos/client/lib/notices";
import { modelStandInText } from "@talos/client/lib/plan-usage";
import { calmProofOf, proofOf } from "@talos/client/lib/proof";
import { reachHandoffs } from "@talos/client/lib/reach";
import { replyOf } from "@talos/client/lib/reply";
import {
  replyCardDone,
  replyDurationMs,
  replyLineText,
  replyLook,
  replyShowsFiles,
  replySteps,
} from "@talos/client/lib/reply-details";
import { decidedBody, reviewDecisionOf } from "@talos/client/lib/review-decision";
import { isReminderMessage, reminderBody, routineReplyOf, routineReportOf } from "@talos/client/lib/routines";
import { calmChat, simpleScreens } from "@talos/client/lib/simple-mode";
import { replyChipsOf } from "@talos/client/lib/team-plan";
import { usagePauseCardOf, usageWaitOf } from "@talos/client/lib/usage-pause";
import { appAuthor, appVia, fromWhatsApp } from "@talos/client/lib/via";
import { listedText, voiceOf } from "@talos/client/lib/voice";
import { type ReplyStop, showsActivity, splitCanceled } from "@talos/client/lib/work";
import type { AgentColorName } from "@talos/ui/agent/engine";
import { answerRefs, withoutStrayDirectives } from "@talos/ui/answer/cards";
import { useQueryClient } from "@tanstack/react-query";
import { memo, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type GestureResponderEvent, Pressable, StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  type EntryExitAnimationFunction,
  FadeOut,
  LayoutAnimationConfig,
  LinearTransition,
  withTiming,
} from "react-native-reanimated";
import { DB_FONTES } from "@/brand/tokens";
import { WhatsAppMark } from "@/features/whatsapp/look";
import { STORED, writeValueSync } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import {
  CHROME_MAX_SCALE,
  Count,
  EventPillAction,
  haptics,
  Icon,
  InkOrbit,
  LineIcon,
  PressScale,
  ProviderLogo,
  Text,
  useReducedMotion,
  useTheme,
  useToast,
} from "@/ui";
import { AppMark } from "@/ui/AppMark";
import { spokenActions } from "@/ui/a11y";
import { router } from "@/ui/navigation";
import { InstructionProposals } from "../agents/InstructionProposalCard";
import { ProposalCard } from "../agents/ProposalCard";
import { CostlyProposalCard } from "../ai/CostlyProposalCard";
import { NoAiCard } from "../ai/NoAiCard";
import { OfferCard } from "../ai/OfferCard";
import { StretchCard } from "../ai/StretchCard";
import { UsagePauseCard, UsageWaitCancel } from "../ai/UsagePauseCard";
import { HandoffCard } from "../browser/HandoffCard";
import { TrailCard } from "../browser/TrailCard";
import { DeviceWait } from "../devices/DeviceWait";
import { deviceWaitOf } from "../devices/logic";
import { WaitToolOffAction } from "../devices/ToolOneClick";
import { GenerationsInReply } from "../files/GenerationsInReply";
import { MessageFiles } from "../files/MessageFiles";
import { consultationHref, routineHref } from "../links/logic";
import { DecisionCard, MissionCard, PlanCard, ReviewCard, SetupFailedCard } from "../missions/cards";
import { AwayPill, BrainWait } from "../outages/WaitCard";
import { PhoneCallCard } from "../phone-call/PhoneCallCard";
import { ReviewChatCards } from "../review/ReviewChatCard";
import { SettingsProposals } from "../right-hand/SettingsCard";
import { ReplyChips, TeamCard } from "../right-hand/TeamCard";
import { TeamWeek } from "../right-hand/TeamWeekCard";
import { botColor } from "../shared/bot-color";
import { AgentFace, Face, withAgentFaces } from "../shared/Face";
import { useColors, useDirectory, useMeId, useMyHandle, useNamesComputers, useOrgId, useWhen } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { tapHaptic } from "../shared/parts";
import { VoiceMessage } from "../voice/VoiceMessage";
import { FilesTextOnlyFix, ReceiptMark } from "./AgentReceipts";
import { AnswerSources, type ReplyAnswers } from "./Answers";
import { secretRequestOf } from "./ask-store";
import { bubbleGlass } from "./bubble-glass";
import { ChatMedia } from "./ChatMedia";
import { ClippedMessage } from "./ClippedMessage";
import { ConsultPairRow, RelayQuote, useRunConsults } from "./ConsultGroup";
import { ApprovalInline, QuestionCard, ThreadLink, ThreadReplyingLink } from "./cards";
import { FeedbackOfferRow } from "./FeedbackOffer";
import { HiddenInstructionsLine } from "./HiddenInstructionsLine";
import { HouseAwayLine } from "./HouseAwayLine";
import { HandedTaskChips, IssueWorkCard } from "./issue-work";
import { keepOpen, keptOpen } from "./kept-sizes";
import { cacheContinued } from "./live";
import {
  approvalIdOf,
  artifactsOf,
  BUBBLES_EDGE,
  BUBBLES_END,
  BUBBLES_FACE,
  CHAT_TEXT_MAX_SCALE,
  chatNameOf,
  chatTimeOf,
  consultationsOf,
  DOUBLE_TAP_MS,
  endsInText,
  hangsUnder,
  hidesBody,
  MSG_AVATAR,
  MSG_GAP,
  MSG_INSET,
  mayStopRun,
  missionCardRef,
  missionLinkOf,
  missionPlanOf,
  nameInk,
  offersOptions,
  pickOf,
  questionOf,
  reactionPills,
  rowFrame,
  savedFilesOf,
  stampRoom,
  workStepsOf,
} from "./logic";
import { BubbleHeadContext, lookRows, RowPartContext, useRhythm, useRowLook } from "./look";
import { MessageSpokenContext, MessageText, NO_SPOKEN_MENU } from "./MessageText";
import { ProofLine } from "./ProofLine";
import { PickContext } from "./pick-context";
import { QuoteAbove, QuotePlate } from "./QuoteLine";
import { ReachLines } from "./ReachLines";
import { Receipts } from "./Receipts";
import { WorkFold } from "./ReplyCard";
import { RoutineReportCard } from "./RoutineReportCard";
import { SecretCard } from "./SecretCard";
import { ModelStandInLine, SpeedFallbackLine, StopPill } from "./StoppedLine";
import { useStopMovedOn, useStoppedRun } from "./stopped-runs";
import { TeamChecks } from "./TeamChecks";
import { SavedTools, TurnTools } from "./ToolCalls";
import { keptTurn, stepLimitOf, stoppedOf, turnOpener } from "./turn";
import { MessageWorkLine } from "./WorkLine";
import { YouTubeCards } from "./YouTubeCards";

/** A run's message asks whether a take over still holds its browser only this recently (older: events only). */
const TRAIL_RECENT_MS = 12 * 60 * 60_000;

/**
 * One message: the face and name (dropped when grouped), a pin mark when
 * pinned, what it consulted, its text, the cards it carries and the reactions. Long press opens its
 * actions (the screen's sheet). An agent's reply takes its live block's place: its tools stay one closed
 * line under its words and what it changed ("Usou N ferramentas"), the same place live, kept and saved, and a
 * stopped one says so with "Continuar". A person's message's
 * receipt is a mark in a line the row already has (`ReceiptMark`), so it never changes the row's height: after the
 * time under my turn, whether an agent read it ("lê na próxima pausa", "leu") or who read it in a DM; at the end of
 * someone else's name line, the agents' receipt of their latest message.
 *
 * What the row holds when it mounts just shows (`skipEntering`): the list mounts a row again each time it comes back
 * into view, and a part that fades in when it changes (a receipt's mark, a decided request's outcome, an undone
 * action's line) faded in again on every scroll. What changes while the row shows still fades in.
 */
export const MessageRow = memo(function MessageRow(props: RowProps) {
  const spoken = useSpokenMenu(props);
  return (
    <LayoutAnimationConfig skipEntering>
      <MessageSpokenContext.Provider value={spoken}>
        <RowBody {...props} />
      </MessageSpokenContext.Provider>
    </LayoutAnimationConfig>
  );
});

/**
 * The message's menu for a screen reader. The row's press area steps aside for one (`accessible={false}`): read whole,
 * it took its words and every file, card and link inside as one element, and a double tap landed in its middle. Its
 * words are their own elements and carry the menu as an action (`MessageSpokenContext`, read by `MessageText`), the
 * files and cards are theirs; a finger still holds the row anywhere (ADR 0035, nested-presses test).
 */
function useSpokenMenu({ message, readOnly = false, onLongPress, onActions }: RowProps) {
  const { t } = useTranslation();
  const open = readOnly ? undefined : (onLongPress ?? onActions);
  return useMemo(
    () =>
      open
        ? {
            accessibilityHint: t("mobile.chat.longPressHint"),
            ...spokenActions([
              {
                name: "longpress",
                label: t("mobile.files.more"),
                run: () => {
                  tapHaptic();
                  open(message);
                },
              },
            ]),
          }
        : NO_SPOKEN_MENU,
    [open, message, t],
  );
}

interface RowProps {
  message: Message;
  grouped: boolean;
  /** Next in its turn, but under something else: it takes a turn's gap. */
  newTurn?: boolean | undefined;
  /** My own row's place in a run of my rows (`runPosition`): the corners it shares square off, the time ends it. */
  run?: RunPosition;
  /** The message it groups under, and whether that one shows its thread's link: what hangs under it ends the run. */
  above?: Message;
  aboveThread?: boolean;
  /** Another agent's words it passes on (`relayedAnswers`): quoted at the top of its words. */
  relay?: RelayedAnswer<Message> | undefined;
  meId: string | null;
  /** Its thread, when it is the root of one the conversation shows as a link. */
  thread?: ThreadInfo;
  /** With no `thread` yet: the agents answering in the thread under it, comma-joined (ADR 0214 / 0261). */
  replying?: string | undefined;
  /** Absent where it is read only. */
  onLongPress?: (m: Message) => void;
  /**
   * The app's sheet of the message's actions, for a screen reader where the hold is the system's menu (iOS): offered on
   * its words as an action (`useSpokenMenu`).
   */
  onActions?: (m: Message) => void;
  onRetry?: (m: Message) => void;
  /** A tap on what it answers. */
  onQuote?: (reply: ReplyRef) => void;
  /** The agents' receipt its mark shows: the latest person's message's, on it or on its turn's first row. */
  receipt?: MessageReceipt;
  /** A DM between people: who read this message, my latest. */
  seenBy?: string;
  /** Shown where the person can't act on it (two agents' conversation): no long press, reactions or block. */
  readOnly?: boolean;
  /** On its thread's own screen: a long message between agents is read whole there. */
  inThread?: boolean;
  /** True while the run that posted this message is still open/waiting (never show "✓ Feito" on a paused turn). */
  runOpen?: boolean;
  /**
   * A reply still being written (its live run's draft): the cards its lines draw, in place of the message's own
   * (`meta.cards`), docs/adr/doug-0054-rich-answers.md.
   */
  answers?: ReplyAnswers;
}

function RowBody({
  message: m,
  grouped: groupedIn,
  newTurn,
  meId,
  thread,
  replying,
  onLongPress,
  onRetry,
  onQuote,
  receipt,
  seenBy,
  readOnly = false,
  inThread = false,
  runOpen = false,
  answers: liveAnswers,
  run: runAt = "solo",
  above,
  aboveThread = false,
  relay,
}: RowProps) {
  const { t, i18n } = useTranslation();
  // Mine and not sent for lack of a connection: it waits and goes by itself when the connection is back.
  const offline = useWaiting(m.local === "failed" ? m.clientId : null);
  const dir = useDirectory();
  const c = useColors();
  const when = useWhen();
  const isAgent = m.author.type === "agent";
  const agent = isAgent && m.author.id ? dir.agentById.get(m.author.id) : undefined;
  const accent = agent ? botColor(agentLook(agent)) : undefined;
  const color = agentLook(agent).color;
  const meta = m.meta;
  // An integration app's message (ADR 0251): its mark, its name and an "App" tag, never a person's face or profile.
  const app = m.author.type === "app" ? appAuthor(meta) : null;
  const name = app?.name ?? (dir.nameOf(m.author) || t("mobile.chat.someone"));
  const standIn = modelStandInText(t, meta);
  // What a routine found, told by its agent (as on the web): a small tag, and the report it answers on demand
  // (that report's own line folds into this message). Unfolded, it comes back unfolded with its row (`keptOpen`).
  const routine = routineReplyOf(m);
  // Its report in parts (`meta.routineReport`): a card in place of the tag and the words, the words inside it.
  const routineParts = routine ? routineReportOf(m.meta) : null;
  const [reportOpen, setReportOpen] = useState(() => keptOpen(`report:${m.id}`));
  const qc = useQueryClient();
  const orgId = useOrgId();
  const { org } = useOrg();
  const report = routine?.noticeId
    ? routineReportText(
        [
          ...(qc.getQueryData<Message[]>(keys.messages(orgId, m.channelId)) ?? []),
          ...((m.threadId && qc.getQueryData<Message[]>(keys.thread(orgId, m.channelId, m.threadId))) || []),
        ],
        routine.noticeId,
      )
    : null;
  // A plain reminder: the agent's own message with a "Lembrete" label (the server's prefix dropped).
  const reminder = isReminderMessage(meta);
  // A short reply it gave while its task kept working (the talker): its message, "enquanto trabalha".
  const talker = isAgent && isTalkerReply(meta);
  // A person's message sent through a connected AI app (ADR 0119): "via Claude".
  const via = m.author.type === "person" ? appVia(meta) : null;
  const viaMark = via?.brand ? APP_BRANDS[via.brand] : undefined;
  // What a member wrote to the workspace's WhatsApp number, relayed here as theirs: the number's mark in the bubble's
  // corner, before its time, saying so to a screen reader (the web's rollover, `Message`'s `via`).
  const whatsapp = m.author.type === "person" && fromWhatsApp(meta);
  const whatsappMark = whatsapp ? <WhatsAppVia label={t("apps.whatsappTip", { person: name })} /> : null;
  // What the server wrote itself is said in the person's language; a stopped reply drops the server's note. Where a
  // task ran is said only where the workspace has more than one computer.
  const names = useNamesComputers();
  const said =
    hidesBody(m) || routineParts
      ? ""
      : reminderBody(
          splitCanceled(serverBody(t, listedText(m.body, meta), meta, i18n.language, names), meta).body,
          meta,
        );
  // Calm chat (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04): the reply speaks for itself.
  // Who it asked on the way, which model answered, its receipts and checks are the technical view's.
  const calm = calmChat(org);
  // A review's decision: its body is the agent's instructions, shown whole only in the technical style; people read
  // "@Rosa Aprovado: **Title** V1" and their own words (the review's id opens from its card).
  const decided = org && simpleScreens(org) ? reviewDecisionOf(m.body, meta) : null;
  // A long work's anchor once it's over: no promise left, and dimmed (its line says how it ended).
  // The Doug's stand-in line is its pill's sentence (`NoAiCard`): no text above it too.
  const fullBody = isStandInLine(meta)
    ? ""
    : decided
      ? decidedBody(decided, reviewWords(i18n.language))
      : m.longWork || meta?.bodyCode === "work_auto_moved"
        ? workAnchorBody(t, said, meta, m.longWork, { calm })
        : said;
  // A link to a piece in review is drawn as its card under the words (`ReviewChatCards`): never the raw address too.
  // An agent's line in an answer line's shape that draws nothing never shows, a server from before it read them out
  // included (docs/adr/doug-0054-rich-answers.md).
  const body = withoutReviewLinks(isAgent ? withoutStrayDirectives(fullBody) : fullBody);
  const workOver = Boolean(m.longWork && workIsOver(m.longWork));
  // What a search found, drawn where the reply's lines name it (docs/adr/doug-0054-rich-answers.md); such a reply is
  // never folded under "Ver mais": its cards are what it says.
  const hasAnswers = isAgent && answerRefs(body).length > 0;
  const answers = useMemo(
    () => liveAnswers ?? (isAgent && m.agentRunId ? { runId: m.agentRunId, cards: answerCardsOf(meta) } : undefined),
    [liveAnswers, isAgent, m.agentRunId, meta],
  );
  const sources = useMemo(() => (isAgent ? answerSourcesOf(meta) : []), [isAgent, meta]);
  // The person's pick on a choice card (ADR 0124): one compact line, not a bubble.
  const choiceReply = meta?.choiceReply && body ? <ChoiceReply text={choiceReplyLine(body)} /> : null;
  const consulted = isAgent && m.author.id ? consultationsOf(meta) : [];
  // A long message from one agent to another (ADR 0034): its first paragraph and "Ver mais", which opens the rest in
  // place. On its thread's screen, and where it is read only, it stays whole.
  const talk = useMemo(
    () =>
      isAgent &&
      !inThread &&
      !readOnly &&
      !m.local &&
      talksToAgent(m, (handle) => agentsByAnyHandle([...dir.agentById.values()]).get(handle)?.id)
        ? foldTalk(body, TALK_LINE_CHARS.phone)
        : null,
    [isAgent, inThread, readOnly, m, body, dir.agentById],
  );
  // A GIF or a sticker (ADR 0091); with no words, the message is the picture alone (no empty bubble).
  const media = messageMediaOf(meta);
  // The one an agent adds after its own reply carries the reply's run: the run's tools, questions and stop line
  // stay on the reply, never shown twice.
  const mediaAfter = isAgent && isMediaAfterReply(meta);
  // It talked to other agents for this reply: one pill under it (its run's questions on the run's first message here,
  // and the ones its `meta.consulted` names).
  const reached = useMemo(() => reachHandoffs(m.meta), [m.meta]);
  const rhythm = useRhythm();
  const consults = useRunConsults(
    isAgent && !m.local && !readOnly && !mediaAfter ? m.agentRunId : null,
    m,
    m.id,
    consulted,
    reached,
  );
  // The question whose answer it quotes (`relay`) isn't in the pair row under this reply too.
  const paired = relay ? consults.filter((c) => c.id !== relay.consultation.id) : consults;
  const pair =
    !calm && isAgent && m.author.id && paired.length > 0 ? (
      <ConsultPairRow askerId={m.author.id} channelId={m.channelId} items={paired} />
    ) : null;
  const relayQuote = !calm && relay && !readOnly ? <RelayQuote relay={relay} channelId={m.channelId} /> : null;
  const grouped = groupedIn;
  // A question to another agent (in their DM) carries the asking run: its work shows on that run's reply.
  const ownWork = isAgent && Boolean(m.agentRunId) && !meta?.consultation && !mediaAfter;
  const steps = ownWork ? workStepsOf(meta) : null;
  // Posted by a run answering another agent's question from here (its approval, question, secret): whom it helps.
  const consultations = useConsultations(
    orgId,
    m.channelId,
    isAgent && Boolean(m.agentRunId) && !readOnly && !mediaAfter,
  );
  const helping =
    isAgent && m.agentRunId && !readOnly && !mediaAfter
      ? consultations.data?.find((x) => x.consultedRunId === m.agentRunId)
      : undefined;
  // No `onLongPress` where the system's menu takes the hold (iOS): the row adds nothing of its own to it.
  const press =
    readOnly || !onLongPress
      ? undefined
      : () => {
          tapHaptic();
          onLongPress(m);
        };
  // Two taps on a message send the thumbs up without opening anything: one light tap, the emoji pops where the
  // finger was and the pill grows in under the words; holding still opens the menu with every reaction. The line
  // "Toque duplo = 👍" sits under one agent's message until it has been seen once.
  const reduced = useReducedMotion();
  const cachedReactions = useReactions(orgId, m.id, false);
  const toggleThumbs = useToggleReaction(orgId, m.id);
  const lastTap = useRef(0);
  const [pop, setPop] = useState<{ x: number; y: number; at: number } | null>(null);
  const canReact = !readOnly && !m.local;
  const onTap = canReact
    ? (e: GestureResponderEvent) => {
        const at = Date.now();
        if (at - lastTap.current > DOUBLE_TAP_MS) {
          lastTap.current = at;
          return;
        }
        lastTap.current = 0;
        haptics.light();
        const mine =
          reactionPills(cachedReactions.data ?? m.reactions, meId).find((p) => p.reaction === THUMBS)?.mine ?? false;
        toggleThumbs.mutate({ reaction: THUMBS, on: !mine });
        setPop({ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY, at });
        teachDoubleTap();
      }
    : undefined;
  useEffect(() => {
    if (!pop) return;
    const timer = setTimeout(() => setPop(null), POP_MS);
    return () => clearTimeout(timer);
  }, [pop]);
  const popNode = pop ? (
    <Animated.View
      key={pop.at}
      pointerEvents="none"
      entering={reduced ? undefined : POP_IN}
      exiting={reduced ? undefined : POP_OUT}
      style={[styles.pop, { left: pop.x - POP / 2, top: pop.y - POP / 2 }]}
    >
      <Text style={styles.popEmoji} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
        👍
      </Text>
    </Animated.View>
  ) : null;
  const stopped = isAgent && m.agentRunId && !mediaAfter ? stoppedOf(meta) : null;
  // The reply of a run that reached its step limit: the same line, with Continuar.
  const atLimit = isAgent && m.agentRunId && !stopped && !mediaAfter ? stepLimitOf(meta) : null;
  // A long work's end after its AI provider failed: Continuar under it too.
  const providerCut = isAgent && m.agentRunId && !stopped && !atLimit ? workContinuable(meta) : null;
  // This reply just took its live block's place here: the same tools (and the messages it read) stay, also each time
  // the row comes back into view (`keptTurn`).
  const [kept] = useState(() => (ownWork && m.agentRunId ? keptTurn(m.id, m.agentRunId, Date.now()) : null));
  // The line its block opened with stays above the tools, where it was, instead of moving into them (`turnOpener`).
  const opened = kept ? turnOpener(kept.items, body) : null;
  const approvalId = approvalIdOf(meta);
  const review = missionCardRef(meta, "missionReview");
  const decision = missionCardRef(meta, "missionDecision");
  const plan = missionPlanOf(meta);
  // Preparing the mission's copy of the project failed (ADR 0044): the card with "Tentar de novo".
  const setup = missionSetupOf(meta);
  const link = missionLinkOf(meta);
  const files = artifactsOf(meta);
  // The conversation's open offer: its pick's two buttons go only on that message.
  const offer = useContext(PickContext);
  const aboveReactions = useReactions(orgId, above?.id ?? "", false).data;
  const hasThreadLink = Boolean(thread) && !meta?.missionStart && !(isAgent && m.longWork);
  const run = runAround(
    runAt,
    above ? hangsUnder(above, aboveThread, aboveReactions, meId) : false,
    hangsUnder(m, hasThreadLink, cachedReactions.data, meId),
  );
  const question = isAgent ? questionOf(meta) : null;
  // An agent asks a person for a secret for its computer (ADR 0027).
  const secret = isAgent ? secretRequestOf(meta) : null;
  // An agent proposes a change to the workspace's context or to an agent's instructions: decided right here.
  // The agent needs a person in its browser (ADR 0040): the request, live.
  const handoff = isAgent ? browserHandoffOf(meta) : null;
  // A card in a row of its own under the same author's words stands as far off them as in the same row.
  const cardRow = !body && !media && Boolean(meta?.actionCard || approvalId || question || secret || handoff);
  // Settings it proposes, or a workspace action it asks for: their card (`SettingsProposals`).
  const actionKind = actionCardOf(meta)?.kind;
  const settingsCard = actionKind === "settings_proposal" || actionKind === "workspace_action";
  const rowGap = !grouped || newTurn ? rhythm.turn : cardRow ? rhythm.card : rhythm.part;
  const cardTop = body || media ? rhythm.card - rhythm.part : 0;
  // Where it browsed, or what it did on its desktop, after the run (as on the web): the steps' card.
  // Step summaries, no picture: activity, so with the person's setting off they fold behind "Ver detalhes" with the
  // tool block (`replyWork`, ADR doug-0046).
  const workShown = showsActivity(org);
  const trails =
    isAgent && m.author.id && !m.local
      ? {
          browser: browserTrailOf(meta),
          desktop: desktopTrailOf(meta),
          recent: Date.now() - Date.parse(m.createdAt) < TRAIL_RECENT_MS,
        }
      : null;
  // Calls that have their own card under the message (where it browsed, its desktop) stay out of its tools.
  const onCards: ScreenKind[] = [
    ...(trails?.browser.length ? (["browser"] as const) : []),
    ...(trails?.desktop.length ? (["desktop"] as const) : []),
  ];
  const savedShown = !kept && Boolean(steps && m.agentRunId);
  // Card or line (ADR doug-0046 addendum 2026-11-27): long work in a card, a quick reply's one quiet line, as on the web.
  const workInput = {
    trails: (trails?.browser.length ?? 0) + (trails?.desktop.length ?? 0),
    items: kept ? (opened?.lines ?? kept.items) : null,
    meta: savedShown ? meta : undefined,
    skipScreens: onCards,
  };
  const workLook = isAgent
    ? replyLook(org, {
        ...workInput,
        longWork: m.longWork ?? null,
        durationMs: replyDurationMs(meta),
        delivered: m.local ? 0 : (calm ? calmProofOf : proofOf)(meta).length,
        stopped: Boolean(stopped || atLimit || providerCut),
        showsFiles: replyShowsFiles(meta),
      })
    : "none";
  // The run's own steps under a card's "Passos" or the line: a background work's card shows its plan instead.
  const workFolded = workLook === "line" || (workLook === "card" && !m.longWork);
  const stepCount = replySteps(workInput) || workInput.trails;
  const trailCards =
    trails && m.author.id ? (
      <>
        {trails.browser.length > 0 ? (
          <TrailCard
            agentId={m.author.id}
            runId={m.agentRunId ?? null}
            steps={trails.browser}
            stopped={stopped}
            recent={trails.recent}
          />
        ) : null}
        {trails.desktop.length > 0 ? (
          <TrailCard
            agentId={m.author.id}
            runId={m.agentRunId ?? null}
            steps={trails.desktop}
            stopped={stopped}
            screen="desktop"
          />
        ) : null}
      </>
    ) : null;
  // "Esperando o MacBook Air voltar": its brain's computer is offline (the card, when it says which computer).
  // Waiting for a device someone brought (a phone, another computer): its own pill, with what can be done about it.
  const deviceWait = isAgent && deviceWaitOf(meta) !== null;
  const brainWait = isAgent && !deviceWait && Boolean(brainUnavailableOf(meta)?.machineId);
  // The root of an issue's work thread (asked an agent to implement it): the issue card.
  const issueWork = issueWorkOf(meta);
  // My own message. In the styles that keep it apart, a bubble on the right with no face or name; in the others, a row
  // like anyone's.
  const mine = m.author.type === "person" && Boolean(meId) && m.author.id === meId;
  const look = useRowLook();
  // The name over the words and its time follow the person's Tamanho do texto, as the words do.
  const nameSize = look.text ? chatNameOf(look.text) : undefined;
  const timeSize = look.text ? chatTimeOf(look.text) : undefined;
  const onRight = mine && mineOnRight(look.style);
  const bubbled = look.style === "bubbles";
  const compact = look.style === "compact";
  // A table or code in someone else's bubble takes the conversation's width, out to the screen's margin: at a bubble's
  // own width a table showed two of its columns on a phone (the web's bubble widens the same way).
  const wide = useMemo(() => bubbled && Boolean(body) && hasWideBlock(body ?? ""), [bubbled, body]);
  const { scheme } = useTheme();
  const roles = useRoles(orgId).data?.roles;
  const member = m.author.type === "person" && m.author.id ? dir.memberById.get(m.author.id) : undefined;
  const roleColor = member ? memberRoleColor(member, roles ?? []) : undefined;
  // The redesign (rule 12): in bubbles the name is prominent and in ink (Space Grotesk 700), its role and time small after
  // it; the other looks keep the role's color.
  const nameColor = bubbled || !roleColor ? undefined : nameInk(roleColor as AgentColorName, scheme === "dark");
  // The words on my bubble: the green's own ink on Tom forte (`ownBubble`), the theme's otherwise.
  const solidInk = look.ink ?? undefined;
  const quote = replyOf(meta);
  const myHandle = useMyHandle();
  const mentionsMe = !mine && mentionsReader({ body, meta }, myHandle);

  // The cards it carries: above an agent's tools, which come last.
  const cards = (
    <>
      {issueWork ? (
        <IssueWorkCard work={issueWork} authorId={m.author.type === "person" ? (m.author.id ?? null) : null} />
      ) : null}
      {meta?.missionStart ? <MissionCard threadId={m.id} /> : null}
      {link ? <MissionCard missionId={link.missionId} /> : null}
      {plan ? <PlanCard missionId={plan.missionId} goal={plan.goal} /> : null}
      {review ? <ReviewCard missionId={review.missionId} reviewId={review.id} /> : null}
      <ReviewChatCards body={fullBody} meta={meta} />
      {setup ? (
        <SetupFailedCard
          {...(setup.missionId ? { missionId: setup.missionId } : {})}
          threadId={m.threadId}
          error={setup.error}
          {...(setup.reason === "branch_missing" ? { lostBranch: setup.branch ?? null } : {})}
        />
      ) : null}
    </>
  );
  const missionDecision = decision ? <DecisionCard missionId={decision.missionId} decisionId={decision.id} /> : null;
  // A phone call Doug placed (the redesign's "Me ligue" and "Ligar para alguém"): its progress and transcript, a card.
  const phoneCall = phoneCallOf(meta as Record<string, unknown> | null | undefined);
  // Under everything: the thread it started, its reactions and whether it went out.
  const foot = (
    <>
      {/* A background-work anchor opens its task's thread from its card (with the reply count there), so no second
          thread chip under it (ADR 0121 addendum 2026-11-29). */}
      {hasThreadLink && thread ? (
        <View style={onRight ? styles.meEnd : undefined}>
          <ThreadLink thread={thread} />
        </View>
      ) : replying && !m.local ? (
        <View style={onRight ? styles.meEnd : undefined}>
          <ThreadReplyingLink channelId={m.channelId} threadId={m.id} agentIds={replying.split(",")} />
        </View>
      ) : null}
      {readOnly ? null : <Reactions message={m} meId={meId} end={onRight} />}
      {m.local === "pending" && meta?.voiceAccepted === true ? null : m.local === "pending" ||
        (m.local === "failed" && offline) ? (
        <Sending offline={offline} end={onRight} />
      ) : m.local === "failed" ? (
        // A 16-point caption: 14 of slop gives the retry its 44-point target.
        <Pressable
          onPress={() => onRetry?.(m)}
          accessibilityRole="button"
          hitSlop={14}
          style={({ pressed }) => pressed && styles.pressedDim}
        >
          <Text variant="caption" tone="danger" style={onRight ? styles.meStatus : undefined}>
            {sendFailureText(t, m.sendFailure, i18n.language)}
          </Text>
          <Text variant="caption" tone="ink" style={[styles.retry, onRight ? styles.meStatus : undefined]}>
            {t(sendNeedsEdit(m.sendFailure) ? "channel.editSend" : "channel.retrySend")}
          </Text>
          {/* Why, as it came: a voice note that never left says what stopped it instead of waiting in silence. */}
          {typeof meta?.sendError === "string" ? (
            <Text variant="caption" tone="faint" numberOfLines={2} style={onRight ? styles.meStatus : undefined}>
              {meta.sendError}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
    </>
  );

  if (onRight) {
    // Tom forte keeps the brand's green bubble; any other tone is the redesign's glass.
    const strongMine = look.tone === "strong";
    const myGlass = bubbleGlass(scheme, true);
    // In a group, "Você · 09:12" over the first of a run of my rows, as anyone's name over theirs (rule 12); a DM's two
    // sides already say who spoke.
    const meLine = bubbled && look.names && (run === "start" || run === "solo") && !m.local;
    // The time and marks inside my bubble: the green's own ink on Tom forte, else the glass's (`bubbleGlass` stamp).
    const stampInk = solidInk ?? (strongMine ? undefined : (myGlass.stamp ?? undefined));
    const stampBeside = Boolean(body) && endsInText(body);
    // Every bubble of mine that came from WhatsApp keeps the mark, also where it shows no time (a DM, a run's first
    // row under "Você · 09:12"): the stamp is then the mark alone.
    const stamp = (timed: boolean) => (
      <View style={stampBeside ? styles.stampCorner : styles.stamp}>
        {whatsappMark}
        {timed ? (
          <>
            <Text variant="caption" tone="muted" style={stampInk ? { color: stampInk } : undefined}>
              {when.time(m.createdAt)}
            </Text>
            <ReceiptMark message={m} mine receipt={receipt} seenBy={seenBy} {...(stampInk ? { ink: stampInk } : {})} />
          </>
        ) : null}
      </View>
    );
    // A voice message and a choice's answer lead with their own player or line, so their time stays under them.
    const myBubble = bubbled && Boolean(body) && !voiceOf(meta) && !choiceReply;
    // A one-to-one conversation shows no times in its bubbles (the redesign's DM); a group says "Você · 09:12" over the
    // first of a run and the time at the end of the others.
    const myStamp = myBubble && !m.local && !meLine && look.names;
    const myMark = myBubble && !m.local && whatsapp;
    const player = voiceOf(meta) ? (
      <View style={styles.meFiles}>
        <VoiceMessage message={m} mine />
      </View>
    ) : null;
    // A choice's answer, the bubble (a voice message's typed words, its player under them), or a voice message's
    // player, the GIF or sticker or the files of a message with no words, leads.
    const lead = choiceReply ? (
      <View style={styles.meFiles}>{choiceReply}</View>
    ) : body ? (
      <View
        style={[
          bubbled ? lookRows.bubble : styles.bubble,
          styles.bubbleEnd,
          // At most 280 wide (`.mine`): a long one wraps instead of running to the conversation's edge.
          styles.mineMax,
          BUBBLE_RUN[run],
          // My bubble: the redesign's glass (`bubbleGlass`: neutral in dark, pale green in light), its rim a per-side
          // border; with Tom forte the brand's green itself (`ownBubble`).
          strongMine
            ? { backgroundColor: look.fill ?? c.bubble, borderColor: look.edge ?? c.bubbleEdge }
            : {
                backgroundColor: myGlass.base,
                ...myGlass.look.rim,
                borderWidth: myGlass.look.rimWidth,
                overflow: "hidden",
              },
        ]}
      >
        {quote ? <QuotePlate reply={quote} onJump={onQuote} {...(solidInk ? { ink: solidInk } : {})} /> : null}
        <View style={bubbled ? (stampBeside ? styles.bubbleLine : styles.bubbleLineRow) : undefined}>
          <View style={bubbled && !stampBeside ? styles.bubbleWords : undefined}>
            <ClippedMessage id={m.id} behind={[strongMine ? (look.fill ?? c.bubble) : myGlass.base]} ink={solidInk}>
              <MessageText
                mine
                body={body}
                room={
                  (myStamp || myMark) && stampBeside
                    ? stampRoom(myStamp ? when.time(m.createdAt) : "", myStamp, myMark)
                    : undefined
                }
                muted={m.local === "pending"}
                selectable={false}
                accent={accent}
                channelRefs={channelRefsOf(m.meta)}
                everyone={m.meta?.mentionsEveryone === true}
                {...(solidInk ? { ink: solidInk } : {})}
              />
            </ClippedMessage>
          </View>
          {myStamp || myMark ? stamp(myStamp) : null}
        </View>
      </View>
    ) : player ? (
      player
    ) : media ? (
      <View style={styles.meFiles}>
        <ChatMedia media={media} align="end" liveId={m.id} />
      </View>
    ) : files.length > 0 ? (
      <View style={styles.meFiles}>
        <MessageFiles files={files} align="end" />
      </View>
    ) : null;
    return (
      <Pressable
        onPress={onTap}
        onLongPress={press}
        delayLongPress={380}
        // Its words, files and cards are each their own element; the menu rides on the words (`useSpokenMenu`).
        accessible={false}
        style={({ pressed }) => [styles.me, rowFrame(rhythm.block, rowGap), pressed && press && styles.mePressed]}
      >
        <RowPartContext.Provider value={cardTop}>
          <View style={[styles.meParts, { gap: rhythm.part }]}>
            {m.pinned ? (
              <View style={[styles.pinLine, styles.meEnd, { marginBottom: PIN_GAP - rhythm.part }]}>
                <PinMark />
                <Text variant="caption" tone="faint">
                  {t("mobile.pins.mark")}
                </Text>
              </View>
            ) : null}
            {meLine ? (
              <View style={[styles.meLine, styles.meEnd]}>
                <Text variant="footnote" tone="ink" style={[styles.youName, nameSize]} numberOfLines={1}>
                  {t("mobile.vidro.chat.you")}
                </Text>
                <Text variant="caption" tone="faint" style={timeSize}>
                  {when.time(m.createdAt)}
                </Text>
                <ReceiptMark message={m} mine receipt={receipt} seenBy={seenBy} />
              </View>
            ) : null}
            {/* With no words there is no bubble to hold it. */}
            {quote && (!body || choiceReply) ? (
              <View style={styles.meEnd}>
                <QuotePlate reply={quote} onJump={onQuote} />
              </View>
            ) : null}
            {lead}
            {body ? player : null}
            {body && media ? (
              <View style={styles.meFiles}>
                <ChatMedia media={media} align="end" liveId={m.id} />
              </View>
            ) : null}
            {(choiceReply || body || player || media) && files.length > 0 ? (
              <View style={styles.meFiles}>
                <MessageFiles files={files} align="end" />
              </View>
            ) : null}
            {cards}
            {phoneCall ? <PhoneCallCard call={phoneCall} /> : null}
            {missionDecision}
            {foot}
          </View>
        </RowPartContext.Provider>
        {/* One time per run of my rows (they group a few minutes apart), under its last, the receipt's mark ending
            its line; a send in flight says so. */}
        {!m.local && (run === "end" || run === "solo") && !myBubble ? (
          <View style={[styles.meTime, { marginTop: rhythm.part / 2 }]}>
            <Text variant="caption" tone="faint">
              {when.time(m.createdAt)}
            </Text>
            <ReceiptMark message={m} mine receipt={receipt} seenBy={seenBy} />
          </View>
        ) : null}
        {popNode}
      </Pressable>
    );
  }

  const tagged = Boolean(app || reminder || via || routine || talker || helping || m.pinned);
  const nameLine = !grouped && (look.names || tagged);
  // A message that is only a request (an approval, a question, a secret) dates itself on its card
  // (`BubbleHeadContext`): the time it was asked while it waits, when it ended once it has, never both, so its name
  // line keeps none. In bubbles it is a bubble of its own: its name leads the card's top line, not a line above it.
  // Compact keeps its times on the pull, as every row of it.
  const askOnly =
    nameLine &&
    !body &&
    !media &&
    !deviceWait &&
    !brainWait &&
    !choiceReply &&
    !voiceOf(meta) &&
    [approvalId, question, secret].filter(Boolean).length === 1;

  // Under a name, or in a bubble with it: the same line, its time last. In `bubbles` it goes in the bubble's end when
  // there is one; in a DM's bubble the line is only what a tag has to say. A row with no bubble (a card alone) keeps
  // the name ahead of its time, as anywhere else: a time alone beside a face reads as a broken line.
  const who = (inBubble: boolean) => (
    <View
      style={[
        styles.who,
        m.author.type === "person" && !inBubble && !compact && styles.whoRoom,
        (inBubble || compact || !words) && styles.whoTight,
      ]}
    >
      {!inBubble || look.names ? (
        <Text
          variant="footnote"
          tone="ink2"
          style={[styles.name, bubbled && styles.nameProminent, nameSize, nameColor ? { color: nameColor } : undefined]}
          numberOfLines={1}
          maxFontSizeMultiplier={nameSize ? CHAT_TEXT_MAX_SCALE : undefined}
        >
          {name}
        </Text>
      ) : null}
      {app ? <Tag icon="bolt" label={t("integrations.badge")} hint={t("integrations.appTip", { name })} /> : null}
      {app?.sender ? (
        <Tag
          icon="person"
          label={t("integrations.sender", { sender: app.sender })}
          hint={t("integrations.senderTip", { sender: app.sender, name })}
        />
      ) : null}
      {reminder ? <Tag icon="bell" label={t("channel.reminder")} /> : null}
      {via ? (
        <Tag
          icon="sparkle"
          lead={viaMark ? <ProviderLogo id={viaMark} size="xs" /> : undefined}
          label={t("apps.via", { name: via.name })}
          hint={t("apps.viaTip", { person: name, name: via.name })}
        />
      ) : null}
      {routine && !routineParts ? (
        // The tag opens the routine (Rotinas, as on the web); "Ver relatório" beside it unfolds the report.
        <Tag
          icon="routines"
          label={t("channel.routineTag", { name: routine.name })}
          onPress={() => router.push(routineHref(routine.id))}
          hint={t("channel.routineTagTip")}
        />
      ) : null}
      {routine && report ? (
        <Pressable
          onPress={() => {
            keepOpen(`report:${m.id}`, !reportOpen);
            setReportOpen(!reportOpen);
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: reportOpen }}
          hitSlop={NAME_LINE_SLOP}
          style={({ pressed }) => [styles.shrink, pressed && styles.pressedDim]}
        >
          <Text variant="caption" tone="muted" numberOfLines={1} style={styles.medium}>
            {reportOpen ? t("channel.routineReportHide") : t("channel.routineReport")}
          </Text>
        </Pressable>
      ) : null}
      {talker ? (
        <Text
          variant="caption"
          // In a bubble the quiet words take `muted`: `faint` is under 4.5:1 on the dark bubble's fill.
          tone={inBubble ? "muted" : "faint"}
          numberOfLines={1}
          style={styles.shrink}
          accessibilityHint={t(talkerWaited(meta) ? "chat.notice.talkerWaitingTip" : "chat.notice.talkerTip")}
        >
          {t(talkerWaited(meta) ? "chat.notice.talkerWaiting" : "chat.notice.talker")}
        </Text>
      ) : null}
      {helping ? <HelpingTag consultation={helping} channelId={m.channelId} inBubble={inBubble} /> : null}
      {!reminder && !routine && !talker && !helping && agent?.role && !inBubble && !compact ? (
        <Text variant="caption" tone="faint" numberOfLines={1} style={styles.shrink}>
          {bubbled && !askOnly ? `${agent.role} · ${when.time(m.createdAt)}` : agent.role}
        </Text>
      ) : null}
      {/* A message that is only a request dates itself on its card (`askOnly`). */}
      {inBubble ||
      compact ||
      askOnly ||
      (bubbled && !reminder && !routine && !talker && !helping && agent?.role) ? null : (
        <Text
          variant="footnote"
          tone="faint"
          style={timeSize}
          maxFontSizeMultiplier={timeSize ? CHAT_TEXT_MAX_SCALE : undefined}
        >
          {when.time(m.createdAt)}
        </Text>
      )}
      {brainWait ? <AwayPill message={m} /> : null}
      {m.pinned ? <PinMark /> : null}
      {(receipt || seenBy) && !m.local && !inBubble ? (
        <View style={compact ? undefined : [styles.whoMark, nameSize ? { height: nameSize.lineHeight } : null]}>
          <ReceiptMark message={m} mine={mine} receipt={receipt} seenBy={seenBy} />
        </View>
      ) : null}
    </View>
  );
  const pinLine =
    grouped && m.pinned ? (
      <View style={[styles.pinLine, { marginBottom: PIN_GAP }]}>
        <PinMark />
        <Text variant="caption" tone="faint">
          {t("mobile.pins.mark")}
        </Text>
      </View>
    ) : null;
  // The bubble holds its words, the tags of its name line and, at its end, the time; a row with none keeps its line.
  const inBubble = bubbled && Boolean(body) && !brainWait && !deviceWait && !choiceReply;
  // What is painted behind someone else's words, bottom first: the screen, then the bubble or a mention's tint.
  const tinted = mentionsMe ? [c.bg, `${c.amber}${bubbled ? "21" : "17"}`] : null;
  // Someone else's bubble, a person's or an agent's: the redesign's neutral glass (a mention of me keeps its amber
  // tint). Everyone speaks in bubbles (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04).
  const theirsGlass = bubbled && !mentionsMe ? bubbleGlass(scheme, false) : null;
  const behindWords = tinted ?? [bubbled ? bubbleGlass(scheme, false).base : c.bg];
  const messageWords = body ? (
    <MessageText
      body={body}
      muted={m.local === "pending"}
      selectable={false}
      accent={accent}
      channelRefs={channelRefsOf(m.meta)}
      everyone={m.meta?.mentionsEveryone === true}
      answers={answers}
    />
  ) : null;
  // The time ends a bubble of someone else's words (a person's, or a mention of me's), over the corner of its last
  // line: the room it takes there is part of the words' own layout (`stampRoom`), so it fits beside them or breaks
  // the line in the one pass that also measures the bubble's height. An agent's bubble wears it as a person's does.
  const theirStamp = bubbled && Boolean(body) && !brainWait && !deviceWait && !choiceReply;
  // A text that ends in a card or a table has no last line to share: its time goes under it, in the flow.
  const stampBeside = Boolean(body) && endsInText(body);
  const theirRoom =
    theirStamp && stampBeside ? stampRoom(when.time(m.createdAt), Boolean(receipt || seenBy), whatsapp) : undefined;
  const saying = (text: string) => (
    <MessageText
      body={text}
      muted={m.local === "pending" || workOver}
      selectable={false}
      accent={accent}
      channelRefs={channelRefsOf(m.meta)}
      everyone={m.meta?.mentionsEveryone === true}
      answers={answers}
      room={theirRoom}
    />
  );
  const words = deviceWait ? (
    <DeviceWait message={m} fallback={messageWords} />
  ) : brainWait ? (
    <BrainWait message={m} fallback={messageWords} />
  ) : choiceReply ? (
    choiceReply
  ) : hasAnswers ? (
    saying(body)
  ) : body ? (
    <ClippedMessage id={m.id} behind={behindWords} lead={talk ? saying(talk.lead) : undefined}>
      {saying(body)}
    </ClippedMessage>
  ) : null;
  // An agent's words sit in a rounded bubble on the left as a person's do, mine on the right (ADR doug-0046 addendum
  // 2026-12-04, as Muse and the chat apps the owner picked). The row's frame for any of an agent's rows, a card's alone
  // included (an approval, a question, a wait): from where its words start to the column's end, so its cards stand
  // outside the bubble at the mockups' width; the bubble itself keeps the room a person's keeps on the other side.
  const agentFrame = bubbled && isAgent && !mentionsMe;
  const askAlone = bubbled && askOnly;
  const bubbleHead = askOnly && !compact ? { who: askAlone ? who(true) : null, time: when.time(m.createdAt) } : null;
  const opener = opened?.said ? <MessageText body={opened.said} selectable={false} accent={accent} /> : null;
  // Outside a bubble the line it opened with is a part of its own, as the web's second text.
  const openerPart = opener && words ? <View style={{ marginBottom: rhythm.part }}>{opener}</View> : opener;
  const reportOpened =
    report && reportOpen ? (
      <View
        style={[
          styles.report,
          { borderLeftColor: c.line },
          (inBubble || opener || words) && { marginBottom: rhythm.part },
        ]}
      >
        <MessageText body={report} />
      </View>
    ) : null;

  const quoteAbove = Boolean(quote && !inBubble);
  const nameOrWords = Boolean(
    inBubble || (nameLine && !askAlone) || pinLine || reportOpened || opener || relayQuote || words,
  );
  return (
    <>
      {quote && !inBubble ? <QuoteAbove look={look} reply={quote} onJump={onQuote} gap={rowGap} /> : null}
      <Pressable
        onPress={onTap}
        onLongPress={press}
        delayLongPress={380}
        // Its words, files and cards are each their own element; the menu rides on the words (`useSpokenMenu`).
        accessible={false}
        style={({ pressed }) => [
          styles.msg,
          bubbled && lookRows.bubblesRow,
          agentFrame && lookRows.bareRow,
          compact && lookRows.compactRow,
          rowFrame(rhythm.block, rowGap),
          // On the quote it answers, its plate never over it.
          quoteAbove && styles.replied,
          // A mention of me: the row's tint says it, with round corners; no accent bar on its left edge. In bubbles the
          // bubble says it.
          mentionsMe && !inBubble && { backgroundColor: `${c.amber}17`, borderRadius: 14 },
          pressed && press && { backgroundColor: c.sunken },
        ]}
      >
        {compact ? (
          <Text variant="caption" tone="faint" style={lookRows.compactClock}>
            {when.time(m.createdAt)}
          </Text>
        ) : null}
        {look.faces ? (
          <View style={[styles.avslot, bubbled && lookRows.bubblesSlot, compact && lookRows.compactSlot]}>
            {grouped ? (
              // A grouped row's receipt in its face's place, on its first line: a tap opens who it went to.
              (receipt || seenBy) && !m.local && !inBubble ? (
                <View style={[styles.slotMark, { height: look.text?.lineHeight ?? 24 }]}>
                  <ReceiptMark message={m} mine={mine} receipt={receipt} seenBy={seenBy} />
                </View>
              ) : null
            ) : app ? (
              <AppMark color={app.color} name={app.name} size={compact ? 18 : bubbled ? BUBBLES_FACE : MSG_AVATAR} />
            ) : (
              <Face who={m.author} channelId={m.channelId} size={compact ? 18 : bubbled ? BUBBLES_FACE : MSG_AVATAR} />
            )}
          </View>
        ) : null}
        <View style={[styles.body, { gap: rhythm.part }]}>
          <RowPartContext.Provider value={cardTop}>
            {nameOrWords ? (
              <View>
                {inBubble ? (
                  <>
                    {pinLine}
                    {reportOpened}
                    <View
                      style={[
                        lookRows.bubble,
                        wide && (agentFrame ? styles.wideAgentBubble : styles.wideBubble),
                        OTHER_RUN[run],
                        agentFrame && !wide && lookRows.agentBubble,
                        theirsGlass
                          ? {
                              backgroundColor: theirsGlass.base,
                              ...theirsGlass.look.rim,
                              borderWidth: theirsGlass.look.rimWidth,
                              overflow: "hidden",
                            }
                          : { backgroundColor: `${c.amber}21`, borderColor: `${c.amber}40` },
                      ]}
                    >
                      {!grouped && (look.names || tagged) ? who(true) : null}
                      {quote ? <QuotePlate reply={quote} onJump={onQuote} /> : null}
                      {relayQuote}
                      {opener}
                      <View style={[stampBeside ? styles.bubbleLine : styles.bubbleLineRow, wide && styles.wideLine]}>
                        {stampBeside ? words : <View style={styles.bubbleWords}>{words}</View>}
                        {theirStamp ? (
                          <View style={stampBeside ? styles.stampCorner : styles.stamp}>
                            {whatsappMark}
                            <Text variant="caption" tone="muted">
                              {when.time(m.createdAt)}
                            </Text>
                            {receipt || seenBy ? (
                              <ReceiptMark message={m} mine={mine} receipt={receipt} seenBy={seenBy} />
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    </View>
                  </>
                ) : compact && !grouped && (look.names || tagged) ? (
                  <>
                    <View style={styles.compactLine}>
                      {who(false)}
                      {!reportOpened && !opener && !relayQuote ? words : null}
                    </View>
                    {reportOpened}
                    {openerPart}
                    {relayQuote}
                    {reportOpened || opener || relayQuote ? words : null}
                  </>
                ) : (
                  <>
                    {/* In a one-to-one conversation the header says who (the redesign's DM: the face and the words). */}
                    {grouped || (!look.names && !tagged) ? null : who(false)}
                    {pinLine}
                    {reportOpened}
                    {openerPart}
                    {relayQuote}
                    {words}
                  </>
                )}
              </View>
            ) : null}
            {routine && routineParts ? (
              <RoutineReportCard routineId={routine.id} name={routine.name} parts={routineParts} text={m.body} />
            ) : null}
            {sources.length > 0 ? <AnswerSources sources={sources} /> : null}
            {m.body ? <YouTubeCards body={m.body} /> : null}
            {media ? <ChatMedia media={media} liveId={m.id} /> : null}
            {voiceOf(meta) ? <VoiceMessage message={m} /> : null}
            {/* The agents it talked to for this reply: their pill right under what it said. */}
            {pair}
            {!calm && isAgent && meta?.speedFallback === true ? <SpeedFallbackLine message={m} /> : null}
            {!calm && isAgent && standIn ? <ModelStandInLine message={m} text={standIn} /> : null}
            {(stopped || atLimit || providerCut) && m.agentRunId ? (
              <StoppedLine
                message={m}
                runId={m.agentRunId}
                stopped={
                  stopped ?? {
                    byUserId: null,
                    byAgentId: null,
                    code: null,
                    continuedRunId: atLimit?.continuedRunId ?? providerCut?.continuedRunId ?? null,
                  }
                }
                limit={providerCut ? "failed" : atLimit ? (atLimit.stuck ? "stuck" : "steps") : undefined}
              />
            ) : null}
            {!calm && isAgent && m.actions?.length ? <Receipts message={m} onTap={onTap} onLongPress={press} /> : null}
            {isAgent ? <HandedTaskChips message={m} /> : null}
            {!calm && isAgent ? <TeamChecks message={m} /> : null}
            {isAgent ? <ReachLines message={m} /> : null}
            {isAgent && feedbackOfferOf(meta) ? <FeedbackOfferRow message={m} /> : null}
            {isAgent && m.longWork ? <MessageWorkLine message={m} replyCount={thread?.replyCount ?? 0} /> : null}
            {files.length > 0 ? (
              <MessageFiles
                files={files}
                {...(isAgent
                  ? {
                      // Options only when it marked one (`offersOptions`): several files alone are a delivery.
                      ...(offersOptions(meta) ? { pick: pickOf(meta) } : {}),
                      saved: savedFilesOf(meta),
                      ...(offer?.messageId === m.id
                        ? { onUse: (n: number) => offer.use(m, n), onChange: () => offer.change(m) }
                        : {}),
                    }
                  : {})}
              />
            ) : null}
            {/* What it is still making holds its place, then is the file (ADR doug-0011). */}
            {isAgent ? <GenerationsInReply message={m} /> : null}
            {/* What it delivered (docs/adr/doug-0040-proof-on-delivery.md); with the work folded it ends the fold's line
                instead, under the tools (ADR doug-0046): one quiet line under a reply, never two. */}
            {isAgent && (calm || workLook !== "card") ? <ProofLine message={m} /> : null}
            {/* Never folded away with the work: a warning the people read with the reply (ADR 0117, addendum). */}
            {isAgent ? <HiddenInstructionsLine message={m} /> : null}
            {isAgent ? <HouseAwayLine message={m} /> : null}
            {workShown ? trailCards : null}
            {cards}
            {phoneCall ? <PhoneCallCard call={phoneCall} /> : null}
            {/* Its tools after its words, what it changed and its cards: the same place live, kept and saved. Left
                open, they come back open (`keptOpen`). */}
            {workLook === "none" ? null : kept ? (
              <TurnTools
                items={opened?.lines ?? kept.items}
                agentName={agent?.name ?? name}
                color={color}
                done
                settled
                keep={`tools:${m.id}`}
              />
            ) : workShown && savedShown && m.agentRunId ? (
              <SavedTools
                runId={m.agentRunId}
                meta={meta}
                agentName={agent?.name ?? name}
                color={color}
                skipScreens={onCards}
                keep={`tools:${m.id}`}
              />
            ) : null}
            {/* Long work: one card with what it delivered and its steps folded; a quick reply: one quiet line opening
                its steps (ADR doug-0046 addendum 2026-11-27, doug-0040). A background work's card is its own. */}
            {workFolded ? (
              <WorkFold
                card={
                  workLook === "card"
                    ? {
                        title: replyCardDone(t, replyDurationMs(meta)),
                        chips: <ProofLine message={m} />,
                        stepsLabel: stepCount > 0 ? t("work.card.stepsAll", { count: stepCount }) : null,
                      }
                    : null
                }
                line={
                  runOpen && stepCount > 0
                    ? t("work.card.stepsAll", { count: stepCount })
                    : replyLineText(t, { done: true, steps: stepCount })
                }
                done={!runOpen}
                keep={`details:${m.id}`}
              >
                {trailCards}
                {kept ? (
                  <TurnTools
                    items={opened?.lines ?? kept.items}
                    agentName={agent?.name ?? name}
                    color={color}
                    done
                    settled
                    keep={`tools:${m.id}`}
                    inDetails
                  />
                ) : savedShown && m.agentRunId ? (
                  <SavedTools
                    runId={m.agentRunId}
                    meta={meta}
                    agentName={agent?.name ?? name}
                    color={color}
                    skipScreens={onCards}
                    keep={`tools:${m.id}`}
                    inDetails
                  />
                ) : null}
              </WorkFold>
            ) : null}
            {/* What waits for a person's click comes last, after the words and the tools. Each card with work of its
                own before it knows it has nothing to show (queries, the directory, a clock) is drawn only on a
                message that carries it: under every agent's message, a scroll paid for all of them on each row. */}
            {isAgent && noAiCardOf(meta) ? <NoAiCard message={m} /> : null}
            {isAgent && stretchCardOf(meta) ? <StretchCard message={m} /> : null}
            {isAgent && costlyProposalOf(meta) ? <CostlyProposalCard message={m} /> : null}
            {isAgent && usagePauseCardOf(meta) ? <UsagePauseCard message={m} /> : null}
            {isAgent && usageWaitOf(meta) ? <UsageWaitCancel message={m} /> : null}
            {isAgent && messageToolOff(meta) ? <WaitToolOffAction message={m} /> : null}
            <BubbleHeadContext.Provider value={bubbleHead}>
              {isAgent ? <ProposalCard message={m} /> : null}
              {isAgent ? <TeamCard message={m} /> : null}
              {isAgent && replyChipsOf(meta) ? <ReplyChips message={m} /> : null}
              {isAgent ? <OfferCard message={m} /> : null}
              {isAgent && filesTextOnlyOf(meta) ? <FilesTextOnlyFix message={m} /> : null}
              {isAgent ? <InstructionProposals message={m} /> : null}
              {isAgent && settingsCard ? <SettingsProposals message={m} /> : null}
              {isAgent ? <TeamWeek message={m} /> : null}
              {approvalId ? <ApprovalInline approvalId={approvalId} messageId={m.id} /> : null}
              {handoff ? <HandoffCard handoff={handoff} /> : null}
              {question ? <QuestionCard key={`${question.id}:${question.status}`} question={question} /> : null}
              {secret ? <SecretCard key={secret.id} request={secret} /> : null}
            </BubbleHeadContext.Provider>
            {missionDecision}
            {foot}
          </RowPartContext.Provider>
        </View>
        {popNode}
      </Pressable>
    </>
  );
}

/**
 * The words without the links to pieces in review (`/org/<id>/review/<id>`), which the message draws as cards, and
 * without the colon or dash left hanging before one ("mandei para revisão: <link>" reads "mandei para revisão.").
 */
export function withoutReviewLinks(text: string): string {
  if (!/\/review\/[0-9a-f-]{36}/i.test(text)) return text;
  return text
    .replace(/\s*[:\-–—]?\s*<?https?:\/\/[^\s<>]*\/org\/[0-9a-f-]{36}\/review\/[0-9a-f-]{36}[^\s<>]*>?/gi, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim()
    .replace(/([^.!?…])$/, "$1.");
}

/** Reactions are stored by name: the thumbs up is `+1` (feedback to the agent). */
const THUMBS = "+1";
/** The emoji that pops where the finger was: its box, and how long it stays. */
const POP = 24;
const POP_MS = 420;

let taught: boolean | null = null;
/** A double tap was learned: kept, so the stored mark stays what the app had (the hint itself is gone). */
function teachDoubleTap() {
  if (taught === true) return;
  taught = true;
  writeValueSync(STORED.doubleTapTaught, "1");
}
/** My message on its way: "Enviando" only past half a second; offline, a clock and when it will go. */
function Sending({ offline, end }: { offline: boolean; end: boolean }) {
  const { t } = useTranslation();
  const c = useColors();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 500);
    return () => clearTimeout(timer);
  }, []);
  if (!offline && !slow) return null;
  return (
    <View style={[styles.status, end && styles.statusEnd]}>
      {offline ? <Icon name="clock" size={12} color={c.faint} /> : <InkOrbit size={10} color={c.faint} />}
      <Text variant="caption" tone="faint">
        {offline ? t("mobile.chat.offlineWait") : t("mobile.chat.sending")}
      </Text>
    </View>
  );
}

/**
 * A reply someone stopped: what it wrote stays, with one pill under it, "You stopped Ada · 14:16 | Continue | Add a
 * reason" ("At the step limit | Continue" under the reply of a run that reached its step limit). The run's stop
 * notice, when the conversation has it, gives the pill its words (who, the reason, "Add a reason") and draws nothing
 * itself (`stoppedRunsOf`). Continue picks up from where it stopped (a new run) and goes away once it did, for
 * everyone.
 */
function StoppedLine({
  message: m,
  runId,
  stopped,
  limit,
}: {
  message: Message;
  runId: string;
  stopped: ReplyStop & { continuedRunId: string | null };
  /**
   * It ended at its step limit, or because it got stuck, or its long work failed on its AI provider (the end's text
   * already says so, so only Continue shows): nobody stopped it.
   */
  limit?: "steps" | "stuck" | "failed";
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const meId = useMeId();
  const dir = useDirectory();
  const { colors: c, shadows } = useTheme();
  const [busy, setBusy] = useState(false);
  // The stop's notice, when it is in this conversation: who stopped it, the reason, its time.
  const stop = useStoppedRun(limit ? null : runId);
  // Continued here or on another device (`run.continued`), or already in the message's meta.
  const continued = useContinuedRun(m.id) ?? stopped.continuedRunId;
  const by = limit ? null : stop?.notice.byUserId || stopped.byUserId;
  const byMe = Boolean(meId) && by === meId;
  // The pill names whoever it can (`stopLine`); these are its words when it can't: the step limit, stuck, the plain
  // stop, or its cause when no person stopped it (an archived agent, a closed workspace).
  const fallback = limit
    ? limit === "failed"
      ? null
      : t(limit === "stuck" ? "mobile.chat.stopped.stuck" : "mobile.chat.stopped.limit")
    : by
      ? t("mobile.chat.stopped.plain")
      : (runErrorText(t, stopped.code) ?? t("mobile.chat.stopped.plain"));
  const owner = m.author.id ? dir.agentById.get(m.author.id)?.ownerUserId : null;
  const loaded = [
    ...(qc.getQueryData<Message[]>(keys.messages(orgId, m.channelId)) ?? []),
    ...((m.threadId && qc.getQueryData<Message[]>(keys.thread(orgId, m.channelId, m.threadId))) || []),
  ];
  // Same people who may stop it (the server checks again): an admin, the agent's owner, or who asked.
  const may =
    byMe ||
    mayStopRun(
      { agentId: m.author.id ?? "", threadId: m.threadId ?? m.id, triggerMessageId: null },
      {
        meId,
        manageAgents: managesAgent(m.author.id ? dir.agentById.get(m.author.id) : undefined),
        agentOwnerId: owner,
        messages: loaded,
      },
    );
  // The agent works here again, or wrote after the stop: it went on, the stop offers nothing.
  const movedOn = useStopMovedOn(runId);
  // Only a stop a person made (also through the right hand) or a run at its limit picks up again: never the system's.
  const open = Boolean(limit || by) && may && !continued && !busy && !movedOn;
  const onContinue = () => {
    setBusy(true);
    api.agents
      .continueRun(orgId, runId)
      .then(({ runId: newRunId }) => cacheContinued(qc, orgId, m.channelId, m.id, newRunId))
      .catch((err: unknown) => {
        setBusy(false);
        // Refused for a reason it can say (already continued, the agent busy here, not allowed): say it.
        // The event or a refetch hides the button when it has no job left.
        const code = errorCode(err);
        toast({
          title: code && CONTINUE_ERRORS.has(code) ? errorText(t, err) : t("mobile.chat.stopped.failed"),
          icon: "x",
        });
      });
  };
  if (fallback === null) {
    // Its text already says why (its long work's provider failed): Continue alone, nothing to say.
    if (!open) return null;
    return (
      <View style={styles.stopped}>
        <PressScale
          onPress={onContinue}
          accessibilityRole="button"
          // 26 points tall in the line: the slop gives it the 44 a finger needs.
          hitSlop={{ top: 9, bottom: 9, left: 4, right: 4 }}
          style={[styles.continue, { backgroundColor: c.raised, boxShadow: `${shadows.e1}, ${shadows.top}` }]}
        >
          <View style={styles.continueIn}>
            <Icon name="play" size={12} color={c.ink} />
            <Text variant="caption" tone="ink" style={styles.medium} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
              {t("mobile.chat.stopped.continue")}
            </Text>
          </View>
        </PressScale>
      </View>
    );
  }
  const agentName = dir.nameOf(m.author) || t("channel.unknownAgent");
  return (
    <View style={styles.stopped}>
      <StopPill
        agent={agentName}
        notice={stop?.notice}
        at={stop?.message.createdAt}
        byUserId={by}
        byAgentId={limit ? null : stopped.byAgentId}
        fallback={fallback}
        cont={
          !continued && (open || busy) ? (
            <EventPillAction
              key="continue"
              lead="play"
              label={t("mobile.chat.stopped.continue")}
              loading={busy}
              onPress={onContinue}
            />
          ) : null
        }
      />
    </View>
  );
}

/** The person's pick sent from a choice card (ADR 0124): a check and what they picked. */
function ChoiceReply({ text }: { text: string }) {
  const c = useColors();
  return (
    <View style={styles.choiceReply}>
      <LineIcon name="check" size={13} color={c.muted} variant="footnote" />
      <Text variant="footnote" tone="ink" style={[styles.medium, styles.shrink]}>
        {text}
      </Text>
    </View>
  );
}

/**
 * A small neutral chip next to the name ("Lembrete", "Rotina «Bom dia»"): icon, no colored dot. With
 * `onPress` it opens what it stands for (the routine a message answers).
 */
/** WhatsApp's mark in a bubble's stamp: where the message came in from, said in words to a screen reader. */
function WhatsAppVia({ label }: { label: string }) {
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label}>
      <WhatsAppMark size={14} />
    </View>
  );
}

function Tag({
  icon,
  lead,
  label,
  onPress,
  hint,
}: {
  icon: "bell" | "clock" | "sparkle" | "routines" | "bolt" | "person";
  /** In place of the icon (an app's mark). */
  lead?: ReactNode;
  label: string;
  onPress?: () => void;
  hint?: string;
}) {
  const c = useColors();
  const chip = (
    <View style={[styles.tag, { backgroundColor: c.sunken }]} accessibilityHint={onPress ? undefined : hint}>
      {lead ?? <Icon name={icon} size={12} color={c.muted} />}
      <Text variant="caption" tone="muted" numberOfLines={1} style={styles.shrink}>
        {label}
      </Text>
    </View>
  );
  if (!onPress) return chip;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityHint={hint}
      hitSlop={NAME_LINE_SLOP}
      style={({ pressed }) => [styles.tagPress, pressed && styles.pressedDim]}
    >
      {chip}
    </Pressable>
  );
}

/** On a card this agent posted while answering another agent's question: "ajudando o Theo · Ver conversa". */
function HelpingTag({
  consultation: c,
  channelId,
  inBubble,
}: {
  consultation: RunConsultation;
  channelId: string;
  inBubble: boolean;
}) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const from = agentGrammar(dir.agentById.get(c.agentId)?.name ?? t("mobile.chat.someone"));
  return (
    <>
      <Text variant="caption" tone={inBubble ? "muted" : "faint"} numberOfLines={1} style={styles.shrink}>
        {withAgentFaces(
          t("chat.consultPanel.helping", { name: from.name, context: from.context }),
          [{ name: from.name, agentId: c.agentId }],
          12,
        )}
      </Text>
      <Pressable
        onPress={() => router.push(consultationHref(c.id, channelId))}
        accessibilityRole="button"
        hitSlop={NAME_LINE_SLOP}
        style={({ pressed }) => [styles.shrink, pressed && styles.pressedDim]}
      >
        <Text variant="caption" tone="muted" numberOfLines={1} style={styles.medium}>
          {t("chat.consultPanel.see")}
        </Text>
      </Pressable>
    </>
  );
}

/** Pinned: a small neutral pin (no colored dot). */
function PinMark() {
  const { t } = useTranslation();
  const c = useColors();
  return (
    <View style={styles.pin} accessible accessibilityLabel={t("mobile.pins.mark")}>
      <Icon name="pin" size={12} color={c.faint} />
    </View>
  );
}

/** People's pills show a count (mine outlined); an agent that reacted shows its face. */
function Reactions({ message: m, meId, end }: { message: Message; meId: string | null; end: boolean }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { colors: c, reducedMotion: reduced } = useTheme();
  const cached = useReactions(orgId, m.id, false);
  const toggle = useToggleReaction(orgId, m.id);
  const pills = reactionPills(cached.data ?? m.reactions, meId);
  const shown = pills.length > 0 && !m.local;
  // A pill someone adds or takes back while the row shows fades and the others slide aside; those there when the row
  // mounts (scrolling to it) just show, and none lingers when the row goes.
  const motion = reduced ? {} : { entering: PILL_IN, exiting: PILL_OUT, layout: PILL_MOVE };
  return (
    <LayoutAnimationConfig skipEntering skipExiting>
      {shown ? (
        <View style={[styles.reacts, end && styles.meEnd]}>
          {pills.flatMap((p) => [
            ...(p.people > 0
              ? [
                  <Animated.View key={`p:${p.reaction}`} {...motion}>
                    {/* The press's own light tap is the toggle's haptic. */}
                    <PressScale
                      onPress={() => toggle.mutate({ reaction: p.reaction, on: !p.mine })}
                      fill={false}
                      // 30 drawn, 44 to the finger; not sideways, where the next pill is 6 away.
                      hitSlop={REACT_SLOP}
                      accessibilityRole="button"
                      accessibilityLabel={t("mobile.chat.reactionLabel", { emoji: p.emoji, count: p.people })}
                      accessibilityState={{ selected: p.mine }}
                      contentStyle={[styles.react, { backgroundColor: c.sunken }, p.mine && { borderColor: c.ink2 }]}
                    >
                      <Text variant="subhead" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
                        {p.emoji}
                      </Text>
                      <Count value={p.people} size={14} />
                    </PressScale>
                  </Animated.View>,
                ]
              : []),
            ...p.agentIds.map((agentId) => (
              <Animated.View
                key={`a:${p.reaction}:${agentId}`}
                {...motion}
                accessible
                accessibilityLabel={t("mobile.chat.agentReacted", { emoji: p.emoji })}
                style={[styles.react, { backgroundColor: c.sunken }]}
              >
                <Text variant="subhead" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
                  {p.emoji}
                </Text>
                <AgentFace agentId={agentId} size={16} live={false} />
              </Animated.View>
            )),
          ])}
        </View>
      ) : null}
    </LayoutAnimationConfig>
  );
}

const REACT_SLOP = { top: 7, bottom: 7 };
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
/** A pill arriving: from 0.95 and clear to whole, in 150 ms (never from nothing). */
const PILL_IN: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ scale: 0.95 }] },
    animations: {
      opacity: withTiming(1, { duration: 150, easing: EASE_OUT }),
      transform: [{ scale: withTiming(1, { duration: 150, easing: EASE_OUT }) }],
    },
  };
};
const PILL_OUT = FadeOut.duration(120);
const PILL_MOVE = LinearTransition.duration(200);
/** The emoji at the finger: in at once, rising a little as it leaves. */
const POP_IN: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { opacity: 0, transform: [{ translateY: 0 }, { scale: 0.95 }] },
    animations: {
      opacity: withTiming(1, { duration: 120, easing: EASE_OUT }),
      transform: [
        { translateY: withTiming(-10, { duration: 300, easing: EASE_OUT }) },
        { scale: withTiming(1, { duration: 150, easing: EASE_OUT }) },
      ],
    },
  };
};
const POP_OUT = FadeOut.duration(160);

/** The turn's last corner, cut as a card's is, on the side my bubble stands. */
const BUBBLE_CUT = 8;
/** Where a bubble meets its neighbour in a run. */
const BUBBLE_JOIN = 8;

/** A row under the quote it answers: they read as one. */
const QUOTE_GAP = 2;
/** A pin's caption stays on its message, as a name on its words. */
const PIN_GAP = 2;

/** The bubble's corners by its place in a run of my rows: the sides it shares with its neighbours square off. */
const BUBBLE_RUN: Record<RunPosition, { borderTopRightRadius?: number; borderBottomRightRadius?: number }> = {
  solo: { borderBottomRightRadius: BUBBLE_CUT },
  start: { borderBottomRightRadius: BUBBLE_JOIN },
  mid: { borderTopRightRadius: BUBBLE_JOIN, borderBottomRightRadius: BUBBLE_JOIN },
  end: { borderTopRightRadius: BUBBLE_JOIN, borderBottomRightRadius: BUBBLE_CUT },
};

/**
 * The corner of anyone else's first bubble beside their face: almost square, so the bubble comes out of whoever speaks
 * (people asked for it, as WhatsApp's).
 */
const BUBBLE_POINT = 4;

/** Anyone else's bubble in `bubbles`: the same, on the left, its run's first corner pointing at the face. */
const OTHER_RUN: Record<RunPosition, { borderTopLeftRadius?: number; borderBottomLeftRadius?: number }> = {
  solo: { borderTopLeftRadius: BUBBLE_POINT },
  start: { borderTopLeftRadius: BUBBLE_POINT },
  mid: { borderTopLeftRadius: BUBBLE_POINT },
  end: { borderTopLeftRadius: BUBBLE_POINT },
};

const styles = StyleSheet.create({
  // Readable turns: more room between turns, a quieter name and time.
  msg: {
    flexDirection: "row",
    gap: MSG_GAP,
    paddingLeft: MSG_INSET,
    paddingRight: 16,
  },
  replied: { marginTop: 0, paddingTop: QUOTE_GAP },
  avslot: { width: MSG_AVATAR, alignItems: "center", paddingTop: 2 },
  body: { flex: 1, minWidth: 0 },
  // A long pick wraps: the check stays on its first line.
  choiceReply: { flexDirection: "row", alignItems: "flex-start", gap: 6, paddingVertical: 2 },
  // Wraps on a narrow phone: a routine's tag and "Ver relatório" go to the next line instead of off the edge.
  who: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 8, rowGap: 4, marginBottom: 4 },
  // A person's name line keeps room at its end for the receipt's mark, with or without one, so a mark that comes
  // never wraps the line.
  whoRoom: { paddingRight: 40 },
  whoMark: { position: "absolute", top: 0, right: 0, height: 19, justifyContent: "center" },
  // On the words' first line: the slot's 2 over the words' own 1.
  slotMark: { marginTop: -1, justifyContent: "center" },
  whoTight: { marginBottom: 0 },
  // The time ends the words' line when it fits; a longer text pushes it to a line of its own, at the bubble's end.
  // The words, then the time at the line's end (its `marginLeft: "auto"`), or on a line of its own under them. The
  // words start on the bubble's left edge, under the name: with `flex-end` a line the time didn't fit beside slid to the
  // right, out of line with the name.
  // The words, with the time over the corner of their last line: the words end in an invisible copy of it (`stampRoom`),
  // so the room is part of their own text layout. A flex-wrap row decided the wrap in a second pass, after the bubble's
  // height was measured with the time beside the words, and cut the time off when it landed under them.
  bubbleLine: { position: "relative" },
  // A text that ends in a card or a table has no last line to share: the words and the time in a wrapping row, the
  // time after them or under them (the layout the stamp had before its room).
  bubbleLineRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-start",
    alignItems: "flex-end",
    columnGap: 8,
  },
  bubbleWords: { flexShrink: 1, minWidth: 0, maxWidth: "100%" },
  // To the screen's margin past the room a bubble leaves at its end (`BUBBLES_END`), as far in as mine stands.
  wideBubble: { alignSelf: "stretch", marginRight: -(BUBBLES_END - BUBBLES_EDGE) },
  // Agent rows already use `bareRow` (paddingRight: 16 = BUBBLES_EDGE), so wide bubbles only stretch without negative margin.
  wideAgentBubble: { alignSelf: "stretch" },
  wideLine: { flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch", rowGap: 4 },
  bubbleEnd: { alignSelf: "flex-end" },
  mineMax: { maxWidth: 280 },
  retry: { fontWeight: "600", textDecorationLine: "underline" },
  stamp: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 16, marginLeft: "auto" },
  // The time and marks over the bubble's bottom-right corner, on the room the words leave (`stampRoom`).
  stampCorner: {
    position: "absolute",
    right: 0,
    bottom: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 16,
  },
  compactLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 6 },
  name: { fontWeight: "600", fontSize: 14, lineHeight: 19, flexShrink: 1 },
  // The redesign's prominent name (rule 12): Space Grotesk 700 in ink.
  nameProminent: { fontFamily: DB_FONTES.titulo800, fontWeight: "800", fontSize: 14.5, letterSpacing: -0.15 },
  // "Você · 09:12" over my first bubble of a run in a group.
  meLine: { flexDirection: "row", alignItems: "baseline", gap: 7, marginBottom: 2 },
  youName: { fontFamily: DB_FONTES.titulo800, fontWeight: "800", fontSize: 14.5, letterSpacing: -0.15 },
  me: { paddingLeft: 64, paddingRight: 16, alignItems: "flex-end" },
  meParts: { alignSelf: "stretch" },
  meTime: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4, minHeight: 16 },
  mePressed: { opacity: 0.7 },
  meEnd: { alignSelf: "flex-end" },
  bubble: {
    maxWidth: "100%",
    paddingVertical: 14,
    paddingHorizontal: 18,
    borderRadius: 20,
    borderWidth: 1,
    borderCurve: "continuous",
  },
  meFiles: { alignSelf: "stretch" },
  meStatus: { textAlign: "right" },
  status: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 18 },
  statusEnd: { alignSelf: "flex-end" },
  // The stop's pill (or Continue alone) under the reply's words; the body sets its top.
  stopped: { alignItems: "flex-start" },
  continue: {
    minHeight: 26,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    borderBottomRightRadius: 10,
    borderBottomLeftRadius: 3,
  },
  continueIn: { flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 8, paddingRight: 10 },
  medium: { fontWeight: "600" },
  pressedDim: { opacity: 0.6 },
  shrink: { flexShrink: 1 },
  // The chip's own shrink only works if what holds it can shrink too (a long routine name ends in "…").
  tagPress: { flexShrink: 1, maxWidth: "100%", alignSelf: "center" },
  pin: { alignSelf: "center" },
  // The routine report a message answers, unfolded under its name (like the notice line's text).
  report: { marginTop: 2, paddingLeft: 10, borderLeftWidth: 2 },
  tag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "center",
    flexShrink: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  pinLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  reacts: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  // The thumbs up where the finger was, over the row.
  pop: { position: "absolute", width: POP, height: POP, alignItems: "center", justifyContent: "center" },
  popEmoji: { fontSize: 22, lineHeight: 26 },
  // The outline is always there (clear unless it is mine), so a pill keeps its size when I add or take mine.
  react: {
    minHeight: 30,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: "transparent",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
});

/** Taps on the name line's small words and chips (16 to 20 points tall) reach 44 points without spreading them. */
const NAME_LINE_SLOP = { top: 14, bottom: 14, left: 6, right: 6 };
