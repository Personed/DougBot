import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import type { schema } from "@talos/db";
import { looksLikeSecret } from "../context/items";
import { sha256 } from "../crypto";
import { ValidationError } from "../errors";
import { canonicalJson } from "../tools/json-schema";
import { botReleaseHash, skillReleaseHash } from "./parts";
import { MARKETPLACE_CATEGORIES } from "./types";

/**
 * The Marketplace's catalog over the internet (docs/adr/doug-0151-marketplace-feed.md): what the feed and a submission
 * hold, how each is checked, and the feed's signature. Shared by the server that serves it (`feed-serve.ts`) and every
 * server that reads it (`feed-client.ts`).
 */

export type MarketplaceFeedContent = schema.MarketplaceFeedContent;

/** TALOS's own feed key (SPKI, base64): what a server checks the feed with unless `MARKETPLACE_FEED_PUBLIC_KEY`. */
export const TALOS_FEED_PUBLIC_KEY = "MCowBQYDK2VwAyEAHOgZC7hU2vgxWBO0h86/VtxIuVzKwLa9xL/pCl6s6z4=";

/** Where the feed lives on the serving server, under `/api`. */
export const MARKETPLACE_FEED_PATH = "/marketplace-feed/v1";

/** The feed's shape; a server refuses any other. */
export const MARKETPLACE_FEED_FORMAT = 1;

export { feedIdFromKey, feedItemKey } from "./feed-keys";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How large each part may be: a submission past any is refused, a feed item past any is left out. */
export const FEED_LIMITS = {
  /** The whole submission as JSON. */
  submissionBytes: 512 * 1024,
  /** The whole feed as JSON, as a server reads it. */
  feedBytes: 16 * 1024 * 1024,
  name: 120,
  summary: 300,
  description: 4000,
  authorName: 80,
  role: 200,
  instructions: 100_000,
  body: 100_000,
  knowledge: 50,
  knowledgeText: 4000,
  skills: 20,
  /** A publisher's key. */
  keyMin: 32,
  keyMax: 200,
} as const;

/** A submission's key as stored: only its hash leaves the publisher's server's sight. */
export const feedKeyHash = (key: string) => sha256(`marketplace-feed:${key}`);

/** One item of the feed, as served. */
export interface MarketplaceFeedItem extends MarketplaceFeedContent {
  id: string;
  version: number;
  releaseHash: string;
  publishedAt: string;
}

/** What the feed's signature covers. */
export interface MarketplaceFeedBody {
  format: number;
  issuedAt: string;
  /** A hash of the items: the same items, the same revision. */
  revision: string;
  items: MarketplaceFeedItem[];
}

/** The feed as it goes over the wire: the body's exact bytes and their signature. */
export interface SignedMarketplaceFeed {
  /** The body as JSON, base64: the signature covers these bytes, never a re-encoding. */
  body: string;
  /** Ed25519 over the body's bytes, base64. */
  signature: string;
  /** The first 16 hex digits of the public key's SHA-256: which key signed. */
  keyId: string;
}

export const feedKeyId = (publicKey: string) => sha256(publicKey).slice(0, 16);

export function feedRevision(items: readonly MarketplaceFeedItem[]): string {
  return sha256(canonicalJson(items.map((i) => [i.id, i.version, i.releaseHash, i.name, i.summary, i.description])));
}

/** Signs a feed body with the serving server's private key (PKCS#8, base64). */
export function signFeed(body: MarketplaceFeedBody, privateKey: string): SignedMarketplaceFeed {
  return signBody(body, privateKey);
}

function signBody(body: object, privateKey: string): SignedMarketplaceFeed {
  const key = createPrivateKey({ key: Buffer.from(privateKey, "base64"), format: "der", type: "pkcs8" });
  const bytes = Buffer.from(JSON.stringify(body));
  const publicKey = createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");
  return {
    body: bytes.toString("base64"),
    signature: sign(null, bytes, key).toString("base64"),
    keyId: feedKeyId(publicKey),
  };
}

export type FeedReadError = "bad_signature" | "invalid" | "unreachable";

/**
 * Checks a signed feed against the public key (SPKI, base64) and reads its body; an item that isn't a valid one is
 * left out rather than refusing the rest. Throws a `FeedReadError` word.
 */
export function openFeed(signed: unknown, publicKey: string): MarketplaceFeedBody {
  const raw = openSigned(signed, publicKey) as Partial<MarketplaceFeedBody>;
  if (
    raw.format !== MARKETPLACE_FEED_FORMAT ||
    typeof raw.issuedAt !== "string" ||
    Number.isNaN(Date.parse(raw.issuedAt)) ||
    typeof raw.revision !== "string" ||
    !Array.isArray(raw.items)
  ) {
    throw new FeedError("invalid");
  }
  const items: MarketplaceFeedItem[] = [];
  for (const item of raw.items) {
    const read = readFeedItem(item);
    if (read) items.push(read);
  }
  return { format: raw.format, issuedAt: raw.issuedAt, revision: raw.revision, items };
}

