import type { DougWallet } from "./wallet/doug-wallet";

/** The web tools' services Doug Wallet pays (docs/adr/doug-0135-doug-wallet.md §8.7). */
export type WebWalletService = "web-search" | "web-scrape" | "places";

/**
 * Web search, page reading and places paid by the workspace's Doug Wallet, the installation's side
 * (docs/adr/doug-0135-doug-wallet.md §8.7): what `web_search`, `image_search`, `web_fetch`, `web_map`, `web_crawl` and
 * `place_search` ask when the workspace has no way of its own for that service, before the free way (§1). The relay
 * answers in the provider's own shape, so the tools read it with the parsers they use for their own key.
 *
 * Only on a server that reaches the wallet through TALOS's relay: on a server with the house keys those keys are the
 * operator's, used as they always were (`billed_to` `platform`).
 */
export interface WebWallet {
  /** The wallet pays this service for the workspace now: ready, and no 402 for it in the last minute. */
  usable(orgId: string, service: WebWalletService): Promise<boolean>;
  /**
   * One call to the relay (`web/search`, `web/scrape`, `places/search`…), for the workspace. The relay's answer
   * whatever its status, or null when it can't serve now (no credit, which quiets the workspace for a minute, or no
   * answer at all): the tool goes its next way.
   */
  call(
    orgId: string,
    service: WebWalletService,
    path: string,
    init: { method?: "GET" | "POST" | "DELETE"; body?: unknown; timeoutMs: number },
  ): Promise<Response | null>;
}

/** How long a workspace whose wallet just said `no_credit` isn't asked again for a service. */
export const WEB_WALLET_QUIET_MS = 60_000;

export function createWebWallet(wallet: DougWallet | null, o: { now?: () => number } = {}): WebWallet | null {
  const relay = wallet?.mode === "relay" ? wallet.relay : null;
  if (!wallet || !relay) return null;
  const now = o.now ?? Date.now;
  const quiet = new Map<string, number>();
  const keyOf = (orgId: string, service: WebWalletService) => `${orgId}:${service}`;
  const hush = (orgId: string, service: WebWalletService) => {
    quiet.set(keyOf(orgId, service), now() + WEB_WALLET_QUIET_MS);
    // A workspace that ran out is read again from the wallet when its minute is over.
    wallet.forget(orgId);
    if (quiet.size > 10_000) for (const [k, until] of quiet) if (until <= now()) quiet.delete(k);
  };
  return {
    async usable(orgId, service) {
      const until = quiet.get(keyOf(orgId, service));
      if (until !== undefined) {
        if (until > now()) return false;
        quiet.delete(keyOf(orgId, service));
      }
      return (await wallet.ready(orgId, service).catch(() => "unavailable")) === "ready";
    },
    async call(orgId, service, path, init) {
      let res: Response;
      try {
        res = await relay.request(path, {
          method: init.method ?? "POST",
          org: orgId,
          ...(init.body === undefined ? {} : { body: JSON.stringify(init.body), contentType: "application/json" }),
          timeoutMs: init.timeoutMs,
        });
      } catch {
        // The relay didn't answer: an outage, never the workspace's fault.
        return null;
      }
      if (res.status === 402) {
        await res.body?.cancel().catch(() => undefined);
        hush(orgId, service);
        return null;
      }
      return res;
    },
  };
}
