import { createHash, createHmac } from "node:crypto";

/**
 * The Zim Mídia service (ADR doug-0011): image and video generation through the Zim's provider accounts, paid from
 * a credit wallet per workspace. The provider keys and the wallet live in that service; this server only signs its
 * calls (`ZIM_MEDIA_URL`, `ZIM_MEDIA_SECRET`) and never hands an address of the service to a browser.
 */

/** What a video model takes besides the prompt, as the Zim Studio offers it. */
export interface MediaInputs {
  /** Reference images (multi-reference). */
  images: number;
  /** Reference videos. */
  videos: number;
  /** Reference audios. */
  audios: number;
  firstFrame: boolean;
  /** A last frame, only with a first one. */
  lastFrame: boolean;
  /** A quality that takes another number of reference images than `images`. */
  imagesByQuality?: Record<string, number>;
  /** References or frames, never both in one request. */
  framesOrRefs?: boolean;
  /** The only picture it takes is the first frame. */
  firstFrameOnly?: boolean;
}

/**
 * The Studio's names for what a quality does: `text_to_video`, `multi_reference`, `first_n_last_frames`,
 * `video_reference`, `edit`, `extend`.
 */
export type MediaMode = string;

/** The modes a request may name (`MediaRequest.mode`); without one the service works it out from the files. */
export const MEDIA_MODES = [
  "text_to_video",
  "multi_reference",
  "first_n_last_frames",
  "video_reference",
  "edit",
  "extend",
] as const;
/**
 * A request's mode: one of `MEDIA_MODES`, or a newer one a catalog v2 names in a model's `modes`
 * (docs/adr/doug-0168-media-catalog-in-the-cloud.md); the service holds each model to its own.
 */
export type MediaRequestMode = string;
/** What a request's `mode` may look like, whatever the catalog names. */
export const MEDIA_MODE_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * One way in a video model offers at one quality, as a catalog v2 describes it
 * (docs/adr/doug-0168-media-catalog-in-the-cloud.md): the slots the page draws and the service's name for it, so a
 * mode added in the cloud shows on every server without an update.
 */
export interface MediaModeEntry {
  /** The page's name: `text`, `first`, `frames`, `references`, `video_reference`, `edit`, `extend`, or a newer one. */
  id: string;
  /** The service's name, sent as the request's `mode`. */
  service: string;
  /** For a mode the apps have no words for: its name and a line about it, by language (`pt`, `en`). */
  label?: Record<string, string>;
  hint?: Record<string, string>;
  firstFrame: boolean;
  lastFrame: boolean;
  /** The one video the mode works on, its own large slot. */
  video: boolean;
  images: number;
  videos: number;
  audios: number;
  /** The modes to fall back on when this one isn't offered any more, nearest first. */
  near?: string[];
}

/**
 * What reference pictures add to a price (a catalog v2's): each one past the first `free` costs `credits`; `base` is
 * an image's price before rounding, which the service rounds once with them.
 */
export interface MediaRefPrice {
  free: number;
  credits: number;
  base?: number;
}

/** The catalog version this server reads (`GET /v1/catalog?v=2`). */
export const MEDIA_CATALOG_VERSION = 2;

export interface MediaModel {
  id: string;
  kind: "image" | "video";
  label: string;
  description: string;
  /** What it's best at, a few words (newer catalogs). */
  bestFor?: string;
  /** Just added to the catalog (newer catalogs). */
  isNew?: boolean;
  qualities: string[];
  defaultQuality: string;
  aspects: string[];
  /** Only where the aspects change with the quality. */
  aspectsByQuality?: Record<string, string[]>;
  /** Images: how many reference pictures (0 takes none). */
  maxRefs?: number;
  /** Videos. */
  durations?: { min: number; max: number; fixed?: number[]; default: number };
  audio?: "optional" | "always" | "none";
  /** The older form of `inputs.firstFrame`. */
  firstFrame?: boolean;
  inputs?: MediaInputs;
  modesByQuality?: Record<string, MediaMode[]>;
  prices: Record<string, number | { perSecond: boolean; credits: number; silentCredits: number }>;
  /** Catalog v2: the ways in per quality, read before `inputs` and `modesByQuality`. */
  modes?: Record<string, MediaModeEntry[]>;
  /** Catalog v2: whose model it is, for its logo (`zim`, `google`, `bytedance`…). */
  brand?: string;
  /** Catalog v2: what reference pictures add per quality, where they cost anything. */
  refPrices?: Record<string, MediaRefPrice>;
}

