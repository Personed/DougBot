import { type Approval, useApprovalsDeciding } from "@talos/client";
import {
  approvalDrafts,
  type DraftEntry,
  type DraftProblem,
  type DraftValues,
  draftAddresses,
  draftEdits,
  draftProblems,
  editableOf,
  isDraftAddress,
  useApprovalDraft,
} from "@talos/client/lib/approval-draft";
import { approvalLetter, approvalLetterTo, draftContext } from "@talos/client/lib/approval-words";
import { Button, Field, FormStack, Icon, Input, Locked, Select, Textarea } from "@talos/ui";
import type { TFunction } from "i18next";
import { Fragment, type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useOverflows } from "@/hooks/useOverflows";
import { useReveal } from "@/hooks/useReveal";
import { useTextLimit } from "@/hooks/useTextLimit";
import "./approval-draft.css";

/**
 * An outbound message edited where it is read, before approving it (docs/adr/doug-0131-editable-approval-drafts.md).
 * `read` is the message as the card draws it. Where the reader may edit it, "Editar" under those words opens the
 * fields the server offers, "Salvar" closes them and shows the edited message in its place (as the phone's "Pronto"),
 * and "Cancelar edição" drops what was typed. What is typed is kept by request (`approvalDrafts`), so every button that
 * approves it sends the words on screen.
 */
