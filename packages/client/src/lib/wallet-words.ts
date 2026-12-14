import type { TFunction } from "i18next";
import { walletOffers } from "../wallet/logic";
import type { WalletView } from "../wallet/types";
import { joinNames } from "./format";

/*
 * What the web and the phone say the wallet pays (docs/adr/doug-0135-doug-wallet.md §9): never a fixed list, only what
 * this server says it serves.
 */

const offered = (t: TFunction, view: Pick<WalletView, "services"> | null | undefined) => {
  // Jev is a name, the same one its row has.
  const words = walletOffers(view).map((id) =>
    id === "jev" ? t("wallet.services.jev.name") : t(`wallet.offers.${id}`),
  );
  return words.length > 0 ? joinNames(words, t) : null;
};

/** Under an empty wallet's lead: what credits turn on here, without a key to paste. */
export function walletEmptyText(t: TFunction, view: Pick<WalletView, "services"> | null | undefined) {
  const list = offered(t, view);
  return list
    ? t("wallet.empty.text", { list: list.charAt(0).toLocaleUpperCase() + list.slice(1) })
    : t("wallet.empty.textNone");
}

/** The settings' way into the wallet: what it pays here. */
export function walletEntryText(t: TFunction, view: Pick<WalletView, "services"> | null | undefined) {
  const list = offered(t, view);
  return list ? t("wallet.entry.text", { list }) : t("wallet.entry.textNone");
}
