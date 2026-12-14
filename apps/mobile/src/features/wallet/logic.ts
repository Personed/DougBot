import {
  type CreditsPlace,
  highlightedPack,
  isWalletServiceId,
  ledgerKindWord,
  marginPercent,
  packBonus,
  sayablePrice,
  WALLET_COUNT_UNIT,
  WALLET_SPEND_HOME,
  type WalletHistory,
  type WalletPace,
  type WalletRow,
  type WalletServiceId,
  type WalletServiceView,
  type WalletView,
  walletAlert,
  walletPace,
  walletWorthBrl,
} from "@talos/client";
import { formatShortDate, formatTime } from "@talos/client/lib/format";
import type { TFunction } from "i18next";
import type { IconName } from "@/ui";

/*
 * Doug Wallet on the phone (docs/adr/doug-0135-doug-wallet.md §9), in words: what the wallet's screen and its card on
 * Uso say, from the view and the shared numbers (`@talos/client` `wallet/logic.ts`: the rows, the worth, the pace,
 * the bonus). The words are the web's own `wallet.*`, so the two apps say the same thing. Pure, for the tests.
 */

/** The wallet's push target. */
export const WALLET_HREF = "/wallet";

/**
 * Where a "buy credits" goes: Doug Wallet's screen, or Mídia (which keeps its own top-up) on a server from before the
 * wallet (`creditsPlace`). Null where the server has no wallet, and where this phone adds no credits (`addable` false,
 * the iPhone app): the button isn't there at all.
 */
export const creditsHref = (place: CreditsPlace | null, addable = true) =>
  addable && place ? (place === "wallet" ? WALLET_HREF : "/media") : null;

/** Each service's mark in the phone's icon set (the web's marks where the phone has them). */
export const WALLET_MARK: Readonly<Record<WalletServiceId | "other", IconName>> = {
  media: "image",
  "fixed-ip": "globe",
  "house-voice": "phone",
  "gpt-live": "waveform",
  jev: "sparkle",
  "house-ai": "shield",
  navigator: "pointer",
  speech: "mic",
  tts: "sound",
  "web-search": "search",
  "web-scrape": "doc",
  places: "pin",
  "gemini-live": "waveform",
  "phone-call": "phone",
  other: "more",
};

/** Where the screen stands: loading, the view failed, the wallet didn't answer, no credits yet, or credits. */
export type WalletState = "loading" | "failed" | "unavailable" | "empty" | "ready";

export function walletState(view: WalletView | undefined, loading: boolean): WalletState {
  if (!view) return loading ? "loading" : "failed";
  if (!view.available || view.balance === null) return "unavailable";
  return view.balance === 0 ? "empty" : "ready";
}

/**
 * What a person sees beside the numbers: "Adicionar créditos" and the packs for who may `manage_billing` (the view's
 * `canTopUp`, which also needs packs), the switches for who may `configure` (`editable`), the history for who may
 * `manage_billing` while the wallet answers, and the read-only line for a member who may not add credits. `addable`
 * is whether this phone adds credits at all (`addsCredits` in `lib/store-rules.ts`): where it doesn't (the iPhone
 * app), the balance shows alone: no "Adicionar créditos", no packs, and no words about adding them (the empty
 * wallet's invitation, the line about who adds).
 */
export function walletShows(view: WalletView, billing: boolean, addable = true) {
  const answered = view.available && view.balance !== null;
  return {
    topUp: addable && answered && view.canTopUp,
    switches: view.editable,
    history: billing && view.available,
    readOnly: addable && answered && !billing,
    invites: addable,
  };
}

const brl = (lang: string, n: number) => n.toLocaleString(lang, { style: "currency", currency: "BRL" });

export const paceWords = (t: TFunction, pace: WalletPace) =>
  pace.unit === "year" ? t("wallet.pace.year") : t(`wallet.pace.${pace.unit}`, { count: pace.count });

/** The line under the balance: what it is worth in reais and, where the web shows it, how long it lasts. */
export function balanceSub(t: TFunction, view: WalletView, lang: string, now = new Date()): string | null {
  const worth = walletWorthBrl(view);
  const pace = walletPace(view, now);
  const parts = [
    worth !== null ? t("wallet.worth", { amount: brl(lang, worth) }) : null,
    pace ? paceWords(t, pace) : null,
  ];
  const line = parts.filter(Boolean).join(" · ");
  return line || null;
}

/** The balance card's facts: the month's credits, the last top-up where there is one, the price rule. */
export function walletFacts(
  t: TFunction,
  view: WalletView,
  topup: { amountBrl: number; approvedAt: string | null; createdAt: string } | null,
  lang: string,
): { label: string; value: string }[] {
  return [
    { label: t("wallet.facts.month"), value: view.month.credits.toLocaleString(lang) },
    ...(topup
      ? [
          {
            label: t("wallet.facts.topup"),
            value: t("wallet.facts.topupValue", {
              amount: brl(lang, topup.amountBrl),
              date: formatShortDate(lang, topup.approvedAt ?? topup.createdAt),
            }),
          },
        ]
      : []),
    { label: t("wallet.facts.price"), value: t("wallet.facts.priceValue", { percent: marginPercent(view.pricing) }) },
  ];
}

/** "dezembro" of the wallet's UTC month, whatever the phone's time zone. */
export const monthName = (lang: string, iso: string) =>
  new Intl.DateTimeFormat(lang, { month: "long", timeZone: "UTC" }).format(new Date(iso));

/** A service's price in words, or null where it has none the apps can say. */
export function priceWords(t: TFunction, price: WalletServiceView["price"], lang: string): string | null {
  return sayablePrice(price) ? t(`wallet.price.${price.unit}`, { credits: price.credits.toLocaleString(lang) }) : null;
}