export function ApprovalDraftBlock({
  approval,
  read,
  saved,
}: {
  approval: Approval;
  read: ReactNode;
  /** A saved edit's words where the card draws its message its own way (a post's card); else as an email's cover. */
  saved?: (values: DraftValues) => ReactNode;
}) {
  const { t } = useTranslation();
  const editable = editableOf(approval);
  const entry = useApprovalDraft(approval.id);
  if (!editable) return <>{read}</>;
  return (
    <div className="rq-draft" data-editing={entry && !entry.saved ? "" : undefined}>
      {entry && !entry.saved ? (
        <DraftForm approval={approval} entry={entry} />
      ) : entry ? (
        <SavedDraft approval={approval} entry={entry} shown={saved} />
      ) : (
        <>
          {read}
          <div className="rq-draft__tool">
            <Button size="sm" icon="edit" onClick={() => approvalDrafts.open(approval.id, editable)}>
              {t("approval.draft.edit")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * A message's words on its card: under "Editar" they fold to a few lines (`.rq-draft`), and where this width cuts them
 * "Ver mais" opens them in place, for good, so the whole text is read before it is approved. Elsewhere the card's
 * cover clips them and its "Ver …" shows them whole.
 */
export function MailWords({ text }: { text: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLParagraphElement>(null);
  const cut = useOverflows(box, !open);
  const reveal = useReveal(box, open);
  return (
    <>
      <p ref={box} className="rq-mail__body" data-folded={open ? undefined : ""}>
        {text}
      </p>
      {cut && !open && (
        <button
          type="button"
          className="ac-link rq-mail__more"
          onClick={() => {
            reveal();
            setOpen(true);
          }}
        >
          {t("channel.long.more")}
        </button>
      )}
    </>
  );
}

/** A saved edit: the message as it will go, said as the reader's own and not approved yet, with the way back in. */
function SavedDraft({
  approval,
  entry,
  shown,
}: {
  approval: Approval;
  entry: DraftEntry;
  shown?: (values: DraftValues) => ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const deciding = useApprovalsDeciding(org.id, [approval.id]);
  const to = recipients(t, approval);
  const edited = (
    <span className="rq-draft__edited ac-iconline">
      <Icon name="edit" size={14} />
      <span>{t("approval.draft.edited")}</span>
    </span>
  );
  return (
    <>
      {shown ? (
        <>
          {edited}
          {shown(entry.values)}
        </>
      ) : (
        <div className="rq-mail">
          {edited}
          {entry.editable.subject && entry.values.subject && <b className="rq-mail__subject">{entry.values.subject}</b>}
          {to && <span className="rq-mail__to">{to}</span>}
          <MailWords text={entry.values.body} />
        </div>
      )}
      <div className="rq-draft__tool">
        <Button
          size="sm"
          icon="edit"
          disabled={deciding}
          onClick={() => approvalDrafts.open(approval.id, entry.editable)}
        >
          {t("approval.draft.edit")}
        </Button>
        <Button size="sm" variant="ghost" disabled={deciding} onClick={() => approvalDrafts.discard(approval.id)}>
          {t("approval.draft.cancel")}
        </Button>
      </div>
    </>
  );
}

/**
 * The line an editable message's card keeps beside its words, which the preview and the fields don't say: where a
 * connected app's one goes, or that a WhatsApp send carries a file. An email says its own.
 */
export function draftLine(t: TFunction, locale: string, approval: Approval) {
  if (approval.tool === "whatsapp_send" && !approval.connector) {
    const file = approval.params.file;
    return typeof file === "string" && file.trim() ? t("approval.draft.withFile") : "";
  }
  return draftContext(approval, locale);
}

/** Who it goes to, which editing never changes. */
function recipients(t: TFunction, approval: Approval) {
  const email = approval.email;
  if (email) {
    const to = [...email.to, ...email.cc].join(", ");
    return to ? t("approval.email.toList", { to }) : "";
  }
  const letter = approvalLetter(approval);
  if (letter) return approvalLetterTo(t, letter);
  const phone = approval.params.phone;
  return typeof phone === "string" && phone.trim() ? t("approval.email.toList", { to: phone.trim() }) : "";
}

function problemText(t: TFunction, problem: DraftProblem | undefined, entry: DraftEntry) {
  if (!problem) return undefined;
  const { editable, values } = entry;
  switch (problem) {
    case "body_required":
      return t("errors.approval.bodyRequired");
    case "body_long":
      return t("errors.approval.textTooLong", { max: editable.body.maxLength });
    case "subject_required":
      return t("errors.approval.subjectRequired");
    case "subject_long":
      return t("errors.approval.textTooLong", { max: editable.subject?.maxLength ?? 0 });
    case "bcc_many":
      return t("errors.approval.bccTooMany", { max: editable.bcc?.max ?? 0 });
    case "bcc_invalid":
      return t("errors.approval.bccInvalid", {
        value: draftAddresses(values.bcc).find((a) => !isDraftAddress(a)) ?? "",
      });
  }
}

function DraftForm({ approval, entry }: { approval: Approval; entry: DraftEntry }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const deciding = useApprovalsDeciding(org.id, [approval.id]);
  const { editable, values } = entry;
  const problems = draftProblems(editable, values);
  const limit = useTextLimit(editable.body.maxLength);
  const to = recipients(t, approval);
  const set = (patch: Partial<DraftEntry["values"]>) => approvalDrafts.set(approval.id, patch);
  return (
    // Escape here is the field's own: it never answers the card.
    <div className="rq-draft__form" data-esc-own="">
      <Locked when={deciding}>
        <FormStack>
          {to && (
            <p className="rq-draft__to">
              {/* A long address breaks before its "@", and inside a part only when that alone doesn't fit. */}
              {to.split(/(?=@)/).map((part, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one line, in place
                <Fragment key={i}>
                  {i > 0 && <wbr />}
                  {part}
                </Fragment>
              ))}
            </p>
          )}
          {editable.from && (
            <Field label={t("approval.draft.from")}>
              <Select
                value={values.from}
                onValueChange={(from) => set({ from })}
                options={editable.from.options.map((address) => ({ value: address, label: address }))}
              />
            </Field>
          )}
          {editable.bcc && (
            <Field
              label={t("approval.draft.bcc")}
              example={t("approval.draft.bccExample")}
              error={problemText(t, problems.bcc, entry)}
            >
              <Input
                value={values.bcc}
                inputMode="email"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => set({ bcc: e.target.value })}
              />
            </Field>
          )}
          {editable.subject && (
            <Field label={t("approval.draft.subject")} error={problemText(t, problems.subject, entry)}>
              <Input value={values.subject} onChange={(e) => set({ subject: e.target.value })} />
            </Field>
          )}
          <Field
            label={t("approval.draft.body")}
            error={problems.body === "body_required" ? problemText(t, problems.body, entry) : undefined}
          >
            <Textarea
              className="rq-draft__text"
              rows={5}
              autoGrow
              limit={limit}
              value={values.body}
              onChange={(e) => set({ body: e.target.value })}
            />
          </Field>
        </FormStack>
        <div className="rq-draft__tool">
          <Button
            size="sm"
            icon="check"
            disabled={Object.keys(problems).length > 0}
            onClick={() => approvalDrafts.save(approval.id)}
          >
            {t("common.save")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => approvalDrafts.discard(approval.id)}>
            {t("approval.draft.cancel")}
          </Button>
        </div>
      </Locked>
    </div>
  );
}

/** Where what is typed for a request stands, for the buttons that approve it. */
export function useDraftButton(approval: Pick<Approval, "id">) {
  const entry = useApprovalDraft(approval.id);
  return {
    edited: entry ? draftEdits(entry.editable, entry.values) !== undefined : false,
    blocked: entry ? Object.keys(draftProblems(entry.editable, entry.values)).length > 0 : false,
  };
}

/** What approving an edited message does: save a draft, post it, or send it. */
function editedKind(approval: Pick<Approval, "tool" | "email">): "save" | "publish" | "send" {
  if (approval.email?.verb === "draft" || /(^|_)draft(_|$)/i.test(approval.tool)) return "save";
  if (/message|send|reply|forward/i.test(approval.tool)) return "send";
  return /post|tweet|publish/i.test(approval.tool) ? "publish" : "send";
}

/** The yes of an edited message, in the button's words and, for high risk, in the hold/slide prompt's. */
export function editedWords(t: TFunction, approval: Pick<Approval, "tool" | "email">) {
  const kind = editedKind(approval);
  return {
    label: t(`approval.draft.${kind}`),
    hold: kind === "publish" ? t("approval.draft.holdPublish") : t("approval.draft.holdSend"),
    slide: kind === "publish" ? t("approval.draft.slidePublish") : t("approval.draft.slideSend"),
  };
}
