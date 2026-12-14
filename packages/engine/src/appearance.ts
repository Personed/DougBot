import { createHash } from "node:crypto";
import type { BlobStore, PubSub } from "@talos/adapters";
import { and, type Database, eq, isNull, schema } from "@talos/db";
import {
  GEMINI_VOICES,
  HOUSE_VOICES,
  isGeminiVoice,
  isHouseVoice,
  isLiveVoice,
  LIVE_VOICES,
} from "@talos/providers/live-voice";
import {
  BOOP_EYE_STYLES,
  BOOP_HEAD_SHAPES,
  BOOP_MOTIONS,
  BOOP_SKIN_RE,
  BOOP_VIEWS,
  BOOP_VOICE_LOOKS,
  BOOP_WAKE_ONS,
  type BoopFaceConfig,
} from "@talos/tokens/look";
import { ACESSORIOS_DO_PICKER, type AgenteParaBot, lookDoBot } from "@talos/ui/brand/talos-time";
import { type Agent, getAgent } from "./agents";
import { ownsOrManagesAgent } from "./audience";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { sniffImage, stripImageMetadata } from "./avatars";
import { caches } from "./cache";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishAgentsChanged } from "./events";
import { getMembership, requirePermission } from "./organizations";

const { agents } = schema;

/** The looks the app knows how to draw; anything else is refused. */
export const AGENT_LOOK = {
  colors: ["sky", "indigo", "violet", "rose", "amber", "green", "teal", "graphite"],
  eyes: ["round", "dots", "wide", "happy", "sleepy"],
  // Pixel accessories drawn by the agent engine (packages/ui/src/agent/engine.js). Glasses were
  // dropped (2026-10-15): stored ones still load, and the app shows them with no accessory.
  accessories: [
    "none",
    "hat",
    "cap",
    "headphones",
    "bow",
    "crown",
    "antenna",
    "headset",
    "beanie",
    "party",
    "flower",
    "scarf",
    // Drawn only by the TALOS (IDENTIDADE.md §6): a tie and keys.
    "tie",
    "keys",
  ],
  // The TALOS's forms: a look with a shape was picked for the bot and draws as picked (packages/tokens/src/look.ts).
  shapes: ["squircle", "quadrado", "petala", "monitor", "torre", "moeda", "hexagono"],
  // The avatar kit's free figures and the body's materials (packages/tokens/src/look.ts, `AGENT_FIGURES`,
  // `AGENT_MATERIALS`): a figure draws instead of the shape, a material holds for any look.
  figures: [
    "balao",
    "lampada",
    "foguete",
    "nuvem",
    "cadeado",
    "trofeu",
    "lupa",
    "engrenagem",
    "casa",
    "calendario",
    "camera",
    "coracao",
    "estrela",
    "gato",
    "xicara",
    "maleta",
    "chama",
    "diamante",
    "pino",
    "sino",
  ],
  materials: ["vidro", "pelucia", "chapado"],
} as const;

/** A custom color picked in "Personalizar": "#rrggbb", stored lowercase in the same field as a preset name. */
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export interface AgentAppearance {
  color: (typeof AGENT_LOOK.colors)[number] | `#${string}`;
  eyes: (typeof AGENT_LOOK.eyes)[number];
  accessory: (typeof AGENT_LOOK.accessories)[number];
  shape?: (typeof AGENT_LOOK.shapes)[number];
  figure?: (typeof AGENT_LOOK.figures)[number];
  material?: (typeof AGENT_LOOK.materials)[number];
  boop?: BoopFaceConfig;
}

/** A look as it is sent, checked by `validateAppearance`. */
export interface AppearanceInput {
  color?: unknown;
  eyes?: unknown;
  accessory?: unknown;
  shape?: unknown;
  figure?: unknown;
  material?: unknown;
  boop?: unknown;
}

