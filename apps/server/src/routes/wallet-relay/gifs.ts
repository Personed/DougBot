import {
  GIF_ID_PATTERN,
  GIF_PAGE_MAX,
  GIF_SIZES,
  type GifProvider,
  type GifRating,
  type GifSize,
} from "@talos/adapters";
import type { Context } from "hono";
import { relayError, requireOrg, type WalletRelayDeps, type WalletRelayEnv, walletRelayRouter } from "./kit";

/**
 * GIF search at the wallet relay is free for other installations (docs/adr/doug-0135-doug-wallet.md, addendum
 * 2026-12-11), like the audio bank: no credit, but bounded per installation. Searches and trending pages a minute (a
 * picker typed into asks a few a second at most), and files, lookups and videos a minute (a picker's grid shows a page
 * of previews; the app's browsers keep each file).
 */
export const WALLET_RELAY_GIFS_SEARCH_LIMIT = { limit: 60, windowMs: 60_000 };
export const WALLET_RELAY_GIFS_MEDIA_LIMIT = { limit: 300, windowMs: 60_000 };

/** The relay's GIF provider: this server's own GIPHY (its key), set where the relay is wired. */
export interface WalletRelayGifsDeps {
  gifs: GifProvider;
}

/** Whether the relay serves GIFs now, for `GET services` (`capabilities.gifs`). */
export function walletRelayGifsServed(deps: WalletRelayDeps): boolean {
  return Boolean(deps.services?.gifs?.gifs.available());
}

/**
 * GIFs at the wallet relay (`/api/wallet-relay/v1/gifs/*`): `search`, `trending`, one GIF (`/{id}`), one of its files
 * (`/{id}/media`, an image) and its MP4 (`/{id}/video`). Answers carry only what the app sees of a GIF (id, title,
 * size) and the files' bytes: never the GIPHY key or GIPHY's addresses. Each call names one of the installation's
 * workspaces (`requireOrg`), which pays nothing.
 */
export function walletRelayGifsRoutes(deps: WalletRelayDeps) {
  const app = walletRelayRouter();
  app.use("/gifs/*", requireOrg);
  app.use("/gifs", requireOrg);

  const provider = () => {
    const gifs = deps.services?.gifs?.gifs;
    return gifs?.available() ? gifs : null;
  };
  const off = (c: Context<WalletRelayEnv>) => {
    c.header("x-dougbot-gifs", "off");
    return relayError(c, 404, "gifs_unavailable", "This relay has no GIFs");
  };
  const take = async (c: Context<WalletRelayEnv>, kind: "search" | "media") => {
    const taken = await deps.rateLimiter.consume(
      `wallet-relay:gifs:${kind}:${c.get("installation").id}`,
      kind === "search" ? WALLET_RELAY_GIFS_SEARCH_LIMIT : WALLET_RELAY_GIFS_MEDIA_LIMIT,
    );
    return taken.allowed ? null : limited(c, taken.resetAt);
  };
  const failed = (c: Context<WalletRelayEnv>) =>
    relayError(c, 503, "gifs_unavailable", "GIFs could not be reached", { retryable: true });

  app.get("/gifs/search", async (c) => {
    const refused = await take(c, "search");
    if (refused) return refused;
    const gifs = provider();
    if (!gifs) return off(c);
    const { limit, offset } = paging(c);
    const lang = c.req.query("lang");
    try {
      const page = await gifs.search({
        query: (c.req.query("q") ?? "").slice(0, 200),
        rating: ratingOf(c),
        ...(lang && /^[a-z]{2}$/i.test(lang) ? { lang: lang.toLowerCase() } : {}),
        limit,
        offset,
      });
      return c.json({ gifs: page.gifs.map(plain), next: page.next }, 200);
    } catch {
      return failed(c);
    }
  });

  app.get("/gifs/trending", async (c) => {
    const refused = await take(c, "search");
    if (refused) return refused;
    const gifs = provider();
    if (!gifs) return off(c);
    try {
      const page = await gifs.trending({ rating: ratingOf(c), ...paging(c) });
      return c.json({ gifs: page.gifs.map(plain), next: page.next }, 200);
    } catch {
      return failed(c);
    }
  });

  app.get("/gifs/:id/media", async (c) => {
    const refused = await take(c, "media");
    if (refused) return refused;
    const gifs = provider();
    if (!gifs) return off(c);
    const id = c.req.param("id");
    const size = (c.req.query("size") ?? "full") as GifSize;
    if (!GIF_ID_PATTERN.test(id) || !GIF_SIZES.includes(size)) return notFound(c);
    const file = await gifs.media(id, size, ratingOf(c)).catch(() => null);
    if (!file) return notFound(c);
    return new Response(file.body, {
      status: 200,
      headers: { "content-type": file.contentType, "cache-control": "private, max-age=86400" },
    });
  });

  app.get("/gifs/:id/video", async (c) => {
    const refused = await take(c, "media");
    if (refused) return refused;
    const gifs = provider();
    if (!gifs) return off(c);
    const id = c.req.param("id");
    if (!GIF_ID_PATTERN.test(id) || !gifs.video) return notFound(c);
    const video = await gifs.video(id, ratingOf(c)).catch(() => null);
    if (!video) return notFound(c);
    return new Response(video.bytes, {
      status: 200,
      headers: { "content-type": video.contentType, "cache-control": "private, max-age=86400" },
    });
  });

  app.get("/gifs/:id", async (c) => {
    const refused = await take(c, "media");
    if (refused) return refused;
    const gifs = provider();
    if (!gifs) return off(c);
    const id = c.req.param("id");
    if (!GIF_ID_PATTERN.test(id)) return notFound(c);
    try {
      const gif = await gifs.get(id, ratingOf(c));
      return gif ? c.json({ gif: plain(gif) }, 200) : notFound(c);
    } catch {
      return failed(c);
    }
  });

  return app;
}

/** Only what the app sees of a GIF: never a provider's address or anything else its object may carry. */
const plain = (gif: { id: string; title: string; width: number; height: number }) => ({
  id: gif.id,
  title: gif.title,
  width: gif.width,
  height: gif.height,
});

const ratingOf = (c: Context<WalletRelayEnv>): GifRating => (c.req.query("rating") === "pg" ? "pg" : "g");

function paging(c: Context<WalletRelayEnv>) {
  const number = (raw: string | undefined, fallback: number) => {
    const n = Number(raw);
    return Number.isFinite(n) ? Math.floor(n) : fallback;
  };
  return {
    limit: Math.min(Math.max(1, number(c.req.query("limit"), 24)), GIF_PAGE_MAX),
    offset: Math.max(0, number(c.req.query("offset"), 0)),
  };
}

const notFound = (c: Context<WalletRelayEnv>) => relayError(c, 404, "gif_not_found", "No such GIF");

function limited(c: Context<WalletRelayEnv>, resetAt: Date) {
  c.header("retry-after", String(Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))));
  return relayError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
}
