import { type MailPreview, mailDetail, withoutReplyPrefix } from "./preview";
import { oneLine } from "./text";

/**
 * The words a mail approval's card keeps (title and `mailDetail`), written in one place: the mail tools write them
 * when they ask, and an approver's edit writes them again (`approval-drafts.ts`).
 */

const DETAIL_BODY_CHARS = 1500;

export const detailBody = (body: string) =>
  body.length > DETAIL_BODY_CHARS ? `${body.slice(0, DETAIL_BODY_CHARS)}\n[…]` : body;

export const mailBodyStart = (body: string) => body.slice(0, DETAIL_BODY_CHARS);

/** A send, a reply or a forward. `p.body` is the whole text. */
export function sendCard(verb: "send" | "reply" | "forward", p: MailPreview) {
  const action = verb === "send" ? "Send email to" : verb === "reply" ? "Reply by email to" : "Forward email to";
  return {
    title: `${action} ${[...p.to, ...p.cc, ...p.bcc].join(", ")}: "${oneLine(p.subject, 120)}"`,
    detail: mailDetail({ ...p, body: detailBody(p.body) }),
  };
}

/** A draft saved in the mailbox `address`; `answers`: it replies to a message. */
export function draftCard(address: string, p: MailPreview, answers: boolean) {
  const to = [...p.to, ...p.cc, ...p.bcc];
  const verb = answers ? "Save a draft reply" : "Save a draft";
  return {
    title: `${verb}${to.length > 0 ? ` to ${to.join(", ")}` : ""} in ${address}: "${oneLine(p.subject, 120)}"`,
    detail: mailDetail({ ...p, body: detailBody(p.body) }),
  };
}

/** The message a reply draft answers when it couldn't be read: its subject, from the draft's own. */
export const unreadOriginal = (subject: string) => ({ subject: withoutReplyPrefix(subject), from: null });