function validateBoopConfig(raw: unknown): BoopFaceConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("appearance.boop must be an object");
  }
  const o = raw as Record<string, unknown>;
  const pickEnum = <T extends string>(value: unknown, allowed: readonly T[], field: string): T => {
    if (typeof value !== "string" || !allowed.includes(value as T)) {
      throw new ValidationError(`appearance.boop.${field} must be one of: ${allowed.join(", ")}`);
    }
    return value as T;
  };
  const pickInt = (value: unknown, min: number, max: number, field: string): number => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
      throw new ValidationError(`appearance.boop.${field} must be a number between ${min} and ${max}`);
    }
    return Math.round(value);
  };
  const pickBool = (value: unknown, field: string): boolean => {
    if (typeof value !== "boolean") throw new ValidationError(`appearance.boop.${field} must be a boolean`);
    return value;
  };
  const out: BoopFaceConfig = {};
  if (o.view !== undefined) out.view = pickEnum(o.view, BOOP_VIEWS, "view");
  if (o.skin !== undefined) {
    if (o.skin === null) out.skin = null;
    else if (typeof o.skin === "string" && BOOP_SKIN_RE.test(o.skin)) out.skin = o.skin;
    else throw new ValidationError("appearance.boop.skin must be a valid skin number or null");
  }
  if (o.headShape !== undefined) out.headShape = pickEnum(o.headShape, BOOP_HEAD_SHAPES, "headShape");
  if (o.petals !== undefined) out.petals = pickInt(o.petals, 4, 8, "petals");
  if (o.sides !== undefined) out.sides = pickInt(o.sides, 3, 6, "sides");
  if (o.headRoundness !== undefined) out.headRoundness = pickInt(o.headRoundness, 0, 100, "headRoundness");
  if (o.eyeColor !== undefined) {
    if (o.eyeColor === null) out.eyeColor = null;
    else if (o.eyeColor === "transparent") out.eyeColor = "transparent";
    else if (typeof o.eyeColor === "string" && HEX_COLOR.test(o.eyeColor)) {
      out.eyeColor = o.eyeColor.toLowerCase() as `#${string}`;
    } else {
      throw new ValidationError('appearance.boop.eyeColor must be #rrggbb, "transparent", or null');
    }
  }
  if (o.eyeStyle !== undefined) out.eyeStyle = pickEnum(o.eyeStyle, BOOP_EYE_STYLES, "eyeStyle");
  if (o.voiceLook !== undefined) {
    out.voiceLook = o.voiceLook === null ? null : pickEnum(o.voiceLook, BOOP_VOICE_LOOKS, "voiceLook");
  }
  if (o.antenna !== undefined) out.antenna = pickBool(o.antenna, "antenna");
  if (o.antennaDrag !== undefined) out.antennaDrag = pickBool(o.antennaDrag, "antennaDrag");
  if (o.pointerFollow !== undefined) out.pointerFollow = pickBool(o.pointerFollow, "pointerFollow");
  if (o.idleGaze !== undefined) out.idleGaze = pickBool(o.idleGaze, "idleGaze");
  if (o.petting !== undefined) out.petting = pickBool(o.petting, "petting");
  if (o.pressSqueeze !== undefined) out.pressSqueeze = pickBool(o.pressSqueeze, "pressSqueeze");
  if (o.motion !== undefined) out.motion = pickEnum(o.motion, BOOP_MOTIONS, "motion");
  if (o.autoSleep !== undefined) out.autoSleep = pickInt(o.autoSleep, 0, 600_000, "autoSleep");
  if (o.wakeOn !== undefined) out.wakeOn = pickEnum(o.wakeOn, BOOP_WAKE_ONS, "wakeOn");
  return out;
}

