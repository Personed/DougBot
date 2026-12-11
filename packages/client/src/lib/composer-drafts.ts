/**
 * What a person typed in a conversation's composer and didn't send, kept on this device so switching
 * conversations or reloading doesn't lose it. One book per person (JSON, by conversation key); the app stores it
 * where it likes (`localStorage` on the web). An entry with neither text nor files goes, old entries go after
 * `DRAFT_TTL_MS`, and the book keeps the `MAX_DRAFTS` most recent ones.
 *
 * Files picked and already in the Drive but not sent ride along (`attachments`) for `ATTACHMENT_TTL_MS`: after a
 * reload or a server restart their chips come back. Past that they are left out, never the text. Entries written
 * before files were kept (`{ text, at }`) read as they were.
 */
export interface DraftAttachment {
  /** The Drive file's id, version and title, as the composer's `ArtifactRef`. */
  id: string;
  version: number;
  title: string;
  /** Its size in bytes, when known (the chip shows it). */
  size?: number;
  /** When it was attached (ms). */
  at: number;
}

export interface ComposerDraft {
  text: string;
  /** When it was last typed (ms). */
  at: number;
  attachments?: DraftAttachment[];
}

export type DraftBook = Record<string, ComposerDraft>;

export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Unsent files come back for a day: past that the upload is likely gone or forgotten. */
export const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_DRAFTS = 100;
/** Same as a message's limit (`MAX_MESSAGE_ATTACHMENTS`). */
const MAX_DRAFT_ATTACHMENTS = 10;

/** The conversation a composer writes to: a thread's own, else its channel's (a DM is a channel). */
export const draftKeyOf = (channelId: string, threadId?: string | null) =>
  threadId ? `thread:${threadId}` : `channel:${channelId}`;

function attachmentOf(value: unknown, now: number): DraftAttachment | null {
  if (!value || typeof value !== "object") return null;
  const { id, version, title, size, at } = value as Record<string, unknown>;
  if (typeof id !== "string" || !id || typeof version !== "number" || typeof at !== "number") return null;
  if (now - at > ATTACHMENT_TTL_MS) return null;
  return {
    id,
    version,
    title: typeof title === "string" ? title : "",
    ...(typeof size === "number" && size >= 0 ? { size } : {}),
    at,
  };
}

/** The book saved as `raw` (nothing, broken or anything else: empty), without expired entries or files. */
export function readDraftBook(raw: string | null, now: number): DraftBook {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const book: DraftBook = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const { text, at, attachments } = value as { text?: unknown; at?: unknown; attachments?: unknown };
    if (typeof text !== "string" || typeof at !== "number") continue;
    const files = Array.isArray(attachments)
      ? attachments.flatMap((a) => attachmentOf(a, now) ?? []).slice(0, MAX_DRAFT_ATTACHMENTS)
      : [];
    const hasText = text.trim() !== "" && now - at <= DRAFT_TTL_MS;
    if (!hasText && files.length === 0) continue;
    book[key] = { text: hasText ? text : "", at, ...(files.length > 0 ? { attachments: files } : {}) };
  }
  return book;
}

function trimmed(next: DraftBook): DraftBook {
  const keys = Object.keys(next);
  if (keys.length <= MAX_DRAFTS) return next;
  const kept = keys.sort((a, b) => (next[b]?.at ?? 0) - (next[a]?.at ?? 0)).slice(0, MAX_DRAFTS);
  return Object.fromEntries(kept.map((k) => [k, next[k] as ComposerDraft]));
}

/** An entry, or nothing when it holds neither text nor files. */
function entry(text: string, at: number, attachments: DraftAttachment[] | undefined): ComposerDraft | null {
  const files = attachments && attachments.length > 0 ? attachments : undefined;
  if (!text.trim() && !files) return null;
  return { text: text.trim() ? text : "", at, ...(files ? { attachments: files } : {}) };
}

/** The book with `key`'s text set (blank and without files: removed), trimmed to the most recent `MAX_DRAFTS`. */
export function withDraft(book: DraftBook, key: string, text: string, now: number): DraftBook {
  const next: DraftBook = { ...book };
  const e = entry(text, now, book[key]?.attachments);
  if (e) next[key] = e;
  else delete next[key];
  return trimmed(next);
}

/**
 * The book with `key`'s unsent files set (none and no text: removed). A file already kept keeps when it was attached,
 * so its day counts from then.
 */
export function withDraftAttachments(
  book: DraftBook,
  key: string,
  files: Omit<DraftAttachment, "at">[],
  now: number,
): DraftBook {
  const old = book[key];
  const since = new Map((old?.attachments ?? []).map((a) => [a.id, a.at]));
  const attachments = files.slice(0, MAX_DRAFT_ATTACHMENTS).map((f) => ({ ...f, at: since.get(f.id) ?? now }));
  const same =
    (old?.attachments ?? []).length === attachments.length &&
    attachments.every((a, i) => old?.attachments?.[i]?.id === a.id && old.attachments[i]?.version === a.version);
  if (same) return book;
  const next: DraftBook = { ...book };
  const e = entry(old?.text ?? "", old?.text.trim() ? old.at : now, attachments);
  if (e) next[key] = e;
  else delete next[key];
  return trimmed(next);
}
