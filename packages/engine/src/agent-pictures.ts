import { createHash, randomUUID } from "node:crypto";
import type { AvatarGif, BlobStore, MediaGeneration, MediaModel, PubSub, ZimMedia } from "@talos/adapters";
import { AVATAR_GIF_MAX_BYTES, AVATAR_GIF_UPLOAD_SECONDS, AvatarGifTooHeavy, ZimMediaError } from "@talos/adapters";
import { and, type Database, desc, eq, inArray, ne, schema, sql } from "@talos/db";
import {
  agentPhotoKey,
  agentPhotoUrl,
  agentPictureFile,
  lookEditableAgent,
  removeStoredMoods,
  setAgentPhoto,
} from "./appearance";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { sniffImage } from "./avatars";
import { caches } from "./cache";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { publishAgentsChanged } from "./events";
import { estimateCredits, mediaCatalog, modelAspects, modelInputs } from "./media-generation";
import { enqueue, type JobHandler, PermanentJobError } from "./outbox";
import { squareLogo } from "./square-image";

/**
 * An agent's face made and brought to life (docs/adr/doug-0167-animated-agent-pictures.md). A person who may change an
 * agent's look writes what it looks like and Muse Images 1.0 draws a square portrait, paid from the workspace's wallet
 * (Doug Wallet). The portrait they pick becomes its photo. Then the photo is animated once per state the apps already
 * draw (available, at work, waiting on you, asleep): a short clip from the cheapest video model that starts on a given
 * frame, made into a light looping GIF on this server. The apps show the GIF of the state the agent is in, the photo
 * where there is none. Nothing lands in the Drive: these files sit beside the photo and leave with the agent's look.
 */

const { agents, agentPictures } = schema;

export const AGENT_PICTURE_JOB = "agent_picture.poll";

/** The states that get a GIF, in the order the page shows them. */
export const PICTURE_MOODS = ["idle", "working", "waiting", "sleeping"] as const;
export type PictureMood = (typeof PICTURE_MOODS)[number];
export const isPictureMood = (v: unknown): v is PictureMood => PICTURE_MOODS.includes(v as PictureMood);

/** What every state's clip keeps: the photo is the first frame and stays the same picture. */
const KEEP_THE_PICTURE =
  "Keep exactly the same character, face, colors, outfit, framing and background as the first frame. Locked camera: no zoom, no pan, no cuts. No text. Small, calm motion that loops seamlessly.";

/** The motion of each state, said to the video model. */
export const MOOD_MOTION: Record<PictureMood, string> = {
  idle: "The character breathes calmly, blinks once and gives a small friendly smile, tilting its head slightly.",
  working:
    "The character is focused and busy working: eyes moving as if reading, small nods, hands typing just below the frame, a determined look.",
  waiting:
    "The character looks straight at the viewer expectantly, raises its eyebrows and gives a small friendly wave, waiting for an answer.",
  sleeping:
    "The character's eyes are closed and it sleeps peacefully, its head slowly nodding with deep, slow breaths.",
};

/** What a portrait always is: one character that reads at 24 px. Each look says its own framing and background. */
const PORTRAIT_FRAME = "Square avatar picture: one character only, centered and facing the viewer.";

/**
 * The looks a person picks from; the rest of the portrait comes from the agent itself. `animated` is a person as a 3D
 * animated film draws one, `bot` the Doug's own figure (DougBot's logo: a black blob with white pill eyes on lime),
 * `pixel` the 32×32 portraits people build for themselves (ADR 0166), so an agent drawn this way sits beside them.
 */
export const PORTRAIT_STYLES = ["realistic", "animated", "bot", "pixel"] as const;
export type PortraitStyle = (typeof PORTRAIT_STYLES)[number];
export const isPortraitStyle = (v: unknown): v is PortraitStyle => PORTRAIT_STYLES.includes(v as PortraitStyle);

