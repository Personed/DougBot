import {
  type BlockPipelineAction,
  type BlockPipelineAgentOption,
  type BlockPipelineExecuteInput,
  type BlockPipelinePlan,
  type BlockPipelineStepView,
  useBlockPipelineExecute,
  useBlockPipelinePlan,
} from "@talos/client";
import {
  type BlockOpen,
  buildPipelineSteps,
  type ContentClassification,
  type PipelineWords,
  pipelineWords,
  readPipelineState,
} from "@talos/ui/blocks/spec";
import { randomUUID } from "expo-crypto";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { Button, Chip, fieldText, haptics, Icon, IconButton, Text, Toggle, useToast } from "@/ui";
import { portalWords } from "../portal/words";
import { useColors, useOrgId } from "../shared/hooks";
import { tapHaptic } from "../shared/parts";

/**
 * A content block's next step on the phone (docs/adr/doug-0152-jev-content-pipeline.md): the four steps under the
 * block, the card in Gestão it is tied to, and, once a person approves it or asks, the step Jev suggests with its
 * choices (who produces, the client, the week, the files) and one press to do it. The words are the shared ones
 * (`pipelineWords`), the same the web and the server use. The plan is asked for only while the card is open: a block
 * scrolled past asks the server nothing.
 */

/** Whether a person closed the card of a block, kept while the app runs (a list unmounts rows as it scrolls). */
const closed = new Map<string, boolean>();

/** The steps that put a card on a client's week in Gestão. */
const CARD_ACTIONS: ReadonlySet<BlockPipelineAction> = new Set([
  "handoff_and_card",
  "create_card_only",
  "batch_schedule_cards",
]);
/** The steps that carry files to a card that is there. */
const FILE_ACTIONS: ReadonlySet<BlockPipelineAction> = new Set(["attach_to_card", "send_to_client_portal"]);
/** The steps a person can choose who produces for. */
const AGENT_ACTIONS: ReadonlySet<BlockPipelineAction> = new Set([
  "handoff_and_card",
  "create_card_only",
  "handoff_agent_only",
  "batch_schedule_cards",
]);
const doable = (a: BlockPipelineAction | null | undefined): a is BlockPipelineAction =>
  !!a && a !== "none" && a !== "revise";

/** A model's words on the screen: no semicolons and no em dashes, a comma in their place (ui-polish rule 21). */
const calm = (text: string) => text.replace(/\s*[;—]\s*/g, ", ").trim();

/** The words of a step's button, with the producer's name where the step names one. */
function actionLabel(w: PipelineWords, action: BlockPipelineAction, agent: string | null): string {
  switch (action) {
    case "handoff_and_card":
      return w.actions.handoff_and_card(agent);
    case "handoff_agent_only":
      return w.actions.handoff_agent_only(agent);
    case "batch_schedule_cards":
      return w.actions.batch_schedule_cards(null);
    case "create_card_only":
      return w.actions.create_card_only();
    case "attach_to_card":
      return w.actions.attach_to_card();
    case "send_to_client_portal":
      return w.actions.send_to_client_portal();
    case "revise":
      return w.actions.revise();
    case "none":
      return w.actions.none();
  }
}

/** The choices a person changed on the card; anything left out follows the suggestion. */
interface Picks {
  agentId?: string | null;
  client?: string;
  listId?: string;
  newList?: boolean;
  /** "Sem lista": the card goes on no week. */
  noList?: boolean;
  newListName?: string;
  title?: string;
  files?: string[];
  sendToClient?: boolean;
}

