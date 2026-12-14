import type { VideoReviewSummary } from "../video-reviews/types";

/*
 * A post as Instagram's feed shows it, the rules every app draws it by: the client's approval page and a design piece
 * in a conversation, on the web and the phone. Nothing here draws.
 */

/** Instagram's glyphs, outlined on a 24 × 24 box. */
export const IG_GLYPHS = {
  heart: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z",
  comment: "M20 12a8 8 0 1 1-3.2-6.4A8 8 0 0 1 20 12Zm0 0v7l-3.2-1.6",
  send: "M21 4 3 11l7 2.5L12.5 21 21 4Zm-11 9.5L21 4",
  save: "M6 3h12v18l-6-4.5L6 21V3Z",
  repost: "M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3m13-2v2a3 3 0 0 1-3 3H4",
} as const;

/** A profile with no picture: the name's first two letters. */
export const igInitials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .map((part) => part[0] ?? "")
    .slice(0, 2)
    .join("")
    .toUpperCase();

/** Instagram's feed shows a picture between 4:5 and 1.91:1: the post takes its first slide's shape inside that. */
export const feedAspect = (width: number, height: number) =>
  width > 0 && height > 0 ? Math.min(1.91, Math.max(0.8, width / height)) : 0.8;

/** The caption folds after two lines, about this many characters: "mais" past it. */
export const CAPTION_FOLD = 90;

/**
 * Whose post a design piece is: the Gestão client's handle and name when it is for one, else the client the agent
 * named, else `nobody` ("Usuário do Instagram").
 */
export function postProfile(
  review: Pick<VideoReviewSummary, "account">,
  nobody: string,
): { name: string; handle: string } {
  const name = review.account?.name.trim() || review.account?.handle?.trim() || nobody;
  return { name, handle: review.account?.handle?.trim() || name };
}

/** A design piece a conversation shows as its post: one with slides. A video keeps its own card. */
export const showsAsPost = (review: Pick<VideoReviewSummary, "medium" | "pageCount">) =>
  review.medium === "design" && (review.pageCount ?? 0) > 0;

/**
 * What the team can do from the post. "Pedir ajuste" always opens the piece in Revisão, where notes sit on a point of
 * a slide. "Aprovar" decides right there only while it waits, has someone to make the next version, and no note there
 * waits to be sent (Revisão asks about those first).
 */
export function postActions(review: Pick<VideoReviewSummary, "status" | "openNotes" | "agent" | "sender">): {
  approve: boolean;
  adjust: boolean;
} {
  const open = review.status === "in_review";
  return { approve: open && Boolean(review.agent || review.sender) && review.openNotes === 0, adjust: open };
}
