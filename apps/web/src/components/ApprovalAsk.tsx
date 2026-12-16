import { type Agent, type Approval, type Member, useApprovalsDeciding } from "@talos/client";
import {
  approvalLine,
  approvalRuns,
  approveAllScope,
  approveAlwaysAlso,
  approveAlwaysOn,
  itemOwnWords,
  type LinePlace,
  runKeys,
} from "@talos/client/lib/approval-card";
import { editableOf, useApprovalDraft } from "@talos/client/lib/approval-draft";
import { aheadPhase, approvalEndedAt } from "@talos/client/lib/approval-kind";
import { approvalLead, approvalLeadRest, CODE_APPROVAL_TOOLS } from "@talos/client/lib/approval-lead";
import { approvalOriginShort, approvalWords } from "@talos/client/lib/approval-origin";
import {
  type ApprovalWarning,
  approvalChange,
  approvalDetail,
  approvalPlace,
  approvalWarning,
  whereOnCard,
} from "@talos/client/lib/approval-review";
import {
  aheadEndLine,
  approvalAskLine,
  approvalGroupWaitsFor,
  approvalLetter,
  approvalLetterTo,
  approvalReason,
  approvalTitle,
  approvalWaitsFor,
  decisionOutcome,
  publicationFacts,
  requesterDecidesLine,
} from "@talos/client/lib/approval-words";
import { changesWhenAsks } from "@talos/client/lib/approvals-level";
import { daysBetween, formatTime, nextLabel, whenAt } from "@talos/client/lib/format";
import { postDraftsOf } from "@talos/client/lib/post-drafts";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import { Button, cx, DougApprove, type IconName } from "@talos/ui";
import { importantApproval } from "@talos/ui/motion/micro";
import type { TFunction } from "i18next";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApprovalDraftBlock, draftLine, MailWords } from "@/components/ApprovalDraft";
import { AheadLine, ApproveAlways, CancelAhead } from "@/components/ApprovalItem";
import { DraftSteps, draftSteps } from "@/components/ApprovalSteps";
import { WhenAsksLink } from "@/components/ApprovalsLevelDialog";
import { hasOwnMark } from "@/components/connector-icon";
import { useOrg } from "@/components/org-context";
import { PostDraftsAsk } from "@/components/PostDraftCards";
import { inlineWords, Markdown } from "@/lib/markdown";
import {
  ApproveAll,
  ApproveButton,
  approveAllPartial,
  ConnectorMark,
  ExactAction,
  RefuseBox,
  useApprovalVia,
} from "@/pages/approvals-helpers";
import { type RequestAnswer, RequestCard, useExpired } from "./RequestCard";

/** The warning line's icon, by what it warns of. */
const WARNING_ICON: Record<ApprovalWarning, IconName> = {
  production: "alert",
  leaves: "external",
  noUndo: "alert",
  revert: "undo",
  unsent: "mail",
};

/**
 * What a request will do, at a glance (ADR 0273): the action with its object, where it acts (the repository and the
 * service, or the mailbox an email goes from), the one warning worth saying, and the text it will write.
 */
export function useApprovalGlance(approval: Approval) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const via = useApprovalVia(approval);
  const title = approvalTitle(t, approval);
  const where = approval.email
    ? t("approval.from", { mailbox: approval.email.from || approval.email.mailbox })
    : [approvalPlace(approval), via.kind === "connector" ? via.name : null].filter(Boolean).join(" · ") || undefined;
  // On the card, where it acts only for a connector and only what the title doesn't say (`whereOnCard`): its mark at the
  // text's size before the place, else its name in the words. The app's own tools and a mailbox: nothing.
  const card = approval.email
    ? { card: null, marked: false }
    : whereOnCard(approvalPlace(approval), title, {
        kind: via.kind === "connector" ? "connector" : via.kind === "mail" ? "mail" : "builtin",
        name: via.name,
        logo: hasOwnMark(via.def, via.image),
      });
  const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const found = approvalWarning(approval);
  const warning = found
    ? {
        text: tt(
          `approval.warning.${found.warning === "leaves" && isPersonal(org) ? "leavesPersonal" : found.warning}`,
        ),
        icon: WARNING_ICON[found.warning],
        tone: found.tone,
      }
    : undefined;
  return { title, where, card, warning, change: approvalChange(approval) };
}