export function BlockPipeline({
  id,
  version,
  content,
  state,
  rev = 0,
  asked,
  approving,
  open,
}: {
  id: string;
  version: number;
  /** What the block holds (`classifyContentBlock`): nothing is drawn for a block with nothing to produce. */
  content: ContentClassification | null;
  /** The block's shared state, where the server keeps its way through the pipeline (`_pipeline`). */
  state: Record<string, unknown>;
  /** The shared state's revision: an open card reads its plan again when someone else moved the block on. */
  rev?: number;
  /** Goes up each time a button of the block approved its work: the card opens. */
  asked: number;
  /** The approval is on its way to the server. */
  approving: boolean;
  open: (to: BlockOpen) => void;
}) {
  const { i18n } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const key = `${id}@${version}`;
  const w = pipelineWords(i18n.language);
  const persisted = readPipelineState(state);
  const [shown, setShown] = useState<boolean | null>(() => (closed.get(key) ? false : null));
  const seen = useRef(asked);
  useEffect(() => {
    if (asked === seen.current) return;
    seen.current = asked;
    closed.delete(key);
    setShown(true);
  }, [asked, key]);
  const applicable = content?.applicable === true;
  const cardOpen = applicable && (shown ?? persisted?.awaitingNextStep === true);
  // Never read while an approval is on its way: its answer carries the plan, and a read started before it would
  // bring back the step before the approval.
  const plan = useBlockPipelinePlan(orgId, id, version, cardOpen && !approving, rev);
  if (!applicable || !content) return null;

  const data = plan.data?.applicable === false ? null : plan.data;
  const steps: BlockPipelineStepView[] =
    data?.steps ?? buildPipelineSteps(content.contentKind, content.initialStage, false, i18n.language, null, persisted);
  const linked = linkedOf(data ?? null, persisted);
  const close = () => {
    tapHaptic();
    closed.set(key, true);
    setShown(false);
  };
  const ask = () => {
    tapHaptic();
    closed.delete(key);
    setShown(true);
  };

  return (
    <View style={[styles.wrap, { borderTopColor: c.line2 }]}>
      <View style={styles.head}>
        <Text variant="caption" tone="muted" style={styles.eyebrow}>
          {w.title.toUpperCase()}
        </Text>
        {persisted?.approvedByName ? (
          <Text variant="caption" tone="muted">
            {w.approvedBy(persisted.approvedByName)}
          </Text>
        ) : null}
      </View>
      <Stepper steps={steps} w={w} />
      {linked ? <LinkedCard linked={linked} plan={data ?? null} w={w} open={open} /> : null}
      {cardOpen ? (
        <NextStep
          id={id}
          version={version}
          orgId={orgId}
          plan={data ?? null}
          persisted={persisted}
          loading={plan.isPending || approving}
          failed={plan.isError}
          retry={() => void plan.refetch()}
          close={close}
          w={w}
          locale={i18n.language}
        />
      ) : linked ? null : (
        <View style={styles.trigger}>
          <Button variant="secondary" size="sm" label={w.title} loading={approving} onPress={ask} />
        </View>
      )}
    </View>
  );
}

