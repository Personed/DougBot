import type { WalletHistory, WalletServiceId, WalletServiceView, WalletView } from "./types";

/*
 * Doug Wallet's page in numbers (docs/adr/doug-0135-doug-wallet.md §9), pure, for the web and the phone: the month's
 * rows and their bar, what a credit is worth in reais, how long the balance lasts at the month's pace, each pack's
 * bonus, the price rule and the last top-up. No words here: each app says them with `wallet.*`.
 */

/**
 * Ids the wallet service reports outside the services' list and the service whose row shows them, so the rows sum to
 * the month's total: phone calls on the house voice (`phone`) are the house voice's ("Voz da casa e ligações").
 */
export const WALLET_SPEND_HOME: Readonly<Record<string, WalletServiceId>> = { phone: "house-voice" };

/** The unit a service's month is counted in, as the apps word it (`wallet.count.<unit>`). */
export type WalletCountUnit =
  | "generations"
  | "monthly"
  | "calls"
  | "uses"
  | "transcriptions"
  | "voiceNotes"
  | "searches"
  | "pages";

export const WALLET_COUNT_UNIT: Readonly<Record<WalletServiceId, WalletCountUnit>> = {
  media: "generations",
  "fixed-ip": "monthly",
  "house-voice": "calls",
  "gpt-live": "calls",
  jev: "calls",
  "house-ai": "uses",
  navigator: "uses",
  speech: "transcriptions",
  tts: "voiceNotes",
  "web-search": "searches",
  "web-scrape": "pages",
  places: "searches",
  "gemini-live": "calls",
  "phone-call": "calls",
};

/** Price units the apps can say in plain words (`wallet.price.<unit>`); another one shows no price, never a raw unit. */
export const WALLET_PRICE_UNITS = ["minute", "hour", "month", "call", "query", "page", "generation"] as const;
export type WalletPriceUnit = (typeof WALLET_PRICE_UNITS)[number];

/** One row of "O que a carteira pagou": a service, or the spend under ids no service lists. */
export interface WalletRow {
  /** The service; `other` only for spend under an id with no home here. */
  id: WalletServiceId | "other";
  service: WalletServiceView | null;
  credits: number;
  calls: number;
  /** Its share of the month, 0 to 1 (0 when the month spent nothing). */
  share: number;
}

/**
 * The month's rows: every service this server offers, and any service that spent this month even if it no longer is
 * offered, the most spent first (the registry's order between equals); what came under an id outside the list joins
 * its home's row (`WALLET_SPEND_HOME`), or one row of its own. They always sum to `month.credits`.
 */
