import { highlightedPack, packBonus, useMediaTopup, useMediaTopupStatus, type WalletView } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { cx, Icon } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { forwardRef, useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import { useOrg } from "../org-context";
import "./wallet.css";

/*
 * The one way to add credits (docs/adr/doug-0135-doug-wallet.md §9): the packs side by side, their credits, price and
 * bonus against the base price, "Mais escolhido" on the one the catalog highlights; a pack picked goes straight to
 * Mercado Pago's checkout, which comes back to `returnTo` with `?topup=<id>` (`useTopupReturn` says how it went). Doug
 * Wallet's page shows it inline, the Mídia page in its dialog. The checkout opens in another tab (or, in the desktop
 * app, the browser), so this window watches the top-up it opened too (`startedHere`), as the phone app does: the credit
 * shows here as soon as Mercado Pago confirms, and asking for its status is what makes the server look it up.
 */

/** The top-up this window opened, per workspace: watched by `useTopupReturnHere` until Mercado Pago answers. */
const startedHere = new Map<string, string>();
const startedListeners = new Set<() => void>();
function setStartedHere(orgId: string, topupId: string | null) {
  if (topupId) startedHere.set(orgId, topupId);
  else startedHere.delete(orgId);
  for (const l of startedListeners) l();
}
function useStartedHere(orgId: string): string | null {
  return useSyncExternalStore(
    (l) => {
      startedListeners.add(l);
      return () => startedListeners.delete(l);
    },
    () => startedHere.get(orgId) ?? null,
  );
}

type Pack = WalletView["packs"][number];

export const PackPicker = forwardRef<
  HTMLDivElement,
  {
    packs: readonly Pack[];
    /** The workspace's page the checkout comes back to (`/org/<id>/wallet`); the server's default is the Mídia page. */
    returnTo?: string;
    /** After the checkout opened. */
    onStarted?: () => void;
    /** The highlighted pack takes the focus (a dialog opening on it). */
    autoFocus?: boolean;
  }
>(function PackPicker({ packs, returnTo, onStarted, autoFocus }, ref) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const buy = useMediaTopup(org.id);
  const highlight = highlightedPack(packs);
  const brl = (n: number) => n.toLocaleString(i18n.language, { style: "currency", currency: "BRL" });
  const num = (n: number) => n.toLocaleString(i18n.language);
  const go = (pack: Pack) => {
    if (buy.isPending) return;
    // Opened at the click, so the browser doesn't block it; the checkout's address fills it once the server answers.
    const tab = window.open("about:blank", "_blank");
    buy.mutate(returnTo ? { pack: pack.id, returnTo } : pack.id, {
      onSuccess: ({ topup, checkoutUrl }) => {
        if (tab) tab.location.href = checkoutUrl;
        else window.location.href = checkoutUrl;
        setStartedHere(org.id, topup.id);
        onStarted?.();
      },
      onError: (error) => {
        tab?.close();
        toast.show(errorText(t, error, i18n.language));
      },
    });
  };
  return (
    <div ref={ref} className="wallet-packs">
      {packs.map((p) => {
        const bonus = packBonus(packs, p);
        const top = highlight?.id === p.id;
        const label = bonus
          ? t("wallet.packs.labelBonus", { credits: num(p.credits), price: brl(p.brl), percent: bonus })
          : t("wallet.packs.label", { credits: num(p.credits), price: brl(p.brl) });
        return (
          <button
            key={p.id}
            type="button"
            className={cx("wallet-pack", top && "wallet-pack--top")}
            aria-label={top ? `${label} · ${t("wallet.packs.highlight")}` : label}
            aria-busy={buy.isPending && buy.variables !== undefined && packOf(buy.variables) === p.id}
            disabled={buy.isPending}
            // biome-ignore lint/a11y/noAutofocus: a dialog opened to pick a pack lands on the one the catalog suggests
            autoFocus={autoFocus && (top || (!highlight && p === packs[0]))}
            onClick={() => go(p)}
          >
            {top && <span className="wallet-pack__tag">{t("wallet.packs.highlight")}</span>}
            <span className="wallet-pack__credits">{num(p.credits)}</span>
            <span className="wallet-pack__price">{brl(p.brl)}</span>
            {bonus > 0 && <span className="wallet-pack__bonus">{t("wallet.packs.bonus", { percent: bonus })}</span>}
          </button>
        );
      })}
    </div>
  );
});

const packOf = (input: string | { pack: string }) => (typeof input === "string" ? input : input.pack);

/** "Pix ou cartão · Mercado Pago" and the line of trust, under the packs. */
export function PackTrust() {
  const { t } = useTranslation();
  return (
    <p className="wallet-trust ac-iconline">
      <Icon name="lock" size={14} />
      <span>{t("wallet.packs.trust")}</span>
    </p>
  );
}

/**
 * Back from Mercado Pago with `?topup=<id>`: the top-up is checked until Mercado Pago says yes or no, said once in a
 * toast, and `?topup` leaves the address (`clear`). Returns whether it is still waiting, for the page's quiet line.
 */
export function useTopupReturn(topupId: string | null, clear: () => void): { pending: boolean } {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const topup = useMediaTopupStatus(org.id, topupId);
  const status = topup.data?.topup.status;
  const credits = topup.data?.topup.credits;
  const announced = useRef<string | null>(null);
  const clearRef = useRef(clear);
  clearRef.current = clear;
  useEffect(() => {
    if (!topupId || !status || status === "pending" || announced.current === topupId) return;
    announced.current = topupId;
    toast.show(
      status === "approved"
        ? t("wallet.topup.approved", { credits: (credits ?? 0).toLocaleString(i18n.language) })
        : t("wallet.topup.rejected"),
    );
    clearRef.current();
  }, [topupId, status, credits, toast, t, i18n.language]);
  return { pending: Boolean(topupId) && status === "pending" };
}

/**
 * `useTopupReturn` for a page whose route takes `?topup`: drops it from the address once said. Without `?topup`, the
 * top-up this window opened (`startedHere`), forgotten once said.
 */
export function useTopupReturnHere(topupId: string | undefined, to: "/org/$orgId/wallet" | "/org/$orgId/media") {
  const { org } = useOrg();
  const navigate = useNavigate();
  const started = useStartedHere(org.id);
  const watched = topupId ?? started;
  return useTopupReturn(watched, () => {
    if (started === watched) setStartedHere(org.id, null);
    if (topupId) void navigate({ to, params: { orgId: org.id }, search: {}, replace: true });
  });
}