/** The text a request will write, as the conversation draws it, under what it is ("New description"). */
export function ApprovalChange({ change }: { change: NonNullable<ReturnType<typeof approvalChange>> }) {
  const { t } = useTranslation();
  const tt = t as unknown as (key: string) => string;
  return (
    <div className="rq-change">
      <span className="rq-change__label">{tt(`approval.change.${change.kind}`)}</span>
      <Markdown source={change.text} variant="message" excerpt />
    </div>
  );
}

/** What a request's card is called for a screen reader, by where it stands ("Pedido de autorização", "Pedido aprovado"…). */
function approvalGroupKey(approval: Approval, pending: boolean) {
  return pending
    ? "approval.group"
    : approval.status === "approved"
      ? "approval.groupDone"
      : approval.status === "expired"
        ? "approval.groupExpired"
        : approval.status === "canceled"
          ? "approval.groupCanceled"
          : "approval.groupRefused";
}

/**
 * An approval in the conversation (ADR 0273): what it will do with its object as the title, where it acts under it,
 * the agent's why, the one warning worth saying, the text it will write edge to edge, and Approve / Refuse directly
 * under it, with "Ver tudo" / "Ver detalhes" opening its values and where it came from. Who can't decide sees who it
 * waits for where the buttons would be. Decided, expired or canceled, the card folds to its title and how it ended.
 */
export function ApprovalAsk(props: Parameters<typeof OneApprovalAsk>[0]) {
  // A post or a direct message drafted on a social network is drawn as the post it will be (doug-0140).
  const drafts = postDraftsOf([props.approval]);
  if (drafts && !props.summary && !props.reviewAction) return <PostDraftsAsk items={drafts} agent={props.agent} />;
  return <OneApprovalAsk {...props} />;
}

