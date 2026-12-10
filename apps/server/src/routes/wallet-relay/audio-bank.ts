import { createS3BlobStore } from "@dougbot/adapters";
import type { Config } from "@dougbot/config";
import {
  type AudioBankHit,
  type AudioBankIndex,
  type AudioBankQuery,
  parseAudioBankIndex,
  searchAudioBank,
  toAudioBankHit,
} from "@dougbot/engine/video-audio-bank";
import type { Context } from "hono";
import { z } from "zod";
import { relayError, requireOrg, type WalletRelayDeps, type WalletRelayEnv, walletRelayRouter } from "./kit";

/**
 * The relayed audio bank is free for self-hosted servers (docs/adr/doug-0135-doug-wallet.md addendum 2026-12-05): no
 * credit, but never the whole bank to one caller. Searches per installation per minute (an agent's video asks a handful),
 * and sounds handed out per installation per day (a long day of editing uses a few dozen).
 */
export const WALLET_RELAY_AUDIO_BANK_LIMIT = { limit: 20, windowMs: 60_000 };
export const WALLET_RELAY_AUDIO_BANK_DAILY = { limit: 300, windowMs: 86_400_000 };

const INDEX_TTL_MS = 5 * 60 * 1000;
/** A found sound's signed address lasts this long: enough to download it now, never a link that lasts the day. */
export const AUDIO_BANK_SIGNED_URL_TTL_SEC = 900;

export interface WalletRelayAudioBankDeps {
  search: (query: AudioBankQuery) => Promise<{ hits: AudioBankHit[]; total: number }>;
}

const SearchSchema = z.object({
  kind: z.enum(["sfx", "music", "all"]).optional(),
  query: z.string().max(200).optional(),
  category: z.string().max(60).optional(),
  mood: z.string().max(60).optional(),
  maxDurationMs: z.number().int().positive().optional(),
  excludeIds: z.array(z.string().max(200)).max(500).optional(),
  limit: z.number().int().min(1).max(25).optional(),
});

/**
 * S3-backed searcher for the house's audio bank (`SONY_AUDIO_BANK_S3_*`, docs/adr/doug-0136): reads `index.json`
 * through SigV4 (`pathStyle: true`, cached in memory for 5 minutes) and returns matching entries with presigned GET
 * URLs so callers and rendering workers can fetch tracks/SFX directly with no S3 credentials.
 */
export function createS3AudioBankSearcher(
  config: Pick<
    Config,
    | "SONY_AUDIO_BANK_S3_BUCKET"
    | "SONY_AUDIO_BANK_S3_ACCESS_KEY_ID"
    | "SONY_AUDIO_BANK_S3_SECRET_ACCESS_KEY"
    | "SONY_AUDIO_BANK_S3_ENDPOINT"
    | "SONY_AUDIO_BANK_S3_REGION"
    | "STORAGE_HOST_ENDPOINT"
    | "STORAGE_HOST_REGION"
  >,
) {
  const endpoint = config.SONY_AUDIO_BANK_S3_ENDPOINT ?? config.STORAGE_HOST_ENDPOINT;
  const bucket = config.SONY_AUDIO_BANK_S3_BUCKET;
  const accessKeyId = config.SONY_AUDIO_BANK_S3_ACCESS_KEY_ID;
  const secretAccessKey = config.SONY_AUDIO_BANK_S3_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;

  const store = createS3BlobStore({
    endpoint,
    region: config.SONY_AUDIO_BANK_S3_REGION ?? config.STORAGE_HOST_REGION ?? "garage",
    bucket,
    accessKeyId,
    secretAccessKey,
    pathStyle: true,
  });

  let cached: { at: number; index: AudioBankIndex } | null = null;
  let pending: Promise<AudioBankIndex> | null = null;

  const loadIndex = async () => {
    const now = Date.now();
    if (cached && now - cached.at < INDEX_TTL_MS) return cached.index;
    if (pending) return pending;
    pending = (async () => {
      const obj = await store.get("index.json");
      if (!obj) throw new Error("the audio bank has no index.json");
      const parsed = parseAudioBankIndex(JSON.parse(Buffer.from(obj.body).toString("utf8")));
      cached = { at: Date.now(), index: parsed };
      return parsed;
    })().finally(() => {
      pending = null;
    });
    return pending;
  };

  return {
    async search(query: AudioBankQuery): Promise<{ hits: AudioBankHit[]; total: number; source: "s3" }> {
      const index = await loadIndex();
      const matched = searchAudioBank(index, query);
      const hits = await Promise.all(
        matched.map(async (entry) => {
          const url = entry.url?.startsWith("https://")
            ? entry.url
            : ((await store.signedUrl(entry.path, { expiresInSeconds: AUDIO_BANK_SIGNED_URL_TTL_SEC })) ?? undefined);
          return toAudioBankHit(entry, url ? { url } : {});
        }),
      );
      return { hits, total: index.entries.length, source: "s3" };
    },
  };
}

/**
 * Doug Audio Bank at the wallet relay (`POST /api/wallet-relay/v1/audio-bank/search`): registered installations
 * that aren't blocked search recorded SFX and tracks for one of their workspaces (`requireOrg`, as every paid route)
 * and receive presigned URLs, good for `AUDIO_BANK_SIGNED_URL_TTL_SEC`, for direct download. Free, and bounded per
 * installation: `WALLET_RELAY_AUDIO_BANK_LIMIT` searches a minute and `WALLET_RELAY_AUDIO_BANK_DAILY` sounds a day;
 * past the day's sounds a search answers what is left of them, then 429.
 */
export function walletRelayAudioBankRoutes(deps: WalletRelayDeps) {
  const app = walletRelayRouter();
  app.use("/audio-bank/*", requireOrg);

  app.post("/audio-bank/search", async (c) => {
    const taken = await deps.rateLimiter.consume(
      `wallet-relay:audio-bank:${c.get("installation").id}`,
      WALLET_RELAY_AUDIO_BANK_LIMIT,
    );
    if (!taken.allowed) return limited(c, taken.resetAt);
    const bank = deps.services?.audioBank;
    if (!bank) return relayError(c, 404, "audio_bank_unavailable", "This relay has no audio bank");
    const raw = await c.req.json().catch(() => null);
    const parsed = SearchSchema.safeParse(raw ?? {});
    if (!parsed.success) return relayError(c, 400, "invalid_request", "Invalid audio bank query");
    try {
      const result = await bank.search(parsed.data);
      // Each sound handed out takes one of the installation's day; what is past it is never sent.
      const hits: AudioBankHit[] = [];
      let resetAt: Date | null = null;
      for (const hit of result.hits) {
        const day = await deps.rateLimiter.consume(
          `wallet-relay:audio-bank:day:${c.get("installation").id}`,
          WALLET_RELAY_AUDIO_BANK_DAILY,
        );
        if (!day.allowed) {
          resetAt = day.resetAt;
          break;
        }
        hits.push(hit);
      }
      if (resetAt && hits.length === 0 && result.hits.length > 0) return limited(c, resetAt);
      c.header("cache-control", "no-store");
      return c.json({ ...result, hits }, 200);
    } catch {
      return relayError(c, 503, "audio_bank_unavailable", "The audio bank could not be reached", { retryable: true });
    }
  });

  return app;
}

function limited(c: Context<WalletRelayEnv>, resetAt: Date) {
  c.header("retry-after", String(Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))));
  return relayError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
}
