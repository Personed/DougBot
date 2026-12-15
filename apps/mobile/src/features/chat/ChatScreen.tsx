import { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
import type { LegendListRef, OnViewableItemsChanged } from "@legendapp/list/react-native";
import {
  type Agent,
  type ArtifactDetail,
  type ArtifactRef,
  type BrainEffortSetting,
  type BrowserHandoff,
  type ConnectionStatus,
  heldTakeoversHere,
  inMainTimeline,
  keys,
  type LateReply,
  type LiveRun,
  lateRepliesIn,
  MESSAGES_PAGE,
  type Message,
  type MessageMedia,
  type MessagePin,
  messagesServed,
  OPEN_THREAD,
  type ReceiptsState,
  type ReplyRef,
  type RunConsultation,
  replyingUnder,
  type SearchHit,
  sendHelpers,
  typingIn,
  useAgentsBrowserHandoffs,
  useAiStatus,
  useApi,
  useChannels,
  useChannelTopics,
  useCompactConversation,
  useConsultations,
  useCreateMission,
  useDmReads,
  useDms,
  useHeldPlaces,
  useJoinChannel,
  useMarkChannelRead,
  useMarkThreadRead,
  useMessages,
  useMissionControl,
  usePins,
  usePostMessage,
  usePrefetchMessages,
  useRightHandWave,
  useRoster,
  useSettings,
  useStartSession,
  useSteerState,
  useThreadActivity,
  useThreadInfo,
  useThreadMessages,
  useThreadMission,
  useWaitingOnMe,
  useWorkingRuns,
  type WorkView,
} from "@talos/client";
import { activityVerb, consultDetails, lineStep, listNames } from "@talos/client/lib/activity";
import { handoffAsk } from "@talos/client/lib/agent-work";
import { canTalk, managesAgent } from "@talos/client/lib/audience";
import { viewSpeedFits } from "@talos/client/lib/brain-advanced";
import { runPosition, screenAboveEnd } from "@talos/client/lib/chat";
import { CHAT_RHYTHM, firstUnreadId, opensAtLastRead, unreadThreadRootId } from "@talos/client/lib/chat-look";
import { type ConversationWait, conversationWaits } from "@talos/client/lib/computer-queue";
import { asExchanges, consultBlocksNearEnd, consultNoticeFolds, relayedAnswers } from "@talos/client/lib/consult-group";
import type { ContextLimit } from "@talos/client/lib/context-limits";
import { errorText, sendNeedsEdit } from "@talos/client/lib/errors";
import { mentionsReader, offersEveryone } from "@talos/client/lib/everyone";
import { capitalize } from "@talos/client/lib/format";
import { agentGrammar } from "@talos/client/lib/grammar";
import { groupFaces as groupFacesOf } from "@talos/client/lib/group-faces";
import { issueTakenOf, issueWorkOf, taskConversationOf } from "@talos/client/lib/issues";
import { workIsOver, workKeepsBusy } from "@talos/client/lib/long-work";
import { supersededBrainNotices } from "@talos/client/lib/machine-outages";
import { isMediaAfterReply, isMediaAlone, mediaTabsOf, messageMediaOf, textOrMedia } from "@talos/client/lib/media";
import { isEventLine } from "@talos/client/lib/notices";
import { can } from "@talos/client/lib/permissions";
import { pinsIn } from "@talos/client/lib/pins";
import { localMeta } from "@talos/client/lib/reply";
import { silentWorkAnchor } from "@talos/client/lib/reply-details";
import { retryAnswer } from "@talos/client/lib/retry-answer";
import { isRightHand, rightHandSeenKey } from "@talos/client/lib/right-hand";
import { ConversationSeat } from "@talos/client/lib/seat-context";
import { seenMessageId } from "@talos/client/lib/seen";
import { calmChat } from "@talos/client/lib/simple-mode";
import { lastPostedId } from "@talos/client/lib/timeline";
import { voiceOf } from "@talos/client/lib/voice";
import { waitingAway, waitingNotification } from "@talos/client/lib/waiting";
import { makingImage, stopsMovedOn } from "@talos/client/lib/work";
import { brandName } from "@talos/i18n/brand";
import { MESSAGE_IN_MS, MESSAGE_RISE } from "@talos/ui/motion/micro";
import { isIdHandle } from "@talos/ui/names";
import { useQueryClient } from "@tanstack/react-query";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect, useIsFocused, useIsPreview } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import {
  type ComponentProps,
  type ComponentRef,
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Keyboard,
  type LayoutChangeEvent,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import {
  KeyboardController,
  KeyboardEvents,
  KeyboardGestureArea,
  KeyboardStickyView,
  useKeyboardHandler,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  FadeOut,
  Keyframe,
  ReduceMotion,
  useAnimatedRef,
  useAnimatedStyle,
  useScrollViewOffset,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { frameClock } from "@/agent/clock";
import { StickerStageContext } from "@/agent/StickerCanvas";
import { createStickerStage } from "@/agent/sticker-stage";
import { startLiveActivity, startsLiveActivity } from "@/features/live-activity";
import { GroupPhoto } from "@/features/shared/GroupPhoto";
import { holdOpenConversation } from "@/lib/push";
import { rightHandSeen } from "@/lib/storage";
import { useAppActive } from "@/lib/useAppActive";
import { useOrg } from "@/providers/org";
import { usePush } from "@/providers/push";
import { useRealtime } from "@/providers/realtime";
import {
  AgentAvatar,
  Button,
  Composer,
  type ComposerProps,
  type ComposerWorking,
  Count,
  FloatingMenu,
  type FloatingMenuGroup,
  type HeaderAction,
  Icon,
  LineIcon,
  PressScale,
  type SendHow,
  Text,
  useClearBarTop,
  useReducedMotion,
  useTapAway,
  useTheme,
  useToast,
} from "@/ui";
import { ComposerFloat, createComposerFloat, PILLS_ROOM } from "@/ui/Composer";
import { useLightMotion } from "@/ui/motion/light";
import { router } from "@/ui/navigation";
import { headerMenuOf } from "@/ui/system-menu";
import { openAgentInfo } from "../agents/AgentInfoSheet";
import { AgentSetupIntro, useSetupSteps } from "../agents/setup/SetupCard";
import { usePlanHold } from "../ai/parts";
import { BrowserCard, BrowserRunCard } from "../browser/BrowserCard";
import { OpenHandoffProvider } from "../browser/open";
import { useCallAction } from "../call/CallButton";
import { CallVoiceBar } from "../call/CallVoiceBar";
import { AllSheet } from "../chats/AllSheet";
import { threadTitle } from "../chats/logic";
import { ImageMaking } from "../files/ImageMaking";
import { chatHref, consultationHref, notificationHref } from "../links/logic";
import { MissionCardView } from "../missions/cards";
import { isOpenMission } from "../missions/logic";
import { PushOfferLine } from "../push/PushOfferLine";
import { FanStrip, QueueWaitRow } from "../queue/parts";
import { RemindSheet } from "../reminders/RemindSheet";
import { FILE_PART_MAX_BYTES, streamedPart } from "../review/media";
import { RightHandIntro } from "../right-hand/Intro";
import { ConversationSearch } from "../search/ConversationSearch";
import { hitTarget } from "../search/logic";
import { startedByOf } from "../sessions/session-summary";
import { takeShareHandoff, useShareHandoff } from "../share/handoff";
import { botColor } from "../shared/bot-color";
import { AgentFace, Face, OpensAgent } from "../shared/Face";
import { FirstUse } from "../shared/FirstUse";
import { useColors, useDirectory, useMeId, useMyHandle, useOrgId, useWhen } from "../shared/hooks";
import { agentLook, displayCase, previewOf } from "../shared/logic";
import { FocusLive, PushedHeader, Tile } from "../shared/parts";
import { useHiddenAgents } from "../shared/queries";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { RetryLine } from "../shared/TeamSkyEmpty";
import { useDmStatusLine, usePresenceOf, usePresenceWord } from "../status/hooks";
import { PersonStatusCard } from "../status/StatusCard";
import { retryVoice, type VoiceRefusal } from "../voice/outbox";
import { type PreparedVoiceSend, useDictation } from "../voice/useDictation";
import { AgentReceiptLine, EveryoneLine } from "./AgentReceipts";
import type { ReplyAnswers } from "./Answers";
import { AttachmentStrip, MAX_PENDING, type PendingFile } from "./AttachmentStrip";
import { markRowId, receiptMessageId } from "./agent-receipts";
import { AskStore, askForConsult } from "./ask-store";
import { AskBar, AskProbes, AskStoreProvider, useAskWatch, useAwayAsk, useWaitingAsks, WaitingHereBar } from "./asks";
import { BlockedGate } from "./BlockedGate";
import { ChannelHello } from "./ChannelHello";
import { ChannelMembersSheet } from "./ChannelMembers";
import { ChannelPicker } from "./ChannelPicker";
import { ChatBackdrop } from "./ChatBackdrop";
import { ChatSkeleton } from "./ChatSkeleton";
import { ChatTitle } from "./ChatTitle";
import { type OpenedMessages, OpenedMessagesContext } from "./ClippedMessage";
import { ConsultPairRow } from "./ConsultGroup";
import { ConversationSwitcher } from "./ConversationSwitcher";
import { takeComposerRequest, useComposerRequest } from "./composer-request";
import { conversationStart, introAtTop } from "./conversation-start";
import { DATE_PILL_IDLE_MS, DatePill } from "./DatePill";
import { EdgePicker } from "./EdgePicker";
import { ChatEndPullRing, PULL_FACE, useChatEndPull } from "./EndPull";
import { EventLine } from "./EventLine";
import { SWITCH_IN_DY, SWITCH_IN_MS, wheelAgents } from "./edge-picker";
import { FirstDay } from "./FirstDay";
import { FreshSession } from "./FreshSession";
import { agentHeaderLine, rightHandRole, shortRole } from "./header-line";
import { composerSuggestions } from "./intent";
import { IssueTakenLine } from "./issue-work";
import { LateReplyRow, SessionAtMessageSheet } from "./LateReply";
import { browsingRuns, WorkingLine } from "./LiveRows";
import { useChatLive } from "./live";
import {
  approvalIdOf,
  buildRows,
  byTime,
  type ChatRow,
  conversationControls,
  dayInView,
  draftMessageOf,
  groupsWith,
  keepSameRows,
  mayStopRun,
  mergeTimeline,
  mobileLineConsults,
  openPickOf,
  parseSlash,
  pinTarget,
  quietInset,
  readMark,
  runRequest,
  sameItems,
  stoppableInLine,
  workingEntries,
} from "./logic";
import { RowLookContext, useConversationLook, useRhythm } from "./look";
import { MediaPickerSheet } from "./MediaPickerSheet";
import { MentionPicker, useMentionMembers } from "./MentionPicker";
import { MessageMenuFor } from "./MessageMenu";
import { MessageRow } from "./MessageRow";
import { stickerRowsOnScreen } from "./media";
import { insertRef, refQuery } from "./mentions";
import { NoAiBanner } from "./NoAiBanner";
import { endsOnNoAiCard, noAiBanner } from "./no-ai-banner";
import { atConversationStart, olderStep } from "./older-pages";
import { PinnedLines, PinsSheet } from "./PinsSheet";
import { PickContext, type PickOffer } from "./pick-context";
import { usePullInfo } from "./pull-info";
import { QuoteBar } from "./QuoteLine";
import { AgentLocked, UnavailableLines } from "./ReachLines";
import { ReturnLine, ReturnsSheet, useReturnsHere } from "./Returns";
import { SessionsSheet, useChatSessions, useNewSession, useReopenSession } from "./SessionsSheet";
import { SwipeReply } from "./SwipeReply";
import {
  appendedKeys,
  lastSeenKey,
  type Place,
  placeCorrection,
  type ScrollRow,
  STICK_TO_END_THRESHOLD,
  type Unseen,
  unseenBelow,
} from "./scroll";
import { composerRepins, createEndLanding, keepRowData, unmeasuredAfter } from "./scroll-end";
import { ALL_ID, FIRST_ID, freshSession, headerSession, heldRuns, inSessionView, sessionFloor } from "./sessions";
import {
  ChannelOptions,
  MessageActions,
  type MessageActionsContext,
  MissionSummaryView,
  NewMissionForm,
  type PlusPick,
  ThreadOptions,
} from "./sheets";
import { movedOnKey, StoppedRunsContext, StopsMovedOnContext, stoppedRunsKey, stoppedRunsOf } from "./stopped-runs";
import { rememberTurn, turnItems, turnRuns, turnSignature, withOpacity } from "./turn";
import { unreadTopicsHref, unreadTopicsLabel } from "./unread-topics";
import { uploadFailureDetail } from "./upload-failure";
import { useLiveVoiceButton, useVoiceMessagesOffHint } from "./useLiveVoiceButton";
import { ActiveWorkStrip, JumpToMessageContext, SeenMessagesContext } from "./WorkLine";

/** Videos picked from the library for a conversation go as 1080p H.264 (iOS; Android keeps the original). */
const LIGHT_VIDEO = ImagePicker.VideoExportPreset.H264_1920x1080;

/** A run's messages this recent are asked whether a take over still holds the agent's browser. */
const HELD_RECENT_MS = 12 * 60 * 60_000;

type Row =
  | (ChatRow & {
      /** A quiet line right under another: they stack as one group. */
      afterLine?: boolean;
      /** The next row of a turn under anything but a row of it: it takes a turn's gap. */
      newTurn?: boolean;
    })
  | { kind: "marker"; key: string; text: string }
  /** A run of the session before answered after the pencil: one quiet line per run (`lateRepliesIn`). */
  | { kind: "late"; key: string; late: LateReply }
  /** A run in line for its computer (`conversationWaits`): no live row of its own, this one for all its messages. */
  | { kind: "wait"; key: string; wait: ConversationWait }
  /** The working line, the last row: what the agents here do now, in words (`WorkRow`). */
  | { kind: "work"; key: string }
  /** An agent's browser card: its live run in the browser, or (no run row) a take over held here. */
  | { kind: "browser"; key: string; run: LiveRun; handoff?: undefined }
  | { kind: "browser"; key: string; run: null; handoff: BrowserHandoff }
  /** Where the picture an agent is making will show (`makingImage`), until its reply takes its place. */
  | { kind: "image"; key: string; run: LiveRun }
  /**
   * A reply being written (docs/adr/doug-0054-rich-answers.md): its words so far, drawn as the message they will be
   * (`draftMessageOf`), with the cards its lines name, until the message takes its place.
   */
  | { kind: "draft"; key: string; message: Message; grouped: boolean; answers: ReplyAnswers }
  | { kind: "unseen"; key: string };

const rowKey = (r: Row) => r.key;
const isQuietLine = (r: Row | undefined) =>
  r?.kind === "message" &&
  (r.standIn !== undefined || isEventLine(r.message.meta) || issueTakenOf(r.message.meta) !== null);
/**
 * A row's type for the list, which keeps sizes per type: messages by how long they are and whether they carry a card
 * (as Expensify buckets them), so a row not measured yet is guessed close to its size and older pages land without a
 * jump.
 */
const rowType = (r: Row) => {
  if (r.kind !== "message") return r.kind;
  if (r.standIn) return "consult-line";
  // A GIF or a sticker alone (ADR 0091) is about its picture's size, not a text's.
  if (voiceOf(r.message.meta)) return "message-voice";
  const media = r.message.body.trim() ? null : messageMediaOf(r.message.meta);
  if (media) return `message-${media.kind}`;
  const n = r.message.body.length;
  const size = n < 80 ? "s" : n < 320 ? "m" : n < 1200 ? "l" : "xl";
  return r.message.meta && Object.keys(r.message.meta).length > 0 ? `message-${size}-card` : `message-${size}`;
};
/** A row's height before any row of its kind is measured (a message with its name and a line or two). */
const ESTIMATED_ROW = 110;
/** A sticker's row counts as in view from here: one barely in at the edge doesn't take a place among those playing. */
const STICKER_VIEW = { id: "stickers", itemVisiblePercentThreshold: 30 };
/**
 * The conversation's list, drawn again only when what it is handed changes: the screen redraws for someone typing, a
 * presence, an agent's step, and the list (a large component) was drawn again with each (upstream 541256b48). Typed as
 * the list itself: a memo keeps its props but not its item type.
 */
const ConversationList = memo(KeyboardAwareLegendList) as unknown as typeof KeyboardAwareLegendList;

/**
 * The agent the edge picker just picked, and which way its wheel turned: the conversation it opens (a new screen, keyed
 * by its channel) reads it once to slide in from that side instead of cutting in.
 */
let edgeArrival: { at: number; way: 1 | -1 } | null = null;
/** A pick older than this is not the one opening now. */
const EDGE_ARRIVAL_FRESH_MS = 3000;
const DIVIDER_KEY = "unseen-divider";
/** A dropped connection shows only past this long (a quick reconnect says nothing). */
const OFFLINE_AFTER_MS = 1200;
/** "Conectado de novo" stays this long. */
const BACK_ONLINE_MS = 1600;
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
/**
 * A row that just arrived at the bottom rises 6pt into place (`--dur-base`, as on the web), on the strong ease-out
 * every entrance uses; only while it is fresh: history, a jump and a row scrolled back into view never do.
 */
// A message that arrives (never the ones already there when the list opens): up and in, the shared numbers of
// docs/adr/doug-0060-animations.md.
const ENTER = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: MESSAGE_RISE }] },
  100: { opacity: 1, transform: [{ translateY: 0 }], easing: EASE_OUT },
})
  .duration(MESSAGE_IN_MS)
  // Light motion (docs/adr/doug-0147-mobile-stability-first.md, addendum 2026-12-07): it runs while the app keeps
  // still; `isFresh` asks the system's Reduce Motion itself.
  .reduceMotion(ReduceMotion.Never);
const FRESH_MS = 800;
/** How close to the end a scroll has to stop for a list held at a long message's start to follow again. */
const READ_RELEASE_PX = 24;
/** The row above the oldest loaded message while older ones exist: one height whether it waits, loads or is empty. */
const OLDER_ROW = 44;
/** How far from its end a list that follows it may rest (rounding) before it is taken there. */
const END_SLACK = 2;
/** The composer's safe-area padding hides behind the open keyboard; this much stays between them. */
const KEYBOARD_GAP = 8;
const COMPOSER_INPUT_ID = "chat-composer";
/** How long the conversation is held in place after something opens over it and after it closes (ms). */
const HOLD_MS = 900;
/** Holding a message opens the system's menu where there is one (iOS); elsewhere, the app's sheet. */
const NATIVE_MENU = Platform.OS === "ios";
/**
 * A message with an approval card under it (its own, or its run's under the work line) keeps the system's menu off on
 * iOS: the menu's hold covers the whole row and took "Segure para aprovar"'s hold from the button. Its hold opens the
 * app's sheet instead, which a press on the card's own buttons never reaches.
 */
function holdsDecision(m: Message): boolean {
  return m.author.type === "agent" && (Boolean(approvalIdOf(m.meta)) || Boolean(m.longWork));
}
/** The notifications line was shown and answered here: it doesn't come back on this screen. */
const OFFER_DONE = "done";
/** How long the list keeps ignoring the keyboard after what covered it closed (its closing animation, ms). */
const FREEZE_AFTER_MS = 450;
/** The list shows by itself after this even if it never said it was placed (ms). */
const SHOW_LIST_MS = 700;
/**
 * The same when the conversation opened with its messages already kept (a cache, the copy from the disk): the rows are
 * there to place at once, and the skeleton held a conversation the person had just seen (ms).
 */
const SHOW_KEPT_LIST_MS = 250;
/** Going to a pinned message: at most this many older pages loaded looking for it. */
const SEEK_MAX_PAGES = 10;
/** How long the message gone to stays lit. */
const FLASH_MS = 1600;
/** No questions to other agents here (yet): the same list each time, so the memos over it keep. */
const NO_CONSULTATIONS: RunConsultation[] = [];

/**
 * A conversation: a channel, a DM, a thread or a mission's thread (`threadId`). `handoffId`: a request
 * for help a push or the inbox opened it for (its card opens in place, in control).
 */
/** "Revisor, Dev" for a screen reader, or just "Revisor" while there is no role or status (never "Revisor, ."). */
const who = (name: string, status: string) => (status ? `${name}, ${status}` : name);

export function ChatScreen({
  channelId,
  threadId,
  handoffId,
  focusId,
  sessionId,
}: {
  channelId: string;
  threadId?: string | null;
  handoffId?: string | null;
  /** Open at this message: paged in, scrolled to and lit for a moment (a pin). */
  focusId?: string | null;
  /**
   * The earlier session a push's message belongs to (docs/adr/doug-0068-agent-as-cli-session.md, addendum
   * 2026-11-27): it opens over the conversation, read only, at that message.
   */
  sessionId?: string | null;
}) {
  return (
    <SheetHostProvider>
      <FocusLive>
        <OpenHandoffProvider handoffId={handoffId ?? null}>
          <Chat channelId={channelId} threadId={threadId ?? null} focusId={focusId ?? null} />
          {sessionId ? <OpenSession channelId={channelId} sessionId={sessionId} messageId={focusId ?? null} /> : null}
        </OpenHandoffProvider>
      </FocusLive>
    </SheetHostProvider>
  );
}

/** Opens an earlier session's sheet once, as the screen appears. */
function OpenSession({
  channelId,
  sessionId,
  messageId,
}: {
  channelId: string;
  sessionId: string;
  messageId: string | null;
}) {
  const sheet = useSheet();
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    sheet.open(<SessionAtMessageSheet channelId={channelId} sessionId={sessionId} messageId={messageId} />);
  }, [sheet, channelId, sessionId, messageId]);
  return null;
}