export interface MediaPack {
  id: string;
  brl: number;
  credits: number;
  highlight?: boolean;
}

export interface MediaRequest {
  model: string;
  prompt: string;
  quality?: string;
  aspect?: string;
  seconds?: number;
  audio?: boolean;
  /** Tokens from `uploadRef`: reference images. */
  refs?: string[];
  /** An image token. */
  firstFrame?: string;
  /** An image token, only with `firstFrame`. */
  lastFrame?: string;
  /** Video tokens. */
  videoRefs?: string[];
  /** Audio tokens. */
  audioRefs?: string[];
  /**
   * What to do with the files, the Studio's mode: an `edit` or `extend` changes or continues the one video in
   * `videoRefs`, where the same files alone would read as references. Left out, the service works it out.
   */
  mode?: MediaRequestMode;
}

export type MediaRefKind = "image" | "video" | "audio";

/** A file the service keeps for a day to hand its provider; `seconds` for a video or an audio, measured there. */
export interface MediaRef {
  ref: string;
  kind: MediaRefKind;
  seconds?: number;
}

export interface MediaQuote {
  model: string;
  kind: "image" | "video";
  quality: string;
  aspect: string;
  seconds: number;
  audio: boolean;
  credits: number;
}

export interface MediaActor {
  type: "user" | "agent";
  id: string;
  name?: string;
}

