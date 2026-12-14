/**
 * A YouTube link in a message, drawn as a card (docs/adr/doug-0150-youtube-cards.md): its picture, title and channel
 * come through our server, and the video plays only after a click, from `youtube-nocookie.com`. The same rule for the
 * web and the phone.
 */

/** A video's id: eleven letters, digits, `-` or `_`. The server checks the same. */
export const YOUTUBE_ID = /^[\w-]{11}$/;

/** Cards under one message, at most: a list of links stays a list. */
export const YOUTUBE_CARDS_MAX = 3;

export interface YouTubeLink {
  id: string;
  /** Where it starts, in seconds (`t=`, `start=`); 0 from the beginning. */
  start: number;
  /** The address as written. */
  url: string;
}

const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
const PATH_IDS = /^\/(?:shorts|live|embed|v)\/([\w-]{11})(?:[/?#]|$)/;

/** `90`, `90s`, `1m30s`, `1h2m3s` as seconds; 0 for anything else. */
function secondsOf(raw: string | null): number {
  if (!raw) return 0;
  if (/^\d{1,6}$/.test(raw)) return Number(raw);
  const m = /^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s)?$/.exec(raw);
  if (!m || raw === "") return 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** The video an address points at, or null for anything that isn't one (a channel, a playlist, another site). */
export function youtubeLinkOf(raw: string): YouTubeLink | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  let id: string | null | undefined = null;
  if (host === "youtu.be") id = /^\/([\w-]{11})(?:[/?#]|$)/.exec(url.pathname)?.[1];
  else if (HOSTS.has(host))
    id = url.pathname === "/watch" ? url.searchParams.get("v") : PATH_IDS.exec(url.pathname)?.[1];
  if (!id || !YOUTUBE_ID.test(id)) return null;
  return { id, start: secondsOf(url.searchParams.get("t") ?? url.searchParams.get("start")), url: raw };
}

/** Code in a message is text someone wrote out, never a link to play. */
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const ADDRESS = /https?:\/\/[^\s<>()[\]"'`]+/gi;

/** The videos a message links to, each once, in order, at most `YOUTUBE_CARDS_MAX`. */
export function youtubeLinksIn(body: string | null | undefined): YouTubeLink[] {
  if (!body || !/youtu/i.test(body)) return [];
  const seen = new Set<string>();
  const out: YouTubeLink[] = [];
  for (const match of body.replace(CODE, " ").matchAll(ADDRESS)) {
    const link = youtubeLinkOf(match[0].replace(/[.,;:!?]+$/, ""));
    if (!link || seen.has(link.id)) continue;
    seen.add(link.id);
    out.push(link);
    if (out.length >= YOUTUBE_CARDS_MAX) break;
  }
  return out;
}

/** The player, after a click: YouTube's privacy-enhanced address, starting where the link said. */
export function youtubeEmbedUrl(link: Pick<YouTubeLink, "id" | "start">) {
  const start = link.start > 0 ? `&start=${link.start}` : "";
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(link.id)}?autoplay=1&rel=0&playsinline=1${start}`;
}

/** Where the phone opens a video: YouTube's own app or site, at the same second. */
export function youtubeWatchUrl(link: Pick<YouTubeLink, "id" | "start">) {
  const start = link.start > 0 ? `&t=${link.start}s` : "";
  return `https://www.youtube.com/watch?v=${encodeURIComponent(link.id)}${start}`;
}

/** The video's picture, through our server. `base` is the server for the phone app (`""` on the web). */
export function youtubePictureUrl(orgId: string, id: string, base = "") {
  return `${base.replace(/\/+$/, "")}/api/app/organizations/${encodeURIComponent(orgId)}/youtube/${encodeURIComponent(id)}/picture`;
}

/** `1:05`, `12:00`, `1:02:03`. */
export function youtubeTime(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