export function validateAppearance(input: AppearanceInput): AgentAppearance {
  const pick = <T extends string>(value: unknown, allowed: readonly T[], field: string, or = ""): T => {
    if (typeof value !== "string" || !allowed.includes(value as T)) {
      throw new ValidationError(`appearance.${field} must be one of: ${allowed.join(", ")}${or}`);
    }
    return value as T;
  };
  return {
    color:
      typeof input.color === "string" && HEX_COLOR.test(input.color)
        ? (input.color.toLowerCase() as `#${string}`)
        : pick(input.color, AGENT_LOOK.colors, "color", " or #rrggbb"),
    eyes: pick(input.eyes, AGENT_LOOK.eyes, "eyes"),
    accessory: pick(input.accessory ?? "none", AGENT_LOOK.accessories, "accessory"),
    ...(input.shape == null ? {} : { shape: pick(input.shape, AGENT_LOOK.shapes, "shape") }),
    ...(input.figure == null ? {} : { figure: pick(input.figure, AGENT_LOOK.figures, "figure") }),
    ...(input.material == null ? {} : { material: pick(input.material, AGENT_LOOK.materials, "material") }),
    ...(input.boop == null ? {} : { boop: validateBoopConfig(input.boop) }),
  };
}

/**
 * The look an agent's card takes (`propose_agent`, `propose_team`, the settings card): its form among the bot's, and
 * only the accessories the bot draws (`ACESSORIOS_DO_PICKER`, as the look picker offers them). A look sent without a
 * form keeps the agent's (`withItsForm`).
 */
export const LOOK_INPUT_SCHEMA = {
  type: "object",
  properties: {
    shape: {
      type: "string",
      enum: [...AGENT_LOOK.shapes],
      description: "Its form. Left out: the form it has now (a new agent: its trade's).",
    },
    color: { type: "string", description: `${AGENT_LOOK.colors.join(", ")}, or #rrggbb.` },
    eyes: { type: "string", enum: [...AGENT_LOOK.eyes] },
    accessory: { type: "string", enum: [...ACESSORIOS_DO_PICKER] },
  },
  required: ["color", "eyes"],
  additionalProperties: false,
} as const;

/**
 * A look with its form: one sent without a `shape` or a `figure` keeps the form (and material) the agent has, else
 * the one its trade gives it. A look with no form is drawn as the trade's default whatever its color, so without this
 * a card that changed only a color dropped the agent's form and its color never showed.
 */
export function withItsForm(
  look: AppearanceInput,
  agent: Pick<AgenteParaBot, "name" | "handle" | "role" | "builtin"> & { appearance?: unknown },
): AppearanceInput {
  if (look.shape != null || look.figure != null) return look;
  const now = (agent.appearance ?? null) as Partial<AgentAppearance> | null;
  const form = now?.shape || now?.figure ? now : lookDoBot({ ...agent, look: null });
  const kept: AppearanceInput = {};
  if (form.shape) kept.shape = form.shape;
  if (form.figure) kept.figure = form.figure;
  if (now?.material) kept.material = now.material;
  for (const [k, v] of Object.entries(look)) if (v != null) (kept as Record<string, unknown>)[k] = v;
  return kept;
}

/**
 * Changes an agent's look (`appearance` on PATCH/POST …/agents). Its owner or who manages it (`ownsOrManagesAgent`,
 * ADR 0085 addendum of 2026-11-17); `checked`: the caller already decided that (`editAgent`, `createAgent`). Audited.
 * `null` goes back to the default look.
 */
function sameAppearance(a: unknown, b: unknown): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null || typeof a !== "object" || typeof b !== "object") return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
  for (const k of keys) {
    const av = ao[k] ?? null;
    const bv = bo[k] ?? null;
    if (av && bv && typeof av === "object" && typeof bv === "object") {
      if (!sameAppearance(av, bv)) return false;
    } else if (av !== bv) {
      return false;
    }
  }
  return true;
}