export interface MediaGeneration {
  id: string;
  kind: "image" | "video";
  model: string;
  options: { quality: string; aspect: string; seconds: number; audio: boolean };
  prompt: string;
  credits: number;
  actor: MediaActor;
  status: "running" | "succeeded" | "failed";
  outputType: string | null;
  error: { code: string | null; message: string | null } | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface MediaLedgerRow {
  id: number;
  kind: "topup" | "welcome" | "reserve" | "release" | "adjust" | "call" | "ai" | "usage";
  /** A `usage` row's service (docs/adr/doug-0135-doug-wallet.md §4). */
  service?: string | null;
  credits: number;
  balance_after: number;
  generation_id: string | null;
  topup_id: string | null;
  note: string | null;
  created_at: string;
}

export interface MediaTopup {
  id: string;
  pack: string;
  amountBrl: number;
  credits: number;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  approvedAt: string | null;
}

/**
 * The fixed Brazilian IP (docs/adr/doug-0075-ip-fixo.md): a residential proxy the service rents per workspace and
 * charges monthly from the same wallet. `on` carries its address and credentials, which this server seals and hands
 * only to its own computers' runners and its own reads, never to a client.
 */
export interface MediaProxy {
  status: "off" | "on" | "no_credit" | "none_available";
  proxy?: {
    protocol: "http" | "socks5";
    host: string;
    port: number;
    username: string;
    password: string;
    country: "BR";
  };
  /** The month's price in credits. */
  monthlyCredits: number;
  /** When the next month is charged (ISO). */
  renewsAt?: string;
}

/** The wallet's fixed IP: read, turn on (charges the first month), turn off, and swap to another address for free. */
export interface ZimMediaProxy {
  get(orgId: string): Promise<MediaProxy>;
  /** 402 `no_credit`, 409 `none_available` as `ZimMediaError`s. Idempotent. */
  on(orgId: string): Promise<MediaProxy>;
  off(orgId: string): Promise<MediaProxy>;
  replace(orgId: string, reason?: "blocked" | "unreachable"): Promise<MediaProxy>;
}

/** What the wallet paid since a date, by service (docs/adr/doug-0135-doug-wallet.md §4). */
export interface MediaUsage {
  since: string;
  credits: number;
  services: { service: string; credits: number; calls: number }[];
}

/** What a metered call's charge took (docs/adr/doug-0135-doug-wallet.md §4). */
export interface MediaCharge {
  credits: number;
  unpaid: number;
  balance: number;
  repeated: boolean;
}

export interface ZimMedia {
  /**
   * How this server reaches the wallet (docs/adr/doug-0135-doug-wallet.md §2): `direct` signs its own calls, `relay`
   * sends them through TALOS's wallet relay, which never lets it charge (`chargeCall`, `chargeAi`, `chargeUsage`).
   */
  readonly mode: "direct" | "relay";
  /** Relay servers: whether the relay answered lately (true until a call fails, true again after one succeeds). */
  available?(): boolean;
  /**
   * Relay servers: whether this installation ever reached its relay (it has an identity there). One that never did
   * has no wallet to show: the apps are told of none (docs/adr/doug-0135-doug-wallet.md §7).
   */
  known?(): boolean;
  /** The fixed Brazilian IP (docs/adr/doug-0075-ip-fixo.md); absent on a service that has none. */
  proxy?: ZimMediaProxy;
  /**
   * `calls`: each house voice's price in credits per minute: `qwen` for phone calls (docs/adr/doug-0035-phone-calls.md),
   * `qwen-live` for calls inside the apps (docs/adr/doug-0036-house-voice.md).
   */
  catalog(): Promise<{
    models: MediaModel[];
    packs: MediaPack[];
    calls?: Record<string, { creditsPerMinute: number }>;
    /** The house AI's price in credits per million tokens (docs/adr/doug-0047-house-ai.md). */
    ai?: Record<string, { creditsPerMillionTokens: { input: number; cachedInput: number; output: number } }>;
    /** What a metered service's cost turns into (docs/adr/doug-0135-doug-wallet.md §3); absent on an older service. */
    usage?: { creditsPerUsd: number; marginBps: number };
  }>;
  quote(request: MediaRequest): Promise<MediaQuote>;
  balance(orgId: string, withLedger?: boolean): Promise<{ balance: number; ledger?: MediaLedgerRow[] }>;
  uploadRef(orgId: string, bytes: Uint8Array, contentType: string): Promise<MediaRef>;
  generate(
    orgId: string,
    input: { idempotencyKey: string; actor: MediaActor; request: MediaRequest },
  ): Promise<{ generation: MediaGeneration; balance: number }>;
  generation(orgId: string, id: string): Promise<MediaGeneration>;
  generations(orgId: string, options?: { limit?: number; actorId?: string }): Promise<MediaGeneration[]>;
  /** The finished file's bytes, streamed through this server. */
  file(orgId: string, id: string): Promise<{ bytes: Uint8Array; contentType: string }>;
  topup(
    orgId: string,
    input: { pack: string; returnUrl: string; payer?: { email?: string; name?: string }; requestedBy: MediaActor },
  ): Promise<{ topup: MediaTopup; checkoutUrl: string }>;
  topupStatus(orgId: string, id: string): Promise<{ topup: MediaTopup; balance: number }>;
  topups(orgId: string): Promise<MediaTopup[]>;
  /**
   * A call on a house voice that ended, charged by the second from the same wallet: a phone call (`qwen`,
   * docs/adr/doug-0035-phone-calls.md) or one inside the apps (`qwen-live`, docs/adr/doug-0036-house-voice.md). The same
   * key charges once; the balance never goes below zero (`unpaid` is what was left).
   */
  chargeCall(
    orgId: string,
    input: { idempotencyKey: string; engine: "qwen" | "qwen-live"; seconds: number },
  ): Promise<{ credits: number; unpaid: number; balance: number; repeated: boolean }>;
  /**
   * One call of the house AI (docs/adr/doug-0047-house-ai.md), charged by its tokens from the same wallet. The same key
   * charges once; the balance never goes below zero (`unpaid`); the fraction of a credit stays in the wallet for the
   * next call, so a call never costs more than its tokens.
   */
  chargeAi(
    orgId: string,
    input: {
      idempotencyKey: string;
      model: "deepseek-flash";
      inputTokens: number;
      cachedInputTokens: number;
      outputTokens: number;
    },
  ): Promise<{ credits: number; unpaid: number; balance: number; repeated: boolean }>;
  /**
   * A metered service's calls (docs/adr/doug-0135-doug-wallet.md §4), charged by their provider cost plus the wallet's
   * margin. The same key charges once; the balance never goes below zero (`unpaid`); fractions of a credit stay in the
   * wallet for the next charge. `direct` only.
   */
  chargeUsage(
    orgId: string,
    input: { idempotencyKey: string; service: string; costNanoUsd: number; calls?: number; note?: string },
  ): Promise<MediaCharge>;
  /** What the wallet paid since `since` (default: the UTC month's start), by service; empty on a service without it. */
  usage(orgId: string, since?: Date): Promise<MediaUsage>;
}

/**
 * How this server's calls reach the wallet service: `path` is the service's own (`/v1/catalog`). Resolves the answer
 * when it is a 2xx; throws `ZimMediaError` with the service's words for a refusal, 502 when it didn't answer.
 */
export type ZimMediaTransport = (
  method: string,
  path: string,
  body?: Uint8Array | string,
  contentType?: string,
  timeoutMs?: number,
) => Promise<Response>;

/** What the service said no with: `status` is its HTTP status (402 is "not enough credits", with `needed`/`balance`). */
export class ZimMediaError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly needed?: number,
    readonly balance?: number,
  ) {
    super(message);
    this.name = "ZimMediaError";
  }
}