/**
 * One item read through its public link (addendum 2026-12-10), signed with the feed's key like the feed itself: an
 * unlisted item never is in the feed, so a server that adds it checks it this way. `kind: "link"` keeps the two bodies
 * from ever being read as each other.
 */
export interface MarketplaceFeedLinkBody {
  format: number;
  kind: "link";
  issuedAt: string;
  shareId: string;
  unlisted: boolean;
  item: MarketplaceFeedItem;
}

export function signFeedLink(body: MarketplaceFeedLinkBody, privateKey: string): SignedMarketplaceFeed {
  return signBody(body, privateKey);
}

/** Checks a signed link body for `shareId`; throws a `FeedReadError` word, `invalid` for another link's. */
export function openFeedLink(signed: unknown, publicKey: string, shareId: string): MarketplaceFeedLinkBody {
  const raw = openSigned(signed, publicKey) as Partial<MarketplaceFeedLinkBody>;
  if (
    raw.format !== MARKETPLACE_FEED_FORMAT ||
    raw.kind !== "link" ||
    raw.shareId !== shareId ||
    typeof raw.issuedAt !== "string" ||
    Number.isNaN(Date.parse(raw.issuedAt))
  ) {
    throw new FeedError("invalid");
  }
  const item = readFeedItem(raw.item);
  if (!item) throw new FeedError("invalid");
  return { format: raw.format, kind: "link", issuedAt: raw.issuedAt, shareId, unlisted: raw.unlisted !== false, item };
}

function openSigned(signed: unknown, publicKey: string): unknown {
  if (!signed || typeof signed !== "object") throw new FeedError("invalid");
  const { body, signature } = signed as Partial<SignedMarketplaceFeed>;
  if (typeof body !== "string" || typeof signature !== "string") throw new FeedError("invalid");
  const bytes = Buffer.from(body, "base64");
  let ok = false;
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
    ok = verify(null, bytes, key, Buffer.from(signature, "base64"));
  } catch {
    ok = false;
  }
  if (!ok) throw new FeedError("bad_signature");
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new FeedError("invalid");
  }
}

export class FeedError extends Error {
  constructor(readonly word: FeedReadError) {
    super(`marketplace feed: ${word}`);
    this.name = "FeedError";
  }
}

function readFeedItem(raw: unknown): MarketplaceFeedItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== "string" || !UUID.test(item.id)) return null;
  if (typeof item.version !== "number" || !Number.isInteger(item.version) || item.version < 1) return null;
  if (typeof item.publishedAt !== "string" || Number.isNaN(Date.parse(item.publishedAt))) return null;
  try {
    const content = checkFeedContent(item, { secrets: false });
    return {
      ...content,
      id: item.id,
      version: item.version,
      releaseHash: releaseHashOf(content),
      publishedAt: item.publishedAt,
    };
  } catch {
    return null;
  }
}

/** The release hash a feed item carries: the same parts the 3-way sync compares (`parts.ts`). */
export function releaseHashOf(content: MarketplaceFeedContent): string {
  const p = content.payload;
  if (content.kind === "bot" && "handle" in p) {
    return botReleaseHash({
      name: content.name,
      role: p.role,
      instructions: p.instructions,
      skills: p.skills,
      knowledge: p.knowledge,
    });
  }
  if ("body" in p && !("handle" in p))
    return skillReleaseHash({ slug: p.slug, description: p.description, body: p.body });
  throw new ValidationError("Unknown marketplace item", "marketplace_feed.invalid");
}

const invalid = (what: string) =>
  new ValidationError(`The item's ${what} is missing or too long`, "marketplace_feed.invalid", { what });

function text(value: unknown, max: number, what: string, required = false): string {
  if (value === undefined || value === null) {
    if (required) throw invalid(what);
    return "";
  }
  if (typeof value !== "string") throw invalid(what);
  const clean = value.trim();
  if (clean.length > max || (required && !clean)) throw invalid(what);
  return clean;
}

const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HANDLE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const KNOWLEDGE_KINDS = new Set(["rule", "lesson", "fact", "preference", "note"]);
const CATEGORIES = new Set<string>(MARKETPLACE_CATEGORIES);

function slug(value: unknown, what: string): string {
  if (typeof value !== "string" || !SLUG.test(value)) throw invalid(what);
  return value;
}

function metadata(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw invalid("metadata");
  return value as Record<string, unknown>;
}

function tagsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const tag of raw) {
    if (typeof tag !== "string") continue;
    const clean = tag.trim().toLowerCase().slice(0, 32);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= 10) break;
  }
  return out;
}

/**
 * Reads what a submission or a feed item holds into the only shape the feed takes: every field checked, the sizes of
 * `FEED_LIMITS`, the category one of the Marketplace's (else `productivity`). With `secrets` (a submission), anything
 * that looks like a credential is refused, as when a listing is published (docs/adr/doug-0114-marketplace-bots-skills.md §4).
 */
export function checkFeedContent(raw: unknown, options: { secrets: boolean }): MarketplaceFeedContent {
  if (!raw || typeof raw !== "object") throw invalid("content");
  const item = raw as Record<string, unknown>;
  const kind = item.kind;
  if (kind !== "bot" && kind !== "skill") throw invalid("kind");
  const rawPayload = item.payload as Record<string, unknown> | undefined;
  if (!rawPayload || typeof rawPayload !== "object") throw invalid("payload");
  const category = typeof item.category === "string" ? item.category.trim().toLowerCase() : "";
  const locale = item.locale === "pt" || item.locale === "en" ? item.locale : null;

  let payload: MarketplaceFeedContent["payload"];
  if (kind === "bot") {
    const handle = rawPayload.handle;
    if (typeof handle !== "string" || !HANDLE.test(handle)) throw invalid("handle");
    const knowledge = Array.isArray(rawPayload.knowledge) ? rawPayload.knowledge : [];
    const skills = Array.isArray(rawPayload.skills) ? rawPayload.skills : [];
    if (knowledge.length > FEED_LIMITS.knowledge) throw invalid("knowledge");
    if (skills.length > FEED_LIMITS.skills) throw invalid("skills");
    const appearance = rawPayload.appearance;
    payload = {
      handle,
      role: text(rawPayload.role, FEED_LIMITS.role, "role"),
      instructions: text(rawPayload.instructions, FEED_LIMITS.instructions, "instructions", true),
      appearance:
        appearance && typeof appearance === "object" ? appearanceOf(appearance as Record<string, unknown>) : null,
      knowledge: knowledge.map((k) => {
        const entry = (k ?? {}) as Record<string, unknown>;
        if (typeof entry.kind !== "string" || !KNOWLEDGE_KINDS.has(entry.kind)) throw invalid("knowledge");
        return {
          kind: entry.kind as schema.MarketplaceKnowledgeItem["kind"],
          title: text(entry.title, 200, "knowledge"),
          content: text(entry.content, FEED_LIMITS.knowledgeText, "knowledge", true),
          ...(entry.pinned === true ? { pinned: true } : {}),
        };
      }),
      skills: skills.map((s) => {
        const entry = (s ?? {}) as Record<string, unknown>;
        const meta = metadata(entry.metadata);
        return {
          slug: slug(entry.slug, "skills"),
          name: text(entry.name, FEED_LIMITS.name, "skills", true),
          description: text(entry.description, FEED_LIMITS.description, "skills"),
          body: text(entry.body, FEED_LIMITS.body, "skills", true),
          ...(meta ? { metadata: meta } : {}),
        };
      }),
    };
  } else {
    const meta = metadata(rawPayload.metadata);
    payload = {
      slug: slug(rawPayload.slug, "slug"),
      description: text(rawPayload.description, FEED_LIMITS.description, "description"),
      body: text(rawPayload.body, FEED_LIMITS.body, "body", true),
      ...(meta ? { metadata: meta } : {}),
    };
  }

  const content: MarketplaceFeedContent = {
    kind,
    slug: slug(item.slug, "slug"),
    name: text(item.name, FEED_LIMITS.name, "name", true),
    summary: text(item.summary, FEED_LIMITS.summary, "summary"),
    description: text(item.description, FEED_LIMITS.description, "description"),
    category: CATEGORIES.has(category) ? category : "productivity",
    tags: tagsOf(item.tags),
    locale,
    authorName: text(item.authorName, FEED_LIMITS.authorName, "authorName"),
    payload,
  };
  if (options.secrets && looksLikeSecret(JSON.stringify(content))) {
    throw new ValidationError("The item appears to contain a secret", "marketplace.contains_secret");
  }
  return content;
}

function appearanceOf(raw: Record<string, unknown>): schema.MarketplaceBotPayload["appearance"] {
  const word = (v: unknown) => (typeof v === "string" && v.length <= 40 ? v : "");
  const color = word(raw.color);
  const eyes = word(raw.eyes);
  const accessory = word(raw.accessory);
  if (!color || !eyes) return null;
  const shape = word(raw.shape);
  return { color, eyes, accessory, ...(shape ? { shape } : {}) };
}