export async function setAgentAppearance(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  appearance: AppearanceInput | null,
  options: { pubsub?: PubSub; checked?: boolean; onResult?: (res: { changed: boolean }) => void } = {},
): Promise<Agent> {
  const membership = options.checked ? null : await requirePermission(db, actorId, orgId, "read");
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId), isNull(agents.deletedAt)));
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  if (!options.checked && !ownsOrManagesAgent(agent, actorId, membership)) {
    throw new ForbiddenError("Only the agent's owner or an admin can change its look");
  }
  const look = appearance === null ? null : validateAppearance(appearance);
  if (sameAppearance(agent.appearance, look)) {
    options.onResult?.({ changed: false });
    return agent;
  }
  const [updated] = await db
    .update(agents)
    .set({ appearance: look, updatedAt: new Date() })
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)))
    .returning();
  if (!updated) throw new NotFoundError("Agent not found");
  caches.agents.delete(`${orgId}:${agentId}`);
  caches.agents.delete(`${orgId}:team`);
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "agent.appearance_changed",
    target: { type: "agent", id: agentId },
    details: { from: agent.appearance, to: look },
  });
  await publishAgentsChanged(options.pubsub, orgId);
  options.onResult?.({ changed: true });
  return updated;
}

// ── An agent's real photo ────────────────────────────────────────────────────

/** Up to 5 MB: the app sends it already cropped square; the server doesn't resize. */
export const AGENT_PHOTO_LIMITS = { maxBytes: 5 * 1024 * 1024 };
const PHOTO_EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;
/** A photo, a portrait made for it or one of its animated states (`.gif`, docs/adr/doug-0167-animated-agent-pictures.md). */
const PHOTO_FILE = /^[0-9a-f]{16}\.(jpg|png|webp|gif)$/;
/**
 * Beside the workspace logo and the groups' photos (`org-logos/{orgId}/…`, the org's row in Postgres storage), so it
 * leaves with the workspace (`purgeOrgBlobs`) and never counts against its files. A deleted agent keeps its photo with
 * its look on the tombstone (ADR 0082: name, role and look stay for its old messages) until the workspace goes.
 */
export const agentPhotoKey = (orgId: string, agentId: string, file: string) =>
  `org-logos/${orgId}/agents/${agentId}/${file}`;
const AGENT_PHOTO_PATH = /^\/api\/app\/organizations\/([^/]+)\/agents\/([^/]+)\/photo\/([0-9a-f]{16}\.(jpg|png|webp))$/;
/** Where the photo is served (`GET …/organizations/{orgId}/agents/{agentId}/photo/{file}`), as the column keeps it. */
export const agentPhotoUrl = (orgId: string, agentId: string, file: string) =>
  `/api/app/organizations/${encodeURIComponent(orgId)}/agents/${encodeURIComponent(agentId)}/photo/${file}`;

