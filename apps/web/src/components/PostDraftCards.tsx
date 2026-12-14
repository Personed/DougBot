import { type Agent, type Approval, type PostDraft, useApprovalsDeciding, useDecideApproval } from "@talos/client";
import { useApprovalDraft } from "@talos/client/lib/approval-draft";
import { publicationFacts } from "@talos/client/lib/approval-words";
import { POST_NETWORK_NAMES, postDraftLink, postDraftState, postDraftVerb } from "@talos/client/lib/post-drafts";
import { Button, Carousel } from "@talos/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApprovalDraftBlock } from "@/components/ApprovalDraft";
import { useOrg } from "@/components/org-context";
import { ApproveButton, useApprovalVia, ViaGlyph } from "@/pages/approvals-helpers";
import { RequestCard } from "./RequestCard";
import "./post-draft-cards.css";

type Draft = Approval & { post: PostDraft };

/**
 * Posts and direct messages an agent drafted on X, Instagram or LinkedIn (docs/adr/doug-0140-post-draft-cards.md):
 * each one drawn as the post it will be (the account, its words, what it carries, who a message goes to), side by
 * side, with Discard and Post under it. Nothing goes out until its button is pressed. Its words may be edited first,
 * as any outbound message's (docs/adr/doug-0131-editable-approval-drafts.md).
 */
export function PostDraftsAsk({ items, agent }: { items: Draft[]; agent: Agent | undefined }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const deciding = useApprovalsDeciding(
    org.id,
    items.map((a) => a.id),
  );
  const first = items[0];
  if (!first) return null;
  const waiting = items.filter((a) => a.status === "pending");
  const mine = waiting.some((a) => a.canDecide);
  // The agent's words over its drafts stay while any waits, whichever card carried them; none waiting, none.
  const lead = waiting.length > 0 ? (items.find((a) => a.why)?.why ?? t("approval.post.lead")) : undefined;
  const cards = items.map((a) => <PostDraftCard key={a.id} approval={a} />);
  return (
    <RequestCard
      id={first.id}
      kind="approval"
      agent={agent}
      runId={first.runId}
      label={t("approval.group")}
      mine={mine}
      ended={waiting.length === 0}
      kindless
      waitingFor={t("approval.waitingAdmin")}
      lead={lead}
      body={
        items.length > 1 ? (
          <Carousel
            label={t("approval.post.row")}
            previousLabel={t("approval.draft.previous")}
            nextLabel={t("approval.draft.next")}
            className="pd-row"
          >
            {cards}
          </Carousel>
        ) : (
          <div className="pd-row pd-row--one">{cards}</div>
        )
      }
      what={t("approval.post.row")}
      locked={deciding}
    />
  );
}

/** One draft, as the post it will be. Decided, it keeps its words and says how it ended. */
function PostDraftCard({ approval }: { approval: Draft }) {
  const { t, i18n } = useTranslation();
  const publication = publicationFacts(approval, i18n.language);
  const { post } = approval;
  const via = useApprovalVia(approval);
  const state = postDraftState(approval);
  const network = POST_NETWORK_NAMES[post.network];
  const link = postDraftLink(approval);
  const editing = Boolean(useApprovalDraft(approval.id));
  // What the post carries goes right under its words, as the network shows it, above "Editar".
  const carry = (post.media > 0 || post.link) && (
    <p className="pd-card__carry">{post.link ?? t("approval.post.media")}</p>
  );
  const words = (
    <>
      <p className="pd-card__text">{post.text}</p>
      {carry}
    </>
  );
  return (
    <article className="pd-card" data-state={state} aria-label={`${network} · ${post.account ?? ""}`}>
      <header className="pd-card__head">
        <span className="pd-card__mark" aria-hidden="true">
          <ViaGlyph via={via} />
        </span>
        <span className="pd-card__who">
          <b>{post.account ?? network}</b>
          {/* The mark says the network: a message says what it is, a post says nothing more. */}
          {post.kind === "message" && <small>{t("approval.post.message")}</small>}
        </span>
        {!editing && post.text && <CopyText text={post.text} />}
      </header>
      {publication.when && <small className="pd-card__to">{publication.when}</small>}
      {post.to && <p className="pd-card__to">{t("approval.post.to", { to: post.to })}</p>}
      {state === "waiting" ? (
        <ApprovalDraftBlock
          approval={approval}
          read={words}
          saved={(values) => <p className="pd-card__text">{values.body}</p>}
        />
      ) : (
        words
      )}
      {editing && carry}
      <footer className="pd-card__foot">
        {state === "waiting" ? (
          approval.canDecide ? (
            <PostDraftButtons approval={approval} />
          ) : (
            <p className="pd-card__state">{t("approval.waitingAdmin")}</p>
          )
        ) : (
          <p className="pd-card__state" data-tone={state === "sent" ? "ok" : state === "failed" ? "danger" : undefined}>
            <span>{t(endWord(state, post))}</span>
            {link && (
              <a className="pd-card__link" href={link} target="_blank" rel="noreferrer noopener">
                {t("approval.post.see", { network })}
              </a>
            )}
          </p>
        )}
      </footer>
    </article>
  );
}

/** How a decided draft ended, in one word. */
function endWord(state: ReturnType<typeof postDraftState>, post: PostDraft) {
  switch (state) {
    case "sent":
      return post.kind === "post" ? "approval.post.posted" : "approval.post.sent";
    case "failed":
      return "approval.post.failed";
    case "discarded":
      return "approval.post.discarded";
    case "expired":
      return "approval.post.expired";
    case "canceled":
      return "approval.post.canceled";
    default:
      return "approval.post.approved";
  }
}

/** Discard (one tap, no reason asked) and Post or Send. */
function PostDraftButtons({ approval }: { approval: Draft }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const decide = useDecideApproval(org.id);
  const verb = postDraftVerb(approval.post);
  return (
    <div className="pd-card__acts">
      <Button
        size="sm"
        loading={decide.isPending}
        onClick={() => decide.mutate({ id: approval.id, decision: "refuse" })}
      >
        {t("approval.post.discard")}
      </Button>
      <ApproveButton
        approval={approval}
        label={t(`approval.post.${verb}`)}
        hold={verb === "post" ? t("approval.draft.slidePublish") : t("approval.draft.slideSend")}
      />
    </div>
  );
}

function CopyText({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      size="sm"
      variant="ghost"
      iconOnly
      icon={copied ? "check" : "copy"}
      aria-label={copied ? t("approval.post.copied") : t("approval.post.copy")}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => setCopied(true));
      }}
    />
  );
}
