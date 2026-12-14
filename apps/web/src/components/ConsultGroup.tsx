import {
  keys,
  type Message,
  type MessageConsultation,
  type RunConsultation,
  useConsultationConversation,
  useConsultations,
} from "@talos/client";
import {
  asExchanges,
  type ConsultLineState,
  type ConsultNoticeFold,
  type ConsultPairItem,
  consultAskedKey,
  consultBlocksNearEnd,
  consultLineKey,
  consultLineState,
  consultNoticeFolds,
  consultPair,
  groupsByRun,
  openableConsultation,
  pairItemOf,
  type RelayedAnswer,
  relayedAnswers,
} from "@talos/client/lib/consult-group";
import { consultSubject, consultTimeText, previewOf, withoutRelayLine } from "@talos/client/lib/consultations";
import { joinNames, namesText } from "@talos/client/lib/format";
import { agentGrammar } from "@talos/client/lib/grammar";
import { calmChat } from "@talos/client/lib/simple-mode";
import { cx, Icon, Tip } from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { MessageBody } from "@/chat/MessageBody";
import { AgentAvatar, withAgentFace } from "@/components/AgentAvatar";
import { useChannelActions } from "@/components/channel-actions";
import { useNow } from "@/components/missions/mission-panel";
import { useOrg } from "@/components/org-context";
import { askOf, usePendingAsks, WaitMark } from "@/components/RequestCard";
import { rowTip } from "@/components/tasks/row-tip";
import { useDirectory } from "@/hooks/useDirectory";
import { useChannelEvents } from "@/realtime/context";

export interface ConsultGroups {
  /** By the run whose reply draws the row: an exchange's first asking run (`asExchanges`). */
  byRun: Map<string, RunConsultation[]>;
  /** Every question the list has: a reply's `meta.consulted` adds only those it doesn't. */
  listed: ReadonlySet<string>;
  /** How each answer's notice draws: hidden under a reply close by, one line to a reply farther up, its card. */
  folds: ReadonlyMap<string, ConsultNoticeFold>;
  /** Runs whose reply shows their questions near the end: the working line doesn't say them again. */
  nearEnd: ReadonlySet<string>;
  /** Runs at work: their questions wait for their reply (a message they already posted leaves them to it). */
  live: ReadonlySet<string>;
  /** The question open in its dialog over the conversation: its line shows pressed. */
  open: string | null;
  /** By the consulted agent's run: the question it answers, so its cards here say whom it helps. */
  helping: ReadonlyMap<string, RunConsultation>;
  /** By the asking agent's message: the consulted agent's words it passes on, quoted at its top (`relayedAnswers`). */
  relays: ReadonlyMap<string, RelayedAnswer<Message>>;
  /** The consulted agents' messages here: no row of their own (a quote, a pair row in place of one, or nothing). */
  relayed: ReadonlySet<string>;
  /** By a consulted agent's message no asker's message quotes: the question whose pair row takes its place. */
  standIns: ReadonlyMap<string, RunConsultation>;
}

const EMPTY: ConsultGroups = {
  byRun: new Map(),
  listed: new Set(),
  folds: new Map(),
  nearEnd: new Set(),
  live: new Set(),
  open: null,
  helping: new Map(),
  relays: new Map(),
  relayed: new Set(),
  standIns: new Map(),
};
type ConsultGroupsStore = {
  get: () => ConsultGroups;
  subscribe: (listener: () => void) => () => void;
};

const EMPTY_GROUPS_STORE: ConsultGroupsStore = {
  get: () => EMPTY,
  subscribe: () => () => {},
};

const ConsultGroupsContext = createContext<ConsultGroupsStore>(EMPTY_GROUPS_STORE);