/** The agent, when `actorId` may change its look: its owner or who manages agents (`setAgentAppearance`'s rule). */
export async function lookEditableAgent(db: Database, actorId: string, orgId: string, agentId: string) {
  const membership = await requirePermission(db, actorId, orgId, "read");
  const agent = await getAgent(db, orgId, agentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  if (!ownsOrManagesAgent(agent, actorId, membership)) {
    throw new ForbiddenError("Only the agent's owner or an admin can change its look");
  }
  return agent;
}

/** JPEG, PNG or WebP up to 5 MB, told by its bytes, without metadata; named by a hash of its content. */
function readAgentPhoto(bytes: Uint8Array) {
  if (bytes.length === 0) throw new ValidationError("The image is empty", "agent_photo.empty");
  if (bytes.length > AGENT_PHOTO_LIMITS.maxBytes)
    throw new ValidationError("The image can be up to 5 MB", "agent_photo.too_large", { maxMb: 5 });
  const type = sniffImage(bytes);
  if (!type) throw new ValidationError("Use a JPEG, PNG or WebP image", "agent_photo.type");
  const body = stripImageMetadata(bytes, type);
  const file = `${createHash("sha256").update(body).digest("hex").slice(0, 16)}.${PHOTO_EXT[type]}`;
  return { body, type, file };
}

async function removeStoredAgentPhoto(
  blobs: BlobStore,
  orgId: string,
  agentId: string,
  photo: string | null | undefined,
  keep: string | null,
) {
  const m = photo ? AGENT_PHOTO_PATH.exec(photo) : null;
  if (!m || decodeURIComponent(m[1] ?? "") !== orgId || decodeURIComponent(m[2] ?? "") !== agentId) return;
  if (m[3] === keep) return;
  await blobs.delete(agentPhotoKey(orgId, agentId, m[3] as string)).catch(() => undefined);
}

/** The file name at the end of a stored picture's address of this agent's (`…/photo/{file}`), or null. */
export function agentPictureFile(orgId: string, agentId: string, url: string | null | undefined): string | null {
  const prefix = agentPhotoUrl(orgId, agentId, "");
  if (!url?.startsWith(prefix)) return null;
  const file = url.slice(prefix.length);
  return PHOTO_FILE.test(file) ? file : null;
}

/** Deletes the GIFs of an agent's animated states (doug-0167), when its photo changed or they were taken off. */
export async function removeStoredMoods(
  blobs: BlobStore,
  orgId: string,
  agentId: string,
  moods: Record<string, string | undefined> | null | undefined,
) {
  for (const url of Object.values(moods ?? {})) {
    const file = agentPictureFile(orgId, agentId, url);
    if (file) await blobs.delete(agentPhotoKey(orgId, agentId, file)).catch(() => undefined);
  }
}

/**
 * Sets an agent's real photo (`PUT /api/app/organizations/{orgId}/agents/{agentId}/photo`, multipart `file`): whoever may
 * change its look; JPEG, PNG or WebP up to 5 MB by its bytes, no metadata, in the platform bucket
 * (`org-logos/{orgId}/agents/{agentId}/{hash}.{ext}`), served to the org's members. The previous file is removed. Audited.
 */
export async function setAgentPhoto(
  deps: { db: Database; blobs: BlobStore; pubsub?: PubSub },
  actorId: string,
  orgId: string,
  agentId: string,
  bytes: Uint8Array,
): Promise<{ photo: string }> {
  const agent = await lookEditableAgent(deps.db, actorId, orgId, agentId);
  const { body, type, file } = readAgentPhoto(bytes);
  await deps.blobs.put(agentPhotoKey(orgId, agentId, file), body, { contentType: type });
  const photo = agentPhotoUrl(orgId, agentId, file);
  // Its animated states were made from the photo before: they would show someone else (doug-0167).
  await deps.db
    .update(agents)
    .set({ photo, photoMoods: photo === agent.photo ? agent.photoMoods : null, updatedAt: new Date() })
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)));
  caches.agents.delete(`${orgId}:${agentId}`);
  await removeStoredAgentPhoto(deps.blobs, orgId, agentId, agent.photo, file);
  if (photo !== agent.photo) await removeStoredMoods(deps.blobs, orgId, agentId, agent.photoMoods);
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(actorId),
    action: "agent.photo_changed",
    target: { type: "agent", id: agentId },
  });
  await publishAgentsChanged(deps.pubsub, orgId);
  return { photo };
}

/** Removes an agent's photo (`DELETE …/photo`): back to its drawn look. Audited. */
export async function removeAgentPhoto(
  deps: { db: Database; blobs: BlobStore; pubsub?: PubSub },
  actorId: string,
  orgId: string,
  agentId: string,
) {
  const agent = await lookEditableAgent(deps.db, actorId, orgId, agentId);
  await deps.db
    .update(agents)
    .set({ photo: null, photoMoods: null, updatedAt: new Date() })
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)));
  caches.agents.delete(`${orgId}:${agentId}`);
  await removeStoredAgentPhoto(deps.blobs, orgId, agentId, agent.photo, null);
  await removeStoredMoods(deps.blobs, orgId, agentId, agent.photoMoods);
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(actorId),
    action: "agent.photo_removed",
    target: { type: "agent", id: agentId },
  });
  await publishAgentsChanged(deps.pubsub, orgId);
}

/**
 * The stored photo for `GET /api/app/organizations/{orgId}/agents/{agentId}/photo/{file}`: only for the org's members, and
 * only an agent of that org (a former one's too, which its old messages still show).
 */