/**
 * One row of "O que a carteira pagou", as the web's: its name; its line (a key of one's own, what the server includes,
 * or what it is with its price); the month's count, or who pays it now; its switch, held at a pending choice, off and
 * still on a key of one's own. `switch` is null where the person may not switch or the row is "Outros".
 */
export function serviceRowWords(
  t: TFunction,
  row: WalletRow,
  lang: string,
  opts: { editable: boolean; pending?: { service: WalletServiceId; on: boolean } | undefined },
) {
  const s = row.service;
  const own = s?.paidBy === "own";
  const platform = s?.paidBy === "platform";
  const name = t(`wallet.services.${row.id}.name`);
  const line = own
    ? t("wallet.line.own")
    : platform
      ? t("wallet.line.platform")
      : [t(`wallet.services.${row.id}.line`), s ? priceWords(t, s.price, lang) : null].filter(Boolean).join(" · ");
  const unit = row.id === "other" ? "uses" : WALLET_COUNT_UNIT[row.id];
  const count = own
    ? t("wallet.paidBy.own")
    : platform
      ? t("wallet.paidBy.platform")
      : s && !s.on
        ? t("wallet.paidBy.off")
        : unit === "monthly"
          ? t("wallet.count.monthly")
          : t(`wallet.count.${unit}`, { count: row.calls, formatted: row.calls.toLocaleString(lang) });
  const toggle =
    opts.editable && s
      ? {
          on: opts.pending?.service === s.id ? opts.pending.on : Boolean(s.on && !own),
          still: own,
          label: t("wallet.switchLabel", { name }),
        }
      : null;
  return { name, line, credits: row.credits.toLocaleString(lang), count, toggle };
}

type Pack = WalletView["packs"][number];

/** The packs as the sheet lists them: credits, then the price, the bonus and "Mais escolhido" on the highlighted one. */
export function packOptions(t: TFunction, packs: readonly Pack[], lang: string) {
  const top = highlightedPack(packs);
  return packs.map((p) => {
    const bonus = packBonus(packs, p);
    return {
      key: p.id,
      label: t("wallet.creditsCount", { count: p.credits, formatted: p.credits.toLocaleString(lang) }),
      sub: [
        brl(lang, p.brl),
        bonus > 0 ? t("wallet.packs.bonus", { percent: bonus }) : null,
        top?.id === p.id ? t("wallet.packs.highlight") : null,
      ]
        .filter(Boolean)
        .join(" · "),
      bonus,
      highlight: top?.id === p.id,
    };
  });
}

/** The history's lines: the top-ups still waiting first, then the ledger, newest first, as the web's. */
export function historyLines(t: TFunction, history: WalletHistory, lang: string) {
  const when = (iso: string) => `${formatShortDate(lang, iso)} ${formatTime(lang, iso)}`;
  const signed = (n: number) =>
    n > 0 ? `+${n.toLocaleString(lang)}` : n < 0 ? `−${Math.abs(n).toLocaleString(lang)}` : "0";
  const what = (row: WalletHistory["ledger"][number]) => {
    if (row.kind !== "usage" || !row.service) return t(`wallet.history.kinds.${ledgerKindWord(row.kind)}`);
    const id = isWalletServiceId(row.service) ? row.service : (WALLET_SPEND_HOME[row.service] ?? "other");
    return t(`wallet.services.${id}.name`);
  };
  return [
    ...history.topups
      .filter((p) => p.status === "pending")
      .map((p) => ({
        key: `topup-${p.id}`,
        what: t("wallet.history.waiting", { amount: brl(lang, p.amountBrl) }),
        when: when(p.createdAt),
        credits: signed(p.credits),
        after: null as string | null,
        waiting: true,
      })),
    ...history.ledger.map((row) => ({
      key: `ledger-${row.id}`,
      what: what(row),
      when: when(row.createdAt),
      credits: signed(row.credits),
      after: t("wallet.history.balance", { balance: row.balanceAfter.toLocaleString(lang) }),
      waiting: false,
    })),
  ];
}

/** The wallet's row on Uso: the balance as its value and the month's credits under it; the wallet away says so. */
export function entryWords(t: TFunction, view: WalletView | undefined, lang: string) {
  if (!view) return { value: null, sub: null };
  if (!view.available || view.balance === null) return { value: null, sub: t("wallet.unavailable") };
  const value = t("wallet.creditsCount", { count: view.balance, formatted: view.balance.toLocaleString(lang) });
  // Running low or out (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-06): said in the attention colour.
  const alert = walletAlert(view);
  if (alert) return { value, sub: t(`wallet.alert.${alert}`), alert };
  return { value, sub: `${t("wallet.facts.month")} ${view.month.credits.toLocaleString(lang)}` };
}

/**
 * The entry's "Recarregar" row: only while the wallet runs low or out, for who may add credits, on a phone that adds
 * them (never the iPhone app, `addsCredits` in `lib/store-rules.ts`).
 */
export const entryTopUp = (view: WalletView | undefined, addable: boolean) =>
  Boolean(view && addable && view.canTopUp && walletAlert(view));

/**
 * Where GPT-Live is the voice's engine (Configurações › Voz): the wallet pays it (its price and the way there, the key
 * of one's own behind "Usar minha própria chave"), a key of one's own is what is used, or the wallet has no say and the
 * screen is as before.
 */
export function voiceWallet(service: WalletServiceView | null, house: boolean): "pays" | "own" | null {
  if (house || !service) return null;
  if (service.paidBy === "wallet") return "pays";
  if (service.paidBy === "own") return "own";
  return null;
}