function OneApprovalAsk({
  approval: row,
  agent,
  members,
  who,
  tail,
  reviewAction,
  summary = false,
  headless = false,
  peek = true,
}: {
  approval: Approval;
  agent: Agent | undefined;
  members: Map<string, Member>;
  /** Who asks, before the kind (Notificações: the card stands away from its conversation). */
  who?: ReactNode;
  /** After the fuse at the footer's end (the notifications' Remind me later and Done). */
  tail?: ReactNode;
  /** Inbox only. The full decision, editing and rule controls live in Review. */
  reviewAction?: ReactNode;
  /** One of a summary's cards: the line over them says what they are, so it has no header and no asking line. */
  summary?: boolean;
  /** Inside the conversation card's "Ver antes": the dialog's title says what it is, so no header. */
  headless?: boolean;
  peek?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const deciding = useApprovalsDeciding(org.id, [row.id]);
  // Past its deadline it has expired, even before the server's event says so.
  const expired = useExpired(row.status === "pending" ? row.expiresAt : null);
  const approval: Approval = expired && row.status === "pending" ? { ...row, status: "expired" } : row;
  const pending = approval.status === "pending";
  // The Doug stands on a card that was waiting when it showed: he watches its buttons, smiles when it's approved
  // (docs/adr/doug-0060-animations.md, addendum 2026-11-30). A card already decided shows nobody.
  const [doug] = useState(pending);
  const dougDecided = pending ? "waiting" : approval.status === "approved" ? "approved" : "other";
  const [refusing, setRefusing] = useState(false);
  const origin = approvalOriginShort(approval);
  const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const owner = members.get(approval.ownerUserId ?? agent?.ownerUserId ?? "");
  const waits = approvalWaitsFor(approval, owner?.name);
  const requester = requesterDecidesLine(t, approval);
  const glance = useApprovalGlance(approval);
  const why = approvalReason(t, approval) ?? approvalLeadRest(approval, glance.title, approvalWords(approval));
  const email = approval.email;
  const letter = approvalLetter(approval);
  // An outbound message its reader may edit shows its words, with "Editar" under them.
  const editable = editableOf(approval);
  const editing = Boolean(useApprovalDraft(approval.id) && editable && !reviewAction);
  const previewed = Boolean(email || letter || editable);
  // Waiting, the card shows what will change; decided, only what it was and how it ended, the rest behind "Ver …".
  const preview = !pending ? undefined : previewed ? (
    reviewAction ? (
      <ApprovalPreview approval={approval} />
    ) : (
      <ApprovalDraftBlock approval={approval} read={<ApprovalPreview approval={approval} />} />
    )
  ) : glance.change ? (
    <ApprovalChange change={glance.change} />
  ) : undefined;
  return (
    <RequestCard
      peek={
        doug && peek ? <DougApprove decided={dougDecided} celebrate={importantApproval(approval.tool)} /> : undefined
      }
      id={approval.id}
      kind="approval"
      agent={agent}
      runId={approval.runId}
      who={who}
      label={t(approvalGroupKey(approval, pending))}
      mine={approval.canDecide}
      waitingFor={waits ? t("ask.waitingFor", { name: waits }) : t("approval.waitingAdmin")}
      answer={pending ? undefined : approvalAnswer(t, i18n.language, approval, me.user.id, members)}
      // No kind line: the title says what it asks.
      kindless
      heading={{
        title: glance.title,
        where: publicationFacts(approval, i18n.language).line || glance.card.card || undefined,
        mark: glance.card.marked ? <ConnectorMark approval={approval} /> : undefined,
      }}
      // The agent's why under what it will do; a card with no why of its own says nothing generic there.
      lead={pending && !summary ? (why ?? undefined) : undefined}
      warning={pending ? glance.warning : undefined}
      headless={summary || headless}
      preview={preview}
      // While it is edited the fields are the message: "Ver …" would show the words they replace.
      more={
        editing
          ? undefined
          : email
            ? t("approval.seeEmail")
            : pending && (editable || glance.change)
              ? t("approval.seeAll")
              : t("approval.seeDetails")
      }
      details={
        editing ? undefined : (
          <>
            {!editable && glance.change && <ApprovalChange change={glance.change} />}
            <ExactAction approval={approval} without={glance.change?.key} />
            {origin && <p className="rq__origin">{tt(origin.key, origin.values)}</p>}
            {requester && <p className="rq__origin">{requester}</p>}
          </>
        )
      }
      body={<AheadLine approval={approval} className="ap-ask__ahead" />}
      actions={
        !pending || !approval.canDecide
          ? undefined
          : (reviewAction ??
            (refusing ? (
              <RefuseBox approval={approval} agent={agent} onCancel={() => setRefusing(false)} />
            ) : (
              <>
                <ApproveButton approval={approval} />
                <Button size="sm" onClick={() => setRefusing(true)}>
                  {t("approval.refuse")}
                </Button>
                <ApproveAlways approval={approval} agent={agent} />
              </>
            )))
      }
      // No countdown (ADR 0273): when it runs out shows in its details and on the card once it has.
      end={tail}
      under={
        !reviewAction && !refusing && agent && changesWhenAsks(agent, approval) ? (
          <WhenAsksLink approval={approval} agent={agent} />
        ) : undefined
      }
      // Where it is said in one line (the dock, the bar), what it is in plain words: the agent's own first sentence of
      // why ("Pausar o anúncio c02 do Claude Edita"), the tool's title only when the agent wrote none.
      what={approvalLead(approval)?.title ?? glance.title}
      locked={deciding}
    />
  );
}

/**
 * How a request ended, for its folded card: who decided ("Approved by you", "Refused by Ana, covering for Bia") in that
 * state's color, when (the card's one time then; an expired one by its deadline, `approvalEndedAt`), when one approved
 * ahead runs or ran and the reason under it, and Cancel while that can still be withdrawn.
 */
function approvalAnswer(
  t: TFunction,
  locale: string,
  approval: Approval,
  meId: string,
  members: Map<string, Member>,
): RequestAnswer {
  const ahead = aheadPhase(approval);
  const ended = approvalEndedAt(approval);
  const lines = endNotes(t, locale, approval);
  return {
    done: approval.status === "approved",
    refused: approval.status === "refused",
    text: decisionOutcome(t, approval, meId, (id) => members.get(id)?.name),
    time: ended ? endedWords(t, locale, approval, ended) : undefined,
    note: lines.length > 0 ? lines.map((l) => <p key={l}>{l}</p>) : undefined,
    action: ahead === "scheduled" && approval.canCancel ? <CancelAhead id={approval.id} /> : undefined,
  };
}

/** What a decided request says under how it ended: when an approved-ahead one runs or ran, and the refusal's reason. */
function endNotes(t: TFunction, locale: string, approval: Approval): string[] {
  const ahead = aheadPhase(approval);
  return [
    ahead === "scheduled" && approval.runAt
      ? t("approval.ahead.scheduled", { when: nextLabel(locale, approval.runAt) })
      : ahead === "ran" && approval.executedAt
        ? t("approval.ahead.ran", { when: whenAt(t, locale, approval.executedAt) })
        : aheadEndLine(t, approval),
    approval.reason ? t("approval.reasonLine", { reason: approval.reason }) : null,
  ].filter((l): l is string => Boolean(l));
}

/**
 * When a request ended, as its card says it: the clock on the day it was asked (the conversation's day says that day),
 * else with its day ("ontem 10:30", "12 out").
 */
const endedWords = (t: TFunction, locale: string, approval: Approval, ended: string) =>
  daysBetween(ended, new Date(approval.createdAt)) === 0 ? formatTime(locale, ended) : whenAt(t, locale, ended);

/**
 * What an approval will do, drawn as an attachment's cover: an email as it will go out (its subject, to whom, its
 * words), or the words of a message its reader may edit. Anything else: an action's values stay on its line (their
 * names are the tool's own, often English), the whole call under "Ver detalhes".
 */
function ApprovalPreview({ approval }: { approval: Approval }) {
  const { t } = useTranslation();
  const email = approval.email;
  const letter = approvalLetter(approval);
  if (letter) {
    return (
      <div className="rq-mail">
        {letter.subject && <b className="rq-mail__subject">{letter.subject}</b>}
        {approvalLetterTo(t, letter) && <span className="rq-mail__to">{approvalLetterTo(t, letter)}</span>}
        <MailWords text={letter.body} />
      </div>
    );
  }
  if (!email) {
    const editable = editableOf(approval);
    if (!editable) return null;
    const phone = typeof approval.params.phone === "string" ? approval.params.phone.trim() : "";
    return (
      <div className="rq-mail">
        {editable.subject?.value && <b className="rq-mail__subject">{editable.subject.value}</b>}
        {phone && <span className="rq-mail__to">{t("approval.email.toList", { to: phone })}</span>}
        <MailWords text={editable.body.value} />
      </div>
    );
  }
  return (
    <div className="rq-mail">
      <b className="rq-mail__subject">{email.subject || t("approval.email.noSubject")}</b>
      <span className="rq-mail__to">{email.to.join(", ")}</span>
      {email.body && <MailWords text={email.body} />}
    </div>
  );
}

/** "3 pedidos de Ada para Executar sql": a run of requests, said as one. */
const runHead = (t: TFunction, run: Approval[], agent: Agent | undefined) =>
  t("approval.run.head", {
    count: run.length,
    name: agent?.name ?? t("channel.unknownAgent"),
    what: run[0] ? approvalTitle(t, run[0]) : "",
  });

/**
 * Several requests of one agent in one conversation, on one card (the server joins them: `openApprovalCard`).
 * Waiting requests of one kind in a row fold into one run (`approvalRuns`) with "Aprovar todos" and "Ver cada um";
 * a card that is one run is that run, its buttons in the footer. Otherwise each item (or run) is one row: its values
 * and its own buttons at the row's right end, decided ones folded into the list with how they ended, and "Aprovar tudo" /
 * "Agora não para todos" over the ones listed now in the footer, with the earliest deadline's fuse. Someone who may
 * decide only some reads that "Aprovar tudo" covers only those. With every request decided it is the same card, each
 * row saying how it ended, and no footer.
 */
export function ApprovalGroupAsk(props: Parameters<typeof GroupApprovalAsk>[0]) {
  // Posts and direct messages drafted on a social network: drawn side by side as the posts they will be (doug-0140).
  const drafts = postDraftsOf(props.items);
  if (drafts) return <PostDraftsAsk items={drafts} agent={props.agent} />;
  return <GroupApprovalAsk {...props} />;
}

function GroupApprovalAsk({
  items,
  agent,
  members,
  who,
  tail,
}: {
  items: Approval[];
  agent: Agent | undefined;
  members: Map<string, Member>;
  /** Who asks, before the kind (Notificações: the card stands away from its conversation). */
  who?: ReactNode;
  /** After the fuse at the footer's end (the notifications' Remind me later and Done). */
  tail?: ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const deciding = useApprovalsDeciding(
    org.id,
    items.map((a) => a.id),
  );
  // Which runs are unfolded, by `runKeys`: one stays open while its requests are decided, the card reshaping or not.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  // Several messages to read before they go are read one at a time (`DraftSteps`); once a card steps, it keeps
  // stepping while one of them waits.
  const [stepped, setStepped] = useState(false);
  const first = items[0];
  if (!first) return null;
  const waiting = items.filter((a) => a.status === "pending");
  const decider = waiting.find((a) => a.canDecide);
  const mine = Boolean(decider);
  const owner = members.get(first.ownerUserId ?? agent?.ownerUserId ?? "");
  const waits = approvalGroupWaitsFor(items, owner?.name);
  const leadItem = waiting[0] ?? first;
  const why = approvalWords(leadItem);
  const always = approveAlwaysOn(items);
  const partial = approveAllPartial(t, items, waits);
  const runs = approvalRuns(items);
  const line = approvalLine(items);
  // One time on the card: while anything waits, when it was asked (its top line); once every request ended with a time
  // of its own, each says it and the asked time leaves.
  const dated = waiting.length === 0 && items.every((a) => approvalEndedAt(a));
  const [only] = runs;
  const one = runs.length === 1 && only && only.length > 1 ? only : null;
  const steps = draftSteps(items, stepped);
  if (steps && !stepped) setStepped(true);
  const folded = steps ? null : one;
  // The message shown has its own action label: the card's says it takes them all.
  const holdAll = steps ? t("approval.draft.slideAll") : undefined;
  const keys = runKeys(runs);
  const isOpen = (key = "") => opened.has(key);
  const setOpen = (key = "", open: boolean) =>
    setOpened((o) => {
      const next = new Set(o);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  const item = (a: Approval, inRun: boolean) => (
    <GroupItem
      key={a.id}
      approval={a}
      lead={leadItem}
      always={!inRun && always.has(a.id)}
      also={approveAlwaysAlso(items, a)}
      place={line.get(a.id)}
      dated={dated}
      agent={agent}
      members={members}
    />
  );
  /** The card's rows, its folded runs included: of every request, or of those around the stepped ones. */
  const rows = (part: Approval[]) => {
    const partRuns = approvalRuns(part);
    const partKeys = runKeys(partRuns);
    return partRuns.map((run, i) =>
      run.length > 1 && run[0] ? (
        <RunItem
          key={partKeys[i]}
          run={run}
          items={items}
          always={always}
          agent={agent}
          open={isOpen(partKeys[i])}
          onOpenChange={(open) => setOpen(partKeys[i], open)}
        >
          {run.map((a) => item(a, true))}
        </RunItem>
      ) : (
        run[0] && item(run[0], false)
      ),
    );
  };
  return (
    <RequestCard
      id={first.id}
      kind="approval"
      agent={agent}
      runId={first.runId}
      who={who}
      label={t("approval.group")}
      mine={mine}
      ended={dated ? "dated" : waiting.length === 0}
      // No kind line: each request's title says what it asks.
      kindless
      waitingFor={waits ? t("ask.waitingFor", { name: waits }) : t("approval.waitingAdmin")}
      lead={why ?? approvalAskLine(t, mine, waiting.length || items.length)}
      object={folded ? { title: runHead(t, folded, agent), more: t("approval.run.show") } : undefined}
      open={folded ? isOpen(keys[0]) : undefined}
      onOpenChange={folded ? (open) => setOpen(keys[0], open) : undefined}
      body={
        <>
          {folded ? (
            isOpen(keys[0]) && <ul className="rq__items">{folded.map((a) => item(a, true))}</ul>
          ) : steps ? (
            <ul className="rq__items">
              {rows(steps.before)}
              <DraftSteps drafts={steps.drafts}>{(a) => item(a, one !== null)}</DraftSteps>
              {rows(steps.after)}
            </ul>
          ) : (
            <ul className="rq__items">{rows(items)}</ul>
          )}
          {partial && <p className="rq__note">{partial}</p>}
        </>
      }
      actions={
        one ? (
          <RunActions run={one} items={items} always={always} agent={agent} holdLabel={holdAll} />
        ) : approveAllScope(items).ids.length > 1 ? (
          <ApproveAll items={items} holdLabel={holdAll} />
        ) : undefined
      }
      // No countdown (ADR 0273).
      end={tail}
      under={
        decider && agent && changesWhenAsks(agent, decider) ? (
          <WhenAsksLink approval={decider} agent={agent} />
        ) : undefined
      }
      what={one ? runHead(t, one, agent) : approvalAskLine(t, mine, waiting.length)}
      locked={deciding}
    />
  );
}

/** A run's decision: "Aprovar todos", "Aprovar sempre" where its kind offers it, "Agora não para todos". */
function RunActions({
  run,
  items,
  always,
  agent,
  holdLabel,
}: {
  run: Approval[];
  items: Approval[];
  always: Set<string>;
  agent: Agent | undefined;
  holdLabel?: string;
}) {
  const { t } = useTranslation();
  const lead = run.find((a) => always.has(a.id) && a.canDecide);
  return (
    <ApproveAll items={run} label={t("approval.run.approve")} holdLabel={holdLabel}>
      {lead && <ApproveAlways approval={lead} agent={agent} also={approveAlwaysAlso(items, lead)} />}
    </ApproveAll>
  );
}

/** A run among other requests on a card: said as one, its buttons under it, "Ver cada um" unfolding its requests. */
function RunItem({
  run,
  items,
  always,
  agent,
  open,
  onOpenChange,
  children,
}: {
  run: Approval[];
  items: Approval[];
  always: Set<string>;
  agent: Agent | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const first = run[0];
  if (!first) return null;
  return (
    <li className="rq__item rq__run ac-actline" data-status="pending">
      <div className="rq__well">
        <span className="rq__wt">
          <b>{runHead(t, run, agent)}</b>
          <button type="button" className="rq__more" aria-expanded={open} onClick={() => onOpenChange(!open)}>
            {t("approval.run.show")}
          </button>
        </span>
      </div>
      <div className="rq__item-acts">
        <RunActions run={run} items={items} always={always} agent={agent} />
      </div>
      {open && <ul className="rq__items">{children}</ul>}
    </li>
  );
}

/**
 * One request on a shared card, one row: its title, then where it acts in words (`approvalDetail`: a connector's place
 * after its mark at the text's size, else its service's name; never the values it runs with, which "Ver detalhes" shows),
 * its own why and origin where they differ from the card's lead, "Ver detalhes" under them, and its own decision at the
 * row's right end while it waits ("Aprovar sempre" on the first of its kind). Decided, it folds to its title and how it
 * ended in that state's color, with when once the card is `dated`.
 */
function GroupItem({
  approval,
  lead,
  always,
  also,
  place,
  dated,
  agent,
  members,
}: {
  approval: Approval;
  lead: Approval;
  always: boolean;
  also: string[];
  /** Where it stands on the card: an approved one runs after what the agent asked before it (`approvalLine`). */
  place: LinePlace | undefined;
  /** Every request on the card ended with a time of its own: each says it (the card's one time then). */
  dated: boolean;
  agent: Agent | undefined;
  members: Map<string, Member>;
}) {
  const { t, i18n } = useTranslation();
  const { me } = useOrg();
  const [refusing, setRefusing] = useState(false);
  const [open, setOpen] = useState(false);
  const email = approval.email;
  const editable = editableOf(approval);
  const via = useApprovalVia(approval);
  const title = approvalTitle(t, approval);
  // An editable message's words are drawn under the row: its line keeps only what they don't say.
  const detail = editable
    ? draftLine(t, i18n.language, approval) || undefined
    : CODE_APPROVAL_TOOLS.has(approval.tool)
      ? undefined
      : approvalDetail(approval, { title, service: via.name }) || undefined;
  // A connector's mark at the text's size before where it acts, when it has one of its own (else its name says it).
  const marked = via.kind === "connector" && hasOwnMark(via.def, via.image) && Boolean(detail);
  const pending = approval.status === "pending";
  const own = itemOwnWords(approval, lead);
  const ownWhy = own.why ? approvalLeadRest({ why: own.why }, title, own.why) : null;
  const ahead = aheadPhase(approval);
  const runAt = approval.runAt ? nextLabel(i18n.language, approval.runAt) : "";
  const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const editing = Boolean(useApprovalDraft(approval.id) && editable);
  const letter = editable ? null : approvalLetter(approval);
  if (!pending) {
    const ended = dated ? approvalEndedAt(approval) : null;
    // Replaced by the agent's newer request for the same action, on the card under it: quiet, nothing to do about it.
    const replaced = approval.status === "canceled" && Boolean(approval.supersededById);
    // As the card of one says it, unless something before it holds it (that line says why).
    const notes = replaced || place?.waitsOn ? [] : endNotes(t, i18n.language, approval);
    return (
      <li
        className={cx("rq__item rq__item--done ac-actline", replaced && "rq__item--replaced")}
        data-status={approval.status}
      >
        <div className="rq__well">
          <span className="rq__wt">
            <b>{title}</b>
          </span>
        </div>
        <div
          className="rq__result"
          data-tone={approval.status === "approved" ? "ok" : approval.status === "refused" ? "danger" : undefined}
        >
          <p className="rq__result-line">
            <span className="rq-done__mark" data-done={approval.status === "approved" || undefined} aria-hidden="true">
              <span />
            </span>
            <span>
              {decisionOutcome(t, approval, me.user.id, (id) => members.get(id)?.name)}
              {ended && (
                <>
                  {" · "}
                  <span className="rq__result-time">{endedWords(t, i18n.language, approval, ended)}</span>
                </>
              )}
              {!replaced && place?.waitsOn
                ? ` · ${t("approval.line.after", {
                    // With its place on the card: two requests of one kind ("Criar issue") tell apart by it.
                    title: `${approvalTitle(t, place.waitsOn)} (${t("approvals.position", { n: place.waitsOnAt, total: place.count })})`,
                  })}`
                : !replaced && approval.result?.notRunAfter
                  ? ` · ${t("approval.line.notRun")}`
                  : null}
            </span>
          </p>
          {notes.length > 0 && (
            <div className="rq__result-note">
              {notes.map((l) => (
                <p key={l}>{l}</p>
              ))}
            </div>
          )}
          {!replaced && ahead === "scheduled" && approval.canCancel && (
            <div className="rq__result-acts">
              <CancelAhead id={approval.id} />
            </div>
          )}
        </div>
      </li>
    );
  }
  return (
    <li className="rq__item ac-actline" data-status={approval.status}>
      <div className="rq__well">
        <span className="rq__wt">
          <b>{title}</b>
          {detail && (
            <small className={marked ? "rq__where ac-iconline" : undefined}>
              {marked && (
                <span className="rq__where-mark">
                  <ConnectorMark approval={approval} />
                </span>
              )}
              <span>{inlineWords(detail, "it-d")}</span>
            </small>
          )}
          {letter && (
            <span className="rq-letter">
              {letter.subject && <b className="rq-letter__subject">{letter.subject}</b>}
              {approvalLetterTo(t, letter) && <small className="rq-letter__to">{approvalLetterTo(t, letter)}</small>}
              <span className="rq-letter__body">{letter.body}</span>
            </span>
          )}
          {ownWhy && <small className="rq__item-why">{inlineWords(ownWhy, "it-w")}</small>}
          {own.origin && <small className="rq__item-why">{tt(own.origin.key, own.origin.values)}</small>}
          {runAt && ahead === "asking" && (
            <small className="rq__item-why">{t("approval.ahead.line", { when: runAt })}</small>
          )}
          {/* Under its words: the row's right end holds its decision. */}
          {!editing && (
            <button type="button" className="rq__more" aria-expanded={open} onClick={() => setOpen(!open)}>
              {email ? t("approval.seeEmail") : t("approval.seeDetails")}
            </button>
          )}
        </span>
      </div>
      {editable && (
        <div className="rq__draft">
          <ApprovalDraftBlock approval={approval} read={<ApprovalPreview approval={approval} />} />
        </div>
      )}
      {approval.canDecide && !refusing && (
        <div className="rq__item-acts">
          <ApproveButton approval={approval} />
          {always && <ApproveAlways approval={approval} agent={agent} also={also} />}
          <Button size="sm" onClick={() => setRefusing(true)}>
            {t("approval.refuse")}
          </Button>
        </div>
      )}
      {open && !editing && (
        <div className="rq__details">
          <ExactAction approval={approval} />
        </div>
      )}
      {refusing && <RefuseBox approval={approval} agent={agent} onCancel={() => setRefusing(false)} />}
    </li>
  );
}
