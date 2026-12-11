import { useWallet } from "@talos/client";
import { useTranslation } from "react-i18next";
import { addsCreditsHere } from "@/lib/store";
import { useOrg } from "@/providers/org";
import { GroupedList, GroupedRow } from "@/ui";
import { router } from "@/ui/navigation";
import { useTopUp, useWalletOn } from "./hooks";
import { entryTopUp, entryWords, WALLET_HREF } from "./logic";

/**
 * Uso, on top: Doug Wallet's balance and the month's credits, opening its screen (docs/adr/doug-0135-doug-wallet.md
 * §9). Every member sees it; nothing on a server with no wallet. Running low or out (addendum 2026-12-06) it says so,
 * with a "Recarregar" row under it for who may add credits on a phone that adds them (never the iPhone app).
 */
export function WalletEntry() {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const on = useWalletOn();
  const view = useWallet(orgId, on).data;
  const topUp = useTopUp(orgId, view?.packs ?? [], `/org/${orgId}/wallet`);
  if (!on) return null;
  const words = entryWords(t, view, i18n.language);
  return (
    <GroupedList>
      <GroupedRow
        icon="wallet"
        label={t("wallet.title")}
        {...(words.sub ? { sub: words.sub, subLines: 2 } : {})}
        {...(words.alert ? { subTone: "amber" as const } : {})}
        {...(words.value ? { value: words.value } : {})}
        chevron
        onPress={() => router.push(WALLET_HREF as never)}
      />
      {entryTopUp(view, addsCreditsHere()) ? (
        <GroupedRow icon="plus" label={t("wallet.alert.topUp")} disabled={topUp.busy} onPress={() => topUp.start()} />
      ) : null}
    </GroupedList>
  );
}
