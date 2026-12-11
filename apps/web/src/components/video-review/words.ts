import { type ReviewWords, reviewWords } from "@talos/client";
import { useTranslation } from "react-i18next";

export { frameCode, type ReviewWords, timecode } from "@talos/client";

/** The review's words in the page's language (they live in `@talos/client`, shared with the phone). */
export function useReviewWords(): ReviewWords {
  const { i18n } = useTranslation();
  return reviewWords(i18n.language);
}
