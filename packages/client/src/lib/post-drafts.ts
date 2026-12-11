import type { Approval, PostDraft } from "../api/types";

/**
 * Posts and direct messages an agent drafted on X, Instagram or LinkedIn, drawn as the post each will be, side by side,
 * with Discard and Post under each (docs/adr/doug-0140-post-draft-cards.md). The server says which requests are drafts
 * and what each shows (`Approval.post`); these are the rules both apps draw them by.
 */

export type PostNetwork = PostDraft["network"];

/** Each network's own name, the same in every language. */
export const POST_NETWORK_NAMES: Record<PostNetwork, string> = {
  x: "X",
  instagram: "Instagram",
  linkedin: "LinkedIn",
};

/** The card's requests, when every one of them is a draft: drawn as a row of posts. Null: drawn as any card. */
export function postDraftsOf(items: readonly Approval[]): (Approval & { post: PostDraft })[] | null {
  if (items.length === 0) return null;
  return items.every((a) => a.post) ? (items as (Approval & { post: PostDraft })[]) : null;
}

/** Where a draft stands, as its card says it. */
export type PostDraftState = "waiting" | "sent" | "failed" | "discarded" | "expired" | "canceled" | "approved";

export function postDraftState(a: Pick<Approval, "status" | "executedAt" | "result">): PostDraftState {
  switch (a.status) {
    case "pending":
      return "waiting";
    case "refused":
      return "discarded";
    case "expired":
      return "expired";
    case "canceled":
      return "canceled";
    default:
      if (a.result && !a.result.ok) return "failed";
      return a.executedAt || a.result?.ok ? "sent" : "approved";
  }
}

/** Its button's word: a post is posted, a message sent. */
export const postDraftVerb = (post: Pick<PostDraft, "kind">) => (post.kind === "post" ? "post" : "send");

/** The address the network gave the sent post or message, read from what the tool answered; null when it gave none. */
export function postDraftLink(a: Pick<Approval, "result">): string | null {
  const text = a.result?.ok ? a.result.text : "";
  const found = /https:\/\/[^\s"'<>)\]]+/.exec(text ?? "");
  return found ? found[0].replace(/[.,;:!?]+$/, "") : null;
}
