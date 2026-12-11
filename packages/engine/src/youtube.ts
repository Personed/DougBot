import { fetchWebPicture, type WebPictureDeps } from "./live/web-pictures";
import { outboundFetch } from "./net-guard";

/**
 * A YouTube link's card (docs/adr/doug-0150-youtube-cards.md): the video's title and channel from YouTube's oEmbed
 * and its picture from `i.ytimg.com`, both fetched by the server and kept a while, so the apps load nothing from
 * Google before a person presses play.
 */

export const YOUTUBE_VIDEO_ID = /^[\w-]{11}$/;

export interface YouTubeVideo {
  title: string;
  channel: string | null;
}

export interface YouTubePicture {
  bytes: Uint8Array;
  contentType: string;
}

const HIT_TTL_MS = 6 * 60 * 60_000;
const MISS_TTL_MS = 10 * 60_000;
/** Videos kept at once (a title is small, a picture about 30 KB). */
const KEEP = 2000;
const READ_TIMEOUT_MS = 6_000;
const READ_BYTES = 64 * 1024;
const TITLE_MAX = 200;
const CHANNEL_MAX = 100;

type Held<T> = { value: T | null; at: number };

function holder<T>() {
  const map = new Map<string, Held<T>>();
  return {
    get(key: string): Held<T> | undefined {
      const held = map.get(key);
      if (!held || Date.now() - held.at >= (held.value ? HIT_TTL_MS : MISS_TTL_MS)) return undefined;
      return held;
    },
    set(key: string, value: T | null) {
      map.delete(key);
      map.set(key, { value, at: Date.now() });
      while (map.size > KEEP) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
    clear: () => map.clear(),
  };
}

const videos = holder<YouTubeVideo>();
const pictures = holder<YouTubePicture>();

/** Text from YouTube's answer, made plain and short: it is outside data shown as text. */
function plain(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is taken out.
  const text = raw.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ");
  const trimmed = text.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1).trimEnd()}…` : trimmed;
}

/** Reads oEmbed's answer, at most `READ_BYTES`. */
async function readJson(res: Response): Promise<unknown> {
  if (!res.body) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    size += chunk.byteLength;
    if (size > READ_BYTES) {
      await res.body.cancel().catch(() => undefined);
      return null;
    }
  }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
}

/**
 * The video's title and channel, or null when YouTube doesn't show it (private, removed, not embeddable) or didn't
 * answer: remembered for a while either way.
 */
export async function youtubeVideo(id: string, deps: WebPictureDeps = {}): Promise<YouTubeVideo | null> {
  if (!YOUTUBE_VIDEO_ID.test(id)) return null;
  const held = videos.get(id);
  if (held) return held.value;
  let video: YouTubeVideo | null = null;
  try {
    const open = deps.fetch ?? outboundFetch({ resolveHost: deps.resolveHost });
    const watch = `https://www.youtube.com/watch?v=${id}`;
    const res = await open(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    if (res.ok) {
      const body = (await readJson(res)) as { title?: unknown; author_name?: unknown } | null;
      const title = plain(body?.title, TITLE_MAX);
      if (title) video = { title, channel: plain(body?.author_name, CHANNEL_MAX) };
    } else await res.body?.cancel().catch(() => undefined);
  } catch {
    video = null;
  }
  videos.set(id, video);
  return video;
}

/** The video's picture (YouTube's 480×360), or null; kept like the title. */
export async function youtubePicture(id: string, deps: WebPictureDeps = {}): Promise<YouTubePicture | null> {
  if (!YOUTUBE_VIDEO_ID.test(id)) return null;
  const held = pictures.get(id);
  if (held) return held.value;
  let picture: YouTubePicture | null = null;
  try {
    const got = await fetchWebPicture(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`, deps);
    if (got.contentType !== "image/svg+xml") picture = { bytes: got.bytes, contentType: got.contentType };
  } catch {
    picture = null;
  }
  pictures.set(id, picture);
  return picture;
}

/** Test seam. */
export function forgetYouTube() {
  videos.clear();
  pictures.clear();
}