/** Each look, said to the image model. */
export const PORTRAIT_LOOK: Record<PortraitStyle, string> = {
  realistic:
    "A photorealistic studio portrait photograph of a person, head and shoulders: natural skin and hair, real fabric, shallow depth of field, 85mm lens, soft light, a plain background in one color.",
  animated:
    "A 3D character portrait from a modern computer-animated family feature film: a stylized human with a slightly large head, big round dark eyes with bright catchlights, thick expressive eyebrows, a soft rounded nose, smooth soft skin, a wide friendly smile, hair sculpted in soft tousled strands, head and shoulders, soft even studio light, a plain light gray background.",
  bot: "A minimal mascot like a modern app icon: a smooth glossy jet-black blob shaped like a soft rounded gumdrop with one small curled tuft on top. Its only features are two tall solid white pill shapes for eyes, completely blank, slightly tilted, set on an otherwise smooth empty black face and a smooth rounded body. Soft glossy highlights, a clean 3D render, the whole blob centered on a bright lime-green gradient background.",
  pixel:
    "A 32 by 32 pixel art avatar, bust portrait, scaled up with nearest neighbor so every pixel is a big crisp square: chunky shapes, every shape outlined with a dark one-pixel outline, flat colors with a single shade, a simple cute face with two small square eyes each with one white glint pixel, two pink blush pixels on the cheeks and a small smile, shoulders at the bottom edge. The background is a soft pastel lavender with a checkerboard dither gradient, lighter at the top.",
};

/** How much of the job a look shows: the blob carries one tiny thing, the others dress for it. */
const JOB_SHOWN: Record<PortraitStyle, string> = {
  realistic: "its clothes and colors",
  animated: "its clothes and colors",
  bot: "one tiny plain accessory on its head",
  pixel: "its hair, clothes and colors",
};

/**
 * Said first and last, in plain positive words: an image model writes into the picture any words it is given (a name in quotes,
 * the role in Portuguese), and it draws whatever a prompt names even after "no" (a list of "no badge, no lanyard"
 * brought both), so the agent's name is never sent, its role only dresses the character and every surface is asked
 * blank.
 */
const NO_TEXT = "No text anywhere in the picture.";
const NOTHING_WRITTEN = "Every surface is plain and blank, in solid colors.";

/** The longest an agent's role or a person's details reach the model. */
const PORTRAIT_WORDS = 300;
const shortWords = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PORTRAIT_WORDS)
    .replace(/[.\s]+$/, "");

/**
 * The words a portrait is asked with: no text, the look picked, what the agent does (its role, or its name when it has
 * none) shown through the character, the person's own details if any, then the frame. The person only picks the look.
 */
