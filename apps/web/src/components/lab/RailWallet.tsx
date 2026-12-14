import { compactCredits, useWallet, walletAlert } from "@talos/client";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useOrg } from "../org-context";
import { useWalletOn } from "../wallet/wallet-links";

/**
 * Doug Wallet's balance on the rail (the owner, 4 December 2026, with a marked screenshot): right above the foot's
 * buttons and outside their group, the coin over the number in the column, which is one button wide, and the two on
 * one line in the drawer's row. Short enough for the rail at any balance (the language's compact form), the whole
 * number in its label and the rail's hover label; for every member where there is a wallet and it answered, `0`
 * included (on a server with no credits yet it is the way in). A click opens the wallet's page. It follows the
 * wallet's view, which a top-up and a generation refresh (docs/adr/doug-0135-doug-wallet.md §9). Running low or out
 * (addendum 2026-12-06) it turns the attention or the danger colour and says so in its label, with "Recarregar" for
 * who may add credits, whom it takes straight to the packs.
 */
export function RailWallet({ inline = false }: { inline?: boolean }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const on = useWalletOn();
  const view = useWallet(org.id, on).data;
  if (!on || !view?.available || view.balance === null) return null;
  const whole = view.balance.toLocaleString(i18n.language);
  const alert = walletAlert(view);
  const topUp = alert !== null && view.canTopUp;
  const label = [
    t("wallet.rail", { credits: whole }),
    alert ? t(`wallet.alert.${alert}`) : null,
    topUp ? t("wallet.alert.topUp") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Link
      to="/org/$orgId/wallet"
      params={{ orgId: org.id }}
      {...(topUp ? { search: { add: 1 as const } } : {})}
      className="lab-rail__button lab-rail-wallet"
      data-alert={alert ?? undefined}
      data-inline={inline || undefined}
      aria-label={label}
      data-rail-label={label}
      data-no-tip=""
    >
      <span className="lab-rail-wallet__coin" aria-hidden="true" />
      <span className="lab-rail-wallet__count">{compactCredits(view.balance, i18n.language)}</span>
    </Link>
  );
}
