import {
  creditsPlace,
  hasWallet,
  useAuthConfig,
  useMediaTopup,
  useMediaTopupStatus,
  useWallet,
  type WalletServiceId,
  type WalletView,
  walletServiceOf,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openLinkAsync } from "@/lib/open-link";
import { addsCreditsHere } from "@/lib/store";
import { useOrg } from "@/providers/org";
import { useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { useMediaWords } from "../media-gen/words";
import { pickOne } from "../shared/PickerSheet";
import { creditsHref, packOptions } from "./logic";

/*
 * Doug Wallet's ways in on the phone (docs/adr/doug-0135-doug-wallet.md §9): whether the server has one, where every
 * "buy credits" leads, one service as the view says it, and the one way to add credits. The iPhone app adds none
 * (`addsCredits` in `lib/store-rules.ts`): it shows the balance alone, so there every "buy credits" is absent and the
 * checkout never opens.
 */

/** This server has Doug Wallet (`AuthConfig.wallet`): its screen exists and the credits' buttons lead there. */
export const useWalletOn = () => hasWallet(useAuthConfig().data);

/**
 * A "buy credits" button's press; null where the server has no wallet and where this phone adds no credits (the iPhone
 * app): the button isn't drawn.
 */
export function useOpenCredits(): (() => void) | null {
  const href = creditsHref(creditsPlace(useAuthConfig().data), addsCreditsHere());
  return href ? () => router.push(href as never) : null;
}

/**
 * One service as Doug Wallet's view says it here, for a screen with a key of one's own (the voice): null where the
 * server has no wallet, the view didn't come, or the wallet doesn't offer it. Then the screen stays as it was.
 */
export function useWalletService(id: WalletServiceId) {
  const { orgId } = useOrg();
  const on = useWalletOn();
  const view = useWallet(orgId, on).data;
  return on ? walletServiceOf(view, id) : null;
}

type Pack = WalletView["packs"][number];

/**
 * "Adicionar créditos", the same on Doug Wallet's screen and on Mídia: a pack (its bonus and "Mais escolhido" in sight)
 * from the app's own sheet, or the one tapped, then Mercado Pago's checkout in the in-app browser (the web opens it in a
 * tab; no native purchase, ADR 0079 §6 covers plans only). Back from it, the top-up is checked until Mercado Pago says
 * yes or no, and a toast says so. `returnTo` is the web page the checkout comes back to in the browser.
 */
export function useTopUp(orgId: string, packs: readonly Pack[], returnTo?: string) {
  const { t, i18n } = useTranslation();
  const w = useMediaWords();
  const toast = useToast();
  const buy = useMediaTopup(orgId);
  const [id, setId] = useState<string | null>(null);
  const status = useMediaTopupStatus(orgId, id);
  const told = useRef<string | null>(null);
  const state = status.data?.topup.status;
  const credits = status.data?.topup.credits ?? 0;
  useEffect(() => {
    if (!id || !state || state === "pending" || told.current === id) return;
    told.current = id;
    toast(
      state === "approved"
        ? { title: t("wallet.topup.approved", { credits: credits.toLocaleString(i18n.language) }), icon: "check" }
        : { title: t("wallet.topup.rejected"), icon: "x" },
    );
  }, [id, state, credits, toast, t, i18n.language]);

  const checkout = async (pack: string) => {
    try {
      const { topup, checkoutUrl } = await buy.mutateAsync(returnTo ? { pack, returnTo } : pack);
      await openLinkAsync(checkoutUrl);
      setId(topup.id);
      toast({ title: w.topupBack, icon: "clock" });
    } catch (error) {
      toast({ title: errorText(t, error, i18n.language), icon: "x" });
    }
  };

  const start = async (packId?: string) => {
    // Never from a store build (the iPhone app, the Google Play build), whatever called it: the checkout is the
    // website's there (`lib/store-rules.ts`).
    if (!addsCreditsHere()) return;
    if (buy.isPending) return;
    if (packId) return checkout(packId);
    if (packs.length === 0) {
      toast({ title: w.noPack, icon: "info" });
      return;
    }
    const pack = await pickOne({
      title: t("wallet.packs.title"),
      note: t("wallet.packs.pay"),
      options: packOptions(t, packs, i18n.language).map((p) => ({
        key: p.key,
        label: p.label,
        sub: p.sub,
        leading: { kind: "icon" as const, name: "wallet" as const },
      })),
    });
    if (pack) await checkout(pack);
  };
  return {
    start: (packId?: string) => void start(packId),
    busy: buy.isPending,
    busyPack: buy.isPending ? packOf(buy.variables) : null,
    pending: state === "pending",
  };
}

const packOf = (input: string | { pack: string } | undefined) =>
  input === undefined ? null : typeof input === "string" ? input : input.pack;
