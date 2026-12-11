import type { PostDraft } from "@talos/client";
import type { PostDraftState } from "@talos/client/lib/post-drafts";

/**
 * How the phone lays out an agent's post and message drafts (docs/adr/doug-0140-post-draft-cards.md): a sideways row
 * of cards on the request card, each as the post it will be. The rules both apps share are `lib/post-drafts.ts`; these
 * are the phone's own numbers and words, kept apart so a test reads them without drawing.
 */

/** The row's sides: the request card's 16, so the first draft starts where the card's words do. */
export const POST_ROW_SIDE = 16;
/** Between two drafts in the row. */
export const POST_CARD_GAP = 12;
/** A draft's share of the row when there are several: the next one peeks at the edge. */
export const POST_CARD_SHARE = 0.82;

/**
 * A draft card's width in a row `row` points wide (edge to edge across the request card): one draft alone fills it
 * between the sides, several take 82% of it so the next one shows at the edge. Null until the row is measured.
 */
export function postCardWidth(row: number, count: number): number | null {
  if (row <= 0) return null;
  const inside = row - POST_ROW_SIDE * 2;
  if (count <= 1) return Math.max(0, inside);
  return Math.max(0, Math.min(inside, Math.round(row * POST_CARD_SHARE)));
}

/** Where the row stops between cards: one card's width and its gap. */
export const postSnapInterval = (width: number) => width + POST_CARD_GAP;

/** How a decided draft ended, as the key of its one word. */
export function postEndKey(state: PostDraftState, post: Pick<PostDraft, "kind">): string {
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

/** That word's tone: what went out in the "ok" tone, what failed in red, the rest quiet. */
export function postEndTone(state: PostDraftState): "ok" | "danger" | "muted" {
  if (state === "sent") return "ok";
  if (state === "failed") return "danger";
  return "muted";
}

/** A draft that didn't go out (discarded, expired, canceled): its words read quiet. */
export const postWordsQuiet = (state: PostDraftState) =>
  state === "discarded" || state === "expired" || state === "canceled";
