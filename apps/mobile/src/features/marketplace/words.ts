import { errorCode, errorText } from "@talos/client/lib/errors";
import { type MarketplaceWords, marketplaceWords } from "@talos/client/lib/marketplace-words";
import { useTranslation } from "react-i18next";

/** The Marketplace's words, the web's own (`/client/lib/marketplace-words`), in the person's language. */
export function useMarketplaceWords(): MarketplaceWords {
  const { i18n } = useTranslation();
  return marketplaceWords(i18n.language);
}

/** What a refused request says: the Marketplace's own refusals in its words, anything else as every screen says it. */
export function useMarketplaceSay(): (error: unknown) => string {
  const { t, i18n } = useTranslation();
  const w = marketplaceWords(i18n.language);
  return (error) => w.errors[errorCode(error) ?? ""] ?? errorText(t, error, i18n.language);
}
