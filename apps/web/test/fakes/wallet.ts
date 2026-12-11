import type {
  ApiClient,
  MediaApi,
  MediaTopup,
  WalletHistory,
  WalletServiceId,
  WalletServiceView,
  WalletView,
} from "@talos/client";

/*
 * Doug Wallet for the web's tests (docs/adr/doug-0135-doug-wallet.md §9): the view the owner approved in the mockup
 * (24.380 credits, the month by service, four packs), its switches and history, and the Mídia top-ups it buys with.
 */

const SERVICES: WalletServiceId[] = [
  "media",
  "fixed-ip",
  "house-voice",
  "gpt-live",
  "jev",
  "house-ai",
  "navigator",
  "speech",
  "tts",
  "web-search",
  "web-scrape",
  "places",
];

export const service = (id: WalletServiceId, over: Partial<WalletServiceView> = {}): WalletServiceView => ({
  id,
  served: false,
  on: true,
  paidBy: "none",
  monthCredits: 0,
  monthCalls: 0,
  price: null,
  ...over,
});

/** The mockup's month: 3.485 credits, 100 of them phone calls under `phone`, transcription on a key of one's own. */
export function walletView(
  over: Partial<WalletView> = {},
  services: Partial<Record<WalletServiceId, Partial<WalletServiceView>>> = {},
): WalletView {
  const base: Partial<Record<WalletServiceId, Partial<WalletServiceView>>> = {
    "house-ai": { served: true, paidBy: "wallet", monthCredits: 2400, monthCalls: 1 },
    "fixed-ip": {
      served: true,
      paidBy: "wallet",
      monthCredits: 500,
      monthCalls: 1,
      price: { unit: "month", credits: 500 },
    },
    jev: { served: true, paidBy: "wallet", monthCredits: 345, monthCalls: 312 },
    media: { served: true, paidBy: "wallet", monthCredits: 140, monthCalls: 2 },
    "house-voice": { served: true, paidBy: "wallet", monthCredits: 0, price: { unit: "minute", credits: 20 } },
    speech: { served: true, paidBy: "own", monthCredits: 0 },
    "gpt-live": { served: true, paidBy: "wallet", price: { unit: "minute", credits: 72 } },
  };
  return {
    mode: "direct",
    available: true,
    balance: 24_380,
    packs: [
      { id: "p30", brl: 30, credits: 3000 },
      { id: "p100", brl: 100, credits: 10_500 },
      { id: "p250", brl: 250, credits: 27_500, highlight: true },
      { id: "p500", brl: 500, credits: 57_500 },
    ],
    canTopUp: true,
    editable: true,
    pricing: { creditsPerUsd: 1000, marginBps: 1500 },
    month: { since: "2026-12-01T00:00:00.000Z", credits: 3485, other: [{ service: "phone", credits: 100, calls: 3 }] },
    services: SERVICES.map((id) => service(id, { ...base[id], ...services[id] })),
    ...over,
  };
}

export const topup = (over: Partial<MediaTopup> = {}): MediaTopup => ({
  id: "tp_0123456789abcdef",
  pack: "p250",
  amountBrl: 250,
  credits: 27_500,
  status: "approved",
  createdAt: "2026-12-02T12:00:00.000Z",
  approvedAt: "2026-12-02T12:05:00.000Z",
  ...over,
});

export const history = (over: Partial<WalletHistory> = {}): WalletHistory => ({
  balance: 24_380,
  ledger: [
    {
      id: 3,
      kind: "usage",
      service: "jev",
      credits: -345,
      balanceAfter: 24_380,
      generationId: null,
      note: null,
      createdAt: "2026-12-03T10:00:00.000Z",
    },
    {
      id: 2,
      kind: "usage",
      service: "phone",
      credits: -100,
      balanceAfter: 24_725,
      generationId: null,
      note: null,
      createdAt: "2026-12-02T18:00:00.000Z",
    },
    {
      id: 1,
      kind: "topup",
      service: null,
      credits: 27_500,
      balanceAfter: 24_825,
      generationId: null,
      note: null,
      createdAt: "2026-12-02T12:05:00.000Z",
    },
  ],
  topups: [topup()],
  ...over,
});

export interface FakeWallet {
  view: WalletView;
  /** `PUT …/wallet/services/{id}` calls, in order. */
  switched: { service: string; on: boolean }[];
  historyAsked: number;
  /** `POST …/media/topups` calls. */
  bought: { pack: string; returnTo?: string }[];
  /** What `topupStatus` answers. */
  topupStatus: MediaTopup["status"];
}

/** Gives `api` the wallet (and the Mídia top-ups); `view: null` makes the view refuse (`wallet.unavailable`). */
export function withWallet(
  api: ApiClient,
  view: WalletView = walletView(),
  past: WalletHistory = history(),
): FakeWallet {
  const fake: FakeWallet = { view, switched: [], historyAsked: 0, bought: [], topupStatus: "approved" };
  api.wallet = {
    view: async () => fake.view,
    setService: async (_org, id, on) => {
      fake.switched.push({ service: id, on });
      fake.view = {
        ...fake.view,
        services: fake.view.services.map((s) =>
          s.id === id ? { ...s, on, paidBy: on ? (s.paidBy === "none" ? "wallet" : s.paidBy) : "none" } : s,
        ),
      };
      return fake.view;
    },
    history: async () => {
      fake.historyAsked += 1;
      return past;
    },
  };
  const media: Partial<MediaApi> = {
    topup: async (_org, pack, returnTo) => {
      fake.bought.push(returnTo ? { pack, returnTo } : { pack });
      return {
        topup: topup({ pack, status: "pending", approvedAt: null }),
        checkoutUrl: "https://mp.example/checkout",
      };
    },
    topupStatus: async (_org, id) => {
      const balance = (fake.view.balance ?? 0) + (fake.topupStatus === "approved" ? 27_500 : 0);
      if (fake.topupStatus === "approved") fake.view = { ...fake.view, balance };
      return { topup: topup({ id, status: fake.topupStatus }), balance };
    },
  };
  api.media = { ...api.media, ...media } as MediaApi;
  return fake;
}