export function portraitPrompt(input: { style: PortraitStyle; name: string; role?: string | null; details?: string }) {
  const job = shortWords(input.role ?? "") || shortWords(input.name);
  const details = shortWords(input.details ?? "");
  return [
    NO_TEXT,
    PORTRAIT_LOOK[input.style],
    job ? `Show what it does only through ${JOB_SHOWN[input.style]}, never written: ${job}.` : "",
    details ? `Also, never written: ${details}.` : "",
    NOTHING_WRITTEN,
    PORTRAIT_FRAME,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The words a state's clip is asked with. */
export const moodPrompt = (mood: PictureMood) => `${MOOD_MOTION[mood]} ${KEEP_THE_PICTURE}`;

/** How many portraits an agent keeps to pick from: older ones' files go. */
export const PORTRAITS_KEPT = 8;
/** A state's clip: long enough for a breath or a wave, short enough to stay light. */
export const MOOD_SECONDS = 3;

// ---------- what to ask with ----------

/** The portrait model's id in the media catalog (docs/adr/doug-0167-animated-agent-pictures.md says why this one). */
export const PORTRAIT_MODEL = "muse-image-1";

/** The portrait model: Muse Images 1.0 (by its id or its name) at its cheapest square quality; null when the catalog lacks it. */
export function portraitPlan(models: MediaModel[]): { model: string; quality: string; credits: number } | null {
  const model = models.find((m) => m.kind === "image" && (m.id === PORTRAIT_MODEL || /muse images? 1/i.test(m.label)));
  if (!model) return null;
  let best: { model: string; quality: string; credits: number } | null = null;
  for (const quality of model.qualities) {
    if (!modelAspects(model, quality).includes("1:1")) continue;
    const credits = estimateCredits(models, { model: model.id, quality, aspect: "1:1" });
    if (credits === null) continue;
    if (!best || credits < best.credits) best = { model: model.id, quality, credits };
  }
  return best;
}

export interface MoodPlan {
  model: string;
  quality: string;
  seconds: number;
  /** The model ends on the first frame (`frames`) or the GIF plays back (`bounce`). */
  loop: "frames" | "bounce";
  /** One state's price. */
  credits: number;
}

/** The seconds a model takes closest to `MOOD_SECONDS` (its fixed lengths, else its range). */
function secondsFor(model: MediaModel): number | null {
  const d = model.durations;
  if (!d) return null;
  if (d.fixed?.length) return [...d.fixed].sort((a, b) => a - b).find((s) => s >= MOOD_SECONDS) ?? Math.max(...d.fixed);
  return Math.min(d.max, Math.max(d.min, MOOD_SECONDS));
}

/**
 * The cheapest square clip that starts on the photo: every video model and quality that takes a first frame and a 1:1
 * picture, priced for `MOOD_SECONDS` without sound. A tie goes to one that also takes a last frame (the loop closes on
 * the photo itself), then to the shorter clip. Null when no model fits.
 */
export function moodPlan(models: MediaModel[]): MoodPlan | null {
  let best: MoodPlan | null = null;
  for (const model of models) {
    if (model.kind !== "video") continue;
    const seconds = secondsFor(model);
    if (seconds === null) continue;
    for (const quality of model.qualities) {
      const can = modelInputs(model, quality);
      if (!can.firstFrame || !modelAspects(model, quality).includes("1:1")) continue;
      const credits = estimateCredits(models, { model: model.id, quality, seconds, audio: false });
      if (credits === null) continue;
      const plan: MoodPlan = { model: model.id, quality, seconds, loop: can.lastFrame ? "frames" : "bounce", credits };
      const better =
        !best ||
        credits < best.credits ||
        (credits === best.credits && plan.loop === "frames" && best.loop === "bounce") ||
        (credits === best.credits && plan.loop === best.loop && seconds < best.seconds);
      if (better) best = plan;
    }
  }
  return best;
}

// ---------- the studio ----------

export interface AgentPictureDeps {
  db: Database;
  zimMedia: ZimMedia | null;
  blobs: BlobStore;
  pubsub?: PubSub;
  /** ffmpeg's GIF maker; null: the states can't be made on this server. */
  avatarGif: AvatarGif | null;
  /** Told the balance a generation's answer carries (`DougWallet.observe`). */
  observeWallet?: ((orgId: string, spendable: number) => void) | null;
}

type PictureRow = typeof agentPictures.$inferSelect;

export interface AgentPictureView {
  id: string;
  kind: "portrait" | "mood";
  mood: PictureMood | null;
  /** A portrait: the look it was drawn in. */
  style: PortraitStyle | null;
  credits: number;
  status: "running" | "succeeded" | "failed";
  error: string | null;
  /** The finished file's address (served with the photo's). */
  url: string | null;
  createdAt: string;
}

/** What the agent's picture studio shows: prices, the portraits to pick from and each state. */
export interface AgentPictureStudio {
  /** False: this server has no wallet or no ffmpeg. */
  available: boolean;
  /** A portrait's price; null: Muse Images 1.0 isn't in the catalog. */
  portraitCredits: number | null;
  /** One state's price and length; null: no video model starts on a picture. */
  mood: { credits: number; seconds: number } | null;
  /** A person's own file for a state: stills always, GIFs and videos where this server makes GIFs. */
  upload: { moving: boolean; maxBytes: number };
  /** The newest first. */
  portraits: AgentPictureView[];
  /** Each state's latest clip made from the current photo. */
  moods: Partial<Record<PictureMood, AgentPictureView>>;
}

const viewOf = (orgId: string, agentId: string, row: PictureRow): AgentPictureView => ({
  id: row.id,
  kind: row.kind,
  mood: isPictureMood(row.mood) ? row.mood : null,
  style: isPortraitStyle(row.style) ? row.style : null,
  credits: row.credits,
  status: row.status,
  error: row.error,
  url: row.file ? agentPhotoUrl(orgId, agentId, row.file) : null,
  createdAt: row.createdAt.toISOString(),
});

async function plans(zim: ZimMedia | null) {
  if (!zim) return { portrait: null, mood: null };
  try {
    const { models } = await mediaCatalog(zim);
    return { portrait: portraitPlan(models), mood: moodPlan(models) };
  } catch {
    return { portrait: null, mood: null };
  }
}

/** `GET …/agents/{agentId}/pictures`: whoever may change the agent's look. */
export async function agentPictureStudio(
  deps: AgentPictureDeps,
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<AgentPictureStudio> {
  const agent = await lookEditableAgent(deps.db, actorId, orgId, agentId);
  const plan = await plans(deps.zimMedia);
  const portraits = await deps.db
    .select()
    .from(agentPictures)
    .where(and(eq(agentPictures.agentId, agentId), eq(agentPictures.orgId, orgId), eq(agentPictures.kind, "portrait")))
    .orderBy(desc(agentPictures.createdAt))
    .limit(PORTRAITS_KEPT);
  const moods: Partial<Record<PictureMood, AgentPictureView>> = {};
  if (agent.photo) {
    const rows = await deps.db
      .select()
      .from(agentPictures)
      .where(
        and(
          eq(agentPictures.agentId, agentId),
          eq(agentPictures.orgId, orgId),
          eq(agentPictures.kind, "mood"),
          eq(agentPictures.sourcePhoto, agent.photo),
        ),
      )
      .orderBy(desc(agentPictures.createdAt))
      .limit(40);
    for (const row of rows) {
      if (isPictureMood(row.mood) && !moods[row.mood]) moods[row.mood] = viewOf(orgId, agentId, row);
    }
  }
  return {
    available: Boolean(deps.zimMedia),
    portraitCredits: plan.portrait?.credits ?? null,
    mood: plan.mood && deps.avatarGif ? { credits: plan.mood.credits, seconds: plan.mood.seconds } : null,
    upload: { moving: Boolean(deps.avatarGif), maxBytes: MOOD_UPLOAD_MAX_BYTES },
    portraits: portraits.map((r) => viewOf(orgId, agentId, r)),
    moods,
  };
}

function requireZim(deps: AgentPictureDeps): ZimMedia {
  if (!deps.zimMedia) throw new NotFoundError("Media generation isn't set up on this server", "media.off");
  return deps.zimMedia;
}

async function generate(
  deps: AgentPictureDeps,
  zim: ZimMedia,
  orgId: string,
  actor: { userId: string; name?: string },
  input: Parameters<ZimMedia["generate"]>[1]["request"],
  idempotencyKey: string,
): Promise<MediaGeneration> {
  const { generation, balance } = await zim
    .generate(orgId, {
      idempotencyKey,
      actor: { type: "user", id: actor.userId, ...(actor.name ? { name: actor.name } : {}) },
      request: input,
    })
    .catch((error: unknown) => {
      if (error instanceof ZimMediaError && error.status === 402 && typeof error.balance === "number")
        deps.observeWallet?.(orgId, error.balance);
      throw error;
    });
  deps.observeWallet?.(orgId, balance);
  return generation;
}

async function follow(db: Database, orgId: string, id: string) {
  await enqueue(db, {
    orgId,
    kind: AGENT_PICTURE_JOB,
    payload: { pictureId: id },
    dedupeKey: `${AGENT_PICTURE_JOB}:${id}`,
    runAt: new Date(Date.now() + 4000),
    maxAttempts: 20,
  });
}

/**
 * `POST …/agents/{agentId}/pictures/portrait`: a square portrait from the person's words, on Muse Images 1.0. `clientId` is
 * the page's id for the click: a retried request doesn't pay twice.
 */
export async function startAgentPortrait(
  deps: AgentPictureDeps,
  actor: { userId: string; name?: string },
  orgId: string,
  agentId: string,
  input: { style: PortraitStyle; details?: string; clientId: string },
): Promise<AgentPictureView> {
  const agent = await lookEditableAgent(deps.db, actor.userId, orgId, agentId);
  const zim = requireZim(deps);
  if (!isPortraitStyle(input.style)) throw new ValidationError("Pick a style", "agent_picture.style");
  const prompt = portraitPrompt({ style: input.style, name: agent.name, role: agent.role, details: input.details });
  const plan = (await plans(zim)).portrait;
  if (!plan) throw new ConflictError("Muse Images 1.0 isn't offered now", "agent_picture.no_model");
  const generation = await generate(
    deps,
    zim,
    orgId,
    actor,
    { model: plan.model, prompt, quality: plan.quality, aspect: "1:1" },
    `agent-portrait:${agentId}:${input.clientId}`,
  );
  return viewOf(
    orgId,
    agentId,
    await keep(deps, orgId, agentId, actor.userId, generation, { prompt, style: input.style }),
  );
}

/** The row of a generation the service started (the same one when a retried request found it). */
async function keep(
  deps: AgentPictureDeps,
  orgId: string,
  agentId: string,
  userId: string,
  generation: MediaGeneration,
  what:
    | { prompt: string; style: PortraitStyle }
    | { mood: PictureMood; sourcePhoto: string; loop: "frames" | "bounce" },
): Promise<PictureRow> {
  const failed = generation.status === "failed";
  const [inserted] = await deps.db
    .insert(agentPictures)
    .values({
      id: generation.id,
      orgId,
      agentId,
      userId,
      kind: "mood" in what ? "mood" : "portrait",
      mood: "mood" in what ? what.mood : null,
      prompt: "mood" in what ? moodPrompt(what.mood) : what.prompt,
      style: "mood" in what ? null : what.style,
      model: generation.model,
      credits: generation.credits,
      status: failed ? "failed" : "running",
      error: failed ? (generation.error?.message ?? "A geração falhou.") : null,
      sourcePhoto: "mood" in what ? what.sourcePhoto : null,
      loop: "mood" in what ? what.loop : null,
      finishedAt: failed ? new Date() : null,
    })
    .onConflictDoNothing()
    .returning();
  const row = inserted ?? (await rowOf(deps.db, orgId, generation.id));
  if (!row) throw new ConflictError("The picture was started but couldn't be recorded");
  if (row.status === "running") await follow(deps.db, orgId, row.id);
  return row;
}

async function rowOf(db: Database, orgId: string, id: string): Promise<PictureRow | null> {
  const [row] = await db
    .select()
    .from(agentPictures)
    .where(and(eq(agentPictures.orgId, orgId), eq(agentPictures.id, id)));
  return row ?? null;
}

/**
 * `POST …/agents/{agentId}/pictures/{pictureId}/use`: a finished portrait becomes the agent's photo (its animated states,
 * made from the photo before, go with it).
 */
export async function pickAgentPortrait(
  deps: AgentPictureDeps,
  actorId: string,
  orgId: string,
  agentId: string,
  pictureId: string,
): Promise<{ photo: string }> {
  await lookEditableAgent(deps.db, actorId, orgId, agentId);
  const row = await rowOf(deps.db, orgId, pictureId);
  if (row?.agentId !== agentId || row.kind !== "portrait" || row.status !== "succeeded" || !row.file)
    throw new NotFoundError("Portrait not found");
  const object = await deps.blobs.get(agentPhotoKey(orgId, agentId, row.file));
  if (!object) throw new NotFoundError("Portrait not found");
  return setAgentPhoto(deps, actorId, orgId, agentId, object.body);
}

/**
 * `POST …/agents/{agentId}/pictures/moods`: animates the agent's photo in each of `moods`, one clip each. A state with a
 * clip already running from this photo isn't asked again. Each is its own generation in the wallet.
 */
export async function startAgentMoods(
  deps: AgentPictureDeps,
  actor: { userId: string; name?: string },
  orgId: string,
  agentId: string,
  input: { moods: PictureMood[]; clientId: string },
): Promise<AgentPictureView[]> {
  const agent = await lookEditableAgent(deps.db, actor.userId, orgId, agentId);
  const zim = requireZim(deps);
  if (!deps.avatarGif) throw new ConflictError("This server can't make GIFs", "agent_picture.no_gif");
  if (!agent.photo) throw new ValidationError("Give it a photo first", "agent_picture.no_photo");
  const file = agentPictureFile(orgId, agentId, agent.photo);
  const photo = file ? await deps.blobs.get(agentPhotoKey(orgId, agentId, file)) : null;
  if (!photo) throw new ValidationError("Give it a photo first", "agent_picture.no_photo");
  const plan = (await plans(zim)).mood;
  if (!plan) throw new ConflictError("No video model animates a picture now", "agent_picture.no_model");
  const asked = [...new Set(input.moods)].filter(isPictureMood);
  if (asked.length === 0) throw new ValidationError("Pick at least one state", "agent_picture.moods");
  const running = await deps.db
    .select({ mood: agentPictures.mood })
    .from(agentPictures)
    .where(
      and(
        eq(agentPictures.agentId, agentId),
        eq(agentPictures.kind, "mood"),
        eq(agentPictures.status, "running"),
        eq(agentPictures.sourcePhoto, agent.photo),
        inArray(agentPictures.mood, asked),
      ),
    );
  const busy = new Set(running.map((r) => r.mood));
  const todo = asked.filter((m) => !busy.has(m));
  if (todo.length === 0) return [];
  const { ref } = await zim.uploadRef(orgId, photo.body, photo.contentType);
  const out: AgentPictureView[] = [];
  for (const mood of todo) {
    const generation = await generate(
      deps,
      zim,
      orgId,
      actor,
      {
        model: plan.model,
        prompt: moodPrompt(mood),
        quality: plan.quality,
        aspect: "1:1",
        seconds: plan.seconds,
        audio: false,
        firstFrame: ref,
        ...(plan.loop === "frames" ? { lastFrame: ref } : {}),
      },
      `agent-mood:${agentId}:${input.clientId}:${mood}`,
    );
    const row = await keep(deps, orgId, agentId, actor.userId, generation, {
      mood,
      sourcePhoto: agent.photo,
      loop: plan.loop,
    });
    out.push(viewOf(orgId, agentId, row));
  }
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(actor.userId),
    action: "agent.photo_animated",
    target: { type: "agent", id: agentId },
    details: { moods: todo },
  });
  return out;
}

/** `DELETE …/agents/{agentId}/pictures/moods`: back to the still photo in every state; the GIFs and their rows go. */
export async function clearAgentMoods(deps: AgentPictureDeps, actorId: string, orgId: string, agentId: string) {
  const agent = await lookEditableAgent(deps.db, actorId, orgId, agentId);
  await deps.db
    .update(agents)
    .set({ photoMoods: null, updatedAt: new Date() })
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId)));
  caches.agents.delete(`${orgId}:${agentId}`);
  const rows = await deps.db
    .delete(agentPictures)
    .where(
      and(
        eq(agentPictures.agentId, agentId),
        eq(agentPictures.orgId, orgId),
        eq(agentPictures.kind, "mood"),
        ne(agentPictures.status, "running"),
      ),
    )
    .returning({ file: agentPictures.file });
  for (const r of rows)
    if (r.file) await deps.blobs.delete(agentPhotoKey(orgId, agentId, r.file)).catch(() => undefined);
  await removeStoredMoods(deps.blobs, orgId, agentId, agent.photoMoods);
  await publishAgentsChanged(deps.pubsub, orgId);
}