export async function agentPhotoFile(
  deps: { db: Database; blobs: BlobStore },
  viewerId: string,
  orgId: string,
  agentId: string,
  file: string,
) {
  if (!PHOTO_FILE.test(file) || !/^[0-9a-f-]{36}$/i.test(agentId) || !/^[0-9a-f-]{36}$/i.test(orgId))
    throw new NotFoundError("Not found");
  if (!(await getMembership(deps.db, viewerId, orgId))) throw new NotFoundError("Not found");
  const [agent] = await deps.db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)));
  if (!agent) throw new NotFoundError("Not found");
  const object = await deps.blobs.get(agentPhotoKey(orgId, agentId, file));
  if (!object) throw new NotFoundError("Not found");
  return object;
}

/**
 * Its voice on calls and when it tells a message (ADR doug-0006): like its look, its owner or an admin picks it. Null
 * goes back to the one its id gives. `engine: "house"` sets its house voice instead (docs/adr/doug-0036-house-voice.md):
 * the engines' voices are their own, and an agent keeps one of each; `engine: "gemini"` sets its Gemini Live voice
 * (docs/adr/doug-0157-gemini-live-voice.md).
 */
export async function setAgentVoice(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  voice: string | null,
  options: { pubsub?: PubSub; engine?: "gpt-live" | "house" | "gemini" } = {},
): Promise<Agent> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  const agent = await getAgent(db, orgId, agentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  if (!ownsOrManagesAgent(agent, actorId, membership)) {
    throw new ForbiddenError("Only the agent's owner or an admin can change its voice");
  }
  const engine = options.engine ?? "gpt-live";
  const valid = engine === "house" ? isHouseVoice : engine === "gemini" ? isGeminiVoice : isLiveVoice;
  const listed = engine === "house" ? HOUSE_VOICES : engine === "gemini" ? GEMINI_VOICES : LIVE_VOICES;
  if (voice !== null && !valid(voice)) throw new ValidationError(`voice must be one of: ${listed.join(", ")}`);
  const column = engine === "house" ? { houseVoice: voice } : engine === "gemini" ? { geminiVoice: voice } : { voice };
  const [updated] = await db
    .update(agents)
    .set({ ...column, updatedAt: new Date() })
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)))
    .returning();
  if (!updated) throw new NotFoundError("Agent not found");
  caches.agents.delete(`${orgId}:${agentId}`);
  caches.agents.delete(`${orgId}:team`);
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "agent.voice_changed",
    target: { type: "agent", id: agentId },
    details: {
      from: engine === "house" ? agent.houseVoice : engine === "gemini" ? agent.geminiVoice : agent.voice,
      to: voice,
      engine,
    },
  });
  await publishAgentsChanged(options.pubsub, orgId);
  return updated;
}

/**
 * How the agent behaves on voice calls, on top of the base and the workspace's notes (docs/adr/doug-0006-live-voice.md
 * §11): its owner or an admin sets them, like its voice.
 */
export async function setAgentCallNotes(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  notes: string | null,
  options: { pubsub?: PubSub } = {},
): Promise<Agent> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  const agent = await getAgent(db, orgId, agentId);
  if (!agent || agent.archivedAt) throw new NotFoundError("Agent not found");
  if (!ownsOrManagesAgent(agent, actorId, membership)) {
    throw new ForbiddenError("Only the agent's owner or an admin can change how it behaves on calls");
  }
  const text = notes?.trim().slice(0, 1500) || null;
  const [updated] = await db
    .update(agents)
    .set({ liveCallNotes: text, updatedAt: new Date() })
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)))
    .returning();
  if (!updated) throw new NotFoundError("Agent not found");
  caches.agents.delete(`${orgId}:${agentId}`);
  caches.agents.delete(`${orgId}:team`);
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "agent.call_notes_changed",
    target: { type: "agent", id: agentId },
  });
  await publishAgentsChanged(options.pubsub, orgId);
  return updated;
}
