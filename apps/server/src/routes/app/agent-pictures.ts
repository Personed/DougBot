import { createRoute, z } from "@hono/zod-openapi";
import { createFfmpegAvatarGif, ZimMediaError } from "@talos/adapters";
import {
  type AgentPictureDeps,
  agentPictureStudio,
  clearAgentMoods,
  MOOD_UPLOAD_MAX_BYTES,
  PICTURE_MOODS,
  PORTRAIT_STYLES,
  pickAgentPortrait,
  setAgentMoodFile,
  startAgentMoods,
  startAgentPortrait,
} from "@talos/engine";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { apiError, errorResponse } from "../../http/errors";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  MULTIPART_SLACK_BYTES,
  OrgParams,
  requireSession,
  security,
} from "./context";

/**
 * An agent's face made and animated (docs/adr/doug-0167-animated-agent-pictures.md): a portrait from words on Muse
 * Images 1.0 and the photo brought to life in each state, paid from the workspace's wallet. Whoever may change the agent's
 * look; the files are served with its photo (`…/agents/{agentId}/photo/{file}`).
 */
const tags = ["Agents"];

/** Pictures one person may start a minute: a few tries, never a loop. */
export const PICTURE_STARTS_PER_PERSON = { limit: 12, windowMs: 60_000 };