export function ConsultGroupsProvider({ value, children }: { value: ConsultGroups; children: ReactNode }) {
  const storeRef = useRef<{ current: ConsultGroups; store: ConsultGroupsStore; listeners: Set<() => void> } | null>(
    null,
  );
  if (!storeRef.current) {
    const listeners = new Set<() => void>();
    const container: { current: ConsultGroups; store: ConsultGroupsStore; listeners: Set<() => void> } = {
      current: value,
      listeners,
      store: {
        get: () => container.current,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    };
    storeRef.current = container;
  } else {
    storeRef.current.current = value;
  }
  useLayoutEffect(() => {
    const entry = storeRef.current;
    if (!entry) return;
    entry.current = value;
    for (const listener of entry.listeners) listener();
  }, [value]);
  return <ConsultGroupsContext.Provider value={storeRef.current.store}>{children}</ConsultGroupsContext.Provider>;
}

/** The question open in its dialog over the conversation, if any (a card or a line that opens it shows pressed). */
export const useOpenConsultation = () => {
  const store = useContext(ConsultGroupsContext);
  return useSyncExternalStore(
    store.subscribe,
    () => store.get().open,
    () => store.get().open,
  );
};

const RELOAD_ON = new Set(["agent.consulting", "agent.consulted", "agent.consultation"]);

/**
 * The conversation's questions to other agents, by the run that asked; reloaded when one changes, with its threads'
 * list, whose chips say how a hand-off's work stands. `rows`: the messages drawn here, in order; `live`: the runs at
 * work after them. A reply shows its run's questions: the answers' notices close to it fold, and the working line
 * leaves out the ones near the end. A run at work draws none until its reply comes (its answers' notices fold
 * meanwhile): the line says its questions.
 */
export function useConsultGroups(
  channelId: string,
  rows: readonly Message[],
  live: ReadonlySet<string>,
  open: string | null = null,
): ConsultGroups {
  const { org } = useOrg();
  const qc = useQueryClient();
  const list = useConsultations(org.id, channelId);
  useChannelEvents(channelId, true, (event) => {
    if (!RELOAD_ON.has(event.type)) return;
    void qc.invalidateQueries({ queryKey: keys.consultations(org.id, channelId) });
    void qc.invalidateQueries({ queryKey: keys.channelThreads(org.id, channelId, "all") });
  });
  // Its own memo: opening a question doesn't hand every row a new map.
  const helping = useMemo(() => {
    const out = new Map<string, RunConsultation>();
    // Latest first: a run answering two questions says the latest.
    for (const c of list.data ?? []) if (c.consultedRunId && !out.has(c.consultedRunId)) out.set(c.consultedRunId, c);
    return out;
  }, [list.data]);
  return useMemo(() => {
    const raw = list.data ?? [];
    const all = asExchanges(raw);
    const relayed = relayedAnswers(rows, raw);
    // A reply's `meta.consulted` row still shows pressed while its question is open beside the conversation.
    if (all.length === 0) {
      if (open === null && live.size === 0 && relayed.relayed.size === 0) return EMPTY;
      return { ...EMPTY, live, open, ...relayed };
    }
    return {
      byRun: groupsByRun(all),
      listed: new Set(all.map((c) => c.id)),
      folds: consultNoticeFolds(rows, all, live),
      nearEnd: new Set([...consultBlocksNearEnd(rows, all)].filter((runId) => !live.has(runId))),
      live,
      open,
      helping,
      ...relayed,
    };
  }, [list.data, rows, live, open, helping]);
}

/** A question's state in words, in the dialog and in place ("A Iris espera uma aprovação"). */
export const consultLineLabel = (
  t: TFunction,
  state: ConsultLineState,
  c: Pick<RunConsultation, "waiting" | "kind">,
  to: ReturnType<typeof agentGrammar>,
) => t(consultLineKey(state, c), { name: to.name, context: to.context });

const NO_ITEMS: ConsultPairItem[] = [];

/** `pairItemOf` builds a new object for a reply's saved `meta.consulted`; the row's store compares what it says. */
const samePairItem = (a: ConsultPairItem, b: ConsultPairItem) =>
  a.id === b.id &&
  a.kind === b.kind &&
  a.agentId === b.agentId &&
  a.consultedAgentId === b.consultedAgentId &&
  a.consultedRunId === b.consultedRunId &&
  a.status === b.status &&
  a.waiting === b.waiting &&
  a.waitingSince === b.waitingSince &&
  a.question === b.question &&
  a.answer === b.answer &&
  a.expiresAt === b.expiresAt &&
  a.createdAt === b.createdAt &&
  a.answeredAt === b.answeredAt;

/**
 * The questions a reply's pair row stands for: its run's (`runId`, null: none) and those its `meta.consulted` names
 * that the list doesn't have. `saved`: a saved message; one its run posted while it still works shows none, they wait
 * for the run's reply (the working line says them meanwhile).
 * `reached`: hand-offs the message's reach lines show (`reachHandoffs`), left out here.
 */
function computeReplyConsults(
  groups: ConsultGroups,
  runId: string | null | undefined,
  consulted: readonly MessageConsultation[],
  saved: boolean,
  reached: ReadonlySet<string>,
): ConsultPairItem[] {
  if (saved && runId && groups.live.has(runId)) return NO_ITEMS;
  const all = (runId && groups.byRun.get(runId)) || NO_ITEMS;
  const run = reached.size === 0 ? all : all.filter((c) => !reached.has(c.id));
  const extra = consulted.filter((c) => !groups.listed.has(c.consultationId)).map(pairItemOf);
  return extra.length === 0 ? run : [...run, ...extra];
}

export function useReplyConsults(
  runId: string | null | undefined,
  consulted: readonly MessageConsultation[],
  saved: boolean,
  reached: ReadonlySet<string>,
): ConsultPairItem[] {
  const store = useContext(ConsultGroupsContext);
  const prevRef = useRef<ConsultPairItem[]>(NO_ITEMS);
  const getSnapshot = () => {
    const next = computeReplyConsults(store.get(), runId, consulted, saved, reached);
    const prev = prevRef.current;
    if (prev.length === next.length && prev.every((item, idx) => samePairItem(item, next[idx] as ConsultPairItem))) {
      return prev;
    }
    prevRef.current = next;
    return next;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

/**
 * The conversation's question with this id (a hand-off a reach line shows): from its list, or, older than the list
 * goes back, on its own.
 */
export function useConsultById(channelId: string, id: string | undefined): RunConsultation | null {
  const { org } = useOrg();
  const list = useConsultations(org.id, channelId, Boolean(id));
  const listed = useMemo(() => (id && list.data?.find((c) => c.id === id)) || null, [list.data, id]);
  const alone = useConsultationConversation(org.id, channelId, id && list.isSuccess && !listed ? id : null);
  return listed ?? alone.data?.consultation ?? null;
}

/**
 * The slim row right before a reply whose agent asked other agents first (`ask_agent`) or handed them work
 * (`tell_agent`): the asker's face and name, ⇄, the consulted agent's (several fold into stacked faces, "Atlas e
 * mais 2"), then how long it took, or while it runs "perguntando 42 s", or "não respondeu". Never what they said: in a
 * conversation (a channel, a DM, a thread, a task's) a click opens the two agents' conversation in a dialog; inside
 * that dialog, and for an old question with no id of its own, the question and the answer open under the row. The
 * same row stands for an answer whose reply is farther up or not here, and for a hand-off by direct message on a
 * reach line.
 */
export function ConsultPairRow({ askerId, items }: { askerId: string; items: readonly ConsultPairItem[] }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const actions = useChannelActions();
  const dialog = actions?.openConsultation;
  const openId = useOpenConsultation();
  const [open, setOpen] = useState(false);
  const live = items.some((c) => c.status === "open");
  const now = useNow(live);
  // The consulted agent's card here waits on me: the row says so (amber) before the list hears the run park, and a
  // click goes to the card (ADR 0095 addendum).
  const asks = usePendingAsks();
  const only = items.length === 1 && items[0]?.status === "open" ? items[0] : undefined;
  const mine = only ? askOf(asks, only.consultedAgentId, only.consultedRunId) : null;
  const pair = consultPair(items, now, askerId, mine?.on ?? null);
  if (!pair) return null;
  // An old reply's question with no id of its own has no conversation to open: it opens in place.
  const openConsultation = openableConsultation(pair.opens) ? dialog : undefined;
  const seeCard = mine && actions?.seeRequest ? () => actions.seeRequest?.(mine.ask.id) : undefined;
  const nameOf = (id: string) => dir.agentById.get(id)?.name ?? t("channel.unknownAgent");
  const from = nameOf(askerId);
  const names = pair.faces.map((f) => nameOf(f.agentId));
  // The subject comes from the question a click opens, so a folded row of several is called by the one it shows.
  const opened = items.find((c) => c.id === pair.opens) ?? items[0];
  const subject = consultSubject(opened?.question);
  // The whole question, which the row's one line cuts: in its tip and, for screen readers, its description.
  const question = previewOf(opened?.question ?? "");
  const title =
    names.length === 1
      ? t("chat.consultPanel.label", { from, to: names[0] })
      : t("chat.consultPair.labelMany", { from, to: joinNames(names, t) });
  return (
    <div className="consult-pair">
      <Tip button look="ac-msg__tip tm-tip" tip={rowTip(title, question ? [question] : [])}>
        <button
          type="button"
          className={cx("consult-pair__row", pair.tone && `consult-pair__row--${pair.tone}`)}
          aria-description={question || undefined}
          {...(seeCard
            ? { onClick: seeCard }
            : openConsultation
              ? {
                  "aria-pressed": items.some((c) => c.id === openId),
                  onClick: () => openConsultation(pair.opens, items),
                }
              : { "aria-expanded": open, onClick: () => setOpen((o) => !o) })}
        >
          <span className="consult-pair__lead">
            <span className="consult-pair__who">
              <AgentAvatar agentId={askerId} size="xs" name={from} state="idle" />
              <span className="consult-pair__name">{from}</span>
            </span>
            {pair.tone === "you" ? (
              <WaitMark />
            ) : (
              <Icon name="swap" size={16} className="consult-pair__swap" label={t("newAgent.and")} />
            )}
            <span className="consult-pair__who">
              <span className="ac-avatar-stack consult-pair__faces">
                {pair.faces.slice(0, 3).map((f) => (
                  <AgentAvatar
                    key={f.agentId}
                    agentId={f.agentId}
                    size="xs"
                    name={nameOf(f.agentId)}
                    state={pair.tone === "you" ? "waiting" : pair.tone === "live" && !f.off ? "thinking" : "idle"}
                    className={f.off ? "consult-pair__off" : undefined}
                  />
                ))}
              </span>
              <span className="consult-pair__name">{names.length === 1 ? names[0] : namesText(t, names, 1)}</span>
            </span>
          </span>
          {/* The subject carries its own ·: when it has no room left, the dot goes with it. */}
          {subject && (
            <span className="consult-pair__subject">
              <span className="consult-pair__sep" aria-hidden="true">
                ·
              </span>
              {subject}
            </span>
          )}{" "}
          {(pair.word || pair.seconds !== null) && (
            <span className="consult-pair__sep" aria-hidden="true">
              ·
            </span>
          )}{" "}
          {pair.word && <span className="consult-pair__word">{t(pair.word.key, pair.word.values)}</span>}
          {pair.seconds !== null && (
            <span className="consult-pair__time">{consultTimeText(t, i18n.language, live, pair.seconds)}</span>
          )}
          <Icon name={openConsultation ? "chevronRight" : "chevronDown"} size={14} className="consult-pair__chev" />
        </button>
      </Tip>
      {open && !openConsultation && (
        <div className="consult-pair__detail">
          {items.map((c) => (
            <ConsultInPlace key={c.id} consultation={c} askerId={askerId} now={now} />
          ))}
        </div>
      )}
    </div>
  );
}

/** One question opened under its row where no dialog opens: what was asked or handed, and the answer or its state. */
function ConsultInPlace({
  consultation: c,
  askerId,
  now,
}: {
  consultation: ConsultPairItem;
  askerId: string;
  now: number;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  // In an exchange the other agent may be the one who asked this part.
  const askedBy = c.agentId ?? askerId;
  const from = agentGrammar(dir.agentById.get(askedBy)?.name ?? t("channel.unknownAgent"));
  const to = agentGrammar(dir.agentById.get(c.consultedAgentId)?.name ?? t("channel.unknownAgent"));
  const state = consultLineState(c, now);
  return (
    <div className="ac-consult__body ac-consult__body--inline">
      <small>{withAgentFace(t(consultAskedKey(c), { name: from.name }), from.name, askedBy)}</small>
      <div className="ac-consult__text ac-consult__text--q">
        <MessageBody
          body={withoutRelayLine(c.question)}
          resolveMention={dir.mentionName}
          mentionTone={dir.mentionTone}
          mentionWho={dir.mentionWho}
        />
      </div>
      <small>{t("chat.consultation.answerOf", { name: to.name, context: to.context })}</small>
      {state === "answered" ? (
        <div className="ac-consult__text">
          <MessageBody
            body={c.answer ?? ""}
            resolveMention={dir.mentionName}
            mentionTone={dir.mentionTone}
            mentionWho={dir.mentionWho}
          />
        </div>
      ) : (
        <p className="ac-consult__text ac-consult__text--q">{consultLineLabel(t, state, c, to)}</p>
      )}
      <p className="ac-consult__foot ac-iconline">
        <Icon name="eyeOff" size={14} />
        {t("chat.consultation.private", { from: from.name, to: to.name })}
      </p>
    </div>
  );
}

/**
 * An answer to a question asked in a reply farther up (`consultNoticeFolds`), or a consulted agent's words posted
 * here that no message of its asker quotes (`relayedAnswers`): the same pair row where they arrived, opening the two
 * agents' conversation. Their words stay there, not here.
 */
export function ConsultAnswerLine({ message, consultation: c }: { message: Message; consultation: RunConsultation }) {
  const { org } = useOrg();
  // Calm chat (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04): agents asking each other
  // stay out of the conversation; the anchor stays for a jump to it.
  return <div data-message-id={message.id}>{!calmChat(org) && <ConsultPairRow askerId={c.agentId} items={[c]} />}</div>;
}

/**
 * At the top of an agent's message that passes on what another agent answered it (`relayedAnswers`): that agent's
 * face, @name and the start of its words, as a reply quotes the message it answers. Opens the two agents'
 * conversation over the channel, where those words stay whole.
 */
export function RelayQuote({ relay }: { relay: RelayedAnswer<Message> }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const actions = useChannelActions();
  const { message: m, consultation: c } = relay;
  const name = dir.agentById.get(m.author.id ?? "")?.name ?? t("channel.unknownAgent");
  const excerpt = previewOf(m.body);
  return (
    <button
      type="button"
      className="msg-quote"
      aria-label={t("chat.consultPanel.relay", { name, excerpt })}
      onClick={() => actions?.openConsultation?.(c.id)}
    >
      <AgentAvatar agentId={m.author.id ?? undefined} name={name} size="xs" state="idle" />
      <span className="msg-quote__who" aria-hidden="true">
        @{name}
      </span>
      <span className="msg-quote__excerpt" aria-hidden="true">
        {excerpt}
      </span>
    </button>
  );
}

/**
 * On a card the consulted agent posted here (its approval, question or secret request): whom it is helping, and
 * "Ver conversa" opening the two agents' conversation over the channel ("ajudando o Theo · Ver conversa").
 */
export function ConsultHelpingTag({ consultation: c }: { consultation: RunConsultation }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const actions = useChannelActions();
  const from = agentGrammar(dir.agentById.get(c.agentId)?.name ?? t("channel.unknownAgent"));
  return (
    <span className="msg-reminder msg-talker">
      {withAgentFace(t("chat.consultPanel.helping", { name: from.name, context: from.context }), from.name, c.agentId)}
      {actions?.openConsultation && (
        <>
          <span aria-hidden="true">·</span>
          <button type="button" className="cn-line__toggle" onClick={() => actions.openConsultation?.(c.id)}>
            {t("chat.consultPanel.see")}
          </button>
        </>
      )}
    </span>
  );
}