const CLIENT = "talos";

/** The service's request signature (its `src/auth.ts`): HMAC-SHA256 over time, method, path and the body's hash. */
export function zimMediaAuthorization(
  secret: string,
  method: string,
  path: string,
  body: Uint8Array | string,
  now = Date.now(),
): string {
  const ts = Math.floor(now / 1000);
  const digest = createHash("sha256").update(body).digest("hex");
  const sig = createHmac("sha256", secret).update(`${ts}\n${method.toUpperCase()}\n${path}\n${digest}`).digest("hex");
  return `ZimMidia client=${CLIENT},ts=${ts},sig=${sig}`;
}

/** The refusal in a wallet service's answer (`{ error, code, needed, balance }`) or a relay's (`{ error: { code, … } }`). */
export async function zimMediaRefusal(res: Response): Promise<ZimMediaError> {
  const json = (await res.json().catch(() => ({}))) as {
    error?: string | { code?: string; message?: string; params?: { balance?: number; needed?: number } };
    code?: string;
    needed?: number;
    balance?: number;
  };
  if (json.error && typeof json.error === "object") {
    return new ZimMediaError(
      json.error.message ?? `O serviço de mídia recusou (HTTP ${res.status}).`,
      res.status,
      json.error.code,
      json.error.params?.needed,
      json.error.params?.balance,
    );
  }
  return new ZimMediaError(
    json.error ?? `O serviço de mídia recusou (HTTP ${res.status}).`,
    res.status,
    json.code,
    json.needed,
    json.balance,
  );
}

