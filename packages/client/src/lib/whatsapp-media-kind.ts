import type { WhatsAppMessage } from "../whatsapp/types";

/*
 * How a WhatsApp message's file shows, one rule for the web and the phone (docs/adr/doug-0034-whatsapp-files.md,
 * addendum 2026-12-09): a photo, a video or a sound sent "as a document" (an iPhone's "send as file", a computer's
 * attachment) shows as what it is, as WhatsApp's own app does, never as a row to download. The types are the ones the
 * server serves to be shown in place (`INLINE_TYPES` in `apps/server/src/routes/app/whatsapp.ts`): any other comes as a
 * download, so it stays a row.
 */

const PICTURE = /^image\/(jpeg|png|webp|gif)$/;
const MOVIE = /^video\/(mp4|webm|3gpp|quicktime)$/;
const SOUND = /^audio\/[a-z0-9.+-]+$/;

/** The kind a message shows as: its own, or for a document, the picture, video or sound its file is. */
export function mediaKindOf(message: Pick<WhatsAppMessage, "kind" | "media">): WhatsAppMessage["kind"] {
  if (message.kind !== "document" || !message.media) return message.kind;
  const type = message.media.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (PICTURE.test(type)) return "image";
  if (MOVIE.test(type)) return "video";
  if (SOUND.test(type)) return "audio";
  return message.kind;
}

/** Whether a document shows as the media it is (its name and a download stay a click away in the viewer). */
export const documentAsMedia = (message: Pick<WhatsAppMessage, "kind" | "media">) =>
  message.kind === "document" && mediaKindOf(message) !== "document";