/** Four steps in a row: a check on what's done, the current one in the brand's green, the rest quiet. */
function Stepper({ steps, w }: { steps: BlockPipelineStepView[]; w: PipelineWords }) {
  const c = useColors();
  return (
    <View style={styles.steps} accessibilityRole="list">
      {steps.map((s, i) => {
        const done = s.status === "done";
        const now = s.status === "current";
        return (
          <View
            key={s.id}
            style={styles.step}
            accessible
            accessibilityLabel={`${s.label}, ${w.status[s.status]}${s.ownerHint ? `, ${s.ownerHint}` : ""}`}
          >
            <View
              style={[
                styles.dot,
                done
                  ? { backgroundColor: c.chosen, borderColor: c.greenGlow }
                  : now
                    ? { backgroundColor: c.green, borderColor: c.green }
                    : { backgroundColor: c.sunken, borderColor: c.line2 },
              ]}
            >
              {done ? (
                <Icon name="check" size={12} color={c.greenText} />
              ) : (
                <Text variant="caption" style={[styles.bold, { color: now ? c.greenInk : c.faint }]}>
                  {String(i + 1)}
                </Text>
              )}
            </View>
            <Text
              variant="caption"
              tone={now ? "ink" : done ? "ink2" : "muted"}
              style={[styles.stepLabel, now ? styles.bold : null]}
            >
              {s.label}
            </Text>
            {s.ownerHint ? (
              <Text variant="caption" tone="faint" style={styles.stepLabel}>
                {s.ownerHint}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

interface Linked {
  cardId: string;
  client: string | null;
  title: string | null;
  listName: string | null;
  agentName: string | null;
  taskNumber: number | null;
  state: "todo" | "doing" | null;
}

/**
 * The card the block is tied to, only when its shared state says so: the plan's details when it read the same card,
 * else what the state keeps. A card the plan only guesses (another post's, by its title) is never shown as this one's.
 */
function linkedOf(plan: BlockPipelinePlan | null, persisted: ReturnType<typeof readPipelineState>): Linked | null {
  const card = plan?.linkedCard && plan.linkedCard.id === persisted?.cardId ? plan.linkedCard : null;
  if (card)
    return {
      cardId: card.id,
      client: card.client,
      title: card.title,
      listName: card.listName ?? persisted?.listName ?? null,
      agentName: persisted?.agentName ?? null,
      taskNumber: card.taskNumber ?? persisted?.taskNumber ?? null,
      state: card.state,
    };
  if (!persisted?.cardId) return null;
  return {
    cardId: persisted.cardId,
    client: persisted.client ?? null,
    title: null,
    listName: persisted.listName ?? null,
    agentName: persisted.agentName ?? null,
    taskNumber: persisted.taskNumber ?? null,
    state: null,
  };
}

function LinkedCard({
  linked,
  plan,
  w,
  open,
}: {
  linked: Linked;
  plan: BlockPipelinePlan | null;
  w: PipelineWords;
  open: (to: BlockOpen) => void;
}) {
  const c = useColors();
  const clientName = plan?.options.clients.find((x) => x.client === linked.client)?.name ?? linked.client;
  const facts = [
    clientName,
    linked.listName,
    linked.agentName ? w.handedTo(linked.agentName) : null,
    linked.state ? w.linked[linked.state] : null,
  ].filter((x): x is string => !!x);
  return (
    <View style={[styles.linked, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
      <View style={styles.linkedHead}>
        <Icon name="issue" size={16} color={c.muted} />
        <View style={styles.grow}>
          <Text variant="caption" tone="muted">
            {w.linked.card}
          </Text>
          {linked.title ? (
            <Text variant="subhead" style={styles.bold}>
              {linked.title}
            </Text>
          ) : null}
          {facts.length ? (
            <Text variant="footnote" tone="muted">
              {facts.join(" · ")}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.linkedActs}>
        {linked.client ? (
          <Button
            variant="secondary"
            size="sm"
            label={w.linked.open}
            onPress={() => open({ place: "portal", id: linked.client ?? undefined, sub: linked.cardId })}
          />
        ) : null}
        {linked.taskNumber ? (
          <Button
            variant="secondary"
            size="sm"
            label={w.linked.task(linked.taskNumber)}
            onPress={() => open({ place: "task", id: String(linked.taskNumber) })}
          />
        ) : null}
      </View>
    </View>
  );
}

/** The step Jev suggests, its choices, what the card will hold, and the press that does it. */
function NextStep({
  id,
  version,
  orgId,
  plan,
  persisted,
  loading,
  failed,
  retry,
  close,
  w,
  locale,
}: {
  id: string;
  version: number;
  orgId: string;
  plan: BlockPipelinePlan | null;
  persisted: ReturnType<typeof readPipelineState>;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  close: () => void;
  w: PipelineWords;
  locale: string;
}) {
  const c = useColors();
  const toast = useToast();
  const execute = useBlockPipelineExecute(orgId, id);
  const [picks, setPicks] = useState<Picks>({});
  // One request id per thing asked: the same press again (while the first runs, or after it failed) is the same
  // request, so the server does it once, and anything changed in between (the step, the producer, the week, the
  // card, the files) is a new one, as is the other button's step.
  const request = useRef<{ said: string; id: string } | null>(null);
  const pick = (next: Picks) => {
    haptics.selection();
    setPicks((old) => ({ ...old, ...next }));
  };

  const shell = (body: ReactNode, head?: ReactNode) => (
    <View style={[styles.card, { backgroundColor: c.raised, borderColor: c.line2 }]}>
      <View style={styles.cardHead}>
        <View style={styles.grow}>
          {head ?? (
            <Text variant="subhead" style={styles.bold}>
              {w.title}
            </Text>
          )}
        </View>
        <IconButton icon="x" small label={w.cancel} onPress={close} />
      </View>
      {body}
    </View>
  );

  if (!plan) {
    if (failed)
      return shell(
        <View style={styles.section}>
          <Text variant="footnote" tone="muted">
            {w.loadFailed}
          </Text>
          <Button variant="secondary" wide label={w.retry} onPress={retry} />
        </View>,
      );
    return shell(
      <Text variant="footnote" tone="muted">
        {loading ? w.loading : w.loadFailed}
      </Text>,
    );
  }

  const rec = plan.recommendation;
  const { agents, clients, listsByClient, attachableFiles } = plan.options;
  const agentId = picks.agentId !== undefined ? picks.agentId : rec.agentId;
  const agent = agents.find((a) => a.id === agentId) ?? null;
  let action: BlockPipelineAction = rec.action;
  if (action === "handoff_and_card" || action === "create_card_only")
    action = agent ? "handoff_and_card" : "create_card_only";
  const gestao = plan.portalEnabled && plan.canAssignWork;
  const client =
    (picks.client && clients.some((x) => x.client === picks.client) ? picks.client : null) ??
    (rec.client && clients.some((x) => x.client === rec.client) ? rec.client : null) ??
    clients[0]?.client ??
    null;
  const clientName = clients.find((x) => x.client === client)?.name ?? null;
  const lists = client ? (listsByClient[client] ?? []) : [];
  const noList = !!picks.noList;
  const newList = !noList && (picks.newList ?? lists.length === 0);
  const listId =
    newList || noList
      ? null
      : ((picks.listId && lists.some((l) => l.id === picks.listId) ? picks.listId : null) ??
        (rec.client === client && rec.listId && lists.some((l) => l.id === rec.listId) ? rec.listId : null) ??
        lists.find((l) => l.isCurrentWeek)?.id ??
        lists[0]?.id ??
        null);
  const list = lists.find((l) => l.id === listId) ?? null;
  const newListName = picks.newListName ?? "";
  const title = picks.title ?? plan.cardPreview.title.slice(0, 120);
  const files = picks.files ?? attachableFiles.filter((f) => f.preselected).map((f) => f.id);
  // The client's approval is always the person's own choice, never ticked for them.
  const sendToClient = picks.sendToClient ?? false;
  const cardId = rec.cardId ?? persisted?.cardId ?? plan.linkedCard?.id ?? null;
  /** The client a card is on, as far as this screen knows it. */
  const clientOfCard = (cid: string) =>
    [plan.linkedCard, ...plan.options.existingCards].find((x) => x?.id === cid)?.client ??
    (persisted?.cardId === cid ? persisted.client : null) ??
    null;
  /**
   * The card a new card step goes on instead of making another: the one the block is tied to, else the one the plan
   * suggests, so approving again never makes a second card. Only on the client chosen.
   */
  const reusedCard = (() => {
    const cid = persisted?.cardId ?? rec.cardId ?? plan.linkedCard?.id ?? null;
    if (!cid) return null;
    const on = clientOfCard(cid);
    return on && client && on !== client ? null : cid;
  })();
  const makesCard = CARD_ACTIONS.has(action);
  const showFiles = FILE_ACTIONS.has(action) && attachableFiles.length > 0;

  /** Why the step can't be done now, said on the card; null when it can. */
  const blocked = (a: BlockPipelineAction): string | null => {
    if (!doable(a)) return w.actions.none();
    if (CARD_ACTIONS.has(a) || FILE_ACTIONS.has(a)) {
      if (!plan.portalEnabled) return w.portalOff;
      if (!plan.canAssignWork) return w.cannotAssign;
    }
    if (CARD_ACTIONS.has(a)) {
      if (!client) return w.noClients;
      if (!listId && !noList && !newListName.trim()) return w.noLists;
    }
    if (a === "handoff_agent_only" && !agent) return w.noAgents;
    if (FILE_ACTIONS.has(a) && !cardId) return w.actions.none();
    return null;
  };

  const run = (a: BlockPipelineAction) => {
    if (execute.isPending || blocked(a)) return;
    tapHaptic();
    const cardStep = CARD_ACTIONS.has(a);
    const body: Omit<BlockPipelineExecuteInput, "clientRequestId"> = {
      version,
      action: a,
      // A week's grid with no producer picked: each post goes to the agent its own line names, on the server.
      ...(a === "batch_schedule_cards"
        ? agent
          ? { agentId: agent.id }
          : {}
        : { agentId: AGENT_ACTIONS.has(a) ? (agent?.id ?? null) : null }),
      ...(cardStep
        ? {
            client,
            listId: listId ?? undefined,
            ...(listId || noList ? {} : { newListName: newListName.trim().slice(0, 80) }),
            title: (title.trim() || plan.cardPreview.title).slice(0, 120),
          }
        : {}),
      ...((a === "handoff_and_card" || a === "create_card_only") && reusedCard ? { cardId: reusedCard } : {}),
      ...(FILE_ACTIONS.has(a) ? { cardId, client: plan.linkedCard?.client ?? rec.client, artifactIds: files } : {}),
      ...(a === "attach_to_card" ? { sendToClient } : {}),
    };
    const said = JSON.stringify(body);
    if (request.current?.said !== said) request.current = { said, id: randomUUID() };
    const input: BlockPipelineExecuteInput = { ...body, clientRequestId: request.current.id };
    execute.mutate(input, {
      onSuccess: (res) => {
        request.current = null;
        haptics.success();
        toast({ title: res.deduplicated ? w.deduplicated : w.done, icon: "check" });
        close();
      },
      onError: () => toast({ title: w.failed, icon: "x" }),
    });
  };

  const secondary = doable(rec.secondaryAction) && rec.secondaryAction !== action ? rec.secondaryAction : null;
  const why = blocked(action);
  const board = portalWords(locale);
  const types = board.types;
  const facts = [
    types[plan.cardPreview.type],
    clientName,
    newList ? newListName.trim() || w.fields.newList : list?.label,
    agent?.name,
  ].filter((x): x is string => !!x);
  const counts = [
    plan.cardPreview.slidesCount ? w.preview.slides(plan.cardPreview.slidesCount) : null,
    plan.cardPreview.scenesCount ? w.preview.scenes(plan.cardPreview.scenesCount) : null,
    plan.cardPreview.hasArtNotes ? w.preview.artNotes : null,
  ].filter((x): x is string => !!x);
  const snippet = calm(plan.cardPreview.caption || plan.cardPreview.descriptionPreview);

  return shell(
    <>
      {rec.reason ? (
        <Text variant="footnote" tone="muted">
          {calm(rec.reason)}
        </Text>
      ) : null}

      {AGENT_ACTIONS.has(action) && (action === "handoff_agent_only" || plan.canAssignWork) ? (
        <Field label={w.fields.agent}>
          {agents.length ? (
            <Chips>
              {agents.map((a) => (
                <Choice
                  key={a.id}
                  label={a.name}
                  hint={agentHint(a, w)}
                  on={a.id === agentId}
                  onPress={() => pick({ agentId: a.id })}
                />
              ))}
              {action !== "handoff_agent_only" ? (
                <Choice label={w.actions.create_card_only()} on={!agent} onPress={() => pick({ agentId: null })} />
              ) : null}
            </Chips>
          ) : (
            <Text variant="footnote" tone="muted">
              {w.noAgents}
            </Text>
          )}
        </Field>
      ) : null}

      {makesCard ? (
        !plan.portalEnabled ? (
          <Note text={w.portalOff} />
        ) : !plan.canAssignWork ? (
          <Note text={w.cannotAssign} />
        ) : clients.length === 0 ? (
          <Note text={w.noClients} />
        ) : (
          <>
            {clients.length > 1 ? (
              <Field label={w.fields.client}>
                <Chips>
                  {clients.map((x) => (
                    <Choice
                      key={x.client}
                      label={x.name}
                      on={x.client === client}
                      onPress={() => pick({ client: x.client, listId: undefined, newList: undefined })}
                    />
                  ))}
                </Chips>
              </Field>
            ) : null}
            <Field label={w.fields.list}>
              <Chips>
                {lists.map((l) => (
                  <Choice
                    key={l.id}
                    label={l.label}
                    hint={l.isCurrentWeek ? w.currentWeek : w.cardsInList(l.cardCount)}
                    on={!newList && !noList && l.id === listId}
                    onPress={() => pick({ listId: l.id, newList: false, noList: false })}
                  />
                ))}
                <Choice
                  label={`+ ${w.fields.newList}`}
                  on={newList}
                  onPress={() => pick({ newList: !newList, noList: false })}
                />
                <Choice label={board.noList} on={noList} onPress={() => pick({ noList: true, newList: false })} />
              </Chips>
              {lists.length === 0 ? (
                <Text variant="footnote" tone="muted">
                  {w.noLists}
                </Text>
              ) : null}
              {newList ? (
                <TextInput
                  value={newListName}
                  onChangeText={(next) => setPicks((old) => ({ ...old, newListName: next }))}
                  placeholder={w.fields.newListName}
                  placeholderTextColor={c.faint}
                  maxLength={80}
                  accessibilityLabel={w.fields.newListName}
                  style={[
                    styles.field,
                    fieldText("body"),
                    { color: c.ink, backgroundColor: c.bg, borderColor: c.line2 },
                  ]}
                />
              ) : null}
            </Field>
          </>
        )
      ) : null}

      {showFiles && gestao ? (
        <Field label={w.fields.files}>
          {attachableFiles.map((f) => {
            const on = files.includes(f.id);
            return (
              <Pressable
                key={f.id}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                onPress={() => pick({ files: on ? files.filter((x) => x !== f.id) : [...files, f.id] })}
                style={({ pressed }) => [
                  styles.fileRow,
                  { borderColor: on ? c.greenGlow : c.line2, backgroundColor: on ? c.chosen : c.bg },
                  pressed ? styles.pressed : null,
                ]}
              >
                <Icon name={on ? "checkc" : "file"} size={18} color={on ? c.greenText : c.muted} />
                <Text variant="subhead" style={styles.grow}>
                  {f.title}
                </Text>
              </Pressable>
            );
          })}
          {action === "attach_to_card" ? (
            <Toggle value={sendToClient} label={w.fields.sendToClient} onChange={(v) => pick({ sendToClient: v })} />
          ) : null}
        </Field>
      ) : null}

      {makesCard && gestao && clients.length > 0 ? (
        <View style={[styles.preview, { borderColor: c.line2, backgroundColor: c.bg }]}>
          <Text variant="caption" tone="muted" style={styles.eyebrow}>
            {w.preview.title.toUpperCase()}
          </Text>
          <View style={styles.tags}>
            {facts.map((f) => (
              <Chip key={f} label={f} />
            ))}
          </View>
          <TextInput
            value={title}
            onChangeText={(next) => setPicks((old) => ({ ...old, title: next }))}
            maxLength={120}
            multiline
            accessibilityLabel={w.fields.title}
            style={[styles.field, fieldText("subhead"), styles.bold, { color: c.ink, borderColor: c.line2 }]}
          />
          <Text variant="footnote" tone={snippet ? "ink2" : "faint"} numberOfLines={3}>
            {snippet || w.preview.noCaption}
          </Text>
          {counts.length ? (
            <Text variant="caption" tone="muted">
              {counts.join(" · ")}
            </Text>
          ) : null}
        </View>
      ) : null}

      {why && doable(action) ? <Note text={why} /> : null}
      <View style={styles.acts}>
        {doable(action) ? (
          <Button
            variant="primary"
            wide
            label={actionLabel(w, action, agent?.name ?? null)}
            disabled={!!why}
            loading={execute.isPending && execute.variables?.action === action}
            onPress={() => run(action)}
          />
        ) : null}
        {secondary ? (
          <Button
            variant="secondary"
            wide
            label={actionLabel(w, secondary, agent?.name ?? null)}
            disabled={!!blocked(secondary) || execute.isPending}
            loading={execute.isPending && execute.variables?.action === secondary}
            onPress={() => run(secondary)}
          />
        ) : (
          <Button variant="ghost" wide label={w.cancel} onPress={close} />
        )}
      </View>
    </>,
    <View style={styles.headText}>
      {rec.source === "jev" ? (
        <View style={styles.tags}>
          <Chip icon="sparkle" label={w.byJev} tone="wait" />
        </View>
      ) : null}
      <Text variant="subhead" style={styles.bold}>
        {calm(rec.headline) || w.title}
      </Text>
    </View>,
  );
}

/** Why an agent is suggested, or its role, said under its name for a screen reader. */
const agentHint = (a: BlockPipelineAgentOption, w: PipelineWords) =>
  a.suggestedReason ? `${w.suggested}, ${calm(a.suggestedReason)}` : a.role;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text variant="footnote" tone="muted" style={styles.bold}>
        {label}
      </Text>
      {children}
    </View>
  );
}

function Chips({ children }: { children: ReactNode }) {
  return <View style={styles.chips}>{children}</View>;
}

/** A choice among a few: 40 tall, the soft green when chosen (ui-polish's control heights). */
function Choice({ label, hint, on, onPress }: { label: string; hint?: string; on: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected: on, checked: on }}
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed }) => [
        styles.choice,
        { backgroundColor: on ? c.chosen : c.sunken, borderColor: on ? c.greenGlow : c.line2 },
        pressed ? styles.pressed : null,
      ]}
    >
      {on ? <Icon name="check" size={14} color={c.greenText} /> : null}
      <Text variant="subhead" style={[styles.choiceText, { color: on ? c.ink : c.ink2 }, on ? styles.bold : null]}>
        {label}
      </Text>
    </Pressable>
  );
}

function Note({ text }: { text: string }) {
  return (
    <Text variant="footnote" tone="muted">
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 14, borderTopWidth: StyleSheet.hairlineWidth },
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 },
  eyebrow: { fontWeight: "600", letterSpacing: 0.6 },
  bold: { fontWeight: "600" },
  grow: { flex: 1, minWidth: 0, gap: 2 },
  steps: { flexDirection: "row", gap: 4 },
  step: { flex: 1, alignItems: "center", gap: 4 },
  dot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  stepLabel: { textAlign: "center" },
  trigger: { flexDirection: "row" },
  linked: { gap: 12, padding: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  linkedHead: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  linkedActs: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  card: { gap: 16, padding: 16, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth },
  cardHead: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  headText: { gap: 8 },
  section: { gap: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choice: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: "100%",
  },
  choiceText: { flexShrink: 1 },
  pressed: { opacity: 0.7 },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  fileRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  field: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  preview: { gap: 8, padding: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  acts: { gap: 8 },
});
