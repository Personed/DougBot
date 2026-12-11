import { useWallet } from "@talos/client";
import { walletEntryText } from "@talos/client/lib/wallet-words";
import { Button, Card, CardHeader } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useOrg } from "../org-context";
import { useWalletOn } from "./wallet-links";
import "./wallet.css";

/**
 * Configurações › IA e plano, first (in simple mode and in the full settings alike): Doug Wallet's balance and the way
 * to its page (docs/adr/doug-0135-doug-wallet.md §9). Nothing on a server with no wallet.
 */
export function WalletEntryCard() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const on = useWalletOn();
  const view = useWallet(org.id, on).data;
  if (!on) return null;
  const balance = view?.available && view.balance !== null ? view.balance : null;
  return (
    <Card aria-labelledby="sec-wallet">
      <CardHeader
        id="sec-wallet"
        icon="wallet"
        title={
          <>
            {t("wallet.title")}
            {balance !== null && (
              <span className="wallet-entry__balance">
                {t("wallet.creditsCount", { count: balance, formatted: balance.toLocaleString(i18n.language) })}
              </span>
            )}
          </>
        }
        subtitle={walletEntryText(t, view)}
        action={
          <Button size="sm" onClick={() => void navigate({ to: "/org/$orgId/wallet", params: { orgId: org.id } })}>
            {t("wallet.entry.open")}
          </Button>
        }
      />
    </Card>
  );
}
