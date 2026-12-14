import type { AnswerCard, AnswerSource } from "@talos/ui/answer/cards";

/**
 * Rich answers in the apps (docs/adr/doug-0054-rich-answers.md): a reply's cards and sources from its message
 * (`meta.cards`, `meta.sources`) or its live run (`agent.draft`), and where their pictures and map tiles load from:
 * our server, never the sites. `base` is the server for the phone app (`""` on the web: the same origin).
 */

const isCard = (c: unknown): c is AnswerCard =>
  Boolean(c) && typeof (c as AnswerCard).id === "string" && typeof (c as AnswerCard).title === "string";

/** The cards a message keeps, by id. */
export function answerCardsOf(meta: Record<string, unknown> | null | undefined): Record<string, AnswerCard> {
  const list = Array.isArray(meta?.cards) ? (meta.cards as unknown[]) : [];
  return Object.fromEntries(list.filter(isCard).map((c) => [c.id, c]));
}

/** The sites a message drew on ("Fontes"). */
export function answerSourcesOf(meta: Record<string, unknown> | null | undefined): AnswerSource[] {
  const list = Array.isArray(meta?.sources) ? (meta.sources as unknown[]) : [];
  return list.filter(
    (s): s is AnswerSource =>
      Boolean(s) && typeof (s as AnswerSource).site === "string" && typeof (s as AnswerSource).url === "string",
  );
}

/** A card's picture, through the server. */
export function answerPictureUrl(orgId: string, runId: string, cardId: string, base = "") {
  const path = `/api/app/organizations/${encodeURIComponent(orgId)}/runs/${encodeURIComponent(runId)}/cards/${encodeURIComponent(cardId)}/picture`;
  return `${base.replace(/\/+$/, "")}${path}`;
}

/** A map tile, through the server. */
export function mapTileUrl(orgId: string, z: number, x: number, y: number, base = "") {
  return `${base.replace(/\/+$/, "")}/api/app/organizations/${encodeURIComponent(orgId)}/map-tiles/${z}/${x}/${y}.png`;
}

/** Whether a card may have a picture to ask for: its own, or its page's. */
export const mayHavePicture = (card: AnswerCard) =>
  Boolean(card.image) ||
  (card.kind === "page" && Boolean(card.url)) ||
  (card.kind === "place" && Boolean(card.website));
