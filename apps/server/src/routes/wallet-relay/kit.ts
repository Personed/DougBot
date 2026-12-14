import type { RateLimiter, ZimMedia, ZimMediaTransport } from "@talos/adapters";
import type { Config } from "@talos/config";
import type { Database } from "@talos/db";
import type { WalletCharges } from "@talos/engine/wallet/charges";
import type { DougWallet } from "@talos/engine/wallet/doug-wallet";
import { isUuid, relayWalletKey, type WalletRelayInstallation } from "@talos/engine/wallet/relay";
import type { WalletServiceId } from "@talos/engine/wallet/services";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { apiError } from "../../http/errors";
import type { Logger } from "../../logger";
import type { WalletRelayAiDeps } from "./ai";
import type { WalletRelayAudioBankDeps } from "./audio-bank";
import type { WalletRelayGifsDeps } from "./gifs";
import type { WalletRelayJevDeps } from "./jev";
import type { WalletRelayPhoneDeps } from "./phone";
import type { WalletRelaySpeechDeps } from "./speech";
import type { WalletRelayVoiceDeps } from "./voice";
import type { WalletRelayWebDeps } from "./web";

/**
 * What a service router of TALOS's wallet relay needs (docs/adr/doug-0135-doug-wallet.md §5), so each one is small:
 * who is calling and for which workspace's wallet, whether that wallet can pay, and the relay's refusals. Every router
 * gets the same `WalletRelayDeps`. Nothing of a request or an answer is logged or stored: only what a call cost, by
 * `charges.charge`.
 */
export interface WalletRelayDeps {
  db: Database;
  config: Config;
  /** The relay's charges (it reaches the wallet service itself). */
  charges: WalletCharges;
  /** The wallet service, signed straight (`direct`). */
  media: ZimMedia;
  /** This server's wallet: which services it serves (its house keys) and the meter's pricing. */
  wallet: DougWallet;
  rateLimiter: RateLimiter;
  log?: Logger;
  /** Outbound calls to providers (tests inject a fake). */
  fetch?: typeof fetch;
  /** The wallet service's routes for the passthrough; absent: signed with `ZIM_MEDIA_URL` and `ZIM_MEDIA_SECRET`. */
  transport?: ZimMediaTransport;
  trustedProxies?: readonly string[];
  /** What each service's router needs beyond the above; a router without its slot serves nothing. */
  services?: WalletRelayServiceDeps;
}

/**
 * One slot per service router, each declared in the router's own file and filled where that service is wired
 * (`apps/server/src/engine.ts`), so no two services touch the same lines.
 */
export interface WalletRelayServiceDeps {
  jev?: WalletRelayJevDeps;
  voice?: WalletRelayVoiceDeps;
  ai?: WalletRelayAiDeps;
  speech?: WalletRelaySpeechDeps;
  web?: WalletRelayWebDeps;
  audioBank?: WalletRelayAudioBankDeps;
  /** GIF search, free for installations without a GIPHY key (addendum 2026-12-11). */
  gifs?: WalletRelayGifsDeps;
  /** The house phone line, where this server has one (addendum 2026-12-11). */
  phone?: WalletRelayPhoneDeps;
}

/** What `GET services` says of a served service besides its id: what a screen or an installation's client needs. */
export interface WalletRelayHint {
  /** What one unit costs the provider, in nano-USD (the wallet service adds the margin). */
  costNanoUsd?: number;
  /** The unit of that cost: `minute`, `hour`, `call`, `page`… */
  unit?: string;
  /** The provider's model, where an installation records it. */
  model?: string;
  /** The models a service runs, where an installation picks one (the navigator: Mercury besides OpenRouter's). */
  models?: string[];
}
export type WalletRelayHints = Partial<Record<WalletServiceId, WalletRelayHint>>;

export type WalletRelayEnv = {
  Variables: {
    deps: WalletRelayDeps;
    installation: WalletRelayInstallation;
    /** The workspace that pays (`x-talos-org`), set by `requireOrg`. */
    orgId: string;
    /** Its wallet's key at the wallet service: `relayWalletKey(installation, workspace)`. */
    wallet: string;
  };
};

/** A router of the relay: its routes declare `requireOrg` on their own paths (`app.use("/jev/*", requireOrg)`). */
export const walletRelayRouter = () => new Hono<WalletRelayEnv>();

/** A refusal in the API's shape, which `WalletRelayError.from` reads back on the installation. */
export function relayError(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  params?: Record<string, unknown>,
) {
  return apiError(c, status, code, message, params);
}

/** The workspace that pays, from `x-talos-org`: 400 `invalid_org` without a uuid there. */
export const requireOrg: MiddlewareHandler<WalletRelayEnv> = async (c, next) => {
  const orgId = c.req.header("x-talos-org") ?? "";
  if (!isUuid(orgId)) return relayError(c, 400, "invalid_org", "x-talos-org must be the workspace's uuid");
  c.set("orgId", orgId);
  c.set("wallet", relayWalletKey(c.get("installation").id, orgId));
  await next();
};

/**
 * The service a relay path serves, as its outage code says it (`<service>_unavailable`): a wallet whose balance can't
 * be read refuses as that service's outage (§5), the same answer the provider's own trouble gets.
 */
export function serviceOfPath(path: string): string {
  const rules: [RegExp, string][] = [
    [/\/jev\//, "jev"],
    [/\/speech\/speak/, "tts"],
    [/\/speech\//, "speech"],
    [/\/web\/search/, "web_search"],
    [/\/web\//, "web_scrape"],
    [/\/places\//, "places"],
    [/\/ai\/house\//, "house_ai"],
    [/\/ai\/navigator\//, "navigator"],
    [/\/voice\/gpt-live/, "gpt_live"],
    [/\/voice\/gemini/, "gemini_live"],
    [/\/gifs/, "gifs"],
    [/\/phone/, "phone_call"],
    [/\/voice\//, "house_voice"],
  ];
  return rules.find(([at]) => at.test(path))?.[1] ?? "wallet";
}

/** A wallet whose balance can't be read now: an outage of the service asked for, never credit (§5). */
export function walletUnknown(c: Context<WalletRelayEnv>) {
  return relayError(c, 503, `${serviceOfPath(c.req.path)}_unavailable`, "The wallet didn't answer. Try again later", {
    retryable: true,
  });
}

/**
 * Null when the workspace's wallet can pay `credits` (default one) beyond what is owed and held against it; else the
 * 402 `no_credit` answer, with its balance, or 503 `<service>_unavailable` when its balance can't be read (no recent
 * balance stands in), to return as it is.
 */
export async function payable(c: Context<WalletRelayEnv>, credits = 1): Promise<Response | null> {
  const { charges } = c.get("deps");
  const left = await charges.available(c.get("wallet"));
  if (left === null) return walletUnknown(c);
  if (left >= credits) return null;
  return relayError(c, 402, "no_credit", "The workspace's Doug Wallet has no credits for this", {
    balance: Math.max(0, Math.floor(left)),
  });
}
