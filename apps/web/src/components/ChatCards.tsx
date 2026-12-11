import type { AgentQuestion, MemoryUpdate, Proposal, SecretRequest, SecretToVaultInput } from "@talos/client";
import {
  keys,
  useCardProposals,
  useDecideProposal,
  useDecideProposals,
  useModelLabel,
  useSaveSecretToVault,
} from "@talos/client";
import { choiceKey, choiceLetter, questionParts, questionWaitsOn } from "@talos/client/lib/agent-questions";
import { formatTime, whenAt } from "@talos/client/lib/format";
import { agentGrammar } from "@talos/client/lib/grammar";
import { MAX_MESSAGE_LENGTH } from "@talos/client/lib/message-length";
import { messagePath } from "@talos/client/lib/message-links";
import {
  appLabel,
  cardDecidedBy,
  cardHead,
  cardOutcome,
  cardProposalIds,
  chosenRows,
  firstChange,
  isOpen,
  proposalSections,
  proposalTarget,
  proposalTitle,
  proposerOf,
  rowStatus,
  settingLineText,
  staleCount,
} from "@talos/client/lib/proposals";
import { sealSecret, secretAad } from "@talos/client/lib/secret-box";
import {
  latestSecret,
  secretClosedBy,
  secretLabel,
  secretPurpose,
  secretRefusalKey,
  secretValueProblem,
} from "@talos/client/lib/secret-requests";
import { secretEndedAt, secretOutcome } from "@talos/client/lib/secret-words";
import { calmChat, labShape } from "@talos/client/lib/simple-mode";
import {
  Button,
  Chip,
  CodeInput,
  diffLines,
  Field,
  Icon,
  Input,
  overLimit,
  Spinner,
  Switch,
  Textarea,
} from "@talos/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useDirectory } from "@/hooks/useDirectory";
import { useTextLimit } from "@/hooks/useTextLimit";
import { TYPED_VALUES } from "@/i18n";
import { inlineWords } from "@/lib/markdown";
import { inPlaceClick } from "@/lib/navigate";
import { useToast } from "@/lib/toast";
import { useLive, useLiveStore } from "@/realtime/context";
import { AgentAvatar } from "./AgentAvatar";
import { useOpenAgentPanel } from "./agent-panel-context";
import { SiteIcon } from "./browser/SiteIcon";
import { useOrg } from "./org-context";
import { ProseDiff } from "./ProseDiff";
import {
  type AskDismiss,
  CHOICE_KEYS,
  type RequestAnswer,
  RequestCard,
  RequestChoices,
  RequestKeys,
  RequestTile,
  showRequest,
  typing,
  useAskRegistration,
  useExpired,
} from "./RequestCard";
import { savesToVault, VaultSaveLine, vaultSaveInput } from "./vault/VaultSave";
import "./proposals.css";

/** How long a failed "Save to the Vault" keeps the typed value for Retry (ADR 0144), at most. */
const VAULT_RETRY_MS = 2 * 60_000;

/** The host of a site the request names (`https://host`), or null. */
const hostOf = (site: string | null | undefined) => {
  if (!site) return null;
  try {
    return new URL(site).host || null;
  } catch {
    return null;
  }
};

/**
 * "Memória atualizada" in the chat (`memory.updated`): what the agent
 * remembered, forgot or updated because a person asked, a link to what it
 * knows (its page's Memória tab in the panel beside the conversation), and "Desfazer"
 * (`POST …/memories/{id}/revert`) for who may still undo it. A proposed change shows the proposal inline instead.
 */
export function MemoryChangeCard({ update, agentId }: { update: MemoryUpdate; agentId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const openPanel = useOpenAgentPanel();
  if (update.action === "proposed") {
    const ids = cardProposalIds(update);
    if (ids.length > 1) return <ProposalGroup proposalIds={ids} />;
    return ids[0] ? <InlineProposal proposalId={ids[0]} /> : null;
  }
  const name = dir.anyAgent(agentId)?.name ?? t("channel.unknownAgent");
  const g = agentGrammar(name);

  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
    <div
      className="ac-approval ac-approval--done ac-memory-card"
      role="group"
      aria-label={t("memoryCard.group", { name })}
    >
      <div className="ac-approval__head ac-tailrow">
        <span className="ac-approval__who">
          <b>{t(`memoryCard.${update.action}`, { name })}</b>
        </span>
        <Chip icon="check" className="ac-tail">
          {t("memoryCard.chip")}
        </Chip>
      </div>
      <p className={update.action === "forgot" ? "ac-approval__title struck" : "ac-approval__title"}>{update.text}</p>
      {update.action === "updated" && update.previousText && (
        <p className="small muted" style={{ margin: 0 }}>
          {t("memoryCard.was", { text: update.previousText })}
        </p>
      )}
      {/* The memory itself, where it is fixed or forgotten. */}
      <div className="ac-approval__actions ac-acts">
        <Button asChild variant="ghost" size="sm">
          <Link
            to="/org/$orgId/agents/$agentId/memory"
            params={{ orgId: org.id, agentId }}
            search={{ item: update.itemId }}
            onClick={openPanel ? (e) => inPlaceClick(e, () => openPanel(agentId, "memory", update.itemId)) : undefined}
          >
            {t("memoryCard.open", g)}
          </Link>
        </Button>
      </div>
    </div>
  );
}