const Mood = z.enum(PICTURE_MOODS);
const Picture = z
  .object({
    id: z.string(),
    kind: z.enum(["portrait", "mood"]),
    mood: Mood.nullable(),
    style: z.enum(PORTRAIT_STYLES).nullable(),
    credits: z.number().int(),
    status: z.enum(["running", "succeeded", "failed"]),
    error: z.string().nullable(),
    url: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("AgentPicture");
const Studio = z
  .object({
    available: z.boolean(),
    portraitCredits: z.number().int().nullable(),
    mood: z.object({ credits: z.number().int(), seconds: z.number() }).nullable(),
    upload: z.object({ moving: z.boolean(), maxBytes: z.number().int() }),
    portraits: z.array(Picture),
    moods: z.object({ idle: Picture, working: Picture, waiting: Picture, sleeping: Picture }).partial(),
  })
  .openapi("AgentPictureStudio");
const AgentParams = OrgParams.extend({ agentId: z.uuid().openapi({ param: { name: "agentId", in: "path" } }) });
const PictureParams = AgentParams.extend({
  pictureId: z.uuid().openapi({ param: { name: "pictureId", in: "path" } }),
});
const ClientId = z.string().min(8).max(64);
const MoodParams = AgentParams.extend({ mood: Mood.openapi({ param: { name: "mood", in: "path" } }) });

export function agentPictureRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  const avatarGif = createFfmpegAvatarGif();
  const pictures = (): AgentPictureDeps => ({
    db,
    zimMedia: adapters.zimMedia ?? null,
    blobs: adapters.platformBlobs,
    pubsub: adapters.pubsub,
    avatarGif,
    observeWallet: deps.extras?.wallet?.wallet.observe ?? null,
  });
  /** The wallet's refusal in the Mídia page's words: no credits, refused, or not answering. */
  const refused = (c: Context, error: unknown) => {
    if (!(error instanceof ZimMediaError)) throw error;
    if (error.status === 402) return apiError(c, 402, "media.no_credits", error.message);
    if (error.status >= 400 && error.status < 500 && error.status !== 401)
      return apiError(c, 400, "media.refused", error.message);
    deps.log?.warn("media service call failed", { status: error.status, error: error.message });
    return apiError(c, 502, "media.unavailable", "O serviço de mídia não está respondendo agora. Tente em instantes.");
  };
  const tooMany = async (c: Context, userId: string) => {
    const limit = await adapters.rateLimiter.consume(`agent-picture:${userId}`, PICTURE_STARTS_PER_PERSON);
    return limit.allowed ? null : apiError(c, 429, "rate_limited", "Muitas gerações de uma vez. Espere um minuto.");
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/pictures",
      tags,
      security,
      summary:
        "The agent's picture studio: prices, portraits to pick from and its animated states (who edits its look)",
      request: { params: AgentParams },
      responses: { 200: json(Studio), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await agentPictureStudio(pictures(), c.get("user").id, orgId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/pictures/portrait",
      tags,
      security,
      summary:
        "Draw a portrait of the agent in a look, from its name and role, on Muse Images 1.0, paid from the wallet (who edits its look)",
      request: {
        params: AgentParams,
        body: body(
          z.object({
            style: z.enum(PORTRAIT_STYLES),
            details: z.string().trim().max(500).optional(),
            clientId: ClientId,
          }),
        ),
      },
      responses: {
        200: json(Picture),
        402: errorResponse("Not enough credits (`media.no_credits`)"),
        429: errorResponse("Too many at once"),
        502: errorResponse("The media service didn't answer"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const user = c.get("user");
      const limited = await tooMany(c, user.id);
      if (limited) return limited;
      try {
        const picture = await startAgentPortrait(
          pictures(),
          { userId: user.id, name: user.name },
          orgId,
          agentId,
          c.req.valid("json"),
        );
        deps.wakeWorkers?.();
        return c.json(picture, 200);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/pictures/{pictureId}/use",
      tags,
      security,
      summary: "Make a finished portrait the agent's photo (who edits its look)",
      request: { params: PictureParams },
      responses: { 200: json(z.object({ photo: z.string() })), ...errors },
    }),
    async (c) => {
      const { orgId, agentId, pictureId } = c.req.valid("param");
      return c.json(await pickAgentPortrait(pictures(), c.get("user").id, orgId, agentId, pictureId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/pictures/moods",
      tags,
      security,
      summary:
        "Animate the agent's photo in each state asked, one clip each, paid from the wallet (who edits its look)",
      request: {
        params: AgentParams,
        body: body(z.object({ moods: z.array(Mood).min(1).max(PICTURE_MOODS.length), clientId: ClientId })),
      },
      responses: {
        200: json(z.object({ started: z.array(Picture) })),
        402: errorResponse("Not enough credits (`media.no_credits`)"),
        429: errorResponse("Too many at once"),
        502: errorResponse("The media service didn't answer"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const user = c.get("user");
      const limited = await tooMany(c, user.id);
      if (limited) return limited;
      try {
        const started = await startAgentMoods(
          pictures(),
          { userId: user.id, name: user.name },
          orgId,
          agentId,
          c.req.valid("json"),
        );
        deps.wakeWorkers?.();
        return c.json({ started }, 200);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  const fileTooLarge = (c: Context) => apiError(c, 413, "agent_picture.too_large", "The file can be up to 20 MB");
  app.use("/organizations/:orgId/agents/:agentId/pictures/moods/:mood", async (c, next) =>
    c.req.method === "PUT"
      ? bodyLimit({ maxSize: MOOD_UPLOAD_MAX_BYTES + MULTIPART_SLACK_BYTES, onError: fileTooLarge })(c, next)
      : next(),
  );
  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/agents/{agentId}/pictures/moods/{mood}",
      tags,
      security,
      summary:
        "The person's own picture, GIF or short video for one state, made small on the server (who edits its look)",
      request: {
        params: MoodParams,
        body: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: z.object({ file: z.any().openapi({ type: "string", format: "binary" }) }),
            },
          },
        },
      },
      responses: {
        200: json(Picture),
        413: errorResponse("The file is too large"),
        429: errorResponse("Too many"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId, mood } = c.req.valid("param");
      const user = c.get("user");
      const limited = await tooMany(c, user.id);
      if (limited) return limited;
      const file: unknown = c.req.valid("form").file;
      if (!(file instanceof File)) return apiError(c, 400, "validation_error", "Send the file as `file`");
      if (file.size > MOOD_UPLOAD_MAX_BYTES) return fileTooLarge(c);
      const bytes = new Uint8Array(await file.arrayBuffer());
      return c.json(await setAgentMoodFile(pictures(), user.id, orgId, agentId, mood, bytes), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/agents/{agentId}/pictures/moods",
      tags,
      security,
      summary: "Back to the still photo in every state (who edits its look)",
      request: { params: AgentParams },
      responses: { 204: { description: "Done" }, ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      await clearAgentMoods(pictures(), c.get("user").id, orgId, agentId);
      return c.body(null, 204);
    },
  );

  return app;
}