// ---------- a person's own file ----------

/** The biggest file a person may send for one state, before it is made small here. */
export const MOOD_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;

/** What a sent file is, by its first bytes: a still picture, or something that moves (GIF, MP4/MOV, WebM). */
export function moodFileKind(bytes: Uint8Array): "still" | "moving" | null {
  if (sniffImage(bytes)) return "still";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (ascii(0, 3) === "GIF") return "moving";
  if (ascii(4, 8) === "ftyp") return "moving";
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "moving";
  return null;
}

/**
 * `PUT …/agents/{agentId}/pictures/moods/{mood}`: the person's own picture, GIF or short video for one state. Whatever
 * comes is made small here, never kept as sent: a still as a square WebP of at most 512, anything that moves as the same
 * GIF a generated clip becomes (its first `AVATAR_GIF_UPLOAD_SECONDS`), each at most `AVATAR_GIF_MAX_BYTES`. It goes on
 * the current photo like a generated one, and goes with it.
 */
export async function setAgentMoodFile(
  deps: AgentPictureDeps,
  actorId: string,
  orgId: string,
  agentId: string,
  mood: PictureMood,
  bytes: Uint8Array,
): Promise<AgentPictureView> {
  const agent = await lookEditableAgent(deps.db, actorId, orgId, agentId);
  if (!agent.photo) throw new ValidationError("Give it a photo first", "agent_picture.no_photo");
  if (bytes.byteLength > MOOD_UPLOAD_MAX_BYTES)
    throw new ValidationError("The file is too large", "agent_picture.too_large");
  const kind = moodFileKind(bytes);
  if (!kind) throw new ValidationError("Use a picture, a GIF or a short video", "agent_picture.type");
  let body: Uint8Array;
  let type: string;
  let ext: string;
  if (kind === "still") {
    const square = await squareLogo(bytes);
    if (!square) throw new ValidationError("Use a picture, a GIF or a short video", "agent_picture.type");
    ({ body, type } = square);
    ext = "webp";
  } else {
    if (!deps.avatarGif) throw new ConflictError("This server can't make GIFs", "agent_picture.no_gif");
    try {
      body = await deps.avatarGif(bytes, { loop: "frames", seconds: AVATAR_GIF_UPLOAD_SECONDS });
    } catch (error) {
      if (error instanceof AvatarGifTooHeavy)
        throw new ValidationError("It stays too heavy even small: try a shorter clip", "agent_picture.too_heavy");
      throw new ValidationError("Couldn't read that file", "agent_picture.unreadable");
    }
    type = "image/gif";
    ext = "gif";
  }
  if (body.byteLength > AVATAR_GIF_MAX_BYTES)
    throw new ValidationError("It stays too heavy even small: try a shorter clip", "agent_picture.too_heavy");
  const file = nameOf(body, ext, `mood:${mood}:`);
  await deps.blobs.put(agentPhotoKey(orgId, agentId, file), body, { contentType: type });
  const now = new Date();
  const [row] = await deps.db
    .insert(agentPictures)
    .values({
      id: randomUUID(),
      orgId,
      agentId,
      userId: actorId,
      kind: "mood",
      mood,
      prompt: "",
      model: "upload",
      credits: 0,
      status: "succeeded",
      sourcePhoto: agent.photo,
      file,
      finishedAt: now,
    })
    .returning();
  if (!row) throw new ConflictError("The file couldn't be recorded");
  const url = agentPhotoUrl(orgId, agentId, file);
  await deps.db
    .update(agents)
    .set({
      photoMoods: sql`coalesce(${agents.photoMoods}, '{}'::jsonb) || ${JSON.stringify({ [mood]: url })}::jsonb`,
      updatedAt: now,
    })
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId), eq(agents.photo, agent.photo)));
  caches.agents.delete(`${orgId}:${agentId}`);
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(actorId),
    action: "agent.photo_animated",
    target: { type: "agent", id: agentId },
    details: { moods: [mood], upload: true },
  });
  await publishAgentsChanged(deps.pubsub, orgId);
  return viewOf(orgId, agentId, row);
}