/** What a role or access proposal changes: "Função: Dev → Revisora", or a chip per app turned on or off. */
export function SettingChange({ p }: { p: Proposal }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const modelLabel = useModelLabel();
  if (p.target.type === "agent_role")
    return <span className="proposal-change">{t("proposals.roleLine", { from: p.before, to: p.after })}</span>;
  // The right hand's settings (ADR 0137): "Modelo: Haiku → Sonnet", a line each.
  if (p.target.type === "agent_settings")
    return (
      <span className="proposal-change">
        {(p.settings ?? [])
          .map((l) => {
            const line = settingLineText(t, i18n.language, l, {
              model: (id) => modelLabel(id) ?? id,
              person: (id) => dir.memberById.get(id)?.name,
              channel: () => undefined,
              role: dir.roleName,
            });
            return `${line.field}: ${line.from} → ${line.to}`;
          })
          .join(" · ")}
      </span>
    );
  return (
    <span className="proposal-change proposal-change--apps">
      {(p.access ?? []).map((l) => (
        <Chip key={l.id} icon={l.on ? "plus" : "dash"}>
          {t(l.on ? "proposals.accessOn" : "proposals.accessOff", { app: appLabel(t, l) })}
        </Chip>
      ))}
    </span>
  );
}

export const isText = (p: Proposal) => p.target.type === "agent_instructions" || p.target.type === "org_context";
/** What shows a diff: a text, or a skill's, which is taken as proposed (it has no Editar). */
const hasDiff = (p: Proposal) => isText(p) || p.target.type === "skill";

/**
 * A proposal the agent made in the chat (`message.meta.proposalId`, or a card of one): the Propostas diff with
 * Aceitar / Editar / Recusar; a role or an app is taken as proposed, so it has no Editar.
 */
export function InlineProposal({ proposalId }: { proposalId: string }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const [p] = useCardProposals(org.id, [proposalId]);
  const decide = useDecideProposal(org.id);
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  if (!p) return null;
  const agentName = (id: string) => dir.anyAgent(id)?.name ?? t("channel.unknownAgent");
  const name = agentName(proposerOf(p));
  const target = proposalTarget(t, p, agentName, org);
  const text = draft ?? p.after;
  const pending = p.status === "pending" && !p.stale;
  const onError = (e: unknown) =>
    toast.show(
      e instanceof Error && "status" in e && e.status === 409
        ? t(isText(p) ? "proposals.staleError" : "proposals.staleErrorAgent")
        : t("common.unknownError"),
      "error",
    );
  const edited = draft !== null && draft !== p.after;
  const diff = (
    <ProseDiff label={t("proposals.changeLabel")} lines={diffLines(p.before.split("\n"), text.split("\n"))} />
  );

  // A request card, the change behind "Ver a mudança" (a text is edited there before accepting). Decided, or
  // overtaken by a newer text, it is the same card: how it ended where its buttons were.
  const before = new Set(p.before.split("\n"));
  const firstNew = hasDiff(p)
    ? p.after
        .split("\n")
        .find((line) => line.trim() && !before.has(line))
        ?.trim()
    : undefined;
  return (
    <RequestCard
      id={p.id}
      kind="proposal"
      agent={dir.anyAgent(proposerOf(p))}
      label={t("inlineProposal.group", { name })}
      mine={p.canDecide}
      waitingFor={rowStatus(t, p) ?? undefined}
      answer={pending ? undefined : proposalAnswer(t, i18n.language, [p], me.user.id)}
      lead={proposalTitle(t, p, org, agentName)}
      object={{
        logo: (
          <RequestTile>
            <Icon name={p.target.type === "agent_access" ? "layers" : "file"} size={16} />
          </RequestTile>
        ),
        title: target,
        detail: p.target.type === "agent_role" ? t("proposals.roleLine", { from: p.before, to: p.after }) : firstNew,
        ...(hasDiff(p) ? { more: t("ask.seeChange") } : {}),
      }}
      details={
        hasDiff(p) ? (
          <>
            {editing && pending ? (
              <Field label={t("proposals.finalText")} id={`inline-prop-${p.id}`}>
                <Textarea rows={6} value={text} onChange={(e) => setDraft(e.target.value)} />
              </Field>
            ) : (
              diff
            )}
            <div className="ac-acts">
              {pending && p.canDecide && isText(p) && (
                <Button variant="ghost" size="sm" onClick={() => setEditing((v) => !v)}>
                  {editing ? t("proposals.viewDiff") : t("inlineProposal.edit")}
                </Button>
              )}
              <ProposalsLink agentId={p.agentId} />
            </div>
          </>
        ) : undefined
      }
      // A new role reads in the well; the apps are chips, under it. Neither has anything to open.
      body={
        p.target.type === "agent_access" ? (
          <div className="rq__field">
            <SettingChange p={p} />
          </div>
        ) : undefined
      }
      actions={
        pending && p.canDecide ? (
          <>
            <Button
              variant="primary"
              size="sm"
              disabled={decide.isPending || (isText(p) && !text.trim())}
              loading={decide.isPending && decide.variables?.decision === "accept"}
              onClick={() =>
                decide.mutate(
                  { id: p.id, decision: "accept", text: edited ? (draft ?? undefined) : undefined },
                  { onError },
                )
              }
            >
              {edited ? t("proposals.acceptEdited") : t("proposals.accept")}
            </Button>
            <Button
              size="sm"
              disabled={decide.isPending}
              loading={decide.isPending && decide.variables?.decision === "refuse"}
              onClick={() => decide.mutate({ id: p.id, decision: "refuse" }, { onError })}
            >
              {t("proposals.refuse")}
            </Button>
          </>
        ) : undefined
      }
      what={target}
      locked={decide.isPending}
    />
  );
}