export function walletRows(view: Pick<WalletView, "services" | "month">): WalletRow[] {
  const extra = new Map<string, { credits: number; calls: number }>();
  let stray = { credits: 0, calls: 0 };
  for (const o of view.month.other ?? []) {
    const home = WALLET_SPEND_HOME[o.service];
    if (home && view.services.some((s) => s.id === home)) {
      const at = extra.get(home) ?? { credits: 0, calls: 0 };
      extra.set(home, { credits: at.credits + o.credits, calls: at.calls + o.calls });
    } else stray = { credits: stray.credits + o.credits, calls: stray.calls + o.calls };
  }
  const rows: WalletRow[] = view.services
    .map((s) => {
      const more = extra.get(s.id);
      return {
        id: s.id,
        service: s,
        credits: s.monthCredits + (more?.credits ?? 0),
        calls: (s.monthCalls ?? 0) + (more?.calls ?? 0),
        share: 0,
      };
    })
    .filter((r) => r.service?.served || r.credits > 0);
  if (stray.credits > 0) rows.push({ id: "other", service: null, ...stray, share: 0 });
  const order = new Map(view.services.map((s, i) => [s.id as string, i]));
  rows.sort((a, b) => b.credits - a.credits || (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
  const total = rows.reduce((n, r) => n + r.credits, 0);
  return rows.map((r) => ({ ...r, share: total > 0 ? r.credits / total : 0 }));
}

/**
 * What the wallet's words may name as paid, in the order they are said, each with the services that make it true: the
 * navigator is the Doug's own affair and names nothing.
 */
export const WALLET_OFFERS = [
  { id: "media", services: ["media"] },
  { id: "calls", services: ["house-voice", "gpt-live", "gemini-live", "phone-call"] },
  { id: "speech", services: ["speech"] },
  { id: "voiceNotes", services: ["tts"] },
  { id: "search", services: ["web-search"] },
  { id: "pages", services: ["web-scrape"] },
  { id: "places", services: ["places"] },
  { id: "jev", services: ["jev"] },
  { id: "reserve", services: ["house-ai"] },
  { id: "fixedIp", services: ["fixed-ip"] },
] as const satisfies readonly { id: string; services: readonly WalletServiceId[] }[];

export type WalletOfferId = (typeof WALLET_OFFERS)[number]["id"];

/**
 * What this server may promise the wallet pays: only what a service it says it serves does (`GET …/wallet`, which on a
 * relayed server is the relay's own list). Empty before it answered.
 */
export function walletOffers(view: Pick<WalletView, "services"> | null | undefined): WalletOfferId[] {
  const served = new Set(view?.services.filter((s) => s.served).map((s) => s.id));
  return WALLET_OFFERS.filter((o) => o.services.some((s) => served.has(s))).map((o) => o.id);
}

type Packs = readonly WalletView["packs"][number][];

/** Reais per credit at the packs' base price: the first pack's (the catalog lists the base first). Null without packs. */
export function brlPerCredit(packs: Packs): number | null {
  const base = packs[0];
  return base && base.credits > 0 ? base.brl / base.credits : null;
}

/** What the balance is worth in reais at the base price; null with no packs or no balance read. */
export function walletWorthBrl(view: Pick<WalletView, "balance" | "packs">): number | null {
  const rate = brlPerCredit(view.packs);
  return rate === null || view.balance === null ? null : view.balance * rate;
}

/** Each pack's bonus against the base price, a whole percent: 0 for the base and anything under 1%. */
export function packBonus(packs: Packs, pack: WalletView["packs"][number]): number {
  const rate = brlPerCredit(packs);
  if (rate === null || pack.brl <= 0) return 0;
  const percent = Math.round((pack.credits * rate * 100) / pack.brl - 100);
  return percent >= 1 ? percent : 0;
}

/** The pack the catalog highlights ("Mais escolhido"), or none. */
export const highlightedPack = (packs: Packs) => packs.find((p) => p.highlight) ?? null;

/** The margin over the provider's cost as a percent ("custo + 15%"): `marginBps` / 100, at most one decimal. */
export const marginPercent = (pricing: WalletView["pricing"]) => Math.round(pricing.marginBps / 10) / 10;

/** How long the balance lasts at the month's pace, as the apps say it. */
export type WalletPace = { unit: "days" | "weeks" | "months"; count: number } | { unit: "year" };

/** The fewest days of the month gone before its pace says anything: a first week's spend says too little. */
export const PACE_MIN_DAYS = 7;

/**
 * How long the balance lasts at the pace of this month's spend: the month's credits over the days since its start,
 * only with at least `PACE_MIN_DAYS` gone, some spend and some balance. Otherwise null, never a guess.
 */
export function walletPace(view: Pick<WalletView, "balance" | "month">, now = new Date()): WalletPace | null {
  const since = Date.parse(view.month.since);
  const days = (now.getTime() - since) / 86_400_000;
  if (!Number.isFinite(days) || days < PACE_MIN_DAYS) return null;
  if (!(view.month.credits > 0) || view.balance === null || view.balance <= 0) return null;
  const lasts = view.balance / (view.month.credits / days);
  if (lasts >= 365) return { unit: "year" };
  if (lasts >= 60) return { unit: "months", count: Math.round(lasts / 30) };
  if (lasts >= 14) return { unit: "weeks", count: Math.round(lasts / 7) };
  return { unit: "days", count: Math.max(1, Math.floor(lasts)) };
}

/** The newest approved top-up, for the card's facts; null with none. */
export function lastTopup(history: Pick<WalletHistory, "topups"> | null | undefined) {
  const approved = (history?.topups ?? []).filter((t) => t.status === "approved");
  if (approved.length === 0) return null;
  const at = (t: (typeof approved)[number]) => Date.parse(t.approvedAt ?? t.createdAt);
  return approved.reduce((a, b) => (at(b) > at(a) ? b : a));
}

/**
 * A balance short enough for the rail's width at any size: the language's compact form ("24 mil", "1,2 mi", "24K"),
 * whole below a thousand. The whole number goes in its label.
 */
export function compactCredits(credits: number, language: string): string {
  const n = Math.max(0, Math.floor(credits));
  if (n < 1000) return new Intl.NumberFormat(language).format(n);
  // One decimal while the short number is a single digit ("1,2 mil", "3,4 mi"), none past it ("24 mil", "120 mi").
  const lead = n / 1000 ** Math.floor(Math.log10(n) / 3);
  return new Intl.NumberFormat(language, { notation: "compact", maximumFractionDigits: lead < 10 ? 1 : 0 }).format(n);
}

/** A service id of the list (`WALLET_COUNT_UNIT` holds every one). */
export const isWalletServiceId = (id: string): id is WalletServiceId => Object.hasOwn(WALLET_COUNT_UNIT, id);

/** Whether a price can be said in words here. */
export const sayablePrice = (price: WalletServiceView["price"]): price is { unit: WalletPriceUnit; credits: number } =>
  price !== null && (WALLET_PRICE_UNITS as readonly string[]).includes(price.unit);

import { hasWallet, walletUnreached } from "./flags";

export { hasWallet, walletUnreached };

/** How often the wallet's page asks again while the server hasn't reached the wallet. */
export const WALLET_UNREACHED_ASK_MS = 30_000;

/** Where a "buy credits" leads: Doug Wallet's page, or Mídia (with its own top-up) on a server from before the wallet. */
export type CreditsPlace = "wallet" | "media";

/**
 * The one rule behind every "buy credits", on the web and the phone: where this server has no wallet (`wallet: null`:
 * none set up, or a relay it never reached, docs/adr/doug-0135-doug-wallet.md §7) nothing offers to buy credits, since
 * the page it would open could only refuse. A server from before the wallet says nothing of one (`wallet` absent) and
 * keeps its top-up on Mídia. Null too while the server hasn't said.
 */
export function creditsPlace(
  config: { wallet?: "direct" | "relay" | null; zimMedia?: boolean } | null | undefined,
): CreditsPlace | null {
  if (hasWallet(config)) return "wallet";
  return config && config.wallet === undefined && config.zimMedia ? "media" : null;
}

/** One service of the view where the wallet answers for it here, for a card that says so first; else null. */
export function walletServiceOf(view: WalletView | undefined, id: WalletServiceId): WalletServiceView | null {
  const s = view?.services.find((x) => x.id === id);
  return s?.served ? s : null;
}

/**
 * Under this many credits the wallet "runs low" (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-06): the same line
 * the server's notices use (`WALLET_LOW_CREDITS` in `packages/engine/src/wallet/alerts.ts`), so the rail and the
 * notice never disagree.
 */
export const WALLET_LOW_CREDITS = 50;

/** Whether the balance asks for a top-up: `empty` below one credit, `low` under the line, else null. */
export function walletAlert(
  view: Pick<WalletView, "available" | "balance"> | null | undefined,
): "low" | "empty" | null {
  if (!view?.available || view.balance === null) return null;
  if (view.balance < 1) return "empty";
  return view.balance < WALLET_LOW_CREDITS ? "low" : null;
}

/** The ledger kinds the apps have words for; a kind the wallet service adds later reads as a plain entry. */
export const WALLET_LEDGER_KINDS = ["topup", "welcome", "reserve", "release", "adjust", "call", "ai", "usage"] as const;
export type WalletLedgerKind = (typeof WALLET_LEDGER_KINDS)[number];

/** A ledger row's kind as the apps word it: `other` for one they don't know yet, never a raw key. */
export const ledgerKindWord = (kind: string): WalletLedgerKind | "other" =>
  (WALLET_LEDGER_KINDS as readonly string[]).includes(kind) ? (kind as WalletLedgerKind) : "other";