// ---------- following a generation ----------

const JOB_EVERY_MS = 8_000;
const JOB_GIVE_UP_MS = 60 * 60_000;

/** A picture's file name: its content's hash (a portrait's apart from the same bytes as a photo, `draft:`). */
const nameOf = (body: Uint8Array, ext: string, salt = "") =>
  `${createHash("sha256").update(salt).update(body).digest("hex").slice(0, 16)}.${ext}`;

/** A finished portrait as a square WebP of at most 512 (any picture the service sent kept as it came). */
async function portraitFile(bytes: Uint8Array) {
  const square = await squareLogo(bytes);
  if (square) return { body: square.body, type: square.type, ext: "webp" };
  const type = sniffImage(bytes);
  if (!type) throw new PermanentJobError("the portrait isn't a picture");
  return { body: bytes, type, ext: type === "image/jpeg" ? "jpg" : type === "image/png" ? "png" : "webp" };
}

/**
 * Settles a generation that ended: a failure is kept with the service's words (its credits went back there); a
 * portrait is stored to be picked; a state's clip becomes its GIF and, when the agent still has the photo it was made
 * from, its face in that state.
 */
export async function settleAgentPicture(deps: AgentPictureDeps, row: PictureRow, generation: MediaGeneration) {
  const zim = deps.zimMedia;
  if (!zim || row.status !== "running" || generation.status === "running") return;
  if (generation.status === "failed") {
    await deps.db
      .update(agentPictures)
      .set({ status: "failed", error: generation.error?.message ?? "A geração falhou.", finishedAt: new Date() })
      .where(and(eq(agentPictures.id, row.id), eq(agentPictures.status, "running")));
    return;
  }
  const result = await zim.file(row.orgId, row.id);
  let file: string;
  if (row.kind === "portrait") {
    const picture = await portraitFile(result.bytes);
    file = nameOf(picture.body, picture.ext, "draft:");
    await deps.blobs.put(agentPhotoKey(row.orgId, row.agentId, file), picture.body, { contentType: picture.type });
  } else {
    let gif: Uint8Array;
    try {
      if (!deps.avatarGif) throw new Error("no GIF maker on this server");
      gif = await deps.avatarGif(result.bytes, { loop: row.loop === "frames" ? "frames" : "bounce" });
    } catch (error) {
      // A clip ffmpeg can't read won't read on the next try either: said once, the job ends.
      await deps.db
        .update(agentPictures)
        .set({ status: "failed", error: "Não consegui transformar o vídeo em GIF.", finishedAt: new Date() })
        .where(and(eq(agentPictures.id, row.id), eq(agentPictures.status, "running")));
      throw new PermanentJobError(`the clip didn't become a GIF: ${error instanceof Error ? error.message : error}`);
    }
    file = nameOf(gif, "gif");
    await deps.blobs.put(agentPhotoKey(row.orgId, row.agentId, file), gif, { contentType: "image/gif" });
  }
  const [done] = await deps.db
    .update(agentPictures)
    .set({ status: "succeeded", file, finishedAt: new Date() })
    .where(and(eq(agentPictures.id, row.id), eq(agentPictures.status, "running")))
    .returning();
  if (!done) return;
  if (done.kind === "portrait") {
    await pruneOldPortraits(deps, done.orgId, done.agentId);
    return;
  }
  if (!isPictureMood(done.mood) || !done.sourcePhoto) return;
  // Only onto the photo it was made from: a new photo since then would show someone else.
  const url = agentPhotoUrl(done.orgId, done.agentId, file);
  const [changed] = await deps.db
    .update(agents)
    .set({
      photoMoods: sql`coalesce(${agents.photoMoods}, '{}'::jsonb) || ${JSON.stringify({ [done.mood]: url })}::jsonb`,
      updatedAt: new Date(),
    })
    .where(and(eq(agents.id, done.agentId), eq(agents.orgId, done.orgId), eq(agents.photo, done.sourcePhoto)))
    .returning({ id: agents.id });
  if (!changed) return;
  caches.agents.delete(`${done.orgId}:${done.agentId}`);
  await publishAgentsChanged(deps.pubsub, done.orgId);
}

