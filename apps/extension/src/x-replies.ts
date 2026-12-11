/*
 * Replies on X that call TALOS (docs/adr/doug-0148-x-replies.md): the person replies to a post on X mentioning
 * TALOS's account ("@talosapp resume isso"), the reply goes up on X as usual, and the extension sends the post, the
 * posts above it and the ask to the workspace's X agent, whose answer waits in the side panel. Nothing from TALOS
 * shows on X. Pure rules here, shared by the content script on x.com, the service worker and the tests.
 */

/** TALOS's accounts on X: a reply that mentions one of them is a call to the X agent. */
export const X_HANDLES = ["talosapp"] as const;

/** Where the content script runs, once the person allowed it (an optional host permission). */
export const X_ORIGINS = ["https://x.com/*", "https://twitter.com/*"] as const;

/** The content script's registration id (`chrome.scripting.registerContentScripts`). */
export const X_SCRIPT_ID = "talos-x-replies";

/** The last reply sent (`chrome.storage.local`): the panel of that tab turns to the X agent's conversation. */
export const X_REPLY_KEY = "xReplySent";

export interface XReplySent {
  tabId: number;
  at: number;
  orgId?: string;
  agentId?: string;
  failed?: true;
  notSetUp?: true;
}

export const X_MAX = { ask: 2_000, posts: 8, text: 4_000, author: 120, quote: 600 } as const;

export interface XPost {
  /** The author's display name. */
  author: string;
  /** The author's handle, without the @. */
  handle: string;
  text: string;
  /** The post's address on x.com. */
  url: string;
}

/** What the content script hands over: the person's reply and the thread it answers, oldest first, the post last. */
export interface XReply {
  ask: string;
  posts: XPost[];
}

const HANDLE = /^[A-Za-z0-9_]{1,15}$/;

/** Whether a reply's text mentions one of TALOS's accounts (`@talosapp`, never `@talosappfan` or an e-mail). */
export function mentionsTALOS(text: string, handles: readonly string[] = X_HANDLES): boolean {
  return handles.some((h) => new RegExp(`(^|[^A-Za-z0-9_@.])@${h}(?![A-Za-z0-9_])`, "i").test(text));
}

/** A post's address on x.com, from any of X's own addresses for it; null for anything else. */
export function xPostUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value, "https://x.com");
  } catch {
    return null;
  }
  if (!/^(www\.|mobile\.)?(x|twitter)\.com$/.test(url.hostname)) return null;
  const m = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,25})/.exec(url.pathname);
  return m ? `https://x.com/${m[1]}/status/${m[2]}` : null;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim().slice(0, max) : "";
}

/** Checks and cuts what a content script sent: a reply with its ask and at least the post it answers. */
export function cleanXReply(value: unknown): XReply | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { ask?: unknown; posts?: unknown };
  const ask = text(raw.ask, X_MAX.ask);
  if (!ask || !mentionsTALOS(ask)) return null;
  if (!Array.isArray(raw.posts)) return null;
  const posts: XPost[] = [];
  for (const p of raw.posts.slice(-X_MAX.posts)) {
    if (!p || typeof p !== "object") continue;
    const post = p as Record<string, unknown>;
    const url = xPostUrl(post.url);
    const handle = typeof post.handle === "string" ? post.handle.replace(/^@/, "") : "";
    const body = text(post.text, X_MAX.text);
    if (!url || !HANDLE.test(handle)) continue;
    posts.push({ author: text(post.author, X_MAX.author) || handle, handle, text: body, url });
  }
  return posts.length > 0 ? { ask, posts } : null;
}

/**
 * The person's message to the X agent, as the panel shows it: their reply, the post it answers quoted, and the link.
 * The posts above it go with the message as the page (`page.text`), read by the agent as outside content.
 */
export function xReplyBody(reply: XReply, linkLabel: string): string {
  const post = reply.posts[reply.posts.length - 1] as XPost;
  const quoted = post.text.length > X_MAX.quote ? `${post.text.slice(0, X_MAX.quote).trimEnd()}…` : post.text;
  const quote = quoted
    ? quoted
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")
    : `> @${post.handle}`;
  return `${reply.ask}\n\n${quote}\n\n${linkLabel} ${post.url}`;
}

/** The page that goes with it: the post's address, who wrote it, and the thread as plain text, oldest first. */
export function xReplyPage(reply: XReply): { url: string; title: string; text: string } {
  const post = reply.posts[reply.posts.length - 1] as XPost;
  const text = reply.posts
    .map((p) => `${p.author} (@${p.handle}) · ${p.url}\n${p.text}`)
    .join("\n\n")
    .slice(0, 30_000);
  return { url: post.url, title: `${post.author} (@${post.handle}) on X`, text };
}