function Chat({
  channelId,
  threadId,
  focusId,
}: {
  channelId: string;
  threadId: string | null;
  focusId: string | null;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const meId = useMeId();
  const myHandle = useMyHandle();
  const api = useApi();
  const dir = useDirectory();
  const c = useColors();
  const toast = useToast();
  const sheet = useSheet();
  const insets = useSafeAreaInsets();
  const when = useWhen();
  // The requests waiting here and which messages are on screen: the line above the composer says when one
  // waits out of view (waiting beats working).
  const [asks] = useState(() => new AskStore());
  const awayAsk = useAwayAsk(asks);
  const waitingAsks = useWaitingAsks(asks);

  const channels = useChannels(orgId);
  const prefetchMessages = usePrefetchMessages(orgId);
  const dms = useDms(orgId);
  const channel = channels.data?.find((x) => x.id === channelId);
  const found = dms.data?.find((d) => d.channelId === channelId);
  // An agent's name in display case wherever this conversation says it ("junin" → "Junin").
  const dm = useMemo(
    () =>
      found && found.with.type === "agent"
        ? { ...found, with: { ...found.with, name: displayCase(found.with.name) } }
        : found,
    [found],
  );
  // A conversation the loaded lists don't have yet (opened a moment ago, or reached by a link): they load
  // again once, so the header gets its name.
  const unlisted = channels.isSuccess && dms.isSuccess && !channel && !dm;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once each time the conversation goes missing
  useEffect(() => {
    if (!unlisted) return;
    void channels.refetch();
    void dms.refetch();
  }, [unlisted]);
  const isThread = Boolean(threadId);
  const thread = useThreadInfo(orgId, threadId);
  const missionQ = useThreadMission(orgId, threadId);
  const mission = missionQ.data ?? null;
  const dmAgentId = dm?.with.type === "agent" ? dm.with.id : null;
  const dmAgent = dmAgentId ? dir.agentById.get(dmAgentId) : undefined;
  const rightHandId = useMemo(() => dir.agents.find(isRightHand)?.id, [dir.agents]);
  const hiddenAgents = useHiddenAgents();
  const rowLook = useConversationLook(Boolean(dm) || thread.data?.channelKind === "dm");
  // The conversation's accent: an agent's DM in its bot's own color (Doug's is the lime), everywhere else the lime.
  const accent = useMemo(() => (dmAgent ? botColor(agentLook(dmAgent)) : null), [dmAgent]);
  const rhythm = CHAT_RHYTHM[rowLook.style];
  const quiet = quietInset(rowLook);
  // The right hand (ADR 0137): its own line and composer hint, no computer, and its greeting on top.
  const rightHand = isRightHand(dmAgent) && !isThread;
  // A new agent's setup checklist (ADR 0155 §2) for whoever sets it up: its greeting and the checklist on top.
  const setupSteps = useSetupSteps(dmAgent).length > 0 && !rightHand && !isThread;
  // Its DM is open, from its row or any other way in: its row's "Novo" goes.
  useEffect(() => {
    if (rightHand && meId) rightHandSeen.mark(rightHandSeenKey(meId, orgId));
  }, [rightHand, meId, orgId]);
  // Its wave on the person's first visit, kept here: the greeting moves into the list with the first message, and
  // the wave neither goes nor plays again.
  const wave = useRightHandWave(orgId, rightHand && dmAgent ? dmAgent.id : "");
  const waveFrom = useMemo(() => (wave ? frameClock.time() : undefined), [wave]);
  const member = dm ? true : (channel?.isMember ?? true);
  // An administrator reads every channel without joining it (ADR 0151): only what needs being in it waits for Entrar.
  const admin = can(useOrg().org, "administrator");
  const readable = member || admin;
  const roster = useRoster(orgId, channelId, Boolean(channel && readable));
  const channelAgentCount = useMemo(() => (roster.data ?? []).filter((r) => r.type === "agent").length, [roster.data]);
  const controls = conversationControls({
    isThread,
    dmType: dm ? dm.with.type : null,
    dmAgentTalkable: Boolean(dmAgent && canTalk(dmAgent)),
    channelMember: Boolean(channel?.isMember),
    channelAgentCount,
    hasRightHand: Boolean(rightHandId),
  });
  const join = useJoinChannel(orgId, channelId);
  // The "@" picker's sections: a channel's members (also in its threads); a DM has none.
  const mentionMembers = useMentionMembers(channelId, !dm && Boolean(channel?.isMember));

  // ── Messages ──
  const top = useMessages(orgId, channelId, readable && !isThread);
  // Read from the server by this app, not a copy from the disk (redrawn with every change of `top`).
  const topServed = messagesServed(useQueryClient(), orgId, channelId);
  const threadMessages = useThreadMessages(orgId, isThread && readable ? channelId : undefined, threadId ?? "");
  const channelThreads = useChannelTopics(orgId, channelId, readable && !isThread);
  // Every thread with replies is a link under its root (as on the web): agents asked in the
  // channel answer in the channel, so a thread is always a conversation of its own.
  const linkThreads = useMemo(
    () =>
      new Map(
        (channelThreads.data?.threads ?? [])
          .filter((x) => x.state !== "archived" && (x.replyCount > 0 || x.mission || x.context))
          .map((x) => [x.id, x]),
      ),
    [channelThreads.data],
  );
  const [older, setOlder] = useState<Message[]>([]);
  const [olderDone, setOlderDone] = useState(false);
  // Nova sessão (the redesign's pencil): only for conversations with an agent; person-to-person chats have no sessions.
  const session = useChatSessions(orgId, channelId, readable && controls.sessions);
  const newSession = useNewSession(orgId, channelId);
  const reopenSessionMut = useReopenSession(orgId, channelId);
  const [menu, setMenu] = useState<"agent" | "plus" | "options" | null>(null);
  const openPopover = (next: "agent" | "plus" | "options") => {
    Keyboard.dismiss();
    setMenu(next);
  };
  // A session started with the pencil opens empty: no greeting, checklist or first-day message (the owner's call).
  const fresh = controls.sessions && freshSession(session.view?.sessions ?? []);
  // Who started it, as a quiet first line (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-11-21).
  const startedBy = fresh
    ? startedByOf(
        session.view?.sessions.find((s) => s.current),
        meId ?? "",
      )
    : null;
  const startedLine = startedBy
    ? startedBy.you
      ? t("mobile.vidro.chat.sessionStartedByYou")
      : t("mobile.vidro.chat.sessionStartedBy", { name: startedBy.name })
    : null;
  // A new agent's checklist shows only in its first session.
  const setupIntro = setupSteps && !fresh;
  const list = useMemo(() => {
    if (isThread) {
      // My replies still sending wait in the channel's list.
      const mine = (top.data ?? []).filter((m) => m.local && m.threadId === threadId);
      return mergeTimeline(threadMessages.data ?? [], [mine]);
    }
    // The current session as the web shows it (`inCurrentSession`): a reopened session comes back whole.
    return [...inSessionView(mergeTimeline([...older, ...(top.data ?? [])], []), session.view)];
  }, [isThread, threadId, top.data, threadMessages.data, older, session.view]);
  // Messages said in the channel itself: a "thinking" row the app guessed hangs off one of them.
  const topIds = useMemo(() => new Set(list.flatMap((m) => (m.threadId ? [] : [m.id]))), [list]);
  // A DM with a person: their face beside my latest message once they read it (live: `channel.read`).
  const reads = useDmReads(orgId, channelId, dm?.with.type === "person" && !isThread);
  const seenId = useMemo(
    () => (reads.data && meId ? seenMessageId(top.data ?? [], meId, reads.data) : null),
    [reads.data, top.data, meId],
  );
  const seenBy = seenId ? dm?.with.id : undefined;

  // ── Live ──
  const live = useChatLive(orgId, channelId, readable);
  // Agents my message here named that won't answer me: in this conversation or this thread only.
  const notices = useMemo(
    () => live.notices.filter((n) => (isThread ? n.threadId === threadId : n.threadId === null)),
    [live.notices, isThread, threadId],
  );
  // People's messages loaded over HTTP start (or catch up) their agents' receipts, as on the web.
  const { seed: seedReceipts } = live;
  useEffect(() => {
    if (list.length > 0) seedReceipts(list);
  }, [list, seedReceipts]);
  // Every run of this conversation, in any session: the header says an agent works while any of its runs does (a
  // report asked for before the pencil goes on, and so does the agent).
  const runsHere = useMemo(
    () => live.runs.filter((r) => (isThread ? r.threadId === threadId : inMainTimeline(r, topIds))),
    [live.runs, isThread, threadId, topIds],
  );
  // The timeline's: a run still working from before the pencil stays in the session it began in, with no working line
  // in the new one; reopening that session brings it back (the server holds only the runs from outside what a
  // reopened session carries, docs/adr/doug-0056-conversation-sessions.md).
  const keptBefore = useMemo(() => heldRuns(session.current), [session.current]);
  const runs = useMemo(
    () => (isThread || keptBefore.size === 0 ? runsHere : runsHere.filter((r) => !keptBefore.has(r.runId))),
    [runsHere, isThread, keptBefore],
  );
  const consults = useMemo(
    () => live.consults.filter((x) => (isThread ? x.threadId === threadId : inMainTimeline(x, topIds))),
    [live.consults, isThread, threadId, topIds],
  );

  // "Parar" in the working line (as on the web): who manages the agent (the server's `canManage`), its owner, or who
  // started it.
  const { org } = useOrg();
  const canStop = useCallback(
    (r: LiveRun) =>
      mayStopRun(r, {
        meId,
        manageAgents: managesAgent(dir.agentById.get(r.agentId)),
        agentOwnerId: dir.agentById.get(r.agentId)?.ownerUserId,
        messages: list,
      }),
    [meId, dir.agentById, list],
  );
  const { stop } = live;
  const stopRun = useCallback(
    (r: LiveRun) => {
      if (meId) stop(r.runId, meId);
    },
    [meId, stop],
  );
  // Who is typing here, in this conversation or this thread (never me), as on the web; `live` drops who stopped.
  const typing = useMemo(
    () => typingIn(live.typing, channelId, Date.now(), meId ?? undefined, threadId),
    [live.typing, channelId, meId, threadId],
  );
  const { sendTyping } = live;
  // While an agent works here, a tap on send reaches it at its next pause and holding send stops it and sends (the
  // server takes a steer). "Parar" itself is a word at the end of the line above the composer (and of the live row
  // while it shows): the composer keeps only its send, the one ink circle.
  const busyRuns = useMemo(() => stoppableInLine(runs).filter((r) => !r.stopping), [runs]);
  const stoppable = useMemo(() => stoppableInLine(runs).filter((r) => canStop(r)), [runs, canStop]);
  // The same object while someone works: the field isn't redrawn by each step of that work.
  const busy = busyRuns.length > 0;
  const working = useMemo<ComposerWorking | null>(() => (busy ? {} : null), [busy]);
  // What each run was asked: two runs of one agent here (doug-0038) are told apart by it when stopping one.
  const aboutRun = useCallback((r: LiveRun) => runRequest(r, list), [list]);
  const lineStop = useMemo(
    () => (stoppable.length > 0 ? { runs: stoppable, onStop: stopRun, about: aboutRun } : undefined),
    [stoppable, stopRun, aboutRun],
  );

  // ── Agents' blocks ──
  // An agent at work in its browser: its card in the conversation, open on demand. The same array while its runs are
  // the same objects: another agent's step (a new `runs` many times a second) leaves the rows built from it alone.
  const browsingRef = useRef<readonly LiveRun[]>([]);
  const browsing = useMemo(() => {
    browsingRef.current = sameItems(browsingRef.current, browsingRuns(runs));
    return browsingRef.current;
  }, [runs]);
  // An agent making a picture: its place in the conversation, as the web's live row. Its row draws only who makes it,
  // so it is new only when that changes.
  const makingNow = runs.filter((r) => r.status !== "failed" && makingImage(r));
  const makingKey = makingNow.map((r) => `${r.runId}:${r.agentId}`).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `makingKey` stands for the runs making a picture
  const making = useMemo(() => makingNow, [makingKey]);
  // A take over held here after its run's live row went (the run paused for the person, or ended): the
  // same card stays, at the end, until the browser is handed back. Its runs: recent ones of this
  // conversation, the ones taken over here (or heard of in its events), and the live ones.
  const heldPlaces = useHeldPlaces();
  const heldAsk = useMemo(() => {
    const since = Date.now() - HELD_RECENT_MS;
    const runIds = new Set<string>(runs.map((r) => r.runId));
    const agentIds = new Set<string>();
    for (const m of list) {
      if (m.author.type !== "agent" || !m.author.id || !m.agentRunId || Date.parse(m.createdAt) < since) continue;
      runIds.add(m.agentRunId);
      agentIds.add(m.author.id);
    }
    for (const p of heldPlaces) {
      if (p.channelId !== channelId || (isThread && p.threadId !== threadId)) continue;
      runIds.add(p.runId);
      agentIds.add(p.agentId);
    }
    return { runIds, agentIds: [...agentIds].sort() };
  }, [runs, list, heldPlaces, channelId, threadId, isThread]);
  const agentHandoffs = useAgentsBrowserHandoffs(orgId, heldAsk.agentIds);
  const heldNow = heldTakeoversHere(agentHandoffs, {
    runIds: heldAsk.runIds,
    drawnAgents: new Set(browsing.map((r) => r.agentId)),
  });
  const heldKey = heldNow.map((h) => `${h.id}:${h.runId}:${h.controllerUserId ?? ""}`).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the rows change only when what is held changes
  const held = useMemo(() => heldNow, [heldKey]);
  // Every agent at work here draws nothing in the conversation while it works: the line above the composer says who
  // works, on what and for how long, and its reply shows whole once posted, with the work it did (kept here, so the
  // reply shows it at once, `recentTurn`). A run in its browser has its browser card instead.
  const atWork = useMemo(() => turnRuns(runs, new Set(browsing.map((r) => r.runId))), [runs, browsing]);
  const workKey = useMemo(() => atWork.map((r) => `${r.runId}:${turnSignature(turnItems(r))}`).join("|"), [atWork]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `workKey` stands for the runs' work
  useEffect(() => {
    for (const run of atWork) {
      rememberTurn(run.runId, { items: turnItems(run, true), at: Date.now() });
    }
  }, [workKey]);
  const [openBrowsers, setOpenBrowsers] = useState<ReadonlySet<string>>(() => new Set());
  const toggleBrowser = useCallback((agentId: string, open: boolean) => {
    setOpenBrowsers((prev) => {
      if (prev.has(agentId) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(agentId);
      else next.delete(agentId);
      return next;
    });
  }, []);

  // ── Rows ──
  // One waiting card per agent and computer: an older "my computer is away" gives way to the newer one.
  const superseded = useMemo(() => supersededBrainNotices(list), [list]);
  // Looked for again when the messages, the receipts or the runs change, not on every redraw (someone typing).
  const waitsNow = useMemo(
    () =>
      conversationWaits(isThread ? list : list.filter((m) => !m.threadId), live.receipts, (id) =>
        live.runs.some((r) => r.runId === id),
      ),
    [isThread, list, live.receipts, live.runs],
  );
  const waitsKey = waitsNow.map((w) => `${w.agentId}:${w.runId}`).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: new only when the waits change, not on every receipt
  const waits = useMemo(() => waitsNow, [waitsKey]);
  // Questions agents asked other agents here: words another agent passes on fold into its next message as a quote,
  // or into their pair row when no message quotes them (`relayedAnswers`).
  const consultData = useConsultations(orgId, channelId).data;
  const relaysNow = useMemo(() => {
    const shown = isThread && threadId ? list.filter((m) => m.id !== threadId) : list.filter((m) => !m.threadId);
    return relayedAnswers([...shown].sort(byTime), consultData ?? NO_CONSULTATIONS);
  }, [isThread, threadId, list, consultData]);
  const relaysKey = [
    ...[...relaysNow.relays].map(([id, r]) => `${id}:${r.message.id}`),
    ...[...relaysNow.standIns].map(([id, c]) => `${id}:${c.id}`),
  ].join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `relaysKey` stands for the folds
  const relays = useMemo(() => relaysNow, [relaysKey]);
  const replying = useMemo(
    () => (isThread ? new Map<string, string[]>() : replyingUnder(runs, topIds, linkThreads)),
    [isThread, runs, topIds, linkThreads],
  );
  // The messages' rows, built again only when the messages (or the thread's head) change: an agent's run events, many a
  // second while it works, touch only the live rows after them.
  const messageRows = useMemo<Row[]>(() => {
    const withRelays = (rows: Row[]): Row[] =>
      relays.relays.size === 0 && relays.standIns.size === 0
        ? rows
        : rows.map((row, i) => {
            if (row.kind !== "message") return row;
            const relay = relays.relays.get(row.message.id);
            const standIn = relays.standIns.get(row.message.id);
            if (relay) return { ...row, relay };
            if (standIn) return { ...row, standIn, grouped: false };
            // Under a pair row, a row of the same agent shows its face and name again, as on the web.
            const prev = rows[i - 1];
            return row.grouped && prev?.kind === "message" && relays.standIns.has(prev.message.id)
              ? { ...row, grouped: false, above: undefined }
              : row;
          });
    const folded = (m: Message) => relays.relayed.has(m.id) && !relays.standIns.has(m.id);
    if (isThread && threadId) {
      const root = list.find((m) => m.id === threadId);
      const replies = list.filter((m) => m.id !== threadId);
      const info = thread.data;
      // A task's conversation (ADR 0145): its root stands for the task, one screen back; only the replies show.
      const head: Row[] =
        root && !taskConversationOf(root.meta)
          ? [
              {
                kind: "marker",
                key: "started",
                // In a DM, with whom (its channel name is internal, "dm-…"); in a channel, where.
                text:
                  info?.channelKind === "dm" || dm
                    ? t("mobile.chat.startedWith", { name: dm?.with.name ?? "" })
                    : t("mobile.chat.startedIn", { channel: info?.channelName ?? channel?.name ?? "" }),
              },
              // The root as it started the thread (its mission card is pinned above already).
              {
                kind: "message",
                key: root.id,
                message: { ...root, meta: { ...root.meta, missionStart: undefined, missionLink: undefined } },
                grouped: false,
              },
              {
                kind: "marker",
                key: "replies",
                text: t("mobile.chat.replies", { count: info?.replyCount ?? replies.length }),
              },
            ]
          : [];
      return withRelays([
        ...head,
        ...buildRows(replies, (m) => superseded.has(m.id) || folded(m) || silentWorkAnchor(org, m)),
      ]);
    }
    // A thread's replies live in the thread; the channel shows its link. A background work's own anchor with nothing
    // left to say (`silentWorkAnchor`) is not a row, unless its thread's link hangs from it.
    const hidden = (m: Message) =>
      superseded.has(m.id) || Boolean(m.threadId) || folded(m) || (silentWorkAnchor(org, m) && !linkThreads.has(m.id));
    return withRelays(buildRows(list, hidden));
  }, [isThread, threadId, list, thread.data, channel?.name, dm, superseded, relays, t, org, linkThreads]);
  // Replies being written here, where their messages will land (docs/adr/doug-0054-rich-answers.md). Their runs are
  // kept (`draftedRuns`): the message that ends one takes its place without rising in, nothing moves.
  const draftedRuns = useRef(new Set<string>());
  const drafts = useMemo<Row[]>(() => {
    const last = messageRows.findLast((r) => r.kind === "message");
    const above = last?.kind === "message" ? last.message : null;
    return runs.flatMap((run) => {
      const message = draftMessageOf(run, isThread ? threadId : null);
      if (!message) return [];
      draftedRuns.current.add(run.runId);
      return [
        {
          kind: "draft" as const,
          key: `draft-${run.runId}`,
          message,
          grouped: groupsWith(above, message),
          answers: { runId: run.runId, cards: run.cards ?? {} },
        },
      ];
    });
  }, [runs, messageRows, isThread, threadId]);
  // What agents do here now, after the messages: replies being written, browser cards, a picture on its way, turns
  // waiting for a computer.
  const liveRows = useMemo<Row[]>(
    () => [
      ...drafts,
      ...browsing.map((run) => ({ kind: "browser" as const, key: `browser-${run.agentId}`, run })),
      ...held.map((h) => ({ kind: "browser" as const, key: `browser-${h.agentId}`, run: null, handoff: h })),
      ...making.map((run) => ({ kind: "image" as const, key: `image-${run.runId}`, run })),
      ...waits.map((wait) => ({ kind: "wait" as const, key: `wait-${wait.runId ?? wait.agentId}`, wait })),
      // Always last: it draws nothing while nobody works here (its words come from `WorkLineContext`).
      { kind: "work" as const, key: "work" },
    ],
    [drafts, browsing, held, making, waits],
  );
  // What a run of the session before answered after the pencil (the web's rule, `lateRepliesIn`): its line goes before
  // the first message after it, or after the last.
  const lateRows = useMemo<Row[]>(
    () =>
      isThread
        ? []
        : lateRepliesIn([...older, ...(top.data ?? [])], session.current).map((late) => ({
            kind: "late" as const,
            key: `late-${late.runId}`,
            late,
          })),
    [isThread, older, top.data, session.current],
  );
  const rows = useMemo(() => {
    let withLate: Row[] = messageRows;
    if (lateRows.length > 0) {
      withLate = [];
      const waiting = [...lateRows];
      for (const r of messageRows) {
        while (waiting[0]?.kind === "late" && r.kind === "message" && waiting[0].late.createdAt <= r.message.createdAt)
          withLate.push(waiting.shift() as Row);
        withLate.push(r);
      }
      withLate.push(...waiting);
    }
    return liveRows.length > 0 ? [...withLate, ...liveRows] : withLate;
  }, [messageRows, lateRows, liveRows]);
  // From the messages' rows alone (the live rows hold none): what is built on them keeps through run events.
  const shownMessages = useMemo(
    () => messageRows.flatMap((r) => (r.kind === "message" ? [r.message] : [])),
    [messageRows],
  );
  // Its works' anchors too, also the ones that draw no row (`silentWorkAnchor`): calm chat's dots still say it works.
  const worksHere = useMemo(
    () => [
      ...shownMessages,
      ...(isThread ? [] : list.filter((m) => !m.threadId && silentWorkAnchor(org, m) && !shownMessages.includes(m))),
    ],
    [shownMessages, isThread, list, org],
  );
  // Questions agents asked other agents, in the pair row before the replies that asked (`ConsultGroup`): how each
  // answer's notice draws (hidden under a reply close by, one line to one farther up, and while its asker still works
  // and posted nothing yet: its reply brings the row), and the working line without the questions a reply near the
  // end shows (an asker at work shows none: the line says them).
  // An exchange between the same two agents draws on its first asking run's reply (`asExchanges`).
  const consultList = useMemo(() => (consultData ? asExchanges(consultData) : NO_CONSULTATIONS), [consultData]);
  const liveTurns = useMemo(
    () => new Set(atWork.flatMap((r) => (shownMessages.some((m) => m.agentRunId === r.runId) ? [] : [r.runId]))),
    [atWork, shownMessages],
  );
  const foldsNow = useMemo(
    () => consultNoticeFolds(shownMessages, consultList, liveTurns, "first"),
    [shownMessages, consultList, liveTurns],
  );
  // The rows redraw when a notice's fold changes, not on every message (the folds are rebuilt on each).
  const foldsKey = [...foldsNow].map(([id, f]) => `${id}:${f.fold === "line" ? f.messageId : f.fold}`).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `foldsKey` stands for the folds
  const consultFolds = useMemo(() => foldsNow, [foldsKey]);
  // One stop is one pill: the stopped reply's, with its notice's words (who, the reason), the notice itself drawing
  // nothing while that reply is here (`stoppedRunsOf`). Rebuilt with the messages, redrawn only when a stop changes.
  const stoppedNow = useMemo(() => stoppedRunsOf(shownMessages), [shownMessages]);
  const stoppedKey = stoppedRunsKey(stoppedNow);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stoppedKey` stands for the stops
  const stoppedRuns = useMemo(() => stoppedNow, [stoppedKey]);
  // A stop whose agent works here again, or wrote after it, is over: its pill offers no "Continue".
  const movedNow = useMemo(
    () =>
      stopsMovedOn(
        shownMessages,
        // At work for real, not a guess at who will answer.
        runs.filter((r) => !r.provisional && r.status !== "failed").map((r) => r.agentId),
      ),
    [shownMessages, runs],
  );
  const movedKey = movedOnKey(movedNow);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `movedKey` stands for the set
  const stopsMoved = useMemo(() => movedNow, [movedKey]);
  // Work handed off from here stays on the line for as long as it is out (ADR 0095 addendum), with the other agent's
  // state: its step, what it waits on, or what waits on me (its work for me, when that work is the hand-off's run, says
  // so before the list does).
  const presence = usePresenceOf();
  const lineConsults = useMemo(() => {
    // On mobile the working line sits inline right under the asking reply's pill, so an asking hand-off already drawn
    // near the end stays out of this line; only answered hand-offs (while the asker writes) or scrolled-away asks remain.
    const nearEnd = consultBlocksNearEnd(shownMessages, consultList, undefined, "first");
    return mobileLineConsults(consults, nearEnd).map((x) => ({
      ...x,
      ...consultDetails(
        x,
        consultData ?? [],
        (id, run) => askForConsult(waitingAsks, id, run)?.on ?? handoffAsk(presence.agent(id)?.work, run),
        (id) => lineStep(t, presence.agent(id)?.status?.status),
      ),
    }));
  }, [consults, shownMessages, consultList, consultData, waitingAsks, presence, t]);

  // ── Following the end ──
  // The list sticks to the end only while the person is near it (Legend List's maintainScrollAtEnd); farther
  // up nothing moves (the scroll is never taken): the round button at the top right counts what arrived below (in
  // red when it mentions me) and goes back to the end, and a "Novas" line marks the first of it.
  const listRef = useRef<LegendListRef>(null);
  // Going to the latest message lands there (docs/adr/doug-0154-mobile-chat-fast-scroll.md): far away it goes without
  // animation, and rows measured on the way take the list back to the end for a moment (`createEndLanding`). An animated
  // scroll aimed at guessed heights fell short, the list gave it up and the button came back mid-conversation.
  const [endLanding] = useState(() =>
    createEndLanding({
      metrics: () => {
        const state = listRef.current?.getState();
        if (!state) return null;
        const keys = state.data.map((r: Row) => r.key);
        return {
          distanceFromEnd: state.distanceFromEnd,
          scrollLength: state.scrollLength,
          unmeasuredAhead: unmeasuredAfter(keys, state.end, state.sizes),
        };
      },
      scrollToEnd: (animated) => void listRef.current?.scrollToEnd({ animated }),
      landed: () => setAtEnd(true),
    }),
  );
  // The person dragging the list, a new hold on their place (see "Keeping the place") and the app moving it on
  // purpose (sending, the pill, a pin): each lets go of a held place.
  const dragging = useRef(false);
  const holding = useRef(0);
  const aimed = useRef(0);
  const letGo = useCallback(() => {
    holding.current++;
    aimed.current++;
  }, []);
  const scrollRows = useMemo<ScrollRow[]>(
    () =>
      rows.map((r) => ({
        key: r.key,
        kind: r.kind === "message" ? "message" : "other",
        ...(r.kind === "message" ? { id: r.message.id } : {}),
        mine: r.kind === "message" && r.message.author.type === "person" && r.message.author.id === meId,
        // An agent's sticker or GIF after its reply (ADR 0091) is never news of its own.
        silent: r.kind === "message" && isMediaAfterReply(r.message.meta),
        mentionsMe: r.kind === "message" && r.message.author.id !== meId && mentionsReader(r.message, myHandle),
        ...(r.kind === "message" && r.message.author.id
          ? { who: `${r.message.author.type}:${r.message.author.id}` }
          : {}),
      })),
    [rows, meId, myHandle],
  );
  const [atEnd, setAtEnd] = useState(true);
  const atEndRef = useRef(atEnd);
  // Whether the whole conversation fits on screen: then nothing is below, and no "go to the latest" shows.
  const [listHeight, setListHeight] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  // Rows measured and the list's frame changing size while a trip to the end lands take it back there.
  const onListLayout = useCallback(
    (e: LayoutChangeEvent) => {
      setListHeight(e.nativeEvent.layout.height);
      endLanding.grew();
    },
    [endLanding],
  );
  const onContentSize = useCallback(
    (_w: number, h: number) => {
      setContentHeight(h);
      endLanding.grew();
    },
    [endLanding],
  );
  const fits = listHeight > 0 && contentHeight > 0 && contentHeight <= listHeight + 1;
  atEndRef.current = atEnd;
  // Held at the start of a long message someone else wrote (see "Reading from the top"), or where "Ver mais" opened
  // one: the list doesn't follow the end until the person gets there, sends, or takes the pill.
  const [readHold, setReadHold] = useState(false);
  const readHoldRef = useRef(readHold);
  readHoldRef.current = readHold;
  // The messages "Ver mais" opened in place: they stay open while the screen lives (rows unmount off screen).
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const openedMessages = useMemo<OpenedMessages>(
    () => ({
      has: (id) => opened.has(id),
      open: (id) => {
        setOpened((s) => new Set(s).add(id));
        if (atEndRef.current) setReadHold(true);
      },
    }),
    [opened],
  );
  const [seenKey, setSeenKey] = useState<string | null>(null);
  // The message posted last when the person was last at the end: one posted since in a place above the last row they
  // saw (`PLACE_KEPT_MS`) is new to them too.
  const [seenPostedId, setSeenPostedId] = useState<string | undefined>();
  const latestSeen = lastSeenKey(scrollRows);
  const postedNow = useMemo(() => lastPostedId(list), [list]);
  useEffect(() => {
    if (!atEnd) return;
    setSeenKey(latestSeen);
    setSeenPostedId(postedNow);
  }, [atEnd, latestSeen, postedNow]);
  // More than a screen above the end: the round button shows even with nothing new below, and the header's pill
  // closes to the face.
  const [far, setFar] = useState(false);
  // Who writes now ("Atlas escrevendo"): its reply comes below, whole once posted.
  const writingKey = [...new Set(atWork.filter((r) => r.status === "running").map((r) => `agent:${r.agentId}`))].join(
    " ",
  );
  const unseen: Unseen = useMemo(
    () =>
      atEnd
        ? { messages: 0, firstKey: null, authors: [], working: [], mentionsMe: false }
        : { ...unseenBelow(scrollRows, seenKey, seenPostedId), working: writingKey ? writingKey.split(" ") : [] },
    [atEnd, scrollRows, seenKey, seenPostedId, writingKey],
  );
  // "Novas": before the first new row while the person reads above, in the same frame as that row (put a render later,
  // it pushed the row down under the person's eyes). It stays where it was put for as long as the conversation is on
  // screen, as a chat's own line does, and goes once the screen is left (out of sight): a line taken out while the
  // person scrolls moved every message under it.
  const [placedDivider, setPlacedDivider] = useState<string | null>(null);
  const dividerKey = placedDivider ?? unseen.firstKey;
  useEffect(() => {
    if (unseen.firstKey && !placedDivider) setPlacedDivider(unseen.firstKey);
  }, [unseen.firstKey, placedDivider]);
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) setPlacedDivider(null);
  }, [focused]);
  // Each row object as it was when nothing in it changed (`keepSameRows`): the list redraws the rows that did.
  const shownRef = useRef<readonly Row[]>([]);
  const shownRows = useMemo(() => {
    const at = dividerKey ? rows.findIndex((r) => r.key === dividerKey) : -1;
    const all: Row[] = at >= 0 ? [...rows.slice(0, at), { kind: "unseen", key: DIVIDER_KEY }, ...rows.slice(at)] : rows;
    const next = all.map((r, i): Row => {
      if (r.kind !== "message") return r;
      const above = all[i - 1];
      if (isQuietLine(r)) return isQuietLine(above) ? { ...r, afterLine: true } : r;
      return r.grouped && (above?.kind !== "message" || isQuietLine(above)) ? { ...r, newTurn: true } : r;
    });
    shownRef.current = keepSameRows(shownRef.current, next);
    return shownRef.current;
  }, [rows, dividerKey]);
  const toEnd = useCallback(() => {
    letGo();
    // Going to the end (a send, the round button) leaves nothing waiting to be read from the top: the room may have
    // shrunk since (the dock grew), and a reply that fit would be taken for a tall one as my message lands.
    toReadRef.current = null;
    // Following the end again before the trip starts: the list's `maintainScrollAtEnd` is back on in the render this
    // asks for, the frame before the scroll.
    readHoldRef.current = false;
    setReadHold(false);
    // Seen only once there: the button stays until the list lands.
    endLanding.start();
  }, [letGo, endLanding]);

  // "Ver" on the requests' line: the list goes to the request and stays there. It stops following the end, as
  // when reading a long message from its top, so a reply streaming in doesn't pull it back down; reaching the end,
  // sending or the pill follow again. The card ends its message: a message taller than the screen shows its end.
  const holdAt = useCallback(
    (messageId: string | undefined, viewPosition = 0.5, animated = true) => {
      const key = messageId ? rows.find((r) => r.kind === "message" && r.message.id === messageId)?.key : undefined;
      if (!key) return false;
      letGo();
      setReadHold(true);
      // After the render that turns following off, so the end doesn't pull it back down.
      requestAnimationFrame(() => {
        const index = listRef.current?.getState().indexByKey(key);
        if (index === undefined) return;
        void listRef.current?.scrollToIndex({ index, animated, viewPosition, viewPositionFallback: "end" });
      });
      return true;
    },
    [rows, letGo],
  );
  const seeAsk = useCallback(() => void holdAt(awayAsk?.ask.messageId), [awayAsk, holdAt]);
  // What waits on me here with its card not loaded (older, or in a thread): the line counts it and opens the oldest.
  const waitingOnMe = useWaitingOnMe(orgId).data?.items;
  const waitingHere = useMemo(
    () =>
      waitingAway(
        waitingOnMe,
        channelId,
        threadId ?? null,
        new Set(rows.flatMap((r) => (r.kind === "message" ? [r.message.id] : []))),
      ),
    [waitingOnMe, channelId, threadId, rows],
  );
  const waitingFirst = awayAsk ? undefined : waitingHere[0];
  const seeWaiting = useCallback(() => {
    const href = waitingFirst && notificationHref(waitingNotification(waitingFirst));
    if (href) router.push(href);
  }, [waitingFirst]);

  // Rows that arrive at the bottom while the screen is open rise in; older pages and the first load don't.
  const prevKeysRef = useRef<string[]>([]);
  const freshRef = useRef(new Map<string, number>());
  const rowKeys = useMemo(() => rows.map(rowKey), [rows]);
  useMemo(() => {
    const now = Date.now();
    for (const key of appendedKeys(prevKeysRef.current, rowKeys)) freshRef.current.set(key, now);
    for (const [key, t0] of freshRef.current) if (now - t0 > FRESH_MS) freshRef.current.delete(key);
  }, [rowKeys]);
  useEffect(() => {
    prevKeysRef.current = rowKeys;
  }, [rowKeys]);
  // Less motion asked for: nothing rises in.
  const stillRows = !useLightMotion();
  const isFresh = useCallback(
    (key: string) => {
      const t0 = freshRef.current.get(key);
      return !stillRows && t0 !== undefined && Date.now() - t0 <= FRESH_MS;
    },
    [stillRows],
  );

  // ── Read ──
  // Seen up to the message posted last, wherever its place: the list's badges (a channel's or DM's, or a thread's)
  // clear at once.
  const markRead = useMarkChannelRead(orgId).mutate;
  const markThreadRead = useMarkThreadRead(orgId).mutate;
  // Peeked at from the list (iOS's long press preview): nothing is read until it is opened.
  const peeking = useIsPreview();
  // Only in view: under another screen, or with the app in the background, what arrives stays unread, and is read
  // once the person is back on it (`focused`, above).
  const inFront = useAppActive();
  // A reply in one of its threads counts in the conversation's mark and is no message of this list: read again on it.
  const threadReplies = useThreadActivity(orgId, channelId);
  // The mark waits for the conversation's own first read (docs/adr/doug-0154-mobile-chat-fast-scroll.md): a write moves
  // the server's read cache on, and the screen's other reads, on their way as it opens, were then answered from the
  // database instead of memory. A read that fails or hangs past its ask-again ends the wait like one that lands.
  const firstReadOn = isThread
    ? threadMessages.isFetching && !threadMessages.isFetchedAfterMount
    : top.isFetching && !top.isFetchedAfterMount;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a thread's reply marks the conversation read again
  useEffect(() => {
    if (peeking || !focused || !inFront || !member || !postedNow || firstReadOn) return;
    const mark = readMark(channelId, threadId);
    if (mark.kind === "thread") markThreadRead(mark.id);
    else markRead(mark.id);
  }, [
    peeking,
    focused,
    inFront,
    markRead,
    markThreadRead,
    channelId,
    threadId,
    member,
    postedNow,
    threadReplies,
    firstReadOn,
  ]);

  // ── Older pages (channel view) ──
  // The row above the oldest message shows a page loading and, when one didn't come, the way to ask again (`OlderRow`):
  // a failed page is not the conversation's start, so the start stays to be reached.
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  // The list asks for older rows on a layout change too, not only a scroll (Legend List 3.7): one page at a
  // time, whatever the state says this render.
  const fetchingOlder = useRef(false);
  // The current session's earliest stretch: older pages stop there (the screen shows the current session only).
  const floor = sessionFloor(session.current);
  const fetchOlder = useCallback((): boolean => {
    if (isThread || olderDone || fetchingOlder.current || !top.data) return false;
    const oldest = older[0] ?? top.data[0];
    // A short copy from the disk is no start: the page read from the server says (`olderStep`).
    const step = olderStep(
      { length: top.data.length, served: topServed, page: MESSAGES_PAGE },
      Boolean(oldest && floor && oldest.createdAt <= floor),
    );
    if (step === "start") setOlderDone(true);
    if (step !== "fetch" || !oldest) return false;
    fetchingOlder.current = true;
    setLoadingOlder(true);
    setOlderFailed(false);
    api.chat
      .messages(orgId, channelId, { before: oldest.createdAt, limit: MESSAGES_PAGE })
      .then((page) => {
        setOlder((prev) => [...page, ...prev]);
        if (page.length < MESSAGES_PAGE) setOlderDone(true);
      })
      .catch(() => setOlderFailed(true))
      .finally(() => {
        fetchingOlder.current = false;
        setLoadingOlder(false);
      });
    return true;
  }, [api, orgId, channelId, isThread, olderDone, top.data, topServed, older, floor]);
  // The list's own asks (reaching the top, a layout) stop after a page failed: without a connection they would ask
  // again at every layout. "Try again" on the row asks again.
  const loadOlder = useCallback(() => {
    if (!olderFailed && !loadingOlder) fetchOlder();
  }, [olderFailed, loadingOlder, fetchOlder]);

  // ── Sending ──
  // Without a connection (no internet, or the server restarting) a message isn't "failed": it waits with a
  // clock and goes by itself when the connection is back, from whatever screen is open (`useSendWaiting`).
  const post = usePostMessage(orgId, channelId, {
    me: { id: meId ?? "" },
    // An agent DM: "pensando…" at once, on the message the agent answers. Not when it went into the work
    // already going (the server steered it: no second run, its block says "lê na próxima pausa"), nor for a GIF or a
    // sticker alone, which no agent answers (ADR 0091).
    onSent: (message) => {
      const steered = Array.isArray(message.meta?.steeredRunIds) && message.meta.steeredRunIds.length > 0;
      if (dmAgentId && !steered && !isMediaAlone(message)) {
        live.expect(message.threadId ?? message.id, [dmAgentId], message.id);
      }
      // A channel with agents: the router (or a mention) decides who answers, and `message.routed` always follows.
      // A GIF or a sticker alone routes to nobody, so it gets no clock to keep.
      if (channel && channelAgents.length > 0 && !isMediaAlone(message)) live.picking(message.id);
      // Work sent to an agent goes on the lock screen while it runs (docs/adr/doug-0021-lock-screen.md).
      const toAgent = Boolean(dmAgentId) || message.mentionedAgentIds.length > 0;
      if (startsLiveActivity({ os: Platform.OS, toAgent, steered, mediaAlone: isMediaAlone(message) })) {
        void startLiveActivity({
          api,
          orgId,
          orgName: org?.name ?? "",
          brand: brandName(),
          messageId: message.id,
          locale: i18n.language,
        });
      }
    },
    // Why, in words: the failed row under it says the same and keeps the text.
    onFailed: (error, { waits }) => {
      if (!waits) toast({ title: errorText(t, error, i18n.language), icon: "x" });
    },
  });
  const { send, retry } = sendHelpers(post);
  // "Responder" in a thread: the next message answers this one (`meta.replyTo`).
  const [quote, setQuote] = useState<Message | null>(null);
  const [replyAt, setReplyAt] = useState(0);
  const onReply = useCallback((m: Message) => {
    setQuote(m);
    setReplyAt(Date.now());
  }, []);
  // The open offer (an agent's options nobody answered yet, `openPickOf`): "Usar a 1ª" answers it with the pick, as a
  // reply to it; "Mudar algo" puts it in the field as the message being answered. Through a ref: the rows keep the
  // same value while the conversation streams.
  const openPick = useMemo(() => openPickOf(list), [list]);
  const pickNow = useRef({ send, toEnd, onReply, nameOf: dir.nameOf, threadId, t });
  pickNow.current = { send, toEnd, onReply, nameOf: dir.nameOf, threadId, t };
  const pickOffer = useMemo<PickOffer>(
    () => ({
      messageId: openPick,
      use: (m, n) => {
        const now = pickNow.current;
        now.send(now.t("mobile.vidro.chat.pick.useReply", { n }), now.threadId, localMeta(m, now.nameOf(m.author), []));
        now.toEnd();
      },
      change: (m) => pickNow.current.onReply(m),
    }),
    [openPick],
  );
  const takeQuote = (files: ArtifactRef[] = []) => {
    if (!quote) return files.length > 0 ? localMeta(null, "", files) : undefined;
    setQuote(null);
    return localMeta(quote, dir.nameOf(quote.author), files);
  };
  const qc = useQueryClient();
  const voiceRefused = useCallback(
    (reason: VoiceRefusal) => toast({ title: t(reason === "limit" ? "voice.limit" : "voice.notSent"), icon: "x" }),
    [t, toast],
  );
  // Rows keep the same callback (so a streaming reply doesn't re-render every message).
  const retryRef = useRef(retry);
  retryRef.current = retry;
  const onRetry = useCallback(
    (m: Message) => {
      // A voice note waits in its own outbox: tried again there, now.
      if (voiceOf(m.meta) && m.local) retryVoice(qc, m.clientId, voiceRefused);
      // Only a change to its text can make it go: it leaves the list and the text returns to the field.
      else if (sendNeedsEdit(m.sendFailure)) {
        qc.setQueryData<Message[]>(keys.messages(orgId, channelId), (list) => list?.filter((x) => x.id !== m.id));
        setCaptionBack({ text: m.body, at: Date.now(), join: true });
      } else retryRef.current(m);
    },
    [qc, voiceRefused, orgId, channelId],
  );
  // "Tentar de novo" under a message no agent could answer: the agent answers that same message again; only when it
  // can't, the same words go again, here (the web's `resend`).
  const sendRef = useRef(send);
  sendRef.current = send;
  const onResend = useCallback(
    (m: Message) =>
      retryAnswer(api, orgId, m, () => {
        sendRef.current(m.body, threadId);
        toEnd();
      }).catch((error) => toast({ title: errorText(t, error), icon: "x" })),
    [api, orgId, threadId, toEnd, toast, t],
  );
  const realtime = useRealtime().status;
  const control = useMissionControl(orgId);
  const createMission = useCreateMission(orgId);
  const compactConversation = useCompactConversation(orgId, channelId);
  const startSession = useStartSession(orgId, channelId);
  const channelAgents = (roster.data ?? []).filter((r) => r.type === "agent").map((r) => r.id);
  const soleAgent = dmAgentId ?? (channelAgents.length === 1 ? (channelAgents[0] ?? null) : null);
  // An empty channel says hi through one of its agents that answers me, by a handle people can read (as the web).
  const talkable = channelAgents.map((id) => dir.agentById.get(id)).filter((a): a is Agent => Boolean(a) && canTalk(a));
  const helloAgent = talkable.find((a) => !isIdHandle(a.handle)) ?? talkable[0];
  // What the conversation's start shows: empty in a new session, else its greeting, checklist or first day.
  const start = conversationStart({
    fresh,
    isThread,
    dmAgent: Boolean(dmAgent),
    rightHand: Boolean(rightHand),
    setupIntro,
    channelHello: Boolean(channel && helloAgent && !dm),
  });

  const openNewMission = (goal = "", homeThreadId: string | null = threadId) =>
    sheet.open(
      <NewMissionForm
        goal={goal}
        channelId={channelId}
        threadId={homeThreadId}
        preferredAgentId={mission?.agentId ?? soleAgent}
        currentThreadId={threadId}
      />,
    );
  const openRemind = (input: { text?: string; message?: Message } = {}) =>
    sheet.open(
      <RemindSheet
        channelId={channelId}
        threadId={threadId}
        {...(input.message ? { message: input.message } : {})}
        {...(input.text ? { initialText: input.text } : {})}
      />,
    );
  const summarize = () => {
    if (mission) sheet.open(<MissionSummaryView missionId={mission.id} />);
    else send(t("mobile.chat.summaryMessage"), threadId);
  };

  // Sending always goes to the end. While an agent works, "Parar e mandar" makes it read this one now.
  const onSend = (raw: string, how: SendHow = "join") => {
    const text = raw.trim();
    // Photos or files waiting above the field: they go with the words, which are their caption (or with none).
    if (pending.length > 0) {
      void sendWithFiles(text, how);
      return;
    }
    if (!text) return;
    const cmd = parseSlash(text);
    if (!cmd) {
      const meta = takeQuote();
      send(text, threadId, how === "now" ? { ...meta, steer: "now" } : meta);
      toEnd();
      return;
    }
    switch (cmd.command) {
      case "mission":
        if (cmd.arg && soleAgent && !mission)
          createMission.mutate(
            { agentId: soleAgent, goal: cmd.arg, ...(threadId ? { threadId } : { channelId }) },
            {
              onSuccess: (m) => {
                toast({
                  title: t("mobile.newMission.created", { name: dir.agentById.get(soleAgent)?.name ?? "" }),
                  agentId: m.agentId,
                });
                if (m.threadId !== threadId) router.push(chatHref(m.channelId, m.threadId));
              },
              onError: () => toast({ title: t("mobile.app.failed"), icon: "x" }),
            },
          );
        else openNewMission(cmd.arg);
        return;
      case "summary":
        summarize();
        return;
      case "remind":
        openRemind({ text: cmd.arg });
        return;
      case "plan":
        if (mission) router.push(`/mission/${mission.id}`);
        else toast({ title: t("mobile.chat.noMission"), icon: "x" });
        return;
      case "compact":
        compactConversation.mutate(
          { threadId: threadId ?? null, agentId: soleAgent, instructions: cmd.arg || null },
          {
            onSuccess: (res) => toast({ title: t(`composer.slash.toast.compact.${res.mode}`) }),
            onError: (err) => toast({ title: errorText(t, err), icon: "x" }),
          },
        );
        return;
      case "autocompact": {
        if (!soleAgent) {
          toast({ title: t("slashCard.common.noAgent"), icon: "x" });
          return;
        }
        const raw = cmd.arg.toLowerCase();
        const limitMap: Record<string, ContextLimit> = {
          "200k": 200_000,
          "200000": 200_000,
          "400k": 400_000,
          "400000": 400_000,
          "1m": 1_000_000,
          "1000000": 1_000_000,
        };
        const patch =
          raw === "on"
            ? { autoCompact: true }
            : raw === "off"
              ? { autoCompact: false }
              : raw === "auto" || raw === "default"
                ? { autoCompact: true, contextTokens: null }
                : limitMap[raw]
                  ? { autoCompact: true, contextTokens: limitMap[raw] }
                  : null;
        if (!patch) {
          router.push({ pathname: "/agent-ai/[id]", params: { id: soleAgent } });
          return;
        }
        void api.agents
          .setBrain(orgId, soleAgent, patch)
          .then(() => {
            void qc.invalidateQueries({ queryKey: keys.agentBrain(orgId, soleAgent) });
            toast({
              title: t(
                patch.autoCompact === false
                  ? "composer.slash.toast.autoCompactOff"
                  : "composer.slash.toast.autoCompactOn",
              ),
            });
          })
          .catch((err) => toast({ title: errorText(t, err), icon: "x" }));
        return;
      }
      case "context":
        if (!api.sessions?.contextStatus) {
          toast({ title: t("slashCard.context.empty") });
          return;
        }
        void api.sessions
          .contextStatus(orgId, channelId, { threadId: threadId ?? null, agentId: soleAgent })
          .then((status) => {
            const pct = status.session?.percent;
            const summary =
              pct !== null && pct !== undefined
                ? t("composer.slash.toast.contextPercent", { percent: pct })
                : t("slashCard.context.messageCount", { count: status.conversation.messageCount });
            toast({ title: summary });
          })
          .catch((err) => toast({ title: errorText(t, err), icon: "x" }));
        return;
      case "skill":
        if (soleAgent) router.push({ pathname: "/agent-skills/[id]", params: { id: soleAgent } });
        else router.push("/settings/skills");
        return;
      case "reload-skills":
      case "reload-plugins":
        void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
        if (soleAgent) void qc.invalidateQueries({ queryKey: keys.agentSkills(orgId, soleAgent) });
        void api.skills.computer?.(orgId).catch(() => null);
        toast({ title: t("composer.slash.toast.skillsReloaded") });
        return;
      case "fast":
        if (!soleAgent) {
          toast({ title: t("slashCard.common.noAgent"), icon: "x" });
          return;
        }
        void api.agents
          .brain(orgId, soleAgent)
          .then(async (brain) => {
            const arg = cmd.arg.toLowerCase();
            if (arg === "status") {
              toast({
                title: t(brain.speed === "fast" ? "composer.slash.toast.fastOn" : "composer.slash.toast.fastOff"),
              });
              return;
            }
            const nextSpeed =
              arg === "on" ? "fast" : arg === "off" ? "standard" : brain.speed === "fast" ? "standard" : "fast";
            await api.agents.setBrain(orgId, soleAgent, { speed: nextSpeed });
            void qc.invalidateQueries({ queryKey: keys.agentBrain(orgId, soleAgent) });
            toast({
              title:
                nextSpeed === "fast" && !viewSpeedFits(brain)
                  ? t("composer.slash.toast.fastSavedNotApplied")
                  : t(nextSpeed === "fast" ? "composer.slash.toast.fastOn" : "composer.slash.toast.fastOff"),
            });
          })
          .catch((err) => toast({ title: errorText(t, err), icon: "x" }));
        return;
      case "mcp":
        router.push("/connectors");
        return;
      case "watch": {
        const rondaMatch = /^ronda\s+(off|daily|three_daily|hourly)$/i.exec(cmd.arg);
        const rawSchedule = rondaMatch?.[1]?.toLowerCase();
        if (rawSchedule && soleAgent) {
          const schedule = rawSchedule as "off" | "daily" | "three_daily" | "hourly";
          void api.agents
            .setRonda(orgId, soleAgent, schedule)
            .then(() =>
              toast({
                title: t("composer.slash.toast.watchRonda", { schedule: t(`slashCard.watch.schedule.${schedule}`) }),
              }),
            )
            .catch((err) => toast({ title: errorText(t, err), icon: "x" }));
          return;
        }
        if (cmd.arg) {
          send(cmd.arg, threadId, how === "now" ? { steer: "now" } : undefined);
          toEnd();
          return;
        }
        router.push(soleAgent ? { pathname: "/routines", params: { agent: soleAgent } } : "/routines");
        return;
      }
      case "model":
        if (!soleAgent) {
          toast({ title: t("slashCard.common.noAgent"), icon: "x" });
          return;
        }
        if (!cmd.arg) {
          router.push({ pathname: "/agent-ai/[id]", params: { id: soleAgent } });
          return;
        }
        void api.agents
          .brain(orgId, soleAgent)
          .then(
            (brain): Promise<unknown> =>
              brain.brain === "model"
                ? api.agents.update(orgId, soleAgent, { model: cmd.arg })
                : api.agents.setBrain(orgId, soleAgent, { model: cmd.arg }),
          )
          .then(() => {
            void qc.invalidateQueries({ queryKey: keys.agentBrain(orgId, soleAgent) });
            toast({ title: t("composer.slash.toast.modelUpdated", { model: cmd.arg }) });
          })
          .catch((err) => toast({ title: errorText(t, err), icon: "x" }));
        return;
      case "effort": {
        if (!soleAgent) {
          toast({ title: t("slashCard.common.noAgent"), icon: "x" });
          return;
        }
        const level = cmd.arg.toLowerCase();
        if (!level || !["low", "medium", "high", "xhigh", "max", "auto"].includes(level)) {
          router.push({ pathname: "/agent-ai/[id]", params: { id: soleAgent } });
          return;
        }
        void api.agents
          .setBrain(orgId, soleAgent, { effort: level as BrainEffortSetting })
          .then(() => {
            void qc.invalidateQueries({ queryKey: keys.agentBrain(orgId, soleAgent) });
            toast({ title: t("composer.slash.toast.effortUpdated", { effort: level }) });
          })
          .catch((err) => toast({ title: errorText(t, err), icon: "x" }));
        return;
      }
      case "clear":
      case "new":
      case "nova":
        startSession.mutate(undefined, {
          onSuccess: () => {
            if (isThread) router.replace(chatHref(channelId));
            else if (cmd.arg) {
              send(cmd.arg, null);
              toEnd();
            }
            toast({ title: t("composer.slash.toast.cleared") });
          },
          onError: (err) => toast({ title: errorText(t, err), icon: "x" }),
        });
        return;
      case "side":
      case "btw": {
        if (!cmd.arg) {
          toast({ title: t("composer.slash.toast.sideNeedText") });
          return;
        }
        const targetThread = threadId ?? postedNow ?? null;
        send(cmd.arg, targetThread, { [OPEN_THREAD]: true });
        if (!threadId && postedNow) router.push(chatHref(channelId, postedNow));
        else toEnd();
        return;
      }
      case "usage":
      case "usage-limits":
      case "cost":
        if (soleAgent) router.push(`/agent-usage/${soleAgent}` as never);
        else router.push("/usage" as never);
        return;
      case "goal": {
        const lower = cmd.arg.toLowerCase();
        if (!cmd.arg || lower === "show") {
          if (mission) router.push(`/mission/${mission.id}`);
          else router.push("/missions");
          return;
        }
        if (mission && (lower === "pause" || lower === "resume" || lower === "stop")) {
          const action = lower;
          control.mutate(
            { missionId: mission.id, action },
            {
              onSuccess: () => toast({ title: t(`mobile.chat.missionDone.${action}`), agentId: mission.agentId }),
              onError: () => toast({ title: t("mobile.app.failed"), icon: "x" }),
            },
          );
          return;
        }
        if (soleAgent) {
          createMission.mutate(
            { agentId: soleAgent, goal: cmd.arg, ...(threadId ? { threadId } : { channelId }) },
            {
              onSuccess: (m) => {
                toast({
                  title: t("mobile.newMission.created", { name: dir.agentById.get(soleAgent)?.name ?? "" }),
                  agentId: m.agentId,
                });
                if (m.threadId !== threadId) router.push(chatHref(m.channelId, m.threadId));
              },
              onError: () => toast({ title: t("mobile.app.failed"), icon: "x" }),
            },
          );
        } else {
          openNewMission(cmd.arg);
        }
        return;
      }
      case "bug":
      case "feedback":
        toast({ title: t("composer.slash.toast.bugWebOnly") });
        return;
      case "pause":
      case "resume":
      case "stop": {
        if (!mission) {
          toast({ title: t("mobile.chat.noMission"), icon: "x" });
          return;
        }
        const action = cmd.command;
        control.mutate(
          { missionId: mission.id, action },
          {
            onSuccess: () => toast({ title: t(`mobile.chat.missionDone.${action}`), agentId: mission.agentId }),
            onError: () => toast({ title: t("mobile.app.failed"), icon: "x" }),
          },
        );
      }
    }
  };

  // GIFs and stickers (ADR 0091): the button only where one can go; one tap in the sheet sends it like any message of
  // mine, once the sheet is gone (`sendMedia`); going to the end lets go of the place the sheet gave back.
  const settings = useSettings(orgId).data;
  const mediaTabs = mediaTabsOf(settings, dir.agents.length, Boolean(api.gifs));
  const voiceOn = Boolean(meId && settings?.voiceAvailable && settings.voiceMessages);
  // "gravando áudio…" goes on for the others while a voice message recorded here before dictation (still in the
  // outbox) uploads; the server keeps it from then until the message comes.
  const uploading = useMemo(
    () =>
      list.some(
        (m) =>
          m.local === "pending" &&
          m.author.id === meId &&
          voiceOf(m.meta) &&
          !m.meta?.voiceAccepted &&
          (m.threadId ?? null) === (threadId ?? null),
      ),
    [list, meId, threadId],
  );
  useEffect(() => {
    if (!uploading) return;
    const timer = setInterval(() => sendTyping(threadId, undefined, "voice", true), 1000);
    return () => clearInterval(timer);
  }, [uploading, sendTyping, threadId]);
  // A GIF or a sticker goes once the picker's sheet is gone, as the camera and the library open (`onPlus`): sent while
  // the sheet slid out, the new row (a playing GIF), the scroll to the end and the picker's own playing GIFs all moved
  // under a modal iOS was taking away, and the app closed.
  const sendMedia = (media: MessageMedia) => {
    const meta = { ...takeQuote(), media };
    sheet.close(() => {
      send("", threadId, meta);
      toEnd();
    });
  };
  const openMedia = () =>
    sheet.open(
      <MediaPickerSheet
        tabs={mediaTabs}
        channelId={channelId}
        isDm={Boolean(dm)}
        dmAgentId={dmAgentId}
        onSend={sendMedia}
      />,
    );

  // ── Photos and files ──
  // Picked, they wait above the field (`AttachmentStrip`): × takes one out, the words typed are their caption, and
  // send uploads them and sends everything as one message. A thumbnail dims while its upload runs; one that fails
  // stays, marked, and the caption comes back to the field, so nothing typed is lost.
  const [pending, setPending] = useState<PendingFile[]>([]);
  const [captionBack, setCaptionBack] = useState<{ text: string; at: number; join?: boolean } | null>(null);
  const addPending = (files: { uri: string; name: string; type: string }[]) => {
    if (files.length === 0) return;
    const at = Date.now();
    const picked = files.map((f, i): PendingFile => ({ ...f, id: `${at}-${i}-${f.uri}`, state: "waiting" }));
    if (pending.length + picked.length > MAX_PENDING)
      toast({ title: t("mobile.chat.attach.tooMany", { count: MAX_PENDING }), icon: "file" });
    setPending((now) => [...now, ...picked].slice(0, MAX_PENDING));
  };
  const removePending = (id: string) => setPending((now) => now.filter((f) => f.id !== id));
  // A draft past the length limit goes as a text file instead, which agents open like any other.
  const longAsFile = (text: string) => {
    const dir = new Directory(Paths.cache, "drafts", String(Date.now()));
    dir.create({ intermediates: true, idempotent: true });
    const file = new File(dir, t("channel.tooLong.fileName"));
    file.write(text);
    addPending([{ uri: file.uri, name: file.name, type: "text/plain" }]);
  };
  const uploadOne = async (file: PendingFile): Promise<ArtifactRef> => {
    // Streamed from the file by React Native's upload (`streamedPart`, which goes with `onProgress`): a phone's video
    // read whole into memory first (`filePart`) held hundreds of megabytes and froze the conversation while it went.
    const asFile = streamedPart(file.uri, file.name, file.type) as unknown as Parameters<
      typeof api.artifacts.upload
    >[1];
    const saved: ArtifactDetail = await api.artifacts.upload(orgId, asFile, {
      channelId,
      ...(threadId ? { threadId } : {}),
      onProgress: () => {},
    });
    return { id: saved.id, version: saved.version, title: saved.title };
  };
  /** Uploads what waits above the field; null when one failed (they stay, the failed ones marked). */
  const uploadPending = async (files: PendingFile[]): Promise<ArtifactRef[] | null> => {
    setPending((now) => now.map((f): PendingFile => ({ ...f, state: "sending" })));
    const results = await Promise.allSettled(files.map(uploadOne));
    const failed = new Set(files.filter((_, i) => results[i]?.status === "rejected").map((f) => f.id));
    if (failed.size > 0) {
      // Nothing goes half sent: the ones that failed stay marked.
      const after = (f: PendingFile): PendingFile["state"] => (failed.has(f.id) ? "failed" : "waiting");
      setPending((now) => now.map((f) => ({ ...f, state: after(f) })));
      // A file over what the phone can send says so (and the most it can be), not just that it failed.
      const tooLarge = results.find(
        (r): r is PromiseRejectedResult =>
          r.status === "rejected" && (r.reason as { status?: unknown })?.status === 413,
      );
      const firstFailure = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      toast({
        title: tooLarge
          ? errorText(t, tooLarge.reason, i18n.language, { maxMb: FILE_PART_MAX_BYTES / 1024 / 1024 })
          : t("mobile.chat.uploadFailed"),
        ...(!tooLarge && firstFailure ? { subtitle: uploadFailureDetail(t, firstFailure.reason, i18n.language) } : {}),
        icon: "x",
      });
      return null;
    }
    return results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  };
  const sendingFiles = useRef(false);
  const sendWithFiles = async (text: string, how: SendHow, files: PendingFile[] = pending) => {
    // One send at a time: a second tap while these upload would send them again. Its words come back to the field.
    if (sendingFiles.current) {
      if (text) setCaptionBack({ text, at: Date.now() });
      return;
    }
    sendingFiles.current = true;
    try {
      const refs = await uploadPending(files);
      if (!refs) {
        // The caption comes back to try again.
        if (text) setCaptionBack({ text, at: Date.now() });
        return;
      }
      const meta = takeQuote(refs);
      send(text, threadId, how === "now" ? { ...meta, steer: "now" } : meta);
      // Only what went: one picked while these uploaded waits for the next send.
      const sent = new Set(files.map((f) => f.id));
      setPending((now) => now.filter((f) => !sent.has(f.id)));
      toEnd();
    } finally {
      sendingFiles.current = false;
    }
  };
  const prepareVoiceSend = async (): Promise<PreparedVoiceSend> => {
    const files = pending;
    if (files.length === 0) {
      const replyTo = quote?.id ?? null;
      if (quote) setQuote(null);
      return { artifacts: [], replyTo };
    }
    if (sendingFiles.current) return null;
    sendingFiles.current = true;
    try {
      const refs = await uploadPending(files);
      if (!refs) return null;
      const replyTo = quote?.id ?? null;
      if (quote) setQuote(null);
      const sent = new Set(files.map((f) => f.id));
      setPending((now) => now.filter((f) => !sent.has(f.id)));
      return { artifacts: refs, replyTo };
    } finally {
      sendingFiles.current = false;
    }
  };
  // What another app shared ("Compartilhar com…" picked this agent): it goes at once, through this conversation's own
  // sending, so the photos show in the strip while they upload and the agent starts reading as soon as it lands.
  const shareIn = useShareHandoff(channelId);
  const shareReady = Boolean(meId) && (Boolean(dm) || Boolean(channel));
  // biome-ignore lint/correctness/useExhaustiveDependencies: sent once per handoff (`at`), when the conversation is known
  useEffect(() => {
    if (!shareIn || !shareReady) return;
    takeShareHandoff(shareIn.at);
    if (shareIn.files.length > 0) {
      const files = shareIn.files.map(
        (f, i): PendingFile => ({ ...f, id: `${shareIn.at}-${i}-${f.uri}`, state: "sending" }),
      );
      setPending(files);
      void sendWithFiles(shareIn.text, "join", files);
    } else if (shareIn.text) {
      send(shareIn.text, threadId);
      toEnd();
    }
  }, [shareIn?.at, shareReady]);
  const pickedAsset = (a: ImagePicker.ImagePickerAsset) => ({
    uri: a.uri,
    name: a.fileName ?? (a.type === "video" ? "video.mp4" : "photo.jpg"),
    type: a.mimeType ?? (a.type === "video" ? "video/mp4" : "image/jpeg"),
  });
  // "Tudo" with this conversation's own rows: what to do here and what to attach, each through `onPlus`.
  const openAllSheet = () =>
    sheet.open(
      <AllSheet
        conversation={{
          media: mediaTabs.length > 0,
          agents: controls.agentActions,
          onPick: (p) => void onPlus(p),
        }}
      />,
    );
  const openPlus = () => openPopover("plus");
  const onPlus = async (pick: PlusPick) => {
    // What opens next opens once the sheet is gone (`sheet.close` says when): the library, the camera and the files
    // picker presented over it while it slid out were taken away with it, and the app waited for an answer that never
    // came; the next sheet (GIFs, a mission, a reminder, a mission's summary) takes its place the same way. Only the
    // summary sent as a message has nothing to wait for.
    const after = pick !== "summary" || Boolean(mission);
    if (after) await new Promise<void>((done) => sheet.close(done));
    else sheet.close();
    switch (pick) {
      case "media":
        openMedia();
        return;
      case "camera": {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          toast({
            title: t("mobile.plus.noCamera"),
            icon: "camera",
            action: { label: t("mobile.common.openSettings"), onPress: () => void Linking.openSettings() },
          });
          return;
        }
        const res = await ImagePicker.launchCameraAsync({ quality: 0.8 });
        if (!res.canceled) addPending(res.assets.map(pickedAsset));
        return;
      }
      case "photos": {
        const res = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ["images", "videos"],
          quality: 0.8,
          // A 4K video goes as 1080p H.264: what anyone sees on a phone or in a task, a fraction of the bytes.
          videoExportPreset: LIGHT_VIDEO,
          // HEIC photos as JPEG: every viewer opens them, and the server makes their light copies.
          preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
          allowsMultipleSelection: true,
          selectionLimit: Math.max(1, MAX_PENDING - pending.length),
          orderedSelection: true,
        });
        if (!res.canceled) addPending(res.assets.map(pickedAsset));
        return;
      }
      case "file": {
        const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true });
        if (!res.canceled)
          addPending(
            res.assets.map((a) => ({ uri: a.uri, name: a.name, type: a.mimeType ?? "application/octet-stream" })),
          );
        return;
      }
      case "mission":
        openNewMission();
        return;
      case "summary":
        summarize();
        return;
      case "remind":
        openRemind();
        return;
    }
  };

  // ── Holding a message, swiping it ──
  // "Responder" quotes the message above the field, in the conversation or the thread (the server keeps the quote in
  // the same place), wherever I can write.
  const canMission = !mission && controls.agentActions && (Boolean(dm) || Boolean(channel));
  const canReply =
    member &&
    !org?.deletion &&
    (!isThread || thread.data?.state !== "archived") &&
    channel?.can?.post !== false &&
    (!dmAgent || canTalk(dmAgent));
  // What a message's menu works with: the system's menu (iOS) and the app's sheet (Android) list the same actions.
  // biome-ignore lint/correctness/useExhaustiveDependencies: openNewMission and openRemind read the latest state when called
  const menuOf = useCallback(
    (m: Message): MessageActionsContext => ({
      message: m,
      canMission,
      inThread: isThread,
      thread: linkThreads.get(m.threadId ?? m.id),
      onMission: (goal, rootId) => openNewMission(goal, rootId),
      onRemind: controls.agentActions ? (message) => openRemind({ message }) : undefined,
      onReply: canReply ? onReply : undefined,
    }),
    [canMission, controls.agentActions, isThread, linkThreads, canReply, onReply],
  );
  // The app's own sheet only where the platform has no menu of its own: on iOS a hold is the system's.
  const sheetMenu = useCallback((m: Message) => sheet.open(<MessageActions {...menuOf(m)} />), [sheet, menuOf]);
  const onLongPress = NATIVE_MENU ? undefined : sheetMenu;

  // ── Pins ──
  const rowsRef = useRef<Row[]>([]);
  // Going to a message (a pin, `?m=`): found among the rows, or older pages loaded until it is (at most
  // `SEEK_MAX_PAGES`); then scrolled to and lit for a moment.
  const [seek, setSeek] = useState<string | null>(focusId);
  const [flashId, setFlashId] = useState<string | null>(null);
  const seekPages = useRef(0);
  const seekPressed = useRef(false);
  const seekReady = isThread ? threadMessages.isSuccess && !threadMessages.isPlaceholderData : top.isSuccess;
  const seekRefreshing = isThread ? threadMessages.isFetching : top.isFetching;
  useEffect(() => {
    if (!seek || !seekReady) return;
    const index = shownRows.findIndex((r) => r.kind === "message" && r.message.id === seek);
    if (index >= 0) {
      setSeek(null);
      seekPressed.current = false;
      letGo();
      void listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.4 });
      setFlashId(seek);
      return;
    }
    // A page that failed before this search is asked for again (the search is an explicit ask); one that fails while
    // it looks ends it.
    const pageFailed = olderFailed && seekPages.current > 0;
    if (isThread || olderDone || pageFailed || seekPages.current >= SEEK_MAX_PAGES) {
      // A cached page refreshing may still bring it.
      if (seekRefreshing) return;
      setSeek(null);
      // A page that didn't come says so: the message may well be there.
      if (pageFailed) toast({ title: t("common.loadFailed"), icon: "x" });
      else if (seekPressed.current) toast({ title: t("channel.jumpTooFar") });
      else toast({ title: t("channel.jumpMissing"), icon: "x" });
      seekPressed.current = false;
      return;
    }
    if (!loadingOlder && fetchOlder()) seekPages.current += 1;
  }, [
    seek,
    seekReady,
    seekRefreshing,
    shownRows,
    isThread,
    olderDone,
    olderFailed,
    loadingOlder,
    fetchOlder,
    letGo,
    t,
    toast,
  ]);
  useEffect(() => {
    if (!flashId) return;
    const timer = setTimeout(() => setFlashId(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flashId]);
  const onQuote = useCallback(
    (reply: ReplyRef) => {
      // A thread's reply isn't a row of the conversation: it is on the thread's screen.
      if (!isThread && reply.threadId) {
        router.push(chatHref(channelId, reply.threadId, reply.messageId));
        return;
      }
      seekPages.current = 0;
      seekPressed.current = true;
      setSeek(reply.messageId);
    },
    [isThread, channelId],
  );
  const goToPin = (pin: MessagePin) => {
    sheet.close();
    const target = pinTarget(pin, threadId);
    if (target.kind === "open") {
      router.push(chatHref(channelId, target.threadId, target.messageId));
      return;
    }
    seekPages.current = 0;
    setSeek(target.messageId);
  };
  const openPins = () => sheet.open(<PinsSheet channelId={channelId} threadId={threadId} onPick={goToPin} />);
  // The returns agents set here (ADR 0037 addendum): the dock's line at rest, the sheet behind it; a row goes to the
  // reply that said it.
  const returns = useReturnsHere(channelId, threadId);
  const goToReturn = (messageId: string) => {
    sheet.close();
    seekPages.current = 0;
    setSeek(messageId);
  };
  const openReturns = () => sheet.open(<ReturnsSheet channelId={channelId} threadId={threadId} onPick={goToReturn} />);
  // Each run's plan as the server counts it ("2 de 4" on the working line).
  const workingRuns = useWorkingRuns(orgId);
  const plans = useMemo(
    () =>
      new Map(
        (workingRuns.data ?? []).map(
          (w) =>
            [
              w.runId,
              {
                plan: w.work?.plan ?? null,
                label: w.label ?? null,
                title: w.work?.title ?? null,
                steps: w.work?.steps ?? null,
              },
            ] as const,
        ),
      ),
    [workingRuns.data],
  );
  // A long work here at work or in line: calm chat's dots show for it as for a live run (ADR doug-0046 addendum
  // 2026-12-04).
  const busyWork = worksHere.find((m) => m.author.type === "agent" && m.longWork && workKeepsBusy(m.longWork));
  const longBusy = Boolean(busyWork);
  // The working line's words and what it does, for the timeline's last row (`WorkRow`). It stays beside a waiting
  // card's bar (`AskBar`, `WaitingHereBar`): a card holds only its own task, so the others' work still shows
  // (docs/adr/doug-0152-task-scoped-cards.md).
  const workLine: ComponentProps<typeof WorkingLine> | null = member
    ? {
        runs,
        approvalWaits: live.approvalWaits.filter(
          (r) => (isThread ? r.threadId === threadId : inMainTimeline(r, topIds)) && !keptBefore.has(r.runId),
        ),
        busy: longBusy,
        busyAgentId: busyWork?.author.id ?? null,
        busyWork: busyWork?.longWork ?? null,
        consults: lineConsults,
        typing,
        plans,
        onSeeConsult: (id: string) => {
          const c = consultData?.find((x) => x.id === id);
          const localAsk = c ? askForConsult(waitingAsks, c.consultedAgentId, c.consultedRunId) : null;
          if (localAsk && jumpToMessage(localAsk.ask.messageId)) return;
          router.push(consultationHref(id, channelId));
        },
        onOpenBrowser: (agentId: string) => {
          // The agent's browser card opens in the conversation (at the end), not another screen.
          toggleBrowser(agentId, true);
          toEnd();
        },
        stop: lineStop,
        onIdea: () => setReplyAt(Date.now()),
        rest: returns.length > 0 ? <ReturnLine returns={returns} onOpen={openReturns} /> : null,
      }
    : null;
  // "Buscar nesta conversa" (as the web's header search): on the timeline, not in a thread.
  const searchPlace = isThread
    ? null
    : dm
      ? { id: channelId, name: dm.with.name, dm: true }
      : channel
        ? { id: channelId, name: channel.name }
        : null;
  const goToHit = (hit: SearchHit) => {
    sheet.close();
    const target = hitTarget(hit, channelId);
    if (target.kind === "open") {
      router.push(target.href);
      return;
    }
    seekPages.current = 0;
    setSeek(target.messageId);
  };
  const openSearch = () =>
    searchPlace ? sheet.open(<ConversationSearch place={searchPlace} onPick={goToHit} />) : undefined;
  // "Ver resultado" on a work's line: its report, when this conversation shows it.
  const jumpToMessage = useCallback((messageId: string) => {
    const index = rowsRef.current.findIndex((r) => r.kind === "message" && r.message.id === messageId);
    if (index < 0) return false;
    void listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.4 });
    return true;
  }, []);
  const openMembers = () =>
    channel ? sheet.open(<ChannelMembersSheet channelId={channelId} channelName={channel.name} />) : undefined;

  // ── Header ──
  // The header is glass over the conversation: the system's
  // back and "…" circles, and in the middle a pill with who or where, its sky and what the agent is doing.
  const info = thread.data;
  // A task's work thread: its root was written by the server in one language ("Issue #1: …"); the card's
  // number and title, in the reader's.
  const root = isThread ? list.find((m) => m.id === threadId) : undefined;
  const rootWork = issueWorkOf(root?.meta);
  // A task's conversation (ADR 0145): "Conversa da tarefa", the task under it.
  const rootTask = taskConversationOf(root?.meta);
  const title = isThread
    ? rootTask
      ? t("issues.conversation.title")
      : rootWork
        ? t("issues.open", { number: rootWork.number, title: rootWork.title })
        : info
          ? // A thread on a GIF or a sticker has no words of its own to title it (ADR 0091).
            threadTitle(info) || previewOf(root ? textOrMedia(t, root.body, root.meta) : "") || t("mobile.chat.thread")
          : ""
    : dm
      ? dm.with.name
      : channel
        ? groupTitle(channel)
        : "";
  const agentsHere = (roster.data ?? []).filter((r) => r.type === "agent").length;
  // Who is in a group, agents first, said in words: "Rosa, Sony, Doug e você" while it is small, how many otherwise.
  const groupMembers = useMemo(
    () =>
      [...(roster.data ?? [])]
        .filter((r) => !(r.type === "person" && r.id === meId))
        .sort((a, b) => (a.type === b.type ? 0 : a.type === "agent" ? -1 : 1)),
    [roster.data, meId],
  );
  // Its face in the header: its photo, else two of its agents (the mockups' pair), else the "#" (`groupFaces`).
  const groupFaces = useMemo(
    () =>
      groupFacesOf(roster.data ?? [], {
        photo: Boolean(channel?.icon),
        isDoug: (m) => isRightHand(dir.agentById.get(m.id)),
      }),
    [roster.data, channel?.icon, dir.agentById],
  );
  const pendingTopics = !peeking && member && (channel || dm) ? (channelThreads.data?.unread ?? []) : [];
  const topicsHref = unreadTopicsHref(channelId, pendingTopics);
  const unreadTopics = unreadTopicsLabel(t, i18n.language, pendingTopics.length);
  const groupLine = useMemo(() => {
    if (!roster.data) return undefined;
    if (roster.data.length > 4) return t("mobile.chat.here", { count: roster.data.length });
    const names = groupMembers.map((r) => dir.nameOf(r)).filter(Boolean);
    const withMe = roster.data.some((r) => r.type === "person" && r.id === meId);
    const all = withMe ? [...names, t("mobile.vidro.chat.youLower")] : names;
    try {
      return new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(all);
    } catch {
      return all.join(", ");
    }
  }, [roster.data, groupMembers, dir, meId, t, i18n.language]);
  const subtitle = isThread
    ? rootTask
      ? `#${rootTask.number} · ${rootTask.title}`
      : info
        ? info.channelKind === "dm"
          ? // A DM's channel name is internal ("dm-…"): the thread says who it is with.
            t(
              mission
                ? "mobile.chat.missionWith"
                : info.state === "closed"
                  ? "mobile.chat.closedThreadWith"
                  : "mobile.chat.threadWith",
              { name: dm?.with.name ?? "" },
            )
          : t(
              mission
                ? "mobile.chat.missionIn"
                : info.state === "closed"
                  ? "mobile.chat.closedThreadIn"
                  : "mobile.chat.threadIn",
              {
                channel: info.channelName,
              },
            )
        : undefined
    : dmAgentId
      ? // The redesign's header (`.ctop`): the role alone, short; what it does replaces it while it works.
        rightHand
        ? rightHandRole(dir.agentById.get(dmAgentId)?.role, t("rightHand.label"))
        : shortRole(dir.agentById.get(dmAgentId)?.role)
      : channel && roster.data
        ? // People and agents counted apart: "1 pessoa · 3 agentes", never "4 membros · 3 agentes".
          `${t("mobile.chat.people", { count: roster.data.length - agentsHere })} · ${t("mobile.chat.agentsHere", { count: agentsHere })}`
        : undefined;
  // An agent's DM while it works: the pill's quiet line says what it does ("Consultando o GitHub"), for any run of its
  // in this conversation, the ones an earlier session keeps included (`runsHere`).
  const dmDoing = useMemo(() => {
    if (!dmAgentId || isThread) return null;
    const entry = workingEntries(runsHere, lineConsults, (id) => dir.agentById.get(id)?.name ?? "").find(
      (e) => e.type === "agent" && e.id === dmAgentId,
    );
    if (!entry) return null;
    // What the run says it does (its lay words, "Montando o relatório") before the activity's verb.
    const own = runsHere.find((r) => r.agentId === dmAgentId && plans.get(r.runId)?.label);
    const said = own ? plans.get(own.runId)?.label?.trim() : undefined;
    return said || capitalize(activityVerb(t, entry.activity), i18n.language);
  }, [dmAgentId, isThread, runsHere, lineConsults, dir.agentById, t, i18n.language, plans]);
  // A DM's pill says how the other side is (ADR 0084): an agent's presence and what it does, a person's line.
  const dmLine = useDmStatusLine(
    dm && !isThread ? { type: dm.with.type, id: dm.with.id } : null,
    dmDoing,
    dmAgentId ? subtitle : undefined,
  );
  // An agent's header line: what it does while it works, else its role, short (no presence word). At work, its own line
  // names the work ("Montando o relatório", its status, ADR 0084) when it has one: the row under its reply says the
  // step it is on, so the two never repeat each other.
  const ownLine = dmAgentId && dmDoing ? presence.agent(dmAgentId)?.line?.text : null;
  const agentLine = agentHeaderLine(ownLine || dmDoing, subtitle, t("mobile.vidro.chat.working"), i18n.language);
  // The session on show, in the header's second line (the lab's session tab): its title, "Nova sessão" for one just
  // started with "+", nothing while there is only one or in a human-only conversation. What an agent does now goes first.
  const sessionNow = controls.sessions ? headerSession(session.view?.sessions ?? []) : null;
  const sessionWords = sessionNow ? (sessionNow.title ?? (sessionNow.fresh ? t("lab.sessionNew") : null)) : null;
  // The ⋯ of a DM with a person says how they appear, their line in a card under it.
  const personDm = dm && !dmAgentId && !isThread ? dm.with.id : null;
  const optionsLine = usePresenceWord(personDm ? { type: "person", id: personDm } : null) ?? subtitle;
  // ── Keeping the place ──
  // Something opening over the conversation must not move it: on iOS it jumped when a header button opened a sheet
  // or the agent's computer. Where the person was (the end, or a row on screen) is taken before it opens, and given
  // back for a moment after it opens and after it closes, whichever way the list moved, unless they drag it or
  // the app scrolls it on purpose (sending, the pill, a pin).
  const placeNow = useCallback((): Place | null => {
    const list = listRef.current;
    const state = list?.getState();
    if (!list || !state) return null;
    if (state.isFollowingEnd) return { end: true };
    const anchor = list.anchorVisibleContent({ hold: false });
    const position = anchor ? state.positionByKey(anchor.key) : undefined;
    return { end: false, scroll: state.scroll, key: anchor?.key ?? null, position: position ?? null };
  }, []);
  const holdPlace = useCallback((place: Place | null) => {
    if (!place) return;
    const hold = ++holding.current;
    dragging.current = false;
    const until = Date.now() + HOLD_MS;
    const check = () => {
      if (dragging.current || holding.current !== hold) return;
      const list = listRef.current;
      const state = list?.getState();
      if (list && state) {
        const fix = placeCorrection(place, {
          scroll: state.scroll,
          distanceFromEnd: state.distanceFromEnd,
          positionOf: state.positionByKey,
        });
        if (fix === "end") void list.scrollToEnd({ animated: false });
        else if (fix !== null) void list.scrollToOffset({ offset: fix, animated: false });
      }
      if (Date.now() < until) requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }, []);
  // Stickers play in the rows in view (a few of them), never under a sheet (ADR 0091).
  const [stickers] = useState(createStickerStage);
  useEffect(() => sheet.subscribe(stickers.setCovered), [sheet, stickers]);
  // The floating date: the day at the top of what is in view, shown while the person drags or flings the list.
  const [topDay, setTopDay] = useState<string | null>(null);
  const dayShown = useSharedValue(0);
  const dayTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hideDay = useCallback(() => {
    clearTimeout(dayTimer.current);
    dayTimer.current = setTimeout(() => {
      dayShown.value = withTiming(0, { duration: 300 });
    }, DATE_PILL_IDLE_MS);
  }, [dayShown]);
  const showDay = useCallback(() => {
    dayShown.value = withTiming(1, { duration: 120 });
    hideDay();
  }, [dayShown, hideDay]);
  useEffect(() => () => clearTimeout(dayTimer.current), []);
  const onViewable = useCallback<NonNullable<OnViewableItemsChanged<Row>>>(
    ({ viewableItems }) => {
      stickers.setOnScreen(stickerRowsOnScreen(viewableItems));
      setTopDay((prev) => dayInView(viewableItems, prev));
    },
    [stickers],
  );
  // While something covers the conversation (a sheet, the agent's computer) the list ignores the keyboard: it
  // leaving under the cover, or coming back, must not move it (Bluesky and Mattermost freeze or dismiss first too).
  const freeze = useSharedValue(false);
  const covered = useRef(false);
  const cover = useCallback(() => {
    covered.current = true;
    freeze.value = true;
  }, [freeze]);
  const uncover = useCallback(() => {
    covered.current = false;
    setTimeout(() => {
      if (!covered.current) freeze.value = false;
    }, FREEZE_AFTER_MS);
  }, [freeze]);
  // Every sheet of this screen says when it opens (before the keyboard leaves) and closes: one place for all of
  // them (the header's, a message's, the composer's).
  useEffect(() => {
    let place: Place | null = null;
    let aimedAt = 0;
    return sheet.subscribe((open) => {
      if (open) {
        // A sheet opened from another keeps the place taken by the first.
        if (!covered.current) {
          place = placeNow();
          aimedAt = aimed.current;
        }
        cover();
        holdPlace(place);
        return;
      }
      uncover();
      // Unless the app moved the list on purpose meanwhile (a message sent from the sheet).
      if (aimed.current === aimedAt) holdPlace(place);
    });
  }, [sheet, cover, uncover, placeNow, holdPlace]);
  // The agent's computer opens full screen: where the conversation was is kept, and given back on return.
  const away = useRef<Place | null>(null);
  const left = useRef(false);
  const leavePlace = useCallback(() => {
    away.current = placeNow();
    left.current = true;
    holdPlace(away.current);
    cover();
    Keyboard.dismiss();
  }, [placeNow, holdPlace, cover]);
  useFocusEffect(
    useCallback(() => {
      if (!left.current) return;
      left.current = false;
      holdPlace(away.current);
      uncover();
    }, [holdPlace, uncover]),
  );
  const openOptions = () =>
    info && isThread
      ? sheet.open(
          <ThreadOptions
            thread={info}
            mission={mission}
            onMission={controls.agentActions ? () => openNewMission("", info.id) : undefined}
            onPins={openPins}
            canTask={canReply}
          />,
        )
      : personDm
        ? sheet.open(
            <ChannelOptions
              channelId={channelId}
              title={title}
              {...(optionsLine ? { subtitle: optionsLine } : {})}
              leading={
                dm ? (
                  dmAgentId ? (
                    <OpensAgent agentId={dmAgentId}>
                      <Face who={{ type: dm.with.type, id: dm.with.id }} size={36} live={false} />
                    </OpensAgent>
                  ) : (
                    <Face who={{ type: dm.with.type, id: dm.with.id }} size={36} live={false} />
                  )
                ) : (
                  <Tile icon="hash" />
                )
              }
              agentId={dmAgentId}
              about={<PersonStatusCard userId={personDm} />}
              onPins={openPins}
              onMembers={channel && !dm ? openMembers : undefined}
              onSearch={searchPlace ? openSearch : undefined}
              onSessions={
                controls.sessions ? () => sheet.open(<SessionsSheet orgId={orgId} channelId={channelId} />) : undefined
              }
              onPhoneCall={
                controls.phoneCall
                  ? (mode) =>
                      router.push({
                        pathname: "/phone-call",
                        params: { mode, channelId, ...(dmAgentId ? { agentId: dmAgentId } : {}) },
                      })
                  : undefined
              }
              callable={controls.callable}
            />,
          )
        : openPopover("options");
  // Holding the pill: "Trocar de conversa". The pick swaps the conversation in place (the route's params; the
  // screen is keyed by them), not a new screen sliding in: the slide made the header's pill jump at its end.
  // The swap waits for the sheet to be gone (it lives in this screen, which the swap remounts): `sheet.close` says when.
  const hold = {
    onHold: () => {
      sheet.open(
        <ConversationSwitcher
          channelId={channelId}
          onPick={(id) => {
            if (id === channelId) sheet.close();
            else sheet.close(() => router.setParams({ channelId: id, thread: "", handoff: "" }));
          }}
        />,
      );
    },
    holdHint: t("mobile.chat.switchHint"),
  };
  // The bar's buttons, native (docs/adr/doug-0070-native-chrome.md): UIBarButtonItems with SF Symbols on iOS, our
  // icon buttons on Android (`PushedHeader actions`). The redesign keeps the bar short (rule 12, the ChatGPT app's):
  // the agent's tasks and its computer are on its profile and in the steps sheet ("Tela"). Live voice is its waveform
  // beside "···" (docs/adr/doug-0006-live-voice.md); the composer's green button records a voice message instead.
  const callTitle = dm ? dm.with.name : channel ? `#${groupTitle(channel)}` : title;
  const liveVoice = useLiveVoiceButton(channelId, callTitle, dmAgentId ?? null);
  const callAction = useCallAction(channelId, callTitle, dmAgentId ?? null);
  const voiceOffHint = useVoiceMessagesOffHint();
  const barActions: HeaderAction[] =
    (isThread && info) || dm || channel
      ? [
          // The task this thread is the conversation of (ADR doug-0018): "Tarefa #N" opens it.
          ...(isThread && info?.task
            ? [
                {
                  icon: "issue" as const,
                  sf: "checklist" as const,
                  label: t("mobile.task.openNumber", { number: info.task.number }),
                  onPress: () => {
                    leavePlace();
                    router.push(`/issues/${info.task?.number}`);
                  },
                },
              ]
            : []),
          // "+": a new session in one tap (`sessions.ts`); only where a reachable agent is in the conversation.
          ...(controls.sessions
            ? [
                {
                  icon: "plus" as const,
                  sf: "plus" as const,
                  label: t("mobile.vidro.chat.newSession"),
                  disabled: newSession.isPending,
                  onPress: () => newSession.mutate(),
                },
              ]
            : []),
          // Human-only conversations keep regular person-to-person audio calls (handset) in the header;
          // agent live voice (`waveform`) sits at the end of the composer bar beside the microphone.
          ...(!controls.liveVoice && controls.callable
            ? [
                {
                  icon: "handset" as const,
                  sf: "phone" as const,
                  label: callAction.label,
                  onPress: callAction.run,
                },
              ]
            : []),
          // "···", the options, where finding here lives in every conversation.
          { icon: "more" as const, sf: "ellipsis" as const, label: t("mobile.chat.options"), onPress: openOptions },
        ]
      : [];
  const barButtons = barActions.length;
  const pill =
    isThread && info ? (
      <ChatTitle
        lead={<Icon name="reply" size={18} color={c.muted} />}
        title={title}
        subtitle={subtitle}
        onPress={openOptions}
        buttons={barButtons}
        {...hold}
        label={t("mobile.chat.headerChannel", { who: who(title, subtitle ?? "") })}
      />
    ) : dm ? (
      <ChatTitle
        lead={
          dmAgentId ? (
            // No dot in a header (the mock's `.ctop`): the line under the name says it ("trabalhando", a person's
            // presence); an agent at work keeps the lime ring round its tile.
            <AgentFace
              agentId={dmAgentId}
              channelId={channelId}
              size={32}
              framed={false}
              mode={dmDoing ? "run" : "idle"}
              presence
              dot={false}
              ring={c.glassSolid}
            />
          ) : (
            <Face who={{ type: dm.with.type, id: dm.with.id }} size={32} live={false} />
          )
        }
        title={dm.with.name}
        subtitle={dmAgentId ? undefined : (dmLine ?? dmDoing ?? subtitle)}
        working={Boolean(dmDoing)}
        chevron={Boolean(dmAgentId)}
        buttons={barButtons}
        onPress={dmAgentId ? () => openPopover("agent") : openOptions}
        {...hold}
        label={
          dmAgentId
            ? t("mobile.chat.headerAgent", { who: who(dm.with.name, agentLine ?? "") })
            : t("mobile.chat.headerChannel", { who: who(dm.with.name, dmLine ?? "") })
        }
      />
    ) : channel ? (
      <ChatTitle
        // The redesign's group header (`.ctop`): two of its faces, the name and who is in it, nothing else.
        lead={<GroupPhoto icon={channel.icon} size={34} faces={groupFaces} />}
        title={groupTitle(channel)}
        subtitle={sessionWords ?? groupLine}
        onPress={openMembers}
        buttons={barButtons}
        {...hold}
        label={`${who(title, subtitle ?? "")}. ${t("shell.members")}`}
      />
    ) : null;
  const placeholder = isThread
    ? rootTask
      ? // One line on the phone: the tip after "·" in the web's placeholder doesn't fit.
        t("issues.comment")
      : t("mobile.chat.reply")
    : dm || channel
      ? // The redesign's field (`.cbar .ph`): "Fale com o Doug", "Fale com Café Aurora".
        dm?.with.type === "agent"
        ? t("mobile.vidro.chat.talkToAgent", agentGrammar(dm.with.name))
        : t("mobile.vidro.chat.talkTo", { name: dm ? dm.with.name : channel ? groupTitle(channel) : "" })
      : t("mobile.chat.messagePlain");
  // What to say next comes from the latest card: a code change, a file; none
  // while the agent works, asks or waits for an approval.
  const people = useMemo(
    () => [...dir.memberById.values()].map((p) => ({ id: p.userId, name: p.name })),
    [dir.memberById],
  );
  const suggestionsNow = useMemo(
    () =>
      composerSuggestions({ messages: list, meId, people }).map((x) => ({
        icon: x.icon,
        label: t(`mobile.chat.intent.suggest.${x.key}`, x.values ?? {}),
      })),
    [list, meId, people, t],
  );
  // The same array while the pills say the same: every message rebuilds them, and the field is drawn only for what it
  // shows (`ChatComposer`).
  const suggestionsKey = suggestionsNow.map((s) => `${s.icon}:${s.label}`).join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `suggestionsKey` stands for the pills
  const suggestions = useMemo(() => suggestionsNow, [suggestionsKey]);
  rowsRef.current = rows;
  const pinned = mission && isOpenMission(mission) ? mission : null;
  // Something is pinned here: its lines wait above the first message (`PinnedLines`).
  const pinsData = usePins(orgId, channelId, member).data;
  const hasPins = useMemo(() => pinsIn(pinsData ?? [], threadId).length > 0, [pinsData, threadId]);

  // ── Agents' receipts and "no AI" ──
  // One receipt on screen (`receiptMessageId`): a mark beside my bubble, or at the end of the name line of someone
  // else's turn; a line under the message only for what asks something of you.
  const receiptId = useMemo(() => receiptMessageId(shownMessages, live.receipts), [shownMessages, live.receipts]);
  const receiptMine = Boolean(meId && shownMessages.find((m) => m.id === receiptId)?.author.id === meId);
  // Someone else's message sent into a task at work says nothing here (mine wears it: `ReceiptMark`).
  const receiptSteered = useSteerState(orgId, channelId, receiptId && !receiptMine ? receiptId : "") !== null;
  const markAt = useMemo(
    () =>
      !receiptId || receiptSteered
        ? null
        : receiptMine
          ? receiptId
          : markRowId(rows, receiptId, { faces: rowLook.faces, bubbles: rowLook.style === "bubbles" }),
    [receiptId, receiptSteered, receiptMine, rows, rowLook.faces, rowLook.style],
  );
  // The line redraws when what it shows changes, not on every event that touches the receipt (typing).
  const receiptNow = receiptId ? live.receipts[receiptId] : undefined;
  const receiptKey = receiptNow
    ? JSON.stringify([
        receiptNow.agents,
        receiptNow.routed,
        receiptNow.noAi ?? null,
        receiptNow.blocked ?? null,
        receiptNow.referenced ?? null,
        receiptNow.mentioned ?? null,
        receiptNow.picking ?? null,
        receiptNow.mentionNeeded ?? null,
        receiptNow.decidedBy ?? null,
      ])
    : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `receiptKey` stands for the receipt
  const receipt = useMemo(() => receiptNow, [receiptKey]);
  // Agents' messages that called several agents (their strip, `FanStrip`) and a person's mention of everyone one agent
  // answered for all (`EveryoneLine`). Only their receipts redraw the list.
  const fanned = useMemo(
    () =>
      shownMessages.filter(
        (m) => (m.author.type === "agent" && m.mentionedAgentIds.length > 1) || m.meta?.everyoneShape,
      ),
    [shownMessages],
  );
  const fanNow = fanned.map((m) => [m.id, live.receipts[m.id]] as const);
  const fanKey = JSON.stringify(fanNow);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `fanKey` stands for the receipts
  const receipts: ReceiptsState = useMemo(() => Object.fromEntries(fanNow.filter(([, r]) => r)), [fanKey]);
  // Above the box: an agent here without an AI, or the whole workspace without one (as on the web).
  const aiStatus = useAiStatus(orgId);
  const planHeld = usePlanHold(orgId, org) !== null;
  // The right hand's greeting says it itself (its Connect AI card).
  const banner =
    member && !rightHand && !planHeld && !setupIntro
      ? noAiBanner(aiStatus.data, {
          agentIds: dmAgentId ? [dmAgentId] : channelAgents,
          dmAgentId,
          cardShown: endsOnNoAiCard(shownMessages),
        })
      : null;
  const connectInline = banner === null;
  // A thread opens on its root the channel holds (`isPlaceholderData`) when it has no replies to wait for.
  const loading = isThread
    ? threadMessages.isLoading || (threadMessages.isPlaceholderData && (thread.data?.replyCount ?? 1) > 0)
    : top.isLoading;
  // The messages couldn't be read and none are kept from before: the conversation says so (`OpenFailed`).
  const openFailed = isThread ? threadMessages.isError && !threadMessages.data : top.isError && !top.data;

  // ── Asking for notifications where it makes sense ──
  // Right after an agent says it will take a while (a long work it is still on, ADR 0121), once, under that
  // message: "Quer saber quando a Dora terminar?" with Avisar. Only while the app may still ask (the person
  // hasn't answered the system yet), and never twice on this screen.
  const push = usePush();
  const longWorkAt = useMemo(() => {
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (m && m.author.type === "agent" && m.longWork && !workIsOver(m.longWork)) return m.id;
    }
    return null;
  }, [list]);
  const seenMessageIds = useMemo(() => new Set(shownMessages.map((m) => m.id)), [shownMessages]);
  const activeLongWorks = useMemo(() => {
    const seen = new Set<string>();
    const out: WorkView[] = [];
    for (const m of worksHere) {
      if (m.author.type !== "agent" || !m.longWork || workIsOver(m.longWork)) continue;
      if (seen.has(m.longWork.id)) continue;
      seen.add(m.longWork.id);
      out.push(m.longWork);
    }
    return out;
  }, [worksHere]);
  const [offerAt, setOfferAt] = useState<string | null>(null);
  const { markOffered } = push;
  const mayOffer = push.offer.answer && member;
  useEffect(() => {
    if (offerAt || !longWorkAt || !mayOffer) return;
    setOfferAt(longWorkAt);
    // Counted as offered once it shows: the home's own ask waits its turn after this one.
    markOffered();
  }, [offerAt, longWorkAt, mayOffer, markOffered]);

  // A message's own row (`renderItem` wraps it in the swipe and the menu).
  const rowOf = useCallback(
    (item: Extract<Row, { kind: "message" }>) => (
      <MessageRow
        message={item.message}
        grouped={item.grouped}
        newTurn={item.newTurn}
        run={runPosition(item.grouped, item.continued ?? false)}
        above={item.above}
        aboveThread={
          item.above && !isThread
            ? linkThreads.has(item.above.id) && !(item.above.author.type === "agent" && item.above.longWork)
            : false
        }
        meId={meId}
        thread={isThread ? undefined : linkThreads.get(item.message.id)}
        replying={isThread ? undefined : replying.get(item.message.id)?.join(",")}
        inThread={isThread}
        relay={item.relay}
        {...(onLongPress || holdsDecision(item.message) ? { onLongPress: onLongPress ?? sheetMenu } : {})}
        onActions={sheetMenu}
        onRetry={onRetry}
        onQuote={onQuote}
        receipt={item.message.id === markAt ? receipt : undefined}
        seenBy={item.message.id === seenId ? seenBy : undefined}
      />
    ),
    [isThread, linkThreads, replying, meId, onLongPress, sheetMenu, onRetry, onQuote, markAt, receipt, seenId, seenBy],
  );

  // What a row does when pressed, and whether it is new enough to rise in (read once, as it mounts), through functions
  // that never change: only what rows show is handed to the list (`rowData`).
  const resendRow = useLatest(onResend);
  const freshRow = useLatest(isFresh);
  const calm = calmChat(org);
  const drawRow = useCallback(
    ({ item, index }: { item: Row; index: number }) => {
      switch (item.kind) {
        case "day":
          // A conversation that starts today says no "Hoje" over its first message (the mockups' conversation): the
          // day line marks where days change.
          if (index === 0 && new Date(item.iso).toDateString() === new Date().toDateString()) {
            return <View style={styles.dayNone} />;
          }
          return (
            <Text variant="footnote" tone="faint" style={[styles.day, { marginTop: rhythm.turn }]}>
              {when.day(item.iso)}
            </Text>
          );
        case "marker":
          return (
            <Text variant="footnote" tone="faint" style={[styles.day, { marginTop: rhythm.turn }]}>
              {item.text}
            </Text>
          );
        case "wait":
          return <QueueWaitRow channelId={channelId} wait={item.wait} />;
        case "late":
          return <LateReplyRow channelId={channelId} late={item.late} />;
        case "work":
          return <WorkRow inset={quiet} />;
        case "unseen":
          return <UnseenLine />;
        case "browser": {
          const agentId = item.run ? item.run.agentId : item.handoff.agentId;
          return (
            <Animated.View
              entering={freshRow(item.key) ? ENTER : undefined}
              style={[styles.browserRow, { paddingLeft: quiet, marginTop: rhythm.turn }]}
            >
              {item.run ? (
                <BrowserRunCard
                  run={item.run}
                  open={openBrowsers.has(agentId)}
                  onToggle={(open) => toggleBrowser(agentId, open)}
                />
              ) : (
                <BrowserCard
                  agentId={agentId}
                  handoff={item.handoff}
                  open={openBrowsers.has(agentId)}
                  onToggle={(open) => toggleBrowser(agentId, open)}
                />
              )}
            </Animated.View>
          );
        }
        case "draft":
          return (
            <Animated.View entering={freshRow(item.key) ? ENTER : undefined}>
              <MessageRow
                message={item.message}
                grouped={item.grouped}
                run={runPosition(item.grouped, false)}
                meId={meId}
                readOnly
                answers={item.answers}
              />
            </Animated.View>
          );
        case "image":
          return (
            <Animated.View
              entering={freshRow(item.key) ? ENTER : undefined}
              style={[styles.browserRow, { paddingLeft: quiet, marginTop: rhythm.turn }]}
            >
              <ImageMaking color={agentLook(dir.agentById.get(item.run.agentId)).color} />
            </Animated.View>
          );
        case "message":
          // A consulted agent's words no message of its asker quotes: its question's pair row in their place (hidden in calm chat).
          if (item.standIn)
            return calm ? null : (
              <ConsultPairRow
                askerId={item.standIn.agentId}
                channelId={item.message.channelId}
                items={[item.standIn]}
                place="line"
                gap={item.afterLine ? rhythm.part : rhythm.turn}
              />
            );
          // What reached an agent's conversation (a routine's report, another agent's answer) and a routine
          // that ran in the background: quiet lines, never a person's or the agent's own voice.
          if (isEventLine(item.message.meta))
            return (
              <EventLine
                message={item.message}
                fold={consultFolds.get(item.message.id)}
                gap={item.afterLine ? rhythm.part : rhythm.turn}
              />
            );
          // An agent took an issue made from this conversation: one quiet line, not a voice.
          if (issueTakenOf(item.message.meta))
            return <IssueTakenLine message={item.message} gap={item.afterLine ? rhythm.part : rhythm.turn} />;
          return (
            <BlockedGate message={item.message} gap={item.afterLine ? rhythm.part : rhythm.turn}>
              {/* New, it rises in, an agent's reply too: it shows whole, once, with nothing drawn before it to replace. A
                reply whose words were drawn as they were written takes their place still. */}
              <Animated.View
                entering={
                  freshRow(item.key) && !draftedRuns.current.has(item.message.agentRunId ?? "") ? ENTER : undefined
                }
                style={item.message.id === flashId ? { backgroundColor: c.sunken } : undefined}
              >
                {/* Swipe right to answer it (a quote above the field); hold it for the system's menu (iOS) or the
                  app's sheet. A message still on its way can't be swiped, and its menu offers only copying its words;
                  the same views stand around it either way, so it isn't drawn again when it turns sent. */}
                <SwipeReply enabled={canReply && !item.message.local} onReply={() => onReply(item.message)}>
                  {NATIVE_MENU && !holdsDecision(item.message) ? (
                    <MessageMenuFor
                      context={menuOf(item.message)}
                      href={chatHref(item.message.channelId, item.message.threadId, item.message.id)}
                    >
                      {/* One plain view for the menu to lift (the row can be a fragment: a pair row, a quote). */}
                      <View collapsable={false}>{rowOf(item)}</View>
                    </MessageMenuFor>
                  ) : (
                    rowOf(item)
                  )}
                </SwipeReply>
                {item.message.author.type === "agent" && item.message.mentionedAgentIds.length > 1 ? (
                  <FanStrip message={item.message} receipt={receipts[item.message.id]} />
                ) : null}
                {item.message.meta?.everyoneShape ? (
                  <EveryoneLine
                    message={item.message}
                    receipt={receipts[item.message.id]}
                    mine={item.message.author.id === meId}
                  />
                ) : null}
                {item.message.id === receiptId ? (
                  <AgentReceiptLine
                    message={item.message}
                    receipt={receipt}
                    mine={item.message.author.id === meId}
                    connectInline={connectInline}
                    onRetry={resendRow}
                  />
                ) : null}
                {item.message.id === offerAt ? (
                  <PushOfferLine agent={dir.nameOf(item.message.author)} onDone={() => setOfferAt(OFFER_DONE)} />
                ) : null}
              </Animated.View>
            </BlockedGate>
          );
      }
    },
    [
      when,
      rhythm,
      quiet,
      meId,
      channelId,
      freshRow,
      openBrowsers,
      toggleBrowser,
      receiptId,
      receipt,
      connectInline,
      resendRow,
      consultFolds,
      flashId,
      c.sunken,
      receipts,
      rowOf,
      canReply,
      onReply,
      menuOf,
      offerAt,
      dir,
      calm,
    ],
  );
  // The list is handed one render function for good (it calls the latest `drawRow`) and, as `extraData`, the values
  // its rows show: it redraws the mounted rows when one of them changes, never because a function was made anew (a
  // render function as `extraData` redrew every row each time a query on the screen settled). Every value `drawRow` and
  // `rowOf` draw with is here; the functions they call on a press never change (`useLatest`, `useCallback` with none).
  const renderItem = useLatest(drawRow);
  const rowDataRef = useRef<Record<string, unknown> | null>(null);
  const rowData = keepRowData(rowDataRef.current, {
    when,
    rhythm,
    quiet,
    meId,
    channelId,
    openBrowsers,
    receiptId,
    receipt,
    connectInline,
    consultFolds,
    flashId,
    sunken: c.sunken,
    receipts,
    canReply,
    menuOf,
    offerAt,
    dir,
    calm,
    isThread,
    linkThreads,
    replying,
    markAt,
    seenId,
    seenBy,
    toggleBrowser,
    onReply,
    sheetMenu,
    onRetry,
    onQuote,
  });
  rowDataRef.current = rowData;

  // Pushes about this conversation stay quiet while it is on screen (no banner, no buzz), and so does the island.
  useEffect(() => {
    if (!focused) return;
    // The release clears it only if it still holds this screen's conversation (the next screen may have
    // taken over before this one's blur).
    return holdOpenConversation({ orgId, channelId, threadId });
  }, [focused, orgId, channelId, threadId]);
  // "Falar com o Theo" from two agents' conversation: "@theo " in this field, once this screen is in view again.
  const composerRequest = useComposerRequest(channelId);
  const prefill = focused ? composerRequest : null;
  useEffect(() => {
    if (prefill) takeComposerRequest(prefill.at);
  }, [prefill]);

  // ── Composer and keyboard ──
  // The field is its own piece (`ChatComposer`), handed things that stay the same from one render of the conversation
  // to the next: an agent's work arrives here many times a second, and none of it redraws the field under the
  // person's typing. What it calls reads the conversation as it is at that moment (`useLatest`).
  const sendFromField = useLatest(onSend);
  const plusFromField = useLatest(openPlus);
  const longFromField = useLatest(longAsFile);
  const removeFromStrip = useLatest(removePending);
  const prepareVoiceFromField = useLatest(prepareVoiceSend);
  const voiceSentFromField = useLatest(() => toEnd());
  const cancelQuote = useCallback(() => setQuote(null), []);
  const quoteName = quote ? dir.nameOf(quote.author) : null;
  const canAttach = pending.length < MAX_PENDING;
  // Photos and files waiting to go (their caption is the field), then whom it answers.
  // One list for the "+" (the system's menu from the field's button, the app's menu from the files' strip), kept the
  // same between the conversation's renders so the field doesn't redraw with them; the presses reach the latest code.
  const pickPlus = useLatest(onPlus);
  const openAllLatest = useLatest(openAllSheet);
  const hasMedia = mediaTabs.length > 0;
  const agentActions = Boolean(controls.agentActions);
  const plusMenuGroups = useMemo<FloatingMenuGroup[]>(() => {
    const plusHereItems = [
      ...(hasMedia
        ? [
            {
              key: "media",
              icon: "sticker" as const,
              label: t("mobile.plus.media"),
              onPress: () => void pickPlus("media"),
            },
          ]
        : []),
      ...(agentActions
        ? [
            {
              key: "mission",
              icon: "target" as const,
              label: t("mobile.homeTools.mission"),
              onPress: () => void pickPlus("mission"),
            },
            {
              key: "remind",
              icon: "clock" as const,
              label: t("mobile.homeTools.remind"),
              onPress: () => void pickPlus("remind"),
            },
            {
              key: "summary",
              icon: "sparkle" as const,
              label: t("mobile.homeTools.summary"),
              onPress: () => void pickPlus("summary"),
            },
          ]
        : []),
    ];
    return [
      {
        key: "attach",
        items: [
          {
            key: "photos",
            icon: "image",
            label: t("mobile.plus.photos"),
            disabled: !canAttach,
            onPress: () => void pickPlus("photos"),
          },
          {
            key: "camera",
            icon: "camera",
            label: t("mobile.plus.camera"),
            disabled: !canAttach,
            onPress: () => void pickPlus("camera"),
          },
          {
            key: "file",
            icon: "file",
            label: t("mobile.plus.file"),
            disabled: !canAttach,
            onPress: () => void pickPlus("file"),
          },
        ],
      },
      ...(plusHereItems.length > 0 ? [{ key: "here", items: plusHereItems }] : []),
      {
        key: "more",
        items: [
          {
            key: "all",
            icon: "grid",
            label: t("mobile.homeTools.all"),
            onPress: openAllLatest,
          },
        ],
      },
    ];
  }, [hasMedia, agentActions, canAttach, t, pickPlus, openAllLatest]);
  const composerBanner = useMemo(
    () =>
      pending.length > 0 || quoteName !== null ? (
        <>
          <AttachmentStrip
            files={pending}
            onRemove={removeFromStrip}
            onAdd={canAttach ? plusFromField : undefined}
            addMenu={plusMenuGroups}
          />
          {quoteName !== null ? <QuoteBar name={quoteName} onCancel={cancelQuote} /> : null}
        </>
      ) : undefined,
    [pending, quoteName, canAttach, removeFromStrip, plusFromField, plusMenuGroups, cancelQuote],
  );
  const everyoneOffered = offersEveryone(org, Boolean(dm));
  const mentionCard = useCallback<NonNullable<ComposerProps["mention"]>>(
    ({ query, sigil, pick }) =>
      sigil === "#" ? (
        <ChannelPicker query={query} pick={pick} />
      ) : (
        <MentionPicker
          query={query}
          pick={pick}
          channelId={channelId}
          members={mentionMembers}
          everyone={everyoneOffered}
        />
      ),
    [channelId, mentionMembers, everyoneOffered],
  );
  const onType = useCallback((text: string) => sendTyping(threadId, text), [sendTyping, threadId]);
  // The composer floats over the list's bottom and rides the keyboard (KeyboardStickyView); the list's end
  // inset is the composer's height plus the keyboard, moved on the UI thread frame by frame (also while the
  // keyboard is dragged down interactively).
  // The "@" picker and the suggestion pills float above the box, outside what is measured (`ComposerFloat`): they come
  // and go as the person types and the conversation stays where it is. While there are suggestions the list keeps their
  // row's room at its end (`PILLS_ROOM`), so the pills never cover its last lines and typing, which hides them, moves
  // nothing; the room goes with the suggestions (a reply, a message sent), when the list moves anyway.
  const composerRef = useRef<ComponentRef<typeof View>>(null);
  // A tap on the conversation (a message, the space between, the empty chat's greeting) closes the keyboard: dragging
  // the list down only works where it scrolls, and a short conversation doesn't.
  const tapAway = useTapAway();
  const [composerFloat] = useState(createComposerFloat);
  const composerShown =
    !peeking && member && !org?.deletion && !(dmAgent && !canTalk(dmAgent)) && channel?.can?.post !== false;
  const pillsRoom = composerShown && suggestions.length > 0 ? PILLS_ROOM : 0;
  const boxHeight = useRef(0);
  const endInset = useSharedValue(0);
  useEffect(() => {
    endInset.value = boxHeight.current + pillsRoom;
  }, [endInset, pillsRoom]);
  // On iOS the keyboard library moves what rides the keyboard (the composer's dock) when a move starts and while
  // the keyboard is dragged, and never when the move ends, while the list takes its room from the start and the
  // end. A last event that wasn't the final state left the box up at the keyboard's height over a list that had
  // gone back down. The end of every move has the last word for both.
  const keyboardAt = useReanimatedKeyboardAnimation();
  useKeyboardHandler(
    {
      onEnd: (e) => {
        "worklet";
        keyboardAt.height.value = -e.height;
        keyboardAt.progress.value = e.progress;
      },
    },
    [],
  );
  const [composerHeight, setComposerHeight] = useState(0);
  // Read while laying out the box: at the conversation's end and following it (not held where the person reads).
  const followingEnd = useRef(true);
  followingEnd.current = atEnd && !readHoldRef.current;
  const onComposerBoxLayout = (e: LayoutChangeEvent) => {
    const height = e.nativeEvent.layout.height;
    // Its first measure counts too: the list placed itself before the box had a height, its last message under it.
    const first = boxHeight.current === 0;
    const grew = composerRepins(boxHeight.current, height, followingEnd.current);
    boxHeight.current = height;
    endInset.value = height + pillsRoom;
    setComposerHeight(height);
    // The dock grew under the conversation (who is working, the reply bar, a taller field) while it follows its end.
    // The list shifts by the grown inset itself when it rests at its end (`keyboardLiftBehavior="whenAtEnd"`); one
    // still scrolling down (a sent message landing as an agent starts thinking) is left short, the dock over its last
    // lines. Two frames on, once the inset is in, only a list left short goes on to the end: the one place that does,
    // since a second scroll over the list's own shift jumped.
    if (grew)
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const state = listRef.current?.getState();
          // The first measure as the conversation opens: straight there, no scroll seen.
          if (followingEnd.current && state && state.distanceFromEnd > END_SLACK)
            void listRef.current?.scrollToEnd({ animated: !first });
        }),
      );
  };
  const bottomPad = Math.max(insets.bottom, 10);
  // The header floats over the conversation (glass on iOS 26, a blur before; round plates on Android), which
  // fades under it.
  // Peeked at from the list (iOS's long press): no bar over it and no composer, so no room for either.
  const barHeight = useHeaderHeight();
  const iosBarHeight = useClearBarTop();
  const headerHeight = peeking ? 0 : Platform.OS === "ios" ? iosBarHeight : barHeight;
  // The list draws a screen's height of rows past each edge of what shows (half again more ahead of the scroll): a row
  // mounts and measures itself out of sight, never under the person's eyes as they fling.
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  // The list's size before its first layout (docs/mobile-lab-vs-prod.md, item 4): it places the first screen of rows
  // at once instead of laying out empty first.
  const listSize = useMemo(() => ({ width: windowWidth, height: windowHeight }), [windowWidth, windowHeight]);
  const lift = Math.max(0, bottomPad - KEYBOARD_GAP);
  // A conversation whose messages couldn't be read shows its error and "Tentar de novo", whatever runs are live here.
  const showList = !loading && !openFailed && !(rows.length === 0 && runs.length === 0);
  // The conversation starts below the clear bar by our own padding, on both platforms (the pinned card, when there
  // is one, already holds that room). iOS's automatic inset made keyboard moves land short at the end.
  const hasPin = pinned !== null || Boolean(topicsHref && unreadTopics);
  // The conversation's first message is loaded (a thread loads whole): what sits above it can show.
  const atStart =
    isThread ||
    atConversationStart({ length: top.data?.length ?? 0, served: topServed, page: MESSAGES_PAGE }, olderDone);
  const olderCount = older.length;
  const listPad = useMemo(
    () => (hasPin ? styles.listPad : [styles.listPad, { paddingTop: headerHeight + 8 }]),
    [hasPin, headerHeight],
  );

  // ── Requests out of view ──
  // A waiting request shows while 40 points of its card do in the list's band: below the floating header (a pinned
  // card already holds that room) and above the composer, which rides the keyboard less `lift` (its dock's offset).
  // Nothing is out of view before the list is placed at the end, so the line above the composer never flashes.
  const listFrame = useRef<ComponentRef<typeof View>>(null);
  const listPlaced = useRef(false);
  const askInsets = useCallback(() => {
    if (!listPlaced.current) return null;
    const keyboard = KeyboardController.isVisible() ? Math.max(0, KeyboardController.state().height - lift) : 0;
    return { top: hasPin ? 0 : headerHeight, bottom: composerHeight + keyboard };
  }, [hasPin, headerHeight, composerHeight, lift]);
  // A row the list doesn't draw now (outside what it keeps mounted) has no card: its request is out of view.
  const askDrawn = useCallback((messageId: string) => {
    const state = listRef.current?.getState();
    const key = rowsRef.current.find((r) => r.kind === "message" && r.message.id === messageId)?.key;
    const index = state && key !== undefined ? state.indexByKey(key) : undefined;
    return state !== undefined && index !== undefined && index >= state.startBuffered && index <= state.endBuffered;
  }, []);
  const watchList = useAskWatch(asks, { frame: () => listFrame.current, insets: askInsets, drawn: askDrawn });
  const onListScroll = useCallback(() => {
    watchList();
    endLanding.scrolled();
    const state = listRef.current?.getState();
    if (state) setFar(screenAboveEnd(state.distanceFromEnd, state.scrollLength));
  }, [watchList, endLanding]);

  // The list shows once it sits at the end (no frame of it placing itself), as Bluesky's and Expensify's do; from
  // a little opacity, not none, so the glass inside rows keeps drawing.
  const listShown = useSharedValue(0.05);
  const listFade = useAnimatedStyle(() => ({ opacity: listShown.value }));
  // Until then the conversation's skeleton stands where the messages will (`ChatSkeleton`), and leaves as they fade in.
  const [placed, setPlaced] = useState(false);
  const revealList = useCallback(() => {
    listShown.value = withTiming(1, { duration: 160 });
    listPlaced.current = true;
    setPlaced(true);
    watchList();
  }, [listShown, watchList]);
  const [openedKept] = useState(() => (isThread ? threadMessages.data : top.data) !== undefined);
  useEffect(() => {
    if (!showList) return;
    const timer = setTimeout(revealList, openedKept ? SHOW_KEPT_LIST_MS : SHOW_LIST_MS);
    return () => clearTimeout(timer);
  }, [showList, revealList, openedKept]);

  // Whether the list follows the end (its own intent: kept through a drag's momentum and while a scroll to the end
  // lands, released by reading up, rearmed back near the end): the "new messages" button shows otherwise.
  useEffect(() => {
    if (!showList) return;
    const state = listRef.current?.getState();
    if (!state) return;
    // A new list opens at the end (initialScrollAtEnd); only changes count from here, so the button never
    // flashes on open.
    setAtEnd(true);
    // While a trip to the end lands, the list letting go of the end on its way is no news: the button stays put until
    // the trip lands (`endLanding.landed`) or the person takes the list.
    return state.listen("isFollowingEnd", (following) => {
      if (following || !endLanding.landing()) setAtEnd(following);
    });
  }, [showList, endLanding]);

  // ── Pulling past the end ──
  // Past the latest message a pull opens who or where this is (`EndPull.tsx`): the agent's information, or the group's.
  // What it reads lives on the UI thread: the list's offset (from its own scroll view), whether it sits at its end
  // (Legend List's `isAtEnd`, changing only at the edge) and whether a finger is on it.
  const listScroll = useAnimatedRef<Animated.ScrollView>();
  const listOffset = useScrollViewOffset(listScroll);
  const listAtEnd = useSharedValue(false);
  const listDragged = useSharedValue(false);
  useEffect(() => {
    if (!showList) return;
    const state = listRef.current?.getState();
    if (!state) return;
    listAtEnd.value = state.isAtEnd;
    return state.listen("isAtEnd", (end) => {
      listAtEnd.value = end;
    });
  }, [showList, listAtEnd]);
  const pullOn = usePullInfo();
  const pullOpens = isThread ? null : dmAgent ? () => openAgentInfo(dmAgent.id) : channel && !dm ? openMembers : null;
  const pullOpensRef = useRef(pullOpens);
  pullOpensRef.current = pullOpens;
  const openFromPull = useCallback(() => pullOpensRef.current?.(), []);
  const pullHere = pullOn && pullOpens !== null;
  // The face in the ring: the agent's, in its color, or the group's photo.
  const pullFace = useMemo(
    () =>
      !pullHere
        ? null
        : dmAgent
          ? {
              face: <AgentAvatar agent={agentLook(dmAgent)} size={PULL_FACE} name={dmAgent.name} live={false} />,
              color: accent ?? c.agent,
              label: t("mobile.chat.pullInfo.agent"),
            }
          : channel
            ? {
                face: <GroupPhoto icon={channel.icon} size={PULL_FACE} faces={groupFaces} />,
                color: c.agent,
                label: t("mobile.chat.pullInfo.channel"),
              }
            : null,
    [pullHere, dmAgent, channel, groupFaces, accent, c.agent, t],
  );
  const endPull = useChatEndPull({
    motion: { scrollOffset: listOffset, atEnd: listAtEnd, dragging: listDragged },
    enabled: pullHere && showList,
    onOpen: openFromPull,
  });

  // "Última mensagem lida" with something unread: it opens at the "Novas" line, kept as it was on opening because
  // reading moves it. Threads open at their end.
  // Read as the lists arrive: a notification can open it before them.
  const readFrom = useRef<{ at: string | null | undefined } | null | undefined>(undefined);
  if (readFrom.current === undefined && (channel || dm))
    readFrom.current =
      !isThread && opensAtLastRead(org?.chatPrefs, channel?.unreadCount ?? dm?.unread ?? 0)
        ? { at: channel?.lastReadAt ?? dm?.lastReadAt }
        : null;
  const atReadDone = useRef(false);
  useEffect(() => {
    const from = readFrom.current;
    if (atReadDone.current || !from || !showList || !top.data || rows.length === 0) return;
    const id = firstUnreadId(list, from.at, meId);
    const key = rows.find((r) => r.kind === "message" && r.message.id === id)?.key;
    // A page kept from an earlier visit has none of them: wait for the fresh one.
    atReadDone.current = Boolean(key) || !top.isFetching;
    if (!key) return;
    setPlacedDivider(key);
    holdAt(id ?? undefined, 0, false);
  }, [showList, top.data, top.isFetching, rows, list, meId, holdAt]);

  // Opened with something unread that isn't at its end: a reply in a thread, one link under its root, maybe far
  // above. That root comes into view, flashed, instead of an end with nothing new (as on the web). Once, with what
  // was unread on opening; never over a message the screen was asked to open at.
  const openedUnread = useRef<{ count: number; at: string | null | undefined } | undefined>(undefined);
  if (openedUnread.current === undefined && (channel || dm))
    openedUnread.current = {
      count: isThread || focusId ? 0 : (channel?.unreadCount ?? dm?.unread ?? 0),
      at: channel?.lastReadAt ?? dm?.lastReadAt,
    };
  const threadLanded = useRef(false);
  useEffect(() => {
    const opened = openedUnread.current;
    // The messages and the threads as the server has them now: lists kept from an earlier visit know nothing new.
    if (threadLanded.current || !opened || !showList || !top.isSuccess || top.isFetching) return;
    if (opened.count > 0 && (!channelThreads.isSuccess || channelThreads.isFetching)) return;
    threadLanded.current = true;
    if (opened.count === 0) return;
    const root = unreadThreadRootId(
      list.filter((m) => !m.threadId),
      // A thread made from a range has no root in the conversation (its marker stands there).
      (channelThreads.data?.threads ?? []).filter((x) => !x.context),
      opened.at,
      meId,
    );
    if (!root) return;
    seekPages.current = 0;
    seekPressed.current = true;
    setSeek(root);
  }, [
    showList,
    top.isSuccess,
    top.isFetching,
    channelThreads.isSuccess,
    channelThreads.isFetching,
    channelThreads.data,
    list,
    meId,
  ]);

  // ── Reading from the top ──
  // A message someone else wrote (an agent's reply, also while it streams, or a teammate's) taller than the room
  // between the bar and the box lands once with its first line under the bar, as on the web (`readingLanding`),
  // and the list stops following the end, so it reads top to bottom. Reaching the end, sending or the pill
  // follow again. Rows there when the conversation opens, and one arriving while the person reads above, never
  // move it.
  const landedRef = useRef(new Set<string>());
  const toReadRef = useRef<string | null>(null);
  const readPrevRef = useRef<string[]>([]);
  useEffect(() => {
    const byKey = new Map(scrollRows.map((r) => [r.key, r]));
    for (const key of appendedKeys(readPrevRef.current, rowKeys)) {
      const r = byKey.get(key);
      if (!r || r.kind === "other") continue;
      // Your own message goes to the end as always; what was waiting to be read before it no longer jumps.
      toReadRef.current = r.mine || landedRef.current.has(key) ? null : key;
    }
    readPrevRef.current = rowKeys;
  }, [rowKeys, scrollRows]);
  const readRoom = hasPin ? 8 : headerHeight + 8;
  const checkReading = useCallback(() => {
    const key = toReadRef.current;
    const state = listRef.current?.getState();
    if (!key || !state) return;
    const index = state.indexByKey(key);
    if (index === undefined) return;
    if (state.sizeAtIndex(index) <= state.scrollLength - readRoom - composerHeight) return;
    toReadRef.current = null;
    landedRef.current.add(key);
    if (!atEndRef.current) return;
    setReadHold(true);
    // After the render that turns following off, so the end doesn't pull it back down.
    requestAnimationFrame(() => {
      void listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0, viewOffset: readRoom });
    });
  }, [readRoom, composerHeight]);
  useEffect(() => {
    if (!showList) return;
    const state = listRef.current?.getState();
    if (!state) return;
    return state.listen("totalSize", checkReading);
  }, [showList, checkReading]);
  // A reply is judged against the room it landed in. One that fit with the keyboard down is never judged again over
  // the keyboard: a row changing size while the person types pulled the conversation up to that old reply's first line.
  useEffect(() => {
    const shown = KeyboardEvents.addListener("keyboardWillShow", () => {
      toReadRef.current = null;
    });
    return () => shown.remove();
  }, []);
  // Rows growing or shrinking (a reply streaming, a card opening) move the waiting requests' cards and the live rows.
  useEffect(() => {
    if (!showList) return;
    const state = listRef.current?.getState();
    if (!state) return;
    return state.listen("totalSize", watchList);
  }, [showList, watchList]);
  // The person scrolled down to the end of what they were reading: the list follows again.
  const releaseAtEnd = useCallback(() => {
    const state = listRef.current?.getState();
    if (state && state.distanceFromEnd <= READ_RELEASE_PX) setReadHold(false);
  }, []);

  // ── The list's own props ──
  // The list is drawn again only when what it is handed changes (`ConversationList`): someone typing, a presence, an
  // agent's step redraw the screen many times a minute and leave it alone. So nothing it is handed is made anew there.
  const listIndicator = useMemo(() => ({ top: headerHeight }), [headerHeight]);
  const onDragStart = useCallback(() => {
    dragging.current = true;
    showDay();
    listDragged.value = true;
    // The person took the list: a trip to the end stops where it is.
    endLanding.cancel();
  }, [showDay, listDragged, endLanding]);
  const onScrollSettled = useCallback(() => {
    releaseAtEnd();
    hideDay();
  }, [releaseAtEnd, hideDay]);
  const onDragEnd = useCallback(() => {
    listDragged.value = false;
    onScrollSettled();
  }, [onScrollSettled, listDragged]);
  const openPinsRef = useRef(openPins);
  openPinsRef.current = openPins;
  const openPinsHere = useCallback(() => openPinsRef.current(), []);
  const goToPinRef = useRef(goToPin);
  goToPinRef.current = goToPin;
  const goToPinHere = useCallback((...pin: Parameters<typeof goToPin>) => goToPinRef.current(...pin), []);
  // Before the conversation's start: the older pages' row (a spinner while one loads, the way to ask again when one
  // didn't). At its start, once it is loaded: the pinned messages (pulling down past the first message reveals them),
  // then the right hand's greeting or a new agent's checklist.
  const listHeader = useMemo(
    () =>
      !atStart ? (
        <OlderRow loading={loadingOlder} failed={olderFailed} onRetry={fetchOlder} />
      ) : hasPins || (dmAgent && introAtTop(start) && start !== "rightHand") ? (
        <>
          {hasPins ? (
            <PinnedLines channelId={channelId} threadId={threadId} onOpen={openPinsHere} onPick={goToPinHere} />
          ) : null}
          {/* The Doug's own introduction is its profile's now (the redesign's conversation starts with the messages);
              a new agent's setup list stays at the top of its DM until it is done. */}
          {dmAgent && start === "setup" ? <AgentSetupIntro agent={dmAgent} channelId={channelId} /> : null}
        </>
      ) : olderDone && olderCount > 0 ? (
        // The older pages' row keeps its room once the start is reached: taking it out moved every message up as the
        // last page came in. A conversation whose older pages brought nothing never had it: it starts under the header.
        <View style={styles.older} />
      ) : null,
    [
      olderDone,
      olderCount,
      atStart,
      loadingOlder,
      olderFailed,
      fetchOlder,
      hasPins,
      dmAgent,
      start,
      channelId,
      threadId,
      openPinsHere,
      goToPinHere,
    ],
  );

  const pinsCount = pinsData?.length ?? 0;
  const menuTop = Math.max(headerHeight, insets.top + 44) + 6;
  const menuBottom = Math.max(composerHeight, bottomPad + 56) + 8;
  const agentMenuGroups: FloatingMenuGroup[] = dmAgentId
    ? [
        ...(controls.sessions
          ? [
              {
                key: "sessions",
                items: [
                  {
                    key: "main-chat",
                    icon: "chat" as const,
                    label: t("mobile.vidro.chat.mainChat"),
                    checked: !fresh && session.view !== undefined,
                    disabled: reopenSessionMut.isPending || !session.view,
                    onPress: () => {
                      if (session.view) {
                        reopenSessionMut.mutate({
                          id: session.view.local ? ALL_ID : FIRST_ID,
                          local: session.view.local,
                        });
                      }
                    },
                  },
                  {
                    key: "new-session",
                    icon: "plus" as const,
                    label: t("mobile.vidro.chat.newSession"),
                    disabled: newSession.isPending,
                    onPress: () => newSession.mutate(),
                  },
                  {
                    key: "sessions",
                    icon: "clock" as const,
                    label: t("mobile.vidro.chat.earlierSessions"),
                    onPress: () => sheet.open(<SessionsSheet orgId={orgId} channelId={channelId} />),
                  },
                ],
              },
            ]
          : []),
        {
          key: "agent",
          items: [
            {
              key: "agent-info",
              icon: "info",
              label: t("mobile.vidro.chat.agentInfo"),
              onPress: () => openAgentInfo(dmAgentId),
            },
            {
              key: "agent-profile",
              icon: "agent",
              label: t("mobile.chat.profile"),
              onPress: () => router.push(`/agent/${dmAgentId}`),
            },
          ],
        },
      ]
    : [];
  const optionsMenuGroups: FloatingMenuGroup[] = [
    {
      key: "actions",
      items: [
        ...(searchPlace
          ? [
              {
                key: "search",
                icon: "search" as const,
                label: t("mobile.homeTools.searchTile"),
                onPress: openSearch,
              },
            ]
          : []),
        ...(channel && !dm
          ? [
              {
                key: "members",
                icon: "members" as const,
                label: t("shell.members"),
                onPress: openMembers,
              },
            ]
          : []),
        ...(unreadTopics || (channelThreads.isError && member && !isThread && (channel || dm))
          ? [
              {
                key: "unread-topics",
                icon: "reply" as const,
                label: unreadTopics ?? `${t("mobile.threads.title")} · ${t("lab.unread")}`,
                onPress: () => router.push(`/unread-topics/${channelId}`),
              },
            ]
          : []),
        {
          key: "pins",
          icon: "pin",
          label: t("mobile.pins.title"),
          ...(pinsCount > 0 ? { badge: String(pinsCount) } : {}),
          onPress: openPins,
        },
        ...(controls.liveVoice
          ? [
              {
                key: "voice",
                icon: "waveform" as const,
                label: liveVoice.label,
                onPress: liveVoice.onPress,
              },
            ]
          : controls.callable
            ? [
                {
                  key: "call",
                  icon: "handset" as const,
                  label: callAction.label,
                  onPress: callAction.run,
                },
              ]
            : []),
        ...(controls.sessions
          ? [
              {
                key: "sessions",
                icon: "clock" as const,
                label: t("mobile.vidro.chat.earlierSessions"),
                onPress: () => sheet.open(<SessionsSheet orgId={orgId} channelId={channelId} />),
              },
            ]
          : []),
      ],
    },
    ...(dmAgentId
      ? [
          {
            key: "agent",
            items: [
              {
                key: "agent-info",
                icon: "info" as const,
                label: t("mobile.vidro.chat.agentInfo"),
                onPress: () => openAgentInfo(dmAgentId),
              },
              {
                key: "profile",
                icon: "agent" as const,
                label: t("mobile.chat.profile"),
                onPress: () => router.push(`/agent/${dmAgentId}`),
              },
            ],
          },
        ]
      : []),
  ];
  // Where "···" lists these, the bar's own button opens them in the system's menu (iOS), as the "+" does; a person's
  // DM and a thread keep their sheet, which shows more than a list.
  const barActionsShown =
    personDm || (isThread && info)
      ? barActions
      : barActions.map((a) => (a.sf === "ellipsis" ? { ...a, menu: headerMenuOf(optionsMenuGroups) } : a));
  // The agent picker at the right edge (docs/adr/doug-0163-edge-agent-picker.md): in an agent's DM, the workspace's
  // agents on a wheel; the one picked opens in place, its DM made first if it has none.
  const edgeAgents = useMemo(
    () =>
      wheelAgents(dir.agents, hiddenAgents.hidden, isRightHand).map((a) => ({ id: a.id, name: displayCase(a.name) })),
    [dir.agents, hiddenAgents.hidden],
  );
  // No toast on the pick: the header already names the agent the conversation is now with.
  const pickEdgeAgent = (agentId: string, way: 1 | -1) => {
    const go = (id: string) => {
      edgeArrival = { at: Date.now(), way };
      router.setParams({ channelId: id, thread: "", handoff: "" });
    };
    const held = dms.data?.find((d) => d.with.type === "agent" && d.with.id === agentId);
    if (held) return go(held.channelId);
    api.dms
      .open(orgId, { agentId })
      .then(({ channelId: id }) => {
        void qc.invalidateQueries({ queryKey: keys.dms(orgId) });
        go(id);
      })
      .catch((error) => toast({ title: errorText(t, error), icon: "x" }));
  };
  // The conversation the wheel lands on is loaded while it turns, so the pick opens it from memory.
  const nearEdgeAgent = (agentId: string) => {
    const held = dms.data?.find((d) => d.with.type === "agent" && d.with.id === agentId);
    if (held) prefetchMessages(held.channelId);
  };
  // Coming from the edge picker, the conversation slides in from the side the wheel turned to and fades up, so the
  // switch reads as a move to the next agent, not a cut.
  const reducedSwitch = useReducedMotion();
  const [arrival] = useState(() => {
    const a = edgeArrival;
    edgeArrival = null;
    return a && Date.now() - a.at < EDGE_ARRIVAL_FRESH_MS && !reducedSwitch ? a.way : 0;
  });
  const arriving = useSharedValue(arrival ? 1 : 0);
  useEffect(() => {
    if (arrival) arriving.value = withTiming(0, { duration: SWITCH_IN_MS, easing: Easing.out(Easing.cubic) });
  }, [arrival, arriving]);
  const arrivalStyle = useAnimatedStyle(() => ({
    opacity: 1 - 0.7 * arriving.value,
    transform: [{ translateY: arrival * SWITCH_IN_DY * arriving.value }],
  }));
  const edgePickerOn = Boolean(dmAgentId) && !isThread && !peeking && !hiddenAgents.loading;

  return (
    <AskStoreProvider store={asks}>
      <WorkLineContext.Provider value={workLine}>
        <AskProbes messages={shownMessages} />
        <View style={[styles.screen, { backgroundColor: c.bg }]}>
          {/* The redesign's stage under everything: its soft lights, no texture. */}
          <ChatBackdrop accent={accent} />
          {/* The agent picker at the right edge wraps the conversation: a swipe to the left anywhere over it opens the
            picker (docs/adr/doug-0163-edge-agent-picker.md). A conversation the picker opened slides in from the
            side the wheel turned to, over the same stage. */}
          <EdgePicker
            on={edgePickerOn}
            agents={edgeAgents}
            currentId={dmAgentId ?? ""}
            onPick={pickEdgeAgent}
            onNear={nearEdgeAgent}
            top={headerHeight}
            composer={composerHeight}
            keyboard={keyboardAt.height}
          >
            <Animated.View style={[styles.screen, arrivalStyle]}>
              {/* A clear bar on every conversation (DM, channel, thread): the band behind it is ours, below, so the
            system's scroll edge never makes one look different from another. */}
              <PushedHeader title={pill ?? title} glass actions={barActionsShown} />
              {hasPin ? (
                // The bar is see-through (the conversation runs under it): an open mission's card starts below it. Pinned
                // messages have no bar here: they wait above the first message, revealed by pulling down (`PinnedLines`).
                <View style={{ backgroundColor: c.bg, paddingTop: headerHeight }}>
                  {topicsHref && unreadTopics ? (
                    <PressScale
                      fill={false}
                      accessibilityRole="button"
                      accessibilityLabel={unreadTopics}
                      accessibilityHint={t(
                        pendingTopics.length === 1 ? "mobile.chat.openThread" : "mobile.categories.seeAll",
                      )}
                      contentStyle={[styles.topics, { borderBottomColor: c.line }]}
                      onPress={() => router.push(topicsHref)}
                    >
                      <Icon name="reply" size={20} color={c.greenText} />
                      <Text variant="subhead" style={styles.topicsLabel} numberOfLines={2}>
                        {unreadTopics}
                      </Text>
                      <Icon name="right" size={16} color={c.muted} />
                    </PressScale>
                  ) : null}
                  {pinned ? (
                    <View style={styles.pin}>
                      <MissionCardView mission={pinned} pinned />
                    </View>
                  ) : null}
                </View>
              ) : null}
              {/* No `textInputNativeID`: with it the composer could stay down while the keyboard was up (iOS 26). Without it
            iOS takes no offset (the keyboard starts following the finger at its own top edge); Android does. The
            offset is whole points: a fractional one made the overscroll glitch. */}
              <KeyboardGestureArea
                style={styles.grow}
                interpolator="ios"
                offset={Math.round(Math.max(0, composerHeight - lift))}
              >
                {loading ? null : (
                  <>
                    {/* Mounted before the first message too: a list that appears while the keyboard is already up never
                  hears it open, and its first message landed under it. */}
                    {/* Android's pull past the end moves the list itself (`EndPull.tsx`): its pan only takes a touch that
                  starts at the end and goes up; iOS draws its own band and the pan is off there. */}
                    <GestureDetector gesture={endPull.gesture}>
                      <Animated.View style={[styles.grow, listFade, endPull.listStyle]}>
                        {/* The list's frame, where the waiting requests' cards are measured from (never flattened away). */}
                        <View ref={listFrame} collapsable={false} style={styles.grow} onLayout={watchList} {...tapAway}>
                          {/* The right hand's cards here show the place its work in this conversation is on. */}
                          <ConversationSeat
                            orgId={orgId}
                            channelId={channelId}
                            rightHandId={rightHandId}
                            dm={Boolean(dm) || thread.data?.channelKind === "dm"}
                          >
                            <StickerStageContext.Provider value={stickers}>
                              <JumpToMessageContext.Provider value={jumpToMessage}>
                                <SeenMessagesContext.Provider value={seenMessageIds}>
                                  <RowLookContext.Provider value={rowLook}>
                                    <StoppedRunsContext.Provider value={stoppedRuns}>
                                      <StopsMovedOnContext.Provider value={stopsMoved}>
                                        <PickContext.Provider value={pickOffer}>
                                          <OpenedMessagesContext.Provider value={openedMessages}>
                                            <ConversationList
                                              ref={listRef}
                                              refScrollView={listScroll}
                                              style={styles.grow}
                                              onLayout={onListLayout}
                                              onContentSizeChange={onContentSize}
                                              data={shownRows}
                                              keyExtractor={rowKey}
                                              getItemType={rowType}
                                              renderItem={renderItem}
                                              // The list redraws mounted rows only when this changes: what a row shows beyond its
                                              // message (the thread link that loads after it, a held state), never a function.
                                              extraData={rowData}
                                              // Until a row of a kind (`rowType`) is measured, it is taken for this tall: about
                                              // a message's average, so opening a long conversation corrects few places.
                                              estimatedItemSize={ESTIMATED_ROW}
                                              estimatedListSize={listSize}
                                              drawDistance={Math.round(windowHeight)}
                                              // Opens at the latest message; a short conversation starts under the header and
                                              // grows down to the composer (the redesign's conversation, as the mockups draw it).
                                              initialScrollAtEnd
                                              // New messages, a reply growing word by word and the working line keep the end in view,
                                              // but only while the person is near it.
                                              maintainScrollAtEnd={!readHold}
                                              maintainScrollAtEndThreshold={STICK_TO_END_THRESHOLD}
                                              // Older pages above and rows changing size keep what is on screen still.
                                              maintainVisibleContentPosition
                                              // Our own insets, never the system's (the keyboard library's advice for chat lists): the
                                              // bar's room is the content's top padding, the indicator kept below the bar.
                                              contentInsetAdjustmentBehavior="never"
                                              automaticallyAdjustContentInsets={false}
                                              scrollIndicatorInsets={listIndicator}
                                              // Still while a sheet or the agent's computer covers the conversation.
                                              freeze={freeze}
                                              onReady={revealList}
                                              onStartReached={loadOlder}
                                              // A look at the waiting requests' cards and the live rows, once a frame and only while
                                              // there is one.
                                              onScroll={onListScroll}
                                              onViewableItemsChanged={onViewable}
                                              viewabilityConfig={STICKER_VIEW}
                                              onScrollBeginDrag={onDragStart}
                                              onScrollEndDrag={onDragEnd}
                                              onMomentumScrollBegin={showDay}
                                              onMomentumScrollEnd={onScrollSettled}
                                              onStartReachedThreshold={0.5}
                                              keyboardDismissMode="interactive"
                                              keyboardShouldPersistTaps="handled"
                                              keyboardOffset={lift}
                                              // The dock's height (who is working, someone typing, the connection, a request out of
                                              // view) and the keyboard move the conversation only at its end. Above it nothing moves:
                                              // with the library's default the words being read shifted each time an agent started
                                              // or finished, under the person's finger.
                                              keyboardLiftBehavior="whenAtEnd"
                                              contentInsetEndAdjustment={endInset}
                                              contentContainerStyle={listPad}
                                              ListHeaderComponent={listHeader}
                                            />
                                          </OpenedMessagesContext.Provider>
                                        </PickContext.Provider>
                                      </StopsMovedOnContext.Provider>
                                    </StoppedRunsContext.Provider>
                                  </RowLookContext.Provider>
                                </SeenMessagesContext.Provider>
                              </JumpToMessageContext.Provider>
                            </StickerStageContext.Provider>
                          </ConversationSeat>
                          <DatePill day={topDay} shown={dayShown} top={hasPin ? 8 : headerHeight + 8} />
                        </View>
                      </Animated.View>
                    </GestureDetector>
                    {showList ? null : (
                      // A conversation with nothing yet: the agent's first day or a quiet line, over the empty list. One
                      // whose messages couldn't be read says so, under its name, with "Tentar de novo": never a blank page.
                      <View style={StyleSheet.absoluteFill} {...tapAway}>
                        {openFailed ? (
                          <OpenFailed
                            title={dm?.with.name ?? (channel ? groupTitle(channel) : null)}
                            topInset={headerHeight}
                            bottomInset={composerHeight}
                            retrying={isThread ? threadMessages.isFetching : top.isFetching}
                            onRetry={() => {
                              if (isThread) {
                                void threadMessages.refetch();
                                void thread.refetch();
                              } else {
                                void top.refetch();
                                void channels.refetch();
                              }
                            }}
                          />
                        ) : start === "fresh" ? (
                          <FreshSession
                            doug={rightHand}
                            bottomInset={composerHeight}
                            topInset={headerHeight}
                            startedLine={startedLine}
                          />
                        ) : dmAgent && start === "rightHand" ? (
                          <ScrollView
                            contentContainerStyle={{ paddingTop: headerHeight, paddingBottom: composerHeight }}
                          >
                            <RightHandIntro agent={dmAgent} channelId={channelId} waveFrom={waveFrom} />
                          </ScrollView>
                        ) : dmAgent && start === "setup" ? (
                          <ScrollView
                            contentContainerStyle={{ paddingTop: headerHeight, paddingBottom: composerHeight }}
                          >
                            <AgentSetupIntro agent={dmAgent} channelId={channelId} />
                          </ScrollView>
                        ) : dmAgent && start === "firstDay" ? (
                          <FirstDay agent={dmAgent} bottomInset={composerHeight} keyboardLift={lift} onAsk={onSend} />
                        ) : channel && helloAgent && start === "channelHello" ? (
                          <ChannelHello
                            channelId={channelId}
                            channel={channel.name}
                            topic={channel.topic}
                            agents={[helloAgent, ...talkable.filter((a) => a.id !== helloAgent.id)]}
                            members={roster.data ?? []}
                            bottomInset={composerHeight}
                            keyboardLift={lift}
                            onAsk={onSend}
                          />
                        ) : (
                          <View style={[styles.center, { paddingBottom: composerHeight }]}>
                            {/* No button: the composer under it is the next step. */}
                            <FirstUse place="chat" size="panel" acts={member && channel?.can?.post !== false} />
                          </View>
                        )}
                      </View>
                    )}
                  </>
                )}
                {/* The messages on their way, or the list still placing itself at its end: their shape, never a blank screen. */}
                {loading || (showList && !placed) ? (
                  <ChatSkeleton look={rowLook} top={hasPin ? 0 : headerHeight} bottom={composerHeight} />
                ) : null}
                {/* No greeting card over the messages (the redesign: nothing floats over the conversation): what arrived
              since the last visit is marked in the timeline by the quiet "Novas" line. */}
                {peeking ? null : (
                  <KeyboardStickyView offset={{ opened: lift }} style={styles.composerDock} pointerEvents="box-none">
                    {pullFace ? (
                      <ChatEndPullRing
                        pull={endPull}
                        face={pullFace.face}
                        color={pullFace.color}
                        label={pullFace.label}
                      />
                    ) : null}
                    {/* Right above the composer and its working line, in the same dock: it rides the keyboard with them and
                  moves with the box in the same frame when the field grows a line (placed from the box's measured
                  height it came a render later). */}
                    {showList &&
                    !fits &&
                    (readHold || (!atEnd && (far || unseen.messages > 0 || unseen.working.length > 0))) ? (
                      <View style={styles.jumpAt} pointerEvents="box-none">
                        <ToLatest unseen={unseen} onPress={toEnd} />
                      </View>
                    ) : null}
                    {/* The "@" picker and the suggestion pills, right above the box and outside it: the box's height insets
                  the list, and these come and go with each key typed. */}
                    <View style={styles.float} pointerEvents="box-none">
                      <ComposerFloat slot={composerFloat} />
                    </View>
                    <View
                      ref={composerRef}
                      onLayout={onComposerBoxLayout}
                      style={[styles.composer, { paddingBottom: bottomPad }]}
                    >
                      {/* The conversation fades under the box: no hard edge above it. */}
                      <LinearGradient
                        pointerEvents="none"
                        colors={[withOpacity(c.bg, 0), withOpacity(c.bg, 0.9), c.bg]}
                        locations={[0, 0.3, 1]}
                        style={StyleSheet.absoluteFill}
                      />
                      <Connection status={realtime} />
                      {/* A call with this agent, had here (its bar at the top is on every other screen). */}
                      <CallVoiceBar channelId={channelId} />
                      {banner && !org?.deletion ? <NoAiBanner banner={banner} /> : null}
                      <UnavailableLines notices={notices} />
                      {/* A request waiting out of view, right above the composer (as on the web), with "Ver" (and the
                    working line's stop while one agent works); the working line stays in the timeline beside it. */}
                      {member && awayAsk ? (
                        <AskBar
                          away={awayAsk}
                          onSee={seeAsk}
                          runs={runs}
                          consults={lineConsults}
                          canStop={canStop}
                          onStop={stopRun}
                          about={aboutRun}
                        />
                      ) : null}
                      {member && waitingFirst ? (
                        <WaitingHereBar
                          count={waitingHere.length}
                          agentId={waitingFirst.asker?.type === "agent" ? waitingFirst.asker.id : null}
                          onSee={seeWaiting}
                        />
                      ) : null}
                      {member && activeLongWorks.length > 0 ? (
                        <ActiveWorkStrip
                          works={activeLongWorks}
                          onJump={(id) => {
                            jumpToMessage(id);
                          }}
                        />
                      ) : null}
                      {/* The working line is in the timeline (the redesign's `.inline-live`, `WorkRow`), not over the
                    composer. */}
                      {org?.deletion ? (
                        // Being deleted, it reads as ever and takes no message, nor anyone joining (ADR 0088 §7).
                        <Text variant="footnote" tone="muted" style={styles.readOnly}>
                          {t("deleting.composer")}
                        </Text>
                      ) : member && dmAgent && !canTalk(dmAgent) ? (
                        <AgentLocked agent={dmAgent} />
                      ) : member && channel?.can?.post === false ? (
                        // The channel's exceptions keep me from sending here (ADR 0134): reading stays open.
                        <Text variant="footnote" tone="muted" style={styles.readOnly}>
                          {t("channel.perms.readOnlyComposer")}
                        </Text>
                      ) : member ? (
                        <ChatComposer
                          placeholder={placeholder}
                          onSend={sendFromField}
                          working={working}
                          // GIFs and stickers live in the "+", with the photos: the field only sends.
                          onPlus={plusFromField}
                          plusMenu={plusMenuGroups}
                          media={null}
                          draftKey={threadId ? `${channelId}:${threadId}` : channelId}
                          inputNativeID={COMPOSER_INPUT_ID}
                          {...(suggestions.length > 0 ? { suggestions } : {})}
                          float={composerFloat}
                          mentionAt={refQuery}
                          insertMention={insertRef}
                          prefill={prefill ?? captionBack}
                          focusAt={replyAt}
                          banner={composerBanner}
                          sendEmpty={pending.length > 0}
                          {...(canAttach ? { onLongAsFile: longFromField } : {})}
                          mention={mentionCard}
                          onType={onType}
                          orgId={orgId}
                          channelId={channelId}
                          agentId={dmAgentId}
                          threadId={threadId ?? null}
                          authorId={meId ?? null}
                          voiceOn={voiceOn}
                          prepareVoiceSend={prepareVoiceFromField}
                          onVoiceSent={voiceSentFromField}
                          liveVoice={controls.liveVoice ? liveVoice : null}
                          // Where neither live voice nor voice messages are active on a callable chat, show why voice is off.
                          {...(!controls.liveVoice && controls.callable && !voiceOn ? { voiceOff: voiceOffHint } : {})}
                        />
                      ) : (
                        <>
                          {admin ? (
                            <Text variant="footnote" tone="muted" style={styles.readOnly}>
                              {t("channel.adminReading")}
                            </Text>
                          ) : null}
                          <Button
                            variant="primary"
                            wide
                            label={t("mobile.chat.join")}
                            disabled={join.isPending}
                            onPress={() => join.mutate()}
                          />
                        </>
                      )}
                    </View>
                  </KeyboardStickyView>
                )}
              </KeyboardGestureArea>
              <FloatingMenu
                open={menu === "agent" && Boolean(dmAgentId)}
                onClose={() => setMenu(null)}
                anchor="top-center"
                topOffset={menuTop}
                groups={agentMenuGroups}
              />
              <FloatingMenu
                open={menu === "options"}
                onClose={() => setMenu(null)}
                anchor="top-right"
                topOffset={menuTop}
                groups={optionsMenuGroups}
              />
              <FloatingMenu
                open={menu === "plus"}
                onClose={() => setMenu(null)}
                anchor="bottom-left"
                bottomOffset={menuBottom}
                groups={plusMenuGroups}
              />
            </Animated.View>
          </EdgePicker>
        </View>
      </WorkLineContext.Provider>
    </AskStoreProvider>
  );
}

