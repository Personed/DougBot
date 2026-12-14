import { decodeEntities } from "@talos/adapters";
import type { AnswerCard } from "@talos/ui/answer/cards";
import { fetchWebPicture, type WebPictureDeps } from "./live/web-pictures";
import { assertPublicHttpsUrl, outboundFetch } from "./net-guard";

/**
 * A reply's card pictures (docs/adr/doug-0054-rich-answers.md), fetched by the server and kept a while: the apps load
 * them from us, never from the site, so no person's address reaches it and a Google Places photo's key stays here.
 * A card's own picture (`image`: an address, or `gplaces:<name>`); else, for a page or a place with a site, the
 * picture the page names for itself (`og:image`, `twitter:image`). SVG is left out: a card shows a photo.
 */

export interface AnswerPictureDeps extends WebPictureDeps {
  googlePlacesKey?: string | null;
}

export interface AnswerPicture {
  bytes: Uint8Array;
  contentType: string;
}

/** Kept per card: what was found (or that nothing was, for a while), within a size for the whole process. */
const CACHE_BYTES = 96 * 1024 * 1024;
const MISS_TTL_MS = 10 * 60_000;
const HIT_TTL_MS = 6 * 60 * 60_000;
const PAGE_BYTES = 512 * 1024;
const PAGE_TIMEOUT_MS = 8_000;
const USER_AGENT = "Mozilla/5.0 (compatible; TALOS; +https://talos.app)";

type Held = { picture: AnswerPicture | null; at: number };
const cache = new Map<string, Held>();
let cachedBytes = 0;

function keep(key: string, picture: AnswerPicture | null) {
  const old = cache.get(key);
  if (old?.picture) cachedBytes -= old.picture.bytes.byteLength;
  cache.delete(key);
  cache.set(key, { picture, at: Date.now() });
  if (picture) cachedBytes += picture.bytes.byteLength;
  for (const [k, v] of cache) {
    if (cachedBytes <= CACHE_BYTES) break;
    if (v.picture) cachedBytes -= v.picture.bytes.byteLength;
    cache.delete(k);
  }
}

/** The picture a page names for itself in its head, or null. */
export function pagePictureOf(html: string, base: string): string | null {
  const head = html.slice(0, PAGE_BYTES);
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const name = /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    if (name !== "og:image" && name !== "og:image:url" && name !== "og:image:secure_url" && name !== "twitter:image")
      continue;
    const content = /\bcontent\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (!content) continue;
    try {
      const url = new URL(decodeEntities(content.trim()), base);
      if (url.protocol === "https:" || url.protocol === "http:") return url.toString().replace(/^http:/, "https:");
    } catch {}
  }
  return null;
}

/** A page's HTML head, through the public-address guard, redirects checked one by one. */
async function readPage(raw: string, deps: AnswerPictureDeps): Promise<{ html: string; url: string } | null> {
  const open = deps.fetch ?? outboundFetch({ resolveHost: deps.resolveHost });
  const signal = AbortSignal.timeout(PAGE_TIMEOUT_MS);
  let next = raw;
  for (let hop = 0; hop < 5; hop++) {
    const at = await assertPublicHttpsUrl(next.replace(/^http:\/\//i, "https://"), deps.resolveHost);
    const res = await open(at.toString(), {
      redirect: "manual",
      headers: { "user-agent": USER_AGENT, accept: "text/html" },
      signal,
    });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel().catch(() => undefined);
      next = new URL(location, at).toString();
      continue;
    }
    if (!res.ok || !/html/i.test(res.headers.get("content-type") ?? "") || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      chunks.push(chunk);
      size += chunk.byteLength;
      // The head is all that is read.
      if (size >= PAGE_BYTES || new TextDecoder().decode(chunk).includes("</head>")) break;
    }
    return { html: new TextDecoder().decode(Buffer.concat(chunks)), url: at.toString() };
  }
  return null;
}

/** Where a card's picture is, as an address the server may fetch; null when it has none to look for. */
async function pictureAddress(card: AnswerCard, deps: AnswerPictureDeps): Promise<string | null> {
  const image = card.image ?? null;
  if (image?.startsWith("gplaces:")) {
    const name = image.slice("gplaces:".length);
    if (!deps.googlePlacesKey || !/^places\/[\w-]+\/photos\/[\w-]+$/.test(name)) return null;
    return `https://places.googleapis.com/v1/${name}/media?maxWidthPx=640&key=${encodeURIComponent(deps.googlePlacesKey)}`;
  }
  if (image && /^https?:\/\//i.test(image)) return image;
  const page = card.kind === "image" ? null : card.kind === "place" ? card.website : (card.url ?? null);
  if (!page) return null;
  const read = await readPage(page, deps).catch(() => null);
  return read ? pagePictureOf(read.html, read.url) : null;
}

/**
 * A card's picture, fetched once and kept: `key` names it (the run and the card). Null when it has none or it can't
 * be fetched (remembered for a while, so a broken one isn't tried on every look).
 */
export async function answerPicture(
  key: string,
  card: AnswerCard,
  deps: AnswerPictureDeps = {},
): Promise<AnswerPicture | null> {
  const held = cache.get(key);
  if (held && Date.now() - held.at < (held.picture ? HIT_TTL_MS : MISS_TTL_MS)) return held.picture;
  let picture: AnswerPicture | null = null;
  try {
    const at = await pictureAddress(card, deps);
    if (at) {
      const got = await fetchWebPicture(at, deps);
      if (got.contentType !== "image/svg+xml") picture = { bytes: got.bytes, contentType: got.contentType };
    }
  } catch {
    picture = null;
  }
  keep(key, picture);
  return picture;
}

/** Test seam. */
export function forgetAnswerPictures() {
  cache.clear();
  cachedBytes = 0;
}
