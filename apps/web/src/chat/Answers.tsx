import { answerPictureUrl, mapTileUrl, mayHavePicture } from "@talos/client/lib/answers";
import { AnswerBlock, type AnswerViews } from "@talos/ui";
import type { AnswerCard, AnswerDirective } from "@talos/ui/answer/cards";
import { type ReactNode, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useOrgIfAny } from "@/components/org-context";

/** The cards a reply's lines draw: its message's (`meta.cards`) or its live run's, and the run they came from. */
export interface ReplyAnswers {
  runId: string;
  cards: Record<string, AnswerCard | undefined>;
}

/** How this conversation draws a reply's cards (docs/adr/doug-0054-rich-answers.md): pictures and tiles from us. */
export function useAnswerViews(runId: string): AnswerViews {
  const { t, i18n } = useTranslation();
  const orgId = useOrgIfAny()?.org.id ?? "";
  return useMemo(
    () => ({
      pictureUrl: (card: AnswerCard) => (mayHavePicture(card) ? answerPictureUrl(orgId, runId, card.id) : null),
      tileUrl: (z, x, y) => mapTileUrl(orgId, z, x, y),
      language: i18n.language,
      words: {
        openNow: t("channel.answers.openNow"),
        closedNow: t("channel.answers.closedNow"),
        expandMap: t("channel.answers.expandMap"),
        mapTitle: t("channel.answers.mapTitle"),
        close: t("common.close"),
        zoomIn: t("channel.answers.zoomIn"),
        zoomOut: t("channel.answers.zoomOut"),
        sources: t("channel.answers.sources"),
        attribution: "© OpenStreetMap",
      },
    }),
    [orgId, runId, t, i18n.language],
  );
}

/** The renderer `Markdown` takes for a reply's card lines. */
export function useAnswerRenderer(answers: ReplyAnswers | null | undefined) {
  const views = useAnswerViews(answers?.runId ?? "");
  const cards = answers?.cards;
  const render = useCallback(
    (directive: AnswerDirective, key: string): ReactNode => (
      <AnswerBlock key={key} directive={directive} cards={cards ?? {}} views={views} />
    ),
    [cards, views],
  );
  return answers ? render : undefined;
}