/** The latest of a function behind one that never changes: what it is handed to isn't redrawn when the function is. */
function useLatest<A extends unknown[], R>(fn: (...args: A) => R) {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

/**
 * The conversation's field with its dictation. On its own so that it redraws for what it shows (the words, the
 * dictation's clock and wave) and never for the conversation above it: everything it is handed keeps its identity
 * between the conversation's renders.
 */
const ChatComposer = memo(function ChatComposer({
  orgId,
  channelId,
  agentId,
  threadId,
  authorId,
  voiceOn,
  prepareVoiceSend,
  onVoiceSent,
  ...composer
}: Omit<ComposerProps, "dictation" | "insert"> & {
  orgId: string;
  channelId: string;
  /** The agent this conversation is with, if one. */
  agentId: string | null;
  /** A thread's root: a voice message goes into the thread. */
  threadId: string | null;
  /** Who records: the voice message's author until the server's message replaces it. */
  authorId: string | null;
  voiceOn: boolean;
  prepareVoiceSend?: () => Promise<PreparedVoiceSend>;
  onVoiceSent?: () => void;
}) {
  // The microphone records a voice message: the audio goes, and the agent reads its words (ADR 0100).
  const dictation = useDictation({
    orgId,
    channelId,
    agentId,
    threadId,
    authorId,
    enabled: voiceOn,
    green: !composer.sendEmpty && !composer.liveVoice,
    hasAttachments: Boolean(composer.sendEmpty),
    prepareSend: prepareVoiceSend,
    onSent: onVoiceSent,
  });
  return <Composer {...composer} dictation={dictation} />;
});

/**
 * Back to the latest messages: a round button at the bottom right, right above the composer, as on the web.
 * It counts what arrived below, in red when one mentions me; its label says who spoke and who is writing.
 */
function ToLatest({ unseen, onPress }: { unseen: Unseen; onPress: () => void }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const { colors, shadows, reducedMotion } = useTheme();
  const nameOf = (who: string) => {
    const at = who.indexOf(":");
    return dir.nameOf({ type: who.slice(0, at), id: who.slice(at + 1) });
  };
  const said = [
    unseen.messages > 0 ? t("mobile.chat.unseen.count", { count: unseen.messages }) : "",
    unseen.authors.length > 0 ? listNames(t, unseen.authors.map(nameOf)) : "",
    unseen.working.length > 0
      ? t("mobile.chat.unseen.working", { names: listNames(t, unseen.working.map(nameOf)) })
      : "",
    unseen.mentionsMe ? t("mobile.chat.unseen.mentionsYou") : "",
  ].filter(Boolean);
  return (
    <Animated.View
      entering={reducedMotion ? undefined : FadeIn.duration(160)}
      exiting={reducedMotion ? undefined : FadeOut.duration(120)}
      pointerEvents="box-none"
    >
      <PressScale
        to={0.92}
        onPress={onPress}
        accessibilityRole="button"
        // A 40-point circle: 4 around it gives the 48 a thumb needs.
        hitSlop={4}
        accessibilityLabel={
          said.length > 0 ? t("mobile.chat.toLatestNew", { text: said.join(" · ") }) : t("mobile.chat.toLatest")
        }
        style={[styles.jump, { backgroundColor: colors.raised, boxShadow: `${shadows.e2}, ${shadows.top}` }]}
      >
        <View style={styles.jumpIcon}>
          <Icon name="down" size={20} color={colors.ink2} />
        </View>
      </PressScale>
      {unseen.messages > 0 ? (
        <View style={[styles.jumpCount, { borderColor: colors.bg }]} pointerEvents="none">
          <Count
            value={unseen.messages}
            size={11}
            inverted
            max={99}
            {...(unseen.mentionsMe ? { fill: colors.danger, color: colors.raised } : {})}
          />
        </View>
      ) : null}
    </Animated.View>
  );
}

/**
 * Above the oldest loaded message while older ones exist: a small spinner while a page loads, and when one didn't come,
 * what happened with "Try again" (`RetryLine`). Waiting or loading it keeps one height, so a page starting to load
 * never moves the conversation.
 */
function OlderRow({ loading, failed, onRetry }: { loading: boolean; failed: boolean; onRetry: () => void }) {
  const { t } = useTranslation();
  const c = useColors();
  if (failed && !loading) return <RetryLine onRetry={onRetry} />;
  return (
    <View style={styles.older}>
      {loading ? (
        <ActivityIndicator size="small" color={c.muted} accessibilityLabel={t("common.loadingMessages")} />
      ) : null}
    </View>
  );
}

/** What the working line in the timeline says and does (`WorkRow`): apart from the list, so it redraws that row alone. */
const WorkLineContext = createContext<ComponentProps<typeof WorkingLine> | null>(null);
/** The working line's right margin: the conversation's own (the mockups' "ver" ends 15 from the edge). */
const WORK_ROW_RIGHT = 15;

/**
 * The timeline's last row: the working line on the messages' words column (the redesign's `.inline-live`), its "ver"
 * at the conversation's right margin, never at the screen's edge.
 */
function WorkRow({ inset }: { inset: number }) {
  const line = useContext(WorkLineContext);
  if (!line) return null;
  return (
    <View style={{ paddingLeft: inset, paddingRight: WORK_ROW_RIGHT }}>
      <WorkingLine {...line} inline />
    </View>
  );
}

/** A conversation that couldn't be opened: its name (or "Conversa"), what happened in lay words, and "Tentar de novo". */
function OpenFailed({
  title,
  topInset,
  bottomInset,
  retrying,
  onRetry,
}: {
  title: string | null;
  topInset: number;
  bottomInset: number;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  return (
    <View style={[styles.center, styles.failed, { paddingTop: topInset, paddingBottom: bottomInset }]}>
      <Text variant="title" style={styles.failedTitle}>
        {title ?? t("mobile.vidro.chat.conversation")}
      </Text>
      <Text variant="body" tone="muted" style={styles.failedLine}>
        {t("mobile.vidro.chat.openFailed")}
      </Text>
      <Text variant="footnote" style={[styles.failedLine, { color: c.faint }]}>
        {t("mobile.vidro.chat.openFailedHint")}
      </Text>
      <View style={styles.failedAct}>
        <Button variant="secondary" label={t("mobile.common.retry")} onPress={onRetry} loading={retrying} />
      </View>
    </View>
  );
}

/** "Novas": before the first message that arrived while the person read above, until they leave the conversation. */
function UnseenLine() {
  const { t } = useTranslation();
  const rhythm = useRhythm();
  const c = useColors();
  return (
    // A quiet line in the timeline, as a day's mark: hairlines either side of the word, nothing bright.
    <View style={[styles.unseen, { marginTop: rhythm.turn }]} accessibilityRole="text">
      <View style={[styles.unseenRule, { backgroundColor: c.line }]} />
      <Text variant="caption" tone="faint" style={styles.unseenText}>
        {t("mobile.chat.unseen.divider")}
      </Text>
      <View style={[styles.unseenRule, { backgroundColor: c.line }]} />
    </View>
  );
}

/**
 * The connection, above the composer: "Sem conexão. O que você mandar sai sozinho quando
 * voltar." while it is down (a quick reconnect says nothing), then "Conectado de novo" for a moment.
 */
function Connection({ status }: { status: ConnectionStatus }) {
  const { t } = useTranslation();
  const c = useColors();
  const reduced = useReducedMotion();
  const down = status === "reconnecting" || status === "closed";
  const [shown, setShown] = useState<"down" | "back" | null>(null);
  useEffect(() => {
    if (down) {
      const id = setTimeout(() => setShown("down"), OFFLINE_AFTER_MS);
      return () => clearTimeout(id);
    }
    if (status === "open") setShown((s) => (s === "down" ? "back" : s));
  }, [down, status]);
  useEffect(() => {
    if (shown !== "back") return;
    const id = setTimeout(() => setShown(null), BACK_ONLINE_MS);
    return () => clearTimeout(id);
  }, [shown]);
  if (!shown) return null;
  const back = shown === "back";
  return (
    <Animated.View
      key={shown}
      entering={reduced ? undefined : FadeInDown.duration(220)}
      exiting={reduced ? undefined : FadeOut.duration(160)}
      accessibilityLiveRegion="polite"
      style={[styles.conn, { backgroundColor: back ? withOpacity(c.ok, 0.14) : c.warnSoft }]}
    >
      {/* On the first line: the offline sentence wraps, and centred on both lines the icon floated between them. */}
      <LineIcon variant="small" name={back ? "check" : "wifi"} size={15} color={back ? c.ok : c.warn} />
      <Text variant="small" style={[styles.connText, { color: back ? c.ok : c.warn }]}>
        {back ? t("mobile.chat.connection.back") : t("mobile.chat.connection.down")}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // Under the agent's words, like a card on its message.
  browserRow: { paddingRight: 16 },
  screen: { flex: 1 },
  grow: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  failed: { gap: 10 },
  failedTitle: { textAlign: "center" },
  failedLine: { textAlign: "center", maxWidth: 300 },
  // "Tentar de novo" under the centered words, centered with them.
  failedAct: { alignSelf: "center", marginTop: 4 },
  pin: { paddingHorizontal: 12, paddingBottom: 10 },
  topics: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  topicsLabel: { flex: 1, fontWeight: "600" },
  day: { alignSelf: "center", textAlign: "center", fontWeight: "600" },
  dayNone: { height: 4 },
  listPad: { paddingTop: 8, paddingBottom: 8 },
  composer: { paddingHorizontal: 12, paddingTop: 6 },
  readOnly: { textAlign: "center", paddingHorizontal: 16, paddingVertical: 12 },
  composerDock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  // Over the list, at the dock's top right; the list under the rest of its row still takes the touches.
  jumpAt: { alignSelf: "flex-end", marginRight: 14, marginBottom: 10 },
  // The composer's side inset, so the picker and the pills line up with the field under them.
  float: { paddingHorizontal: 12 },
  older: { height: OLDER_ROW, alignItems: "center", justifyContent: "center" },
  jump: { width: 40, height: 40, borderRadius: 20 },
  jumpIcon: { flex: 1, alignItems: "center", justifyContent: "center" },
  jumpCount: { position: "absolute", top: -6, right: -6, borderWidth: 2, borderRadius: 999 },
  unseen: { flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 16 },
  unseenText: { fontWeight: "500" },
  unseenRule: { flex: 1, height: 1 },
  conn: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginHorizontal: 4,
    marginBottom: 6,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    borderBottomRightRadius: 10,
    borderBottomLeftRadius: 3,
  },
  connText: { flexShrink: 1, fontWeight: "600" },
});

/** A group's title (this fork's display name, `channels.display_name`), else its `#name`. */
function groupTitle(channel: { name: string; displayName?: string | null }) {
  return channel.displayName?.trim() || `#${channel.name}`;
}