/** The portraits past the newest `PORTRAITS_KEPT` lose their files and rows. */
async function pruneOldPortraits(deps: AgentPictureDeps, orgId: string, agentId: string) {
  const old = await deps.db
    .select({ id: agentPictures.id, file: agentPictures.file })
    .from(agentPictures)
    .where(and(eq(agentPictures.agentId, agentId), eq(agentPictures.orgId, orgId), eq(agentPictures.kind, "portrait")))
    .orderBy(desc(agentPictures.createdAt))
    .limit(1_000_000_000)
    .offset(PORTRAITS_KEPT);
  if (old.length === 0) return;
  for (const r of old)
    if (r.file) await deps.blobs.delete(agentPhotoKey(orgId, agentId, r.file)).catch(() => undefined);
  await deps.db.delete(agentPictures).where(
    inArray(
      agentPictures.id,
      old.map((r) => r.id),
    ),
  );
}

/** `agent_picture.poll`: asks the service until the generation ends, then settles it. */
export function agentPicturePollHandler(deps: AgentPictureDeps): JobHandler {
  return async (job) => {
    const id = String(job.payload.pictureId ?? "");
    const orgId = job.orgId ?? "";
    const row = await rowOf(deps.db, orgId, id);
    if (row?.status !== "running" || !deps.zimMedia) return;
    let generation: MediaGeneration;
    try {
      generation = await deps.zimMedia.generation(orgId, id);
    } catch (error) {
      if (error instanceof ZimMediaError && error.status === 404) {
        await deps.db
          .update(agentPictures)
          .set({ status: "failed", error: "A geração se perdeu no serviço.", finishedAt: new Date() })
          .where(eq(agentPictures.id, id));
        throw new PermanentJobError("generation unknown to the service");
      }
      throw error;
    }
    if (generation.status === "running") {
      if (Date.now() - row.createdAt.getTime() > JOB_GIVE_UP_MS) {
        await deps.db
          .update(agentPictures)
          .set({ status: "failed", error: "Demorou demais.", finishedAt: new Date() })
          .where(eq(agentPictures.id, id));
        throw new PermanentJobError("generation still running after an hour");
      }
      await enqueue(deps.db, {
        orgId,
        kind: AGENT_PICTURE_JOB,
        payload: { pictureId: id },
        dedupeKey: `${AGENT_PICTURE_JOB}:${id}:${Math.floor(Date.now() / JOB_EVERY_MS)}`,
        runAt: new Date(Date.now() + JOB_EVERY_MS),
        maxAttempts: 20,
      });
      return;
    }
    await settleAgentPicture(deps, row, generation);
  };
}