/** How a card of proposals ended, for its footer: who decided it, and when the last row was decided. */
function proposalAnswer(t: TFunction, locale: string, rows: Proposal[], meId: string): RequestAnswer {
  // A row overtaken by a newer text was never decided.
  const at = rows
    .flatMap((p) => p.decidedAt ?? [])
    .sort()
    .at(-1);
  return {
    done: cardOutcome(t, rows).accepted,
    text: cardDecidedBy(t, rows, meId),
    time: at ? whenAt(t, locale, at) : undefined,
  };
}

function ProposalsLink({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  // The lab's shape has no proposals page in sight: the card in the conversation is where they are decided.
  if (labShape(org)) return null;
  return (
    <Button asChild variant="ghost" size="sm">
      <Link to="/org/$orgId/proposals" params={{ orgId: org.id }} search={{ agent: agentId }}>
        {t("inlineProposal.open")}
      </Link>
    </Button>
  );
}

/**
 * One change proposed for several agents (or several changes for one): each change shown once, then a row per
 * agent and kind of change with its switch, and "Aceitar para todos" / "Aceitar para N" and Recusar on the rows
 * the viewer may decide and left on. Each row applies on its own, so one that went stale never stops the rest.
 */
export function ProposalGroup({ proposalIds }: { proposalIds: string[] }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const rows = useCardProposals(org.id, proposalIds);
  const decide = useDecideProposals(org.id);
  const toast = useToast();
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [first] = rows;
  if (!first) return null;
  const agentName = (id: string) => dir.anyAgent(id)?.name ?? t("channel.unknownAgent");
  const proposer = agentName(proposerOf(first));
  const head = cardHead(t, rows, proposer, agentName, org);
  const agents = new Set(rows.map((p) => p.agentId)).size;
  const { chosen, all } = chosenRows(rows, off);
  const decides = rows.some((p) => isOpen(p) && p.canDecide);
  const toggle = (id: string, on: boolean) =>
    setOff((prev) => {
      const next = new Set(prev);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });
  const run = (decision: "accept" | "refuse") =>
    decide.mutate(
      { ids: chosen.map((p) => p.id), decision },
      {
        onSuccess: ({ failed }) => {
          const stale = staleCount(failed);
          const agentRows = failed.some((f) => rows.find((p) => p.id === f.id && !isText(p)));
          if (stale > 0)
            toast.show(t(agentRows ? "proposals.staleSomeAgent" : "proposals.staleSome", { count: stale }), "error");
          if (failed.length > stale) toast.show(t("common.unknownError"), "error");
        },
      },
    );

  const label = t("inlineProposal.groupMany", { name: proposer, count: agents });
  const who = <Trans i18nKey={head.key} values={head.values} components={{ b: <b /> }} {...TYPED_VALUES} />;
  const rowList = (list: Proposal[]) => (
    <ul className="proposal-rows">
      {list.map((p) => {
        const name = p.target.type === "org_context" ? org.name : agentName(p.agentId);
        const status = rowStatus(t, p);
        return (
          <li key={p.id} className="proposal-row ac-mediarow ac-mediarow--row">
            <span className="ac-mediarow__face">
              {p.target.type === "org_context" ? (
                <Icon name="layers" size={20} />
              ) : (
                <AgentAvatar agentId={p.agentId} size="sm" name={name} />
              )}
            </span>
            <span className="ac-mediarow__head">
              <b className="proposal-row__name">{name}</b>
            </span>
            <span className="ac-mediarow__end">
              {status && <span className="proposal-row__status">{status}</span>}
              {isOpen(p) && (
                <Switch
                  checked={p.canDecide && !off.has(p.id)}
                  disabled={!p.canDecide || decide.isPending}
                  onCheckedChange={(on) => toggle(p.id, on)}
                  aria-label={t("proposals.include", { name })}
                />
              )}
            </span>
            {!isText(p) && (
              <span className="ac-mediarow__body">
                <SettingChange p={p} />
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
  const groups = proposalSections(rows);

  // A request card like every other, the rows and their switches above its decision. Decided, the same card: each
  // row says how it ended, and the footer who decided and when.
  const waiting = rows.some(isOpen);
  const tt = t as unknown as (key: string, options: Record<string, unknown>) => string;
  const texts = groups.flatMap((g) => (g.kind === "text" && g.lines.length > 0 ? [g] : []));
  const firstLine = firstChange(texts[0]?.lines);
  return (
    <RequestCard
      id={first.id}
      kind="proposal"
      agent={dir.anyAgent(proposerOf(first))}
      label={label}
      mine={decides}
      answer={waiting ? undefined : proposalAnswer(t, i18n.language, rows, me.user.id)}
      lead={who}
      object={
        firstLine
          ? {
              logo: (
                <RequestTile>
                  <Icon name="file" size={16} />
                </RequestTile>
              ),
              title: firstLine.text,
              more: t("ask.seeChange"),
            }
          : undefined
      }
      details={
        texts.length > 0 ? (
          <>
            {texts.map((g) => (
              <ProseDiff key={g.rows[0]?.id} label={t("proposals.changeLabel")} lines={g.lines} />
            ))}
            <div className="ac-acts">
              <ProposalsLink agentId={first.agentId} />
            </div>
          </>
        ) : undefined
      }
      body={rowList(groups.flatMap((g) => g.rows))}
      actions={
        waiting && decides ? (
          <>
            <Button
              variant="primary"
              size="sm"
              disabled={decide.isPending || chosen.length === 0}
              loading={decide.isPending && decide.variables?.decision === "accept"}
              onClick={() => run("accept")}
            >
              {all ? t("proposals.acceptAll") : t("proposals.acceptSome", { count: chosen.length })}
            </Button>
            <Button
              size="sm"
              disabled={decide.isPending || chosen.length === 0}
              loading={decide.isPending && decide.variables?.decision === "refuse"}
              onClick={() => run("refuse")}
            >
              {t("proposals.refuse")}
            </Button>
          </>
        ) : undefined
      }
      what={tt(head.key, head.values).replace(/<\/?b>/g, "")}
      locked={decide.isPending}
    />
  );
}

/**
 * An agent's question (`ask_user`): neutral card in the thread with the
 * choices as a list, one a line with its number key, and "Outra resposta" (or
 * "Responder" without choices) opening a field in the card. The field answers this question wherever the card shows (a thread
 * in the panel, a consultation, a channel whose composer posts elsewhere), so
 * it never depends on which composer is on screen.
 */
export function QuestionCard({ question }: { question: AgentQuestion }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const dir = useDirectory(org.id);
  const live = useLiveStore();
  const fresh = useLive((s) => s.questions[question.id]);
  const current = fresh?.status === "open" && question.status !== "open" ? question : (fresh ?? question);
  const [error, setError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const limit = useTextLimit(MAX_MESSAGE_LENGTH, "choices.tooLongFix");
  const tooLong = overLimit(text, limit);
  const reopen = useRef<HTMLButtonElement>(null);
  // Refused because it ended (someone answered, its run stopped): the card closes here, even if no event came.
  const [ended, setEnded] = useState(false);
  const refused = (err: unknown, fallback: "question.failed" | "question.skipFailed") => {
    if ((err as { status?: number }).status !== 409) return setError(t(fallback));
    setText("");
    setEnded(true);
    live.answered({ ...current, status: "answered", answer: null, answeredByUserId: null });
  };
  const answer = useMutation({
    mutationFn: (input: { choice: string } | { text: string }) => api.questions.answer(org.id, question.id, input),
    // Errors are explained on the card.
    meta: { silent: true },
    onMutate: () => setError(null),
    onSuccess: (res, input) =>
      live.answered({ ...res, answer: res.answer ?? ("choice" in input ? input.choice : input.text) }),
    onError: (err) => refused(err, "question.failed"),
  });
  const skip = useMutation({
    mutationFn: () => api.questions.dismiss(org.id, question.id),
    meta: { silent: true },
    onMutate: () => setError(null),
    onSuccess: (res) => live.answered(res),
    onError: (err) => refused(err, "question.skipFailed"),
  });
  const busy = answer.isPending || skip.isPending;
  const agent = dir.anyAgent(question.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const done = current.status === "answered";
  const who = current.answeredByUserId === me.user.id ? null : dir.memberById.get(current.answeredByUserId ?? "")?.name;
  // Answered, or closed with no answer (its run stopped, it expired): the same card, the question still its words,
  // and who answered what, and when, where the choices and the footer were.
  const answerText = current.answer ?? "";
  const how: RequestAnswer | undefined = done
    ? {
        done: current.answer !== null && !current.withdrawn && !current.dismissed,
        text: current.withdrawn ? (
          t("question.withdrawn", agentGrammar(name))
        ) : current.dismissed ? (
          who ? (
            t("question.dismissed", { name: who })
          ) : (
            t("question.dismissedByYou")
          )
        ) : current.answer === null ? (
          t(ended ? "question.alreadyAnswered" : "question.closed")
        ) : who ? (
          <Trans
            i18nKey="question.answered"
            values={{ name: who, answer: answerText }}
            components={{ b: <b /> }}
            {...TYPED_VALUES}
          />
        ) : (
          <Trans
            i18nKey="question.answeredByYou"
            values={{ answer: answerText }}
            components={{ b: <b /> }}
            {...TYPED_VALUES}
          />
        ),
        time: current.answeredAt ? whenAt(t, i18n.language, current.answeredAt) : undefined,
      }
    : undefined;
  // Open: a request card, the choices a list in its body, each with its number key, and "Outra resposta" the list's
  // last line, opening a field to write one. For someone else, it says who it waits for and nothing else.
  const mine = !done && questionWaitsOn(current, me.user.id);
  const choices = current.choices ?? [];
  const send = () => {
    if (text.trim() && !tooLong && !busy) answer.mutate({ text: text.trim() });
  };
  const pick = (choice: string | undefined) => {
    if (choice !== undefined && !busy) answer.mutate({ choice });
  };
  const picking = (choice: string) =>
    answer.isPending && "choice" in answer.variables && answer.variables.choice === choice;
  const errorLine = error ? (
    <p className="rq__error" role="alert">
      {error}
    </p>
  ) : null;
  const field = writing && (
    <div className="rq__field">
      <Textarea
        rows={2}
        autoGrow
        autoFocus
        value={text}
        limit={limit}
        placeholder={t("question.placeholder")}
        aria-label={t("question.placeholder")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
    </div>
  );
  // Calm chat (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04): its words, lettered
  // choices and a ×, and a row that opens the same field here. A message in the chat answers it only when it quotes
  // the card (docs/adr/doug-0152-task-scoped-cards.md): anything else is a new request beside the waiting task.
  if (mine && calmChat(org))
    return (
      <CalmQuestion
        id={question.id}
        agentId={question.agentId}
        runId={question.runId ?? null}
        label={t("question.group", { agent: name })}
        text={current.text}
        choices={choices}
        busy={busy}
        picking={picking}
        onPick={pick}
        skipping={skip.isPending}
        onSkip={() => skip.mutate()}
        onDismiss={() => skip.mutateAsync()}
        error={errorLine}
        write={{
          open: writing,
          field,
          reopen,
          onOpen: () => setWriting(true),
          onSend: send,
          canSend: Boolean(text.trim()) && !tooLong && !busy,
          sending: answer.isPending && "text" in answer.variables,
          onCancel: () => {
            setWriting(false);
            setText("");
            setError(null);
            requestAnimationFrame(() => reopen.current?.focus());
          },
        }}
      />
    );
  return (
    <RequestCard
      id={question.id}
      kind="question"
      agent={agent}
      runId={question.runId ?? null}
      label={t("question.group", { agent: name })}
      mine={mine}
      waitingFor={t("ask.waitingFor", {
        name: dir.memberById.get(current.requestedForUserId ?? "")?.name ?? t("channel.unknownPerson"),
      })}
      lead={current.text}
      answer={how}
      onDismiss={() => skip.mutateAsync()}
      body={
        (mine && choices.length > 0) || (mine && field) || errorLine ? (
          <>
            {mine && choices.length > 0 && (
              <RequestChoices
                choices={choices.map((label) => ({ label, busy: picking(label) }))}
                onPick={(i) => pick(choices[i])}
                disabled={busy}
                other={
                  writing ? undefined : { label: t("ask.otherAnswer"), onClick: () => setWriting(true), ref: reopen }
                }
              />
            )}
            {mine && field}
            {errorLine}
          </>
        ) : undefined
      }
      actions={
        mine &&
        (writing ? (
          <>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={
                !text.trim() || tooLong || skip.isPending || (answer.isPending && !("text" in answer.variables))
              }
              loading={answer.isPending && "text" in answer.variables}
            >
              {t("channel.send")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setWriting(false);
                setText("");
                setError(null);
                // The button leaves with the field: focus goes back to the one that opened it.
                requestAnimationFrame(() => reopen.current?.focus());
              }}
            >
              {t("common.cancel")}
            </Button>
          </>
        ) : choices.length > 1 ? (
          <RequestKeys count={choices.length} />
        ) : choices.length === 0 ? (
          <Button ref={reopen} variant="primary" size="sm" onClick={() => setWriting(true)}>
            {t("question.answer")}
          </Button>
        ) : undefined)
      }
      end={
        mine && (
          <Button variant="ghost" size="sm" disabled={busy} loading={skip.isPending} onClick={() => skip.mutate()}>
            {t("question.skip")}
          </Button>
        )
      }
      what={current.text}
      onSubmit={writing ? send : undefined}
      locked={busy}
    />
  );
}

/** The calm card's own answer in words: the row that opens the field, the field, and its send and cancel. */
type CalmWrite = {
  open: boolean;
  field: ReactNode;
  reopen: RefObject<HTMLButtonElement | null>;
  onOpen: () => void;
  onSend: () => void;
  canSend: boolean;
  sending: boolean;
  onCancel: () => void;
};

/**
 * An open question in calm chat: the question in bold, what it found under it, a × that skips it, the choices as
 * lettered rows (1 to 9, or their letter, pick while the focus is in the card), a last row that opens a field to answer
 * in words on the card itself and, outside the card, that a quote of it in the chat answers it too (a message that
 * doesn't quote it starts a task of its own, docs/adr/doug-0152-task-scoped-cards.md). Registered as a request like
 * `RequestCard`, so the bar brings it back when it leaves the screen.
 */
function CalmQuestion({
  id,
  agentId,
  runId,
  label,
  text,
  choices,
  busy,
  picking,
  onPick,
  skipping,
  onSkip,
  onDismiss,
  error,
  write,
}: {
  id: string;
  agentId: string;
  runId: string | null;
  label: string;
  text: string;
  choices: readonly string[];
  busy: boolean;
  picking: (choice: string) => boolean;
  onPick: (choice: string | undefined) => void;
  skipping: boolean;
  onSkip: () => void;
  /** The dock's ×: the same skip, telling the dock when it fails. */
  onDismiss: AskDismiss;
  error: ReactNode;
  write: CalmWrite;
}) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const { title, body } = questionParts(text);
  useAskRegistration(
    root as RefObject<HTMLElement | null>,
    true,
    { id, kind: "question", agentId, runId, what: text },
    onDismiss,
  );
  useEffect(() => {
    const card = root.current;
    if (!card) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || busy) return;
      const n = choiceKey(e.key);
      if (n < 0 || n >= Math.min(choices.length, CHOICE_KEYS)) return;
      e.preventDefault();
      onPick(choices[n]);
    };
    card.addEventListener("keydown", onKey);
    return () => card.removeEventListener("keydown", onKey);
  }, [busy, choices, onPick]);
  return (
    <div className="q-card-wrap">
      {/* biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset */}
      <div
        ref={root}
        className="q-card"
        role="group"
        aria-label={label}
        data-ask-id={id}
        data-ask-kind="question"
        data-ask-mine=""
      >
        <div className="q-card__head">
          <p className="q-card__title">{inlineWords(title, "qt")}</p>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="close"
            className="q-card__skip"
            aria-label={t("question.skip")}
            title={t("question.skip")}
            disabled={busy}
            loading={skipping}
            onClick={onSkip}
          />
        </div>
        {body && <p className="q-card__body">{inlineWords(body, "qb")}</p>}
        {choices.length > 0 && (
          <ul className="q-card__choices">
            {choices.map((choice, i) => (
              <li key={choice}>
                <button
                  type="button"
                  className="q-card__choice"
                  data-choice=""
                  disabled={busy}
                  aria-busy={picking(choice) || undefined}
                  onClick={() => onPick(choice)}
                >
                  <span className="q-card__letter" aria-hidden="true">
                    {choiceLetter(i)}
                  </span>
                  <span className="q-card__choice-text">{choice}</span>
                  {picking(choice) && <Spinner size={14} />}
                </button>
              </li>
            ))}
          </ul>
        )}
        {write.open ? (
          <form
            className="q-card__write"
            onSubmit={(e) => {
              e.preventDefault();
              write.onSend();
            }}
          >
            {write.field}
            <div className="q-card__write-actions">
              <Button type="submit" variant="primary" size="sm" disabled={!write.canSend} loading={write.sending}>
                {t("channel.send")}
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={write.onCancel}>
                {t("common.cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <button
            ref={write.reopen}
            type="button"
            className="q-card__choice q-card__other"
            data-write=""
            disabled={busy}
            onClick={write.onOpen}
          >
            <span className="q-card__letter" aria-hidden="true">
              <Icon name="reply" size={14} />
            </span>
            <span className="q-card__choice-text">{t(choices.length > 0 ? "ask.otherAnswer" : "question.answer")}</span>
          </button>
        )}
        {error}
      </div>
      <p className="q-card__hint">{t("question.answerHere")}</p>
    </div>
  );
}

/**
 * An agent asks for a secret for its computer (`request_secret`, ADR 0027).
 * Only the person asked sees the field; the value is sealed here, in the
 * browser, to the key the computer made, so it never reaches our server, the
 * chat or the agent. Everyone else sees who was asked.
 */
export function SecretCard({
  request,
  runId = null,
}: {
  request: SecretRequest;
  /** The run that asked (its message's). */
  runId?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const live = useLiveStore();
  const current = latestSecret(
    useLive((s) => s.secrets[request.id]),
    request,
  );
  const navigate = useNavigate();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  // "Save to the Vault" (ADR 0144): a site's password or a variable, saved after it went to the computer.
  const [keep, setKeep] = useState(true);
  // How the save went: saved, failed (Retry while the value is kept), or dropped (failed, and the value is gone).
  const [vaultSave, setVaultSave] = useState<"saved" | "failed" | "dropped" | null>(null);
  const store = useSaveSecretToVault(org.id);
  // A save that failed keeps what it sent, for Retry, while the card is on screen and for two minutes at most. The
  // mutations themselves forget the typed value as soon as they end (`reset`, `gcTime: 0`).
  const retryable = useRef<SecretToVaultInput | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      retryable.current = null;
      clearTimeout(retryTimer.current);
    },
    [],
  );
  const codeDigits = current.codeDigits ?? null;
  const agent = dir.anyAgent(request.agentId);
  const agentName = agent?.name ?? t("channel.unknownAgent");
  const mine = current.requestedForUserId === me.user.id;
  const person = dir.memberById.get(current.requestedForUserId)?.name ?? t("channel.unknownPerson");
  // Past its deadline it closes as expired, even before the server's event says so.
  const expired = useExpired(current.status === "pending" ? current.expiresAt : null);
  const pending = current.status === "pending" && !expired;
  // It ended (an event, its deadline, a refusal): what was typed goes with the field.
  useEffect(() => {
    if (!pending) setValue("");
  }, [pending]);
  // Refused: the computer can't take it now and the card goes on, or the request ended and the card says how.
  const failed = async (err: unknown) => {
    const away = secretRefusalKey(err);
    if (away) return setError(t(away, { agent: agentName, time: formatTime(i18n.language, current.expiresAt) }));
    if ((err as { status?: number }).status !== 409) return setError(t("secret.failed"));
    const fresh = await api.secrets.get(org.id, current.id).catch(() => null);
    const closed = secretClosedBy(err, current, fresh);
    if (closed) return live.secretAnswered(closed);
    if (fresh) live.secretAnswered(fresh);
    setError(t(fresh ? "secret.changed" : "secret.failed"));
  };
  // The newer card, when this conversation shows it; else where it is.
  const showNewer = async () => {
    const id = current.supersededBy;
    if (!id) return;
    if (document.querySelector(`[data-ask-id="${id}"]`)) return showRequest(document.body, id, true);
    const newer = await api.secrets.get(org.id, id).catch(() => null);
    if (newer?.messageId) {
      await navigate({ href: messagePath(org.id, { ...newer, id: newer.messageId }) });
    }
  };
  const forgetRetry = () => {
    retryable.current = null;
    clearTimeout(retryTimer.current);
  };
  const markVaultSaveFailed = (input: SecretToVaultInput) => {
    if (!retryable.current) {
      retryable.current = input;
      retryTimer.current = setTimeout(() => {
        forgetRetry();
        setVaultSave((v) => (v === "failed" ? "dropped" : v));
      }, VAULT_RETRY_MS);
    }
    setVaultSave("failed");
    toast.show(t("vault.card.notSaved"), "warning", { label: t("common.retry"), run: retrySave });
  };
  // Delivered but not saved: the value went where it was asked, so the toast says only the Vault failed, and retries.
  function saveToVault(input: SecretToVaultInput) {
    store.mutate(
      { ...input, requestId: current.id },
      {
        onSuccess: () => {
          forgetRetry();
          setVaultSave("saved");
        },
        onError: () => markVaultSaveFailed(input),
        onSettled: () => store.reset(),
      },
    );
  }
  function retrySave() {
    if (retryable.current) saveToVault(retryable.current);
  }
  const deliver = useMutation({
    meta: { silent: true },
    gcTime: 0,
    mutationFn: async ({ text, keep: save }: { text: string; keep: boolean }) => {
      if (!current.publicKey) throw Object.assign(new Error("closed"), { status: 409 });
      const aad = secretAad({ requestId: current.id, orgId: org.id, name: current.name, target: current.target });
      const vault = save ? vaultSaveInput(current, text) : undefined;
      return api.secrets.deliver(org.id, current.id, await sealSecret(current.publicKey, text, aad), vault);
    },
    onMutate: () => setError(null),
    onSuccess: (res, { text, keep: save }) => {
      setValue("");
      live.secretAnswered(res);
      if (!save) return;
      if (res.vaultSaved === true) {
        forgetRetry();
        setVaultSave("saved");
        void qc.invalidateQueries({ queryKey: keys.vault(org.id) });
      } else if (res.vaultSaved === false) {
        markVaultSaveFailed(vaultSaveInput(current, text));
      } else {
        saveToVault(vaultSaveInput(current, text));
      }
    },
    onError: failed,
  });
  const decline = useMutation({
    meta: { silent: true },
    mutationFn: () => api.secrets.decline(org.id, current.id),
    onMutate: () => setError(null),
    onSuccess: (res) => live.secretAnswered(res),
    onError: failed,
  });
  const savable = mine && savesToVault(current);
  const submit = () => {
    const problem = secretValueProblem(value);
    if (problem) return setError(t(problem));
    if (codeDigits && value.length !== codeDigits) return setError(t("vault.card.codeShort", { count: codeDigits }));
    // Sent (or refused): the typed value leaves the mutation at once.
    deliver.mutate({ text: value, keep: savable && keep }, { onSettled: () => deliver.reset() });
  };
  const label = secretLabel(t, current, agentName);
  // A request card; only the person asked gets the field (the whole card is its form). Closed, the same card: how it
  // ended and when where the field and the buttons were, never its value.
  const ended = secretEndedAt(current);
  const how: RequestAnswer | undefined = pending
    ? undefined
    : {
        done: current.status === "delivered",
        refused: current.status === "declined",
        text: (
          <>
            {secretOutcome(t, current, mine, person, agentName)}
            {(vaultSave === "saved" || current.vaultSaved === true) && ` · ${t("vault.card.saved")}`}
          </>
        ),
        time: ended ? whenAt(t, i18n.language, ended) : undefined,
        action: current.supersededBy ? (
          <Button size="sm" variant="ghost" onClick={() => void showNewer()}>
            {t("secret.seeNewer")}
          </Button>
        ) : undefined,
      };
  const host = hostOf(current.site);
  return (
    <>
      <RequestCard
        id={current.id}
        kind="secret"
        agent={agent}
        runId={runId}
        label={t("secret.group", { agent: agentName })}
        mine={mine}
        waitingFor={t("ask.waitingFor", { name: person })}
        answer={how}
        // The agent's words while it's asked; closed, the card keeps what it was and how it ended.
        lead={pending ? secretPurpose(current) : undefined}
        // What it is, and where it's typed only when that's a place the person knows (a site, a file): nothing about
        // how it travels or that it's encrypted (ADR 0273).
        // The site's mark at the text's size before where it's typed; no icon beside the title.
        heading={{
          mark: host ? <SiteIcon host={host} /> : undefined,
          title: label,
          where:
            [
              host,
              current.target.kind === "file" ? current.target.path : null,
              current.username ? t("secret.accountShort", { username: current.username }) : null,
            ]
              .filter(Boolean)
              .join(" · ") || undefined,
        }}
        body={
          mine && pending ? (
            <>
              <div className="rq__field">
                {codeDigits ? (
                  // A verification code (ADR 0144): one box per digit, typed by the agent's browser, never saved.
                  <CodeInput
                    length={codeDigits}
                    value={value}
                    onChange={setValue}
                    label={label}
                    boxLabel={(n, total) => t("vault.card.codeBox", { n, total })}
                    invalid={Boolean(error)}
                    disabled={deliver.isPending}
                  />
                ) : (
                  <Input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={value}
                    placeholder={t("secret.placeholder")}
                    aria-label={label}
                    invalid={Boolean(error)}
                    onChange={(e) => setValue(e.target.value)}
                    data-1p-ignore
                  />
                )}
              </div>
              {error && (
                <p className="rq__error" role="alert">
                  {error}
                </p>
              )}
              {savable && (
                <VaultSaveLine
                  request={current}
                  checked={keep}
                  onCheckedChange={setKeep}
                  disabled={deliver.isPending}
                />
              )}
            </>
          ) : undefined
        }
        actions={
          mine && pending ? (
            <>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={deliver.isPending}
                disabled={decline.isPending}
              >
                {t("secret.send")}
              </Button>
              <Button
                type="button"
                size="sm"
                loading={decline.isPending}
                disabled={deliver.isPending}
                onClick={() => decline.mutate()}
              >
                {t("secret.decline")}
              </Button>
            </>
          ) : undefined
        }
        what={label}
        onSubmit={mine && pending ? submit : undefined}
        locked={deliver.isPending || decline.isPending}
      />
      {(vaultSave === "failed" || vaultSave === "dropped") && (
        <div className="vlt-save__failed">
          <p className="rq__note ac-iconline">
            <Icon name="alert" size={14} />
            <span>{t("vault.card.notSaved")}</span>
          </p>
          {vaultSave === "failed" && (
            <Button size="sm" variant="ghost" loading={store.isPending} onClick={retrySave}>
              {t("common.retry")}
            </Button>
          )}
        </div>
      )}
      {!pending && error && (
        <p className="rq__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
