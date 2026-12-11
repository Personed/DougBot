import {
  type BlockPipelineAgentOption,
  type BlockPipelineApproveInput,
  type BlockPipelineExecuteInput,
  type BlockPipelinePlan,
  type BlockPipelinePostType,
  newClientId,
  useBlockPipelineApprove,
  useBlockPipelineExecute,
  useBlockPipelinePlan,
} from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { Button, Checkbox, Field, Icon, Input, Select, type SelectOption, Spinner } from "@talos/ui";
import {
  type BlockOpen,
  type BlockSpec,
  buildPipelineSteps,
  classifyContentBlock,
  type PersistedPipelineState,
  PIPELINE_STATE,
  type PipelineAction,
  type PipelineStepView,
  type PipelineWords,
  pipelineWords,
  readPipelineState,
} from "@talos/ui/blocks/spec";
import { type ReactNode, useCallback, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/**
 * A content block's way on to the team's board (docs/adr/doug-0152-jev-content-pipeline.md): the steps it goes
 * through, the next step Jev suggests once a person approves it, and the card in Gestão it ends up tied to. Everything
 * it shows is the server's plan or the block's shared state (`_pipeline`), so everyone in the conversation sees the
 * same step and the same card.
 */

/** The words this screen adds to the shared ones (`pipelineWords`): its buttons and its quiet lines. */
function screenWords(locale: string) {
  const pt = locale.toLowerCase().startsWith("pt");
  if (pt)
    return {
      steps: "Etapas do conteúdo",
      approveStep: "Aprovar etapa",
      handTo: (agent: string) => `Encaminhar para ${agent}`,
      handAndCard: (agent: string) => `Encaminhar para ${agent} e criar card`,
      createCard: "Criar card na Gestão",
      attach: "Subir no card da Gestão",
      sendClient: "Enviar para aprovação do cliente",
      onlyCard: "Só criar card",
      noAgentCard: "Sem agente (só card na Gestão)",
      noAgent: "Sem agente",
      noList: "Sem lista",
      pickList: "Escolher semana",
      dateNote: "Data e nota",
      preview: "Como vai ficar o card na Gestão",
      continuity: "A entrega final sobe direto neste card na Gestão.",
      openCard: "Abrir card na Gestão",
      openPortal: "Abrir Gestão",
      sendToClient: "Enviar ao cliente",
      sent: "Enviado ao cliente",
      gestao: "Gestão",
      close: "Fechar",
      current: "Atual",
      selectFiles: "Escolha os arquivos que sobem no card.",
      formats: { carousel: "Carrossel", reel: "Reels", image: "Post", story: "Story" } as Record<
        BlockPipelinePostType,
        string
      >,
    };
  return {
    steps: "Content steps",
    approveStep: "Approve step",
    handTo: (agent: string) => `Hand to ${agent}`,
    handAndCard: (agent: string) => `Hand to ${agent} and create card`,
    createCard: "Create card in Gestão",
    attach: "Upload to the Gestão card",
    sendClient: "Send for client approval",
    onlyCard: "Only create card",
    noAgentCard: "No agent (card in Gestão only)",
    noAgent: "No agent",
    noList: "No list",
    pickList: "Pick a week",
    dateNote: "Date and note",
    preview: "How the card will look in Gestão",
    continuity: "Final delivery uploads straight to this card in Gestão.",
    openCard: "Open card in Gestão",
    openPortal: "Open Gestão",
    sendToClient: "Send to client",
    sent: "Sent to the client",
    gestao: "Gestão",
    close: "Close",
    current: "Current",
    selectFiles: "Pick the files that go on the card.",
    formats: { carousel: "Carousel", reel: "Reel", image: "Post", story: "Story" } as Record<
      BlockPipelinePostType,
      string
    >,
  };
}

type ScreenWords = ReturnType<typeof screenWords>;

/**
 * A block's pipeline for the screen: what it is, where it stands (shared), whether this person opened the next step,
 * and the approval its buttons send. `approve` also opens the next step for the one who pressed it, and settles once
 * the server kept the approval, so a button's message to the agent goes after it (the agent then reads that the
 * panel has the next step, and never hands the work on a second time). `title` is the block's own, read as the
 * server reads it, so the steps are named right from the first frame; `rev` is the shared state's, so an open plan
 * is read again when someone else moves the block on.
 */
export function useBlockPipeline(
  orgId: string,
  id: string,
  version: number,
  spec: BlockSpec | null,
  state: Record<string, unknown>,
  { title, rev = 0 }: { title?: string; rev?: number } = {},
) {
  const classified = useMemo(() => (spec ? classifyContentBlock(spec, title) : null), [spec, title]);
  const applicable = classified?.applicable === true;
  const raw = state[PIPELINE_STATE];
  const persisted = useMemo(() => readPipelineState({ [PIPELINE_STATE]: raw }), [raw]);
  const [asked, setAsked] = useState(false);
  // The approval whose next step this person closed: a later approval (anyone's) opens it again.
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const approveMut = useBlockPipelineApprove(orgId, id);
  const lastApproval = useRef<BlockPipelineApproveInput | null>(null);

  const { mutateAsync } = approveMut;
  // Settles either way: a failed approval shows in the panel with its own retry, never as a thrown press.
  const sendApproval = useCallback(
    async (input: BlockPipelineApproveInput) => {
      lastApproval.current = input;
      try {
        await mutateAsync(input);
      } catch {
        // The panel reads `approveFailed`.
      }
    },
    [mutateAsync],
  );
  const approve = useCallback(
    async (label: string, say: string | null, key: string) => {
      if (!applicable) return;
      setAsked(true);
      setClosedFor(null);
      await sendApproval({ version, clientRequestId: newClientId(), label, say, buttonKey: key });
    },
    [applicable, sendApproval, version],
  );
  const retryApproval = () => {
    if (lastApproval.current) void sendApproval(lastApproval.current);
  };

  const awaiting = persisted?.awaitingNextStep === true && (persisted.approvedAt ?? "") !== closedFor;
  const open = applicable && (asked || awaiting);
  // The plan is read only for an open next step: a block tied to a card draws its card from the shared state
  // (`_pipeline`), so a conversation full of blocks asks the server nothing. Never while an approval is on its way
  // either: its answer carries the plan, and a read started before it would bring back the step before the approval.
  const planOn = applicable && open && !approveMut.isPending && !approveMut.isError;
  const plan = useBlockPipelinePlan(orgId, id, version, planOn, rev);

  return {
    applicable,
    approve,
    orgId,
    id,
    version,
    classified,
    persisted,
    open,
    show: () => {
      setAsked(true);
      setClosedFor(null);
    },
    close: () => {
      setAsked(false);
      setClosedFor(persisted?.approvedAt ?? "");
    },
    approving: approveMut.isPending,
    approveFailed: approveMut.isError,
    retryApproval,
    plan,
  };
}

export type BlockPipelineState = ReturnType<typeof useBlockPipeline>;

/** The choices on the next step, as the plan suggests them until the person changes one. */
interface Form {
  mode: PipelineAction;
  agentId: string;
  client: string;
  listId: string;
  newListOpen: boolean;
  newListName: string;
  cardId: string;
  title: string;
  /** The person chose "Novo card": nothing goes on a card already there. */
  newCard: boolean;
  files: string[];
  sendToClient: boolean;
  more: boolean;
  produceOn: string;
  postDate: string;
  note: string;
}

const CARD_ACTIONS: readonly PipelineAction[] = ["handoff_and_card", "create_card_only"];
const AGENT_ACTIONS: readonly PipelineAction[] = [
  "handoff_and_card",
  "create_card_only",
  "handoff_agent_only",
  "batch_schedule_cards",
];

const portalUsable = (plan: BlockPipelinePlan) =>
  plan.portalEnabled && plan.canAssignWork && plan.options.clients.length > 0;

function seedOf(plan: BlockPipelinePlan): Form {
  const r = plan.recommendation;
  const client = r.client ?? plan.linkedCard?.client ?? plan.options.clients[0]?.client ?? "";
  const lists = plan.options.listsByClient[client] ?? [];
  return {
    mode: r.action,
    agentId: r.agentId ?? "",
    client,
    listId: r.listId ?? lists.find((l) => l.isCurrentWeek)?.id ?? "",
    newListOpen: false,
    newListName: "",
    cardId: r.cardId ?? plan.linkedCard?.id ?? plan.persisted?.cardId ?? "",
    title: plan.cardPreview.title.slice(0, 120),
    newCard: false,
    files: plan.options.attachableFiles.filter((f) => f.preselected).map((f) => f.id),
    // The client's approval is always the person's own choice, never ticked for them.
    sendToClient: false,
    more: false,
    produceOn: "",
    postDate: "",
    note: "",
  };
}

/**
 * When the choices start again from the plan: a new version, a new approval or something done. A plan read again
 * for any other reason (the shared state moved, a refetch) keeps what the person already changed.
 */
const seedKeyOf = (plan: BlockPipelinePlan) =>
  [plan.version, plan.approvedAt ?? "", plan.persisted?.executions.length ?? 0].join("|");

/** What pressing the main button does now: the suggestion, moved by the producer and the board chosen. */
function actionOf(plan: BlockPipelinePlan, form: Form): PipelineAction {
  const usable = portalUsable(plan);
  switch (form.mode) {
    case "handoff_and_card":
    case "create_card_only":
      if (!usable) return form.agentId ? "handoff_agent_only" : "none";
      return form.agentId ? "handoff_and_card" : "create_card_only";
    case "handoff_agent_only":
      if (form.agentId) return "handoff_agent_only";
      return usable ? "create_card_only" : "none";
    case "attach_to_card":
      if (!usable || !plan.canAssignWork) return form.agentId ? "handoff_agent_only" : "none";
      return form.cardId ? "attach_to_card" : form.agentId ? "handoff_and_card" : "create_card_only";
    case "send_to_client_portal":
    case "batch_schedule_cards":
      return usable ? form.mode : form.agentId ? "handoff_agent_only" : "none";
    default:
      return form.mode;
  }
}

/**
 * The steps a content block goes through, the next step once someone approves it, and the card in Gestão it is tied
 * to. Drawn under the block, outside its cut, so it is always in sight.
 */
export function BlockPipeline({ pipe, open }: { pipe: BlockPipelineState; open: (to: BlockOpen) => void }) {
  const { i18n } = useTranslation();
  const w = useMemo(() => pipelineWords(i18n.language), [i18n.language]);
  const x = useMemo(() => screenWords(i18n.language), [i18n.language]);
  if (!pipe.applicable || !pipe.classified) return null;

  const plan = pipe.plan.data ?? null;
  const persisted = plan?.persisted ?? pipe.persisted;
  const steps =
    plan?.steps ??
    buildPipelineSteps(
      pipe.classified.contentKind,
      pipe.classified.initialStage,
      !!persisted?.approvedAt,
      i18n.language,
      null,
      persisted,
    );
  // Tied to a card only when the shared state says so: the plan's card may be another post's, found by its title,
  // which the open next step offers as a choice and never shows as this block's.
  const cardId = persisted?.cardId ?? null;
  const approved = !!persisted?.approvedAt || !!plan?.approved;

  return (
    <div className="sb-pipe">
      <div className="sb-pipe__bar">
        <Stepper steps={steps} label={x.steps} />
        <div className="sb-pipe__end">
          {cardId && (
            <span className="sb-pipe__badge">
              <Icon name="check" size={14} />
              {x.gestao}
            </span>
          )}
          {!pipe.open && !approved && !cardId && (
            <Button
              variant="primary"
              size="sm"
              disabled={pipe.approving}
              onClick={() => pipe.approve(x.approveStep, null, "pipeline.step")}
            >
              {x.approveStep}
            </Button>
          )}
          {!pipe.open && (approved || cardId) && !persisted?.postId && (
            <Button variant="ghost" size="sm" icon="chevronDown" onClick={pipe.show}>
              {w.title}
            </Button>
          )}
        </div>
      </div>
      {pipe.open && <NextStep pipe={pipe} plan={plan} w={w} x={x} open={open} />}
      {cardId && <LinkedCard pipe={pipe} plan={plan} persisted={persisted} w={w} x={x} open={open} />}
    </div>
  );
}

function Stepper({ steps, label }: { steps: PipelineStepView[]; label: string }) {
  return (
    <ol className="sb-pipe__stepper" aria-label={label}>
      {steps.map((s, i) => (
        <li
          key={s.id}
          className="sb-pipe__step"
          data-status={s.status}
          aria-current={s.status === "current" ? "step" : undefined}
        >
          <span className="sb-pipe__num" aria-hidden="true">
            {s.status === "done" ? <Icon name="check" size={14} /> : i + 1}
          </span>
          <span className="sb-pipe__label">
            {s.label}
            {s.ownerHint && <small> ({s.ownerHint})</small>}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** An agent's face from the plan's own look, never a generic icon. */
function AgentFace({ agent }: { agent: BlockPipelineAgentOption }) {
  return (
    <AgentAvatar
      agent={{ name: agent.name, handle: agent.handle, role: agent.role, appearance: agent.look ?? undefined }}
      name={agent.name}
      size="xs"
    />
  );
}

function NextStep({
  pipe,
  plan,
  w,
  x,
  open,
}: {
  pipe: BlockPipelineState;
  plan: BlockPipelinePlan | null;
  w: PipelineWords;
  x: ScreenWords;
  open: (to: BlockOpen) => void;
}) {
  const head = (
    <Button
      variant="ghost"
      size="sm"
      icon="close"
      aria-label={x.close}
      className="sb-pipe__close"
      onClick={pipe.close}
    />
  );
  if (pipe.approving || (!plan && pipe.plan.isFetching)) {
    return (
      <section className="sb-pipe__panel" aria-busy="true">
        <div className="sb-pipe__state">
          <Spinner size={14} />
          <span>{w.loading}</span>
          {head}
        </div>
      </section>
    );
  }
  if (pipe.approveFailed || (!plan && pipe.plan.isError)) {
    return (
      <section className="sb-pipe__panel">
        <div className="sb-pipe__state" role="alert">
          <span>{w.loadFailed}</span>
          {head}
        </div>
        <div className="ac-acts sb-pipe__acts">
          <Button
            variant="ghost"
            size="sm"
            icon="refresh"
            onClick={() => (pipe.approveFailed ? pipe.retryApproval() : void pipe.plan.refetch())}
          >
            {w.retry}
          </Button>
        </div>
      </section>
    );
  }
  if (!plan) return null;
  return <Decision key={seedKeyOf(plan)} pipe={pipe} plan={plan} w={w} x={x} open={open} close={head} />;
}

function Decision({
  pipe,
  plan,
  w,
  x,
  open,
  close,
}: {
  pipe: BlockPipelineState;
  plan: BlockPipelinePlan;
  w: PipelineWords;
  x: ScreenWords;
  open: (to: BlockOpen) => void;
  close: ReactNode;
}) {
  const uid = useId();
  const toast = useToast();
  const execute = useBlockPipelineExecute(pipe.orgId, pipe.id);
  // One request id per thing asked: the same press again (after a failure) is the same request, so the server does
  // it once, and anything changed in between (the action, the producer, the board, the card) is a new one.
  const request = useRef<{ said: string; id: string } | null>(null);
  const [form, setForm] = useState<Form>(() => seedOf(plan));
  const edit = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const r = plan.recommendation;
  const action = actionOf(plan, form);
  const usable = portalUsable(plan);
  const agents = plan.options.agents;
  const agent = agents.find((a) => a.id === form.agentId) ?? null;
  const clientOption = plan.options.clients.find((c) => c.client === form.client) ?? null;
  const lists = plan.options.listsByClient[form.client] ?? [];
  const list = lists.find((l) => l.id === form.listId) ?? null;
  const makesCard = CARD_ACTIONS.includes(action);
  const picksBoard = usable && (makesCard || action === "batch_schedule_cards");
  const picksAgent = AGENT_ACTIONS.includes(form.mode) || (form.mode === "attach_to_card" && !form.cardId);
  const cards = plan.options.existingCards;
  const picksCard = action === "attach_to_card" || (form.mode === "attach_to_card" && cards.length > 0);
  const files = plan.options.attachableFiles;

  const label = (() => {
    switch (action) {
      case "handoff_and_card":
        return agent ? x.handAndCard(agent.name) : w.actions.handoff_and_card(null);
      case "create_card_only":
        return x.createCard;
      case "attach_to_card":
        return x.attach;
      case "send_to_client_portal":
        return x.sendClient;
      case "handoff_agent_only":
        return agent ? x.handTo(agent.name) : w.actions.handoff_agent_only(null);
      case "batch_schedule_cards":
        return action === r.action && r.ctaLabel ? r.ctaLabel : w.actions.batch_schedule_cards(null);
      default:
        return null;
    }
  })();
  const persisted = plan.persisted ?? pipe.persisted;
  /** The client a card is on, as far as this screen knows it. */
  const clientOfCard = (cardId: string) =>
    [plan.linkedCard, ...cards].find((c) => c?.id === cardId)?.client ??
    (persisted?.cardId === cardId ? persisted.client : null) ??
    null;
  /**
   * The card a new card action goes on instead of making another: the one picked, else the one the block is already
   * tied to, so approving again never makes a second card. Only on the client chosen, and never after "Novo card".
   */
  const reusedCard = (() => {
    if (form.newCard) return null;
    const id = form.cardId || persisted?.cardId || plan.linkedCard?.id || null;
    if (!id) return null;
    const client = clientOfCard(id);
    return client && form.client && client !== form.client ? null : id;
  })();

  const newList = form.newListOpen ? form.newListName.trim() : "";
  const ready =
    !execute.isPending &&
    label !== null &&
    !(form.newListOpen && !newList) &&
    !(picksBoard && !form.client) &&
    !(action === "attach_to_card" && (!form.cardId || form.files.length === 0)) &&
    !(action === "send_to_client_portal" && !(form.cardId || plan.linkedCard?.id || persisted?.cardId)) &&
    !(action === "handoff_agent_only" && !form.agentId);

  const run = () => {
    if (!ready) return;
    const input: Omit<BlockPipelineExecuteInput, "clientRequestId"> = { version: pipe.version, action };
    if (action === "handoff_and_card" || action === "handoff_agent_only") input.agentId = form.agentId || null;
    // A week's grid with no producer picked: each post goes to the agent its own line names, on the server.
    if (action === "batch_schedule_cards" && form.agentId) input.agentId = form.agentId;
    if (makesCard || action === "batch_schedule_cards") {
      input.client = form.client || null;
      if (newList) {
        input.listId = null;
        input.newListName = newList;
      } else input.listId = form.listId || null;
    }
    if (makesCard) {
      if (reusedCard) input.cardId = reusedCard;
      input.title = form.title.trim().slice(0, 120) || null;
      if (form.produceOn) input.produceOn = form.produceOn;
      if (form.postDate) input.postDate = form.postDate;
    }
    if (action === "attach_to_card") {
      input.cardId = form.cardId;
      input.artifactIds = form.files;
      input.sendToClient = form.sendToClient;
    }
    if (action === "send_to_client_portal")
      input.cardId = form.cardId || persisted?.cardId || plan.linkedCard?.id || null;
    if (form.note.trim()) input.note = form.note.trim();
    const said = JSON.stringify(input);
    if (request.current?.said !== said) request.current = { said, id: newClientId() };
    execute.mutate(
      { ...input, clientRequestId: request.current.id },
      {
        onSuccess: (res) => {
          request.current = null;
          toast.show(res.deduplicated ? w.deduplicated : w.done);
          pipe.close();
        },
        onError: () => toast.show(w.failed, "error"),
      },
    );
  };

  const agentOptions: SelectOption[] = [
    ...agents.map((a) => ({
      value: a.id,
      label: a.role ? `${a.name} · ${a.role}` : a.name,
      leading: <AgentFace agent={a} />,
    })),
    { value: "", label: usable && form.mode !== "handoff_agent_only" ? x.noAgentCard : x.noAgent },
  ];
  const clientOptions: SelectOption[] = plan.options.clients.map((c) => ({
    value: c.client,
    label: c.handle ? `${c.name} · ${c.handle}` : c.name,
  }));
  const listOptions: SelectOption[] = [
    ...lists.map((l) => ({
      value: l.id,
      label: [l.label, l.isCurrentWeek ? x.current : null, w.cardsInList(l.cardCount)].filter(Boolean).join(" · "),
    })),
    { value: "", label: x.noList },
  ];
  const cardOptions: SelectOption[] = [
    ...cards.map((c) => ({ value: c.id, label: c.listName ? `${c.title} · ${c.listName}` : c.title })),
    { value: "", label: w.fields.newCard },
  ];
  const portalNote = !plan.portalEnabled
    ? w.portalOff
    : !plan.canAssignWork
      ? w.cannotAssign
      : plan.options.clients.length === 0
        ? w.noClients
        : null;

  return (
    <section className="sb-pipe__panel" aria-labelledby={`${uid}-h`}>
      <header className="sb-pipe__head">
        <div className="sb-pipe__titles">
          <span className="sb-pipe__source">
            {r.source === "jev" && <Icon name="sparkle" size={14} />}
            {r.source === "jev" ? w.byJev : w.title}
          </span>
          <h4 id={`${uid}-h`} className="sb-pipe__headline">
            {r.headline || w.title}
          </h4>
          {r.reason && <p className="sb-pipe__reason">{r.reason}</p>}
        </div>
        {close}
      </header>

      {portalNote && (
        <div className="sb-pipe__quiet">
          <span>{portalNote}</span>
          {plan.portalEnabled && plan.canAssignWork && (
            <Button variant="ghost" size="sm" onClick={() => open({ place: "portal" })}>
              {x.openPortal}
            </Button>
          )}
        </div>
      )}

      <div className="sb-pipe__fields">
        {picksAgent &&
          (agents.length > 0 ? (
            <Field label={w.fields.agent}>
              <Select
                size="sm"
                value={form.agentId}
                onValueChange={(v) => edit({ agentId: v })}
                options={agentOptions}
              />
            </Field>
          ) : (
            <p className="sb-pipe__note">{w.noAgents}</p>
          ))}

        {picksBoard && (
          <Field label={w.fields.client}>
            <Select
              size="sm"
              value={form.client}
              onValueChange={(v) => {
                const next = plan.options.listsByClient[v] ?? [];
                edit({ client: v, listId: next.find((l) => l.isCurrentWeek)?.id ?? next[0]?.id ?? "" });
              }}
              options={clientOptions}
            />
          </Field>
        )}

        {picksBoard && form.client && (
          <Field label={w.fields.list}>
            <div className="sb-pipe__inline">
              {form.newListOpen ? (
                <Input
                  value={form.newListName}
                  placeholder={w.fields.newListName}
                  aria-label={w.fields.newListName}
                  maxLength={80}
                  onChange={(e) => edit({ newListName: e.target.value })}
                />
              ) : (
                <Select
                  size="sm"
                  value={form.listId}
                  onValueChange={(v) => edit({ listId: v })}
                  options={listOptions}
                  placeholder={w.noLists}
                />
              )}
              <Button
                variant="ghost"
                size="sm"
                icon={form.newListOpen ? undefined : "plus"}
                onClick={() => edit({ newListOpen: !form.newListOpen })}
              >
                {form.newListOpen ? x.pickList : w.fields.newList}
              </Button>
            </div>
          </Field>
        )}

        {picksCard && (
          <Field label={w.fields.card}>
            <Select
              size="sm"
              value={form.cardId}
              onValueChange={(v) =>
                edit({
                  cardId: v,
                  newCard: !v,
                  mode: v ? "attach_to_card" : form.agentId ? "handoff_and_card" : "create_card_only",
                })
              }
              options={cardOptions}
            />
          </Field>
        )}

        {action === "attach_to_card" && files.length > 0 && (
          <fieldset className="sb-pipe__files">
            <legend>{w.fields.files}</legend>
            {files.map((f) => {
              const fid = `${uid}-f-${f.id}`;
              return (
                <label key={f.id} htmlFor={fid} className="sb-pipe__file">
                  <Checkbox
                    id={fid}
                    checked={form.files.includes(f.id)}
                    onCheckedChange={(on) =>
                      edit({ files: on ? [...form.files, f.id] : form.files.filter((y) => y !== f.id) })
                    }
                  />
                  <Icon name="file" size={16} />
                  <span>{f.title}</span>
                </label>
              );
            })}
            {form.files.length === 0 && <p className="sb-pipe__note">{x.selectFiles}</p>}
            {form.files.length > 0 && (
              <label htmlFor={`${uid}-client`} className="sb-pipe__file">
                <Checkbox
                  id={`${uid}-client`}
                  checked={form.sendToClient}
                  onCheckedChange={(on) => edit({ sendToClient: on })}
                />
                <span>{w.fields.sendToClient}</span>
              </label>
            )}
          </fieldset>
        )}
      </div>

      {makesCard && usable && (
        <div className="sb-pipe__preview">
          <span className="sb-pipe__eyebrow">{x.preview}</span>
          <div className="sb-pipe__meta">
            <span className="sb-pipe__pill" data-tone="format">
              {x.formats[plan.cardPreview.type]}
            </span>
            {clientOption && <span className="sb-pipe__pill">{clientOption.name}</span>}
            {(newList || list) && (
              <span className="sb-pipe__pill" data-tone="list">
                <Icon name="calendar" size={14} />
                {newList || list?.label}
              </span>
            )}
            {agent && (
              <span className="sb-pipe__pill" data-tone="agent">
                <AgentFace agent={agent} />
                {agent.name}
              </span>
            )}
          </div>
          <Input
            className="sb-pipe__title"
            value={form.title}
            aria-label={w.fields.title}
            maxLength={120}
            onChange={(e) => edit({ title: e.target.value })}
          />
          {(plan.cardPreview.descriptionPreview || plan.cardPreview.caption) && (
            <p className="sb-pipe__snippet">{plan.cardPreview.descriptionPreview || plan.cardPreview.caption}</p>
          )}
          {(plan.cardPreview.slidesCount > 0 || plan.cardPreview.scenesCount > 0 || plan.cardPreview.hasArtNotes) && (
            <div className="sb-pipe__meta">
              {plan.cardPreview.slidesCount > 0 && (
                <span className="sb-pipe__pill">{w.preview.slides(plan.cardPreview.slidesCount)}</span>
              )}
              {plan.cardPreview.scenesCount > 0 && (
                <span className="sb-pipe__pill">{w.preview.scenes(plan.cardPreview.scenesCount)}</span>
              )}
              {plan.cardPreview.hasArtNotes && <span className="sb-pipe__pill">{w.preview.artNotes}</span>}
            </div>
          )}
          {agent && <p className="sb-pipe__note">{x.continuity}</p>}
        </div>
      )}

      {(makesCard || action === "handoff_agent_only" || action === "batch_schedule_cards") && (
        <div className="sb-pipe__more">
          <Button
            variant="ghost"
            size="sm"
            icon={form.more ? "chevronUp" : "chevronDown"}
            aria-expanded={form.more}
            onClick={() => edit({ more: !form.more })}
          >
            {x.dateNote}
          </Button>
          {form.more && (
            <div className="sb-pipe__more-fields">
              {makesCard && (
                <>
                  <Field label={w.fields.produceOn}>
                    <Input type="date" value={form.produceOn} onChange={(e) => edit({ produceOn: e.target.value })} />
                  </Field>
                  <Field label={w.fields.postDate}>
                    <Input type="date" value={form.postDate} onChange={(e) => edit({ postDate: e.target.value })} />
                  </Field>
                </>
              )}
              <Field label={w.fields.note}>
                <Input value={form.note} maxLength={500} onChange={(e) => edit({ note: e.target.value })} />
              </Field>
            </div>
          )}
        </div>
      )}

      <div className="ac-acts sb-pipe__acts">
        {action === "handoff_and_card" ? (
          <Button variant="ghost" size="sm" disabled={execute.isPending} onClick={() => edit({ agentId: "" })}>
            {x.onlyCard}
          </Button>
        ) : (
          <Button variant="ghost" size="sm" disabled={execute.isPending} onClick={pipe.close}>
            {w.cancel}
          </Button>
        )}
        {label && (
          <Button variant="primary" size="sm" loading={execute.isPending} disabled={!ready} onClick={run}>
            {label}
          </Button>
        )}
      </div>
    </section>
  );
}

/** The card in Gestão the block is tied to, for everyone in the conversation, with its ways onward. */
function LinkedCard({
  pipe,
  plan,
  persisted,
  w,
  x,
  open,
}: {
  pipe: BlockPipelineState;
  plan: BlockPipelinePlan | null;
  persisted: PersistedPipelineState | null;
  w: PipelineWords;
  x: ScreenWords;
  open: (to: BlockOpen) => void;
}) {
  const { org } = useOrg();
  const toast = useToast();
  const execute = useBlockPipelineExecute(pipe.orgId, pipe.id);
  const cardId = persisted?.cardId ?? null;
  const card = plan?.linkedCard && plan.linkedCard.id === cardId ? plan.linkedCard : null;
  const client = persisted?.client ?? card?.client ?? null;
  const taskNumber = persisted?.taskNumber ?? card?.taskNumber ?? null;
  const listName = persisted?.listName ?? card?.listName ?? null;
  const agentName = persisted?.agentName ?? null;
  const agentOption = plan?.options.agents.find((a) => a.id === persisted?.agentId) ?? null;
  const clientName = plan?.options.clients.find((c) => c.client === client)?.name ?? null;
  const onCard = persisted?.executions.filter((e) => e.cardId === cardId) ?? [];
  const title =
    card?.title ??
    onCard.flatMap((e) => e.createdCards ?? []).find((c) => c.cardId === cardId)?.title ??
    (plan ? plan.cardPreview.title : null);
  // With no plan read (the next step closed), the files come from what was done on the card.
  const filesCount = card?.filesCount ?? Math.max(0, ...onCard.map((e) => e.filesCount ?? 0));
  const sent = !!persisted?.postId;
  const last = persisted?.executions.at(-1);
  const made = last?.createdCards?.length ?? 0;
  const canSend =
    filesCount > 0 &&
    !sent &&
    (plan ? !!card && plan.canAssignWork === true && plan.portalEnabled : can(org, "assign_work"));
  if (!cardId) return null;

  const sendNow = () => {
    execute.mutate(
      { version: pipe.version, clientRequestId: newClientId(), action: "send_to_client_portal", cardId },
      {
        onSuccess: (res) => toast.show(res.deduplicated ? w.deduplicated : w.sentToClient),
        onError: () => toast.show(w.failed, "error"),
      },
    );
  };

  return (
    <div className="sb-pipe__linked">
      <div className="sb-pipe__linked-body">
        <span className="sb-pipe__badge" data-tone={sent ? "sent" : undefined}>
          <Icon name="check" size={14} />
          {sent ? x.sent : w.linked.card}
        </span>
        {title && <b className="sb-pipe__linked-title">{title}</b>}
        <span className="sb-pipe__linked-meta">
          {[clientName ?? client, listName].filter(Boolean).join(" · ")}
          {filesCount > 0 && <> · {w.linked.files(filesCount)}</>}
        </span>
        {agentName && (
          <span className="sb-pipe__linked-who">
            {agentOption ? (
              <AgentFace agent={agentOption} />
            ) : (
              persisted?.agentId && <AgentAvatar agentId={persisted.agentId} name={agentName} size="xs" />
            )}
            {w.handedTo(agentName)}
          </span>
        )}
        {made > 1 && <span className="sb-pipe__pill">{w.createdCards(made)}</span>}
      </div>
      <div className="ac-acts sb-pipe__acts">
        {made > 1 ? (
          <Button variant="ghost" size="sm" icon="external" onClick={() => open({ place: "portal", id: client ?? "" })}>
            {x.openPortal}
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            icon="external"
            onClick={() => open({ place: "portal", id: client ?? "", sub: cardId })}
          >
            {x.openCard}
          </Button>
        )}
        {taskNumber !== null && (
          <Button variant="ghost" size="sm" onClick={() => open({ place: "task", id: String(taskNumber) })}>
            {w.linked.task(taskNumber)}
          </Button>
        )}
        {canSend && (
          <Button variant="default" size="sm" icon="send" loading={execute.isPending} onClick={sendNow}>
            {x.sendToClient}
          </Button>
        )}
      </div>
    </div>
  );
}