/** The wallet service reached straight, every call signed with this server's secret (`ZIM_MEDIA_URL`, `ZIM_MEDIA_SECRET`). */
export function zimMediaHmacTransport(options: {
  url: string;
  secret: string;
  fetch?: typeof fetch;
}): ZimMediaTransport {
  const base = new URL(options.url.replace(/\/$/, ""));
  const doFetch = options.fetch ?? fetch;
  return async (method, path, body, contentType, timeoutMs = 30_000) => {
    const full = `${base.pathname.replace(/\/$/, "")}${path}`;
    const payload = body ?? "";
    let res: Response;
    try {
      res = await doFetch(new URL(full, base.origin), {
        method,
        headers: {
          authorization: zimMediaAuthorization(options.secret, method, full, payload),
          ...(body !== undefined ? { "content-type": contentType ?? "application/json" } : {}),
        },
        ...(body !== undefined ? { body: payload } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new ZimMediaError("O serviço de mídia não respondeu.", 502);
    }
    if (!res.ok) throw await zimMediaRefusal(res);
    return res;
  };
}

/** A wallet service reached straight (`direct`, docs/adr/doug-0135-doug-wallet.md §2). */
export function createZimMedia(options: { url: string; secret: string; fetch?: typeof fetch }): ZimMedia {
  return createZimMediaOver(zimMediaHmacTransport(options), { mode: "direct" });
}

const monthStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

/**
 * The wallet over any transport: signed straight to the service (`direct`) or through TALOS's wallet relay
 * (`relay`), where the same calls reach the same routes and charging is refused here without a request.
 */
export function createZimMediaOver(
  raw: ZimMediaTransport,
  options: { mode: "direct" | "relay"; available?: () => boolean; known?: () => boolean },
): ZimMedia {
  const json = async <T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> =>
    (await (
      await raw(method, path, body === undefined ? undefined : JSON.stringify(body), undefined, timeoutMs)
    ).json()) as T;
  const org = (orgId: string) => `/v1/wallets/${encodeURIComponent(orgId)}`;
  const relayed = options.mode === "relay";
  /** Charging is the relay's own: a relay server never reports a cost (docs/adr/doug-0135-doug-wallet.md §3). */
  const noCharges = () =>
    Promise.reject(
      new ZimMediaError("Charges go through TALOS's wallet relay, never from here.", 403, "relay_charges"),
    );

  return {
    mode: options.mode,
    ...(options.available ? { available: options.available } : {}),
    ...(options.known ? { known: options.known } : {}),
    catalog: () => json("GET", `/v1/catalog?v=${MEDIA_CATALOG_VERSION}`),
    quote: (request) => json("POST", "/v1/quote", request),
    balance: (orgId, withLedger) => json("GET", `${org(orgId)}/balance${withLedger ? "?ledger=1" : ""}`),
    async uploadRef(orgId, bytes, contentType) {
      // A video of up to 50 MB goes through two networks before the service measures it.
      const timeout = contentType.startsWith("video/") ? 300_000 : contentType.startsWith("audio/") ? 120_000 : 60_000;
      const res = await raw("POST", `${org(orgId)}/refs`, bytes, contentType, timeout);
      const body = (await res.json()) as Partial<MediaRef>;
      if (typeof body.ref !== "string") throw new ZimMediaError("O serviço de mídia não devolveu a referência.", 502);
      const kind: MediaRefKind =
        body.kind === "video" || body.kind === "audio" || body.kind === "image"
          ? body.kind
          : contentType.startsWith("video/")
            ? "video"
            : contentType.startsWith("audio/")
              ? "audio"
              : "image";
      return { ref: body.ref, kind, ...(typeof body.seconds === "number" ? { seconds: body.seconds } : {}) };
    },
    // The image providers answer within the call (up to two tries of two minutes).
    generate: (orgId, input) => json("POST", `${org(orgId)}/generations`, input, 300_000),
    generation: async (orgId, id) =>
      (
        await json<{ generation: MediaGeneration }>(
          "GET",
          `${org(orgId)}/generations/${encodeURIComponent(id)}`,
          undefined,
          60_000,
        )
      ).generation,
    generations: async (orgId, opts = {}) => {
      const q = new URLSearchParams({
        limit: String(opts.limit ?? 50),
        ...(opts.actorId ? { actor: opts.actorId } : {}),
      });
      return (await json<{ generations: MediaGeneration[] }>("GET", `${org(orgId)}/generations?${q}`)).generations;
    },
    async file(orgId, id) {
      const res = await raw(
        "GET",
        `${org(orgId)}/generations/${encodeURIComponent(id)}/file`,
        undefined,
        undefined,
        180_000,
      );
      return {
        bytes: new Uint8Array(await res.arrayBuffer()),
        contentType: res.headers.get("content-type")?.split(";")[0] ?? "application/octet-stream",
      };
    },
    topup: (orgId, input) => json("POST", `${org(orgId)}/topups`, input),
    topupStatus: (orgId, id) => json("GET", `${org(orgId)}/topups/${encodeURIComponent(id)}`),
    topups: async (orgId) => (await json<{ topups: MediaTopup[] }>("GET", `${org(orgId)}/topups`)).topups,
    chargeCall: (orgId, input) => (relayed ? noCharges() : json("POST", `${org(orgId)}/calls`, input)),
    chargeAi: (orgId, input) => (relayed ? noCharges() : json("POST", `${org(orgId)}/ai`, input)),
    chargeUsage: (orgId, input) => (relayed ? noCharges() : json("POST", `${org(orgId)}/usage`, input)),
    async usage(orgId, since) {
      const from = since ?? monthStart();
      try {
        return await json<MediaUsage>("GET", `${org(orgId)}/usage?since=${encodeURIComponent(from.toISOString())}`);
      } catch (error) {
        // A wallet service without the meter yet: nothing paid by service.
        if (error instanceof ZimMediaError && error.status === 404) {
          return { since: from.toISOString(), credits: 0, services: [] };
        }
        throw error;
      }
    },
    proxy: {
      get: (orgId) => json("GET", `${org(orgId)}/proxy`),
      on: (orgId) => json("PUT", `${org(orgId)}/proxy`, {}),
      off: (orgId) => json("DELETE", `${org(orgId)}/proxy`),
      replace: (orgId, reason) => json("POST", `${org(orgId)}/proxy/replace`, reason ? { reason } : {}),
    },
  };
}
