import { answerCardForViewer } from "@dougbot/engine/answer-cards";
import { answerPicture } from "@dougbot/engine/answer-pictures";
import { mapTile, tileOf } from "@dougbot/engine/map-tiles";
import { requirePermission } from "@dougbot/engine/organizations";
import { YOUTUBE_VIDEO_ID, youtubePicture, youtubeVideo } from "@dougbot/engine/youtube";
import { z } from "@hono/zod-openapi";
import { apiError } from "../../http/errors";
import { imageFile } from "../../http/image-file";
import { type AppDeps, createAppRouter, requireSession } from "./context";

/** Pictures one person may load: a conversation full of cards, not a script using us as a proxy. */
export const ANSWER_PICTURES_PER_PERSON = { limit: 600, windowMs: 60_000 };
/** Map tiles one person may load: a few maps opened and moved around. */
export const MAP_TILES_PER_PERSON = { limit: 1200, windowMs: 60_000 };

const CARD_ID = /^[wpi]\d{1,4}$/;

/**
 * Rich answers (docs/adr/doug-0054-rich-answers.md): a reply's card pictures and its maps' tiles, through the server.
 * A picture is a card of a run whose conversation the person sees; a tile is any member's. Neither names who asks to
 * the site or the tile service.
 */
export function answerRoutes(deps: AppDeps) {
  const { db, adapters, config } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  // A card's picture (its own, or its page's): what the card's `<img>` loads. Kept by the browser for a day.
  app.get("/organizations/:orgId/runs/:runId/cards/:cardId/picture", async (c) => {
    const { orgId, runId, cardId } = c.req.param();
    if (!z.uuid().safeParse(orgId).success || !z.uuid().safeParse(runId).success || !CARD_ID.test(cardId)) {
      return apiError(c, 400, "invalid_request", "Not a card");
    }
    const user = c.get("user");
    if (!(await adapters.rateLimiter.consume(`answer-pictures:${user.id}`, ANSWER_PICTURES_PER_PERSON)).allowed) {
      return apiError(c, 429, "rate_limited", "Slow down");
    }
    const card = await answerCardForViewer(db, { userId: user.id, orgId }, runId, cardId);
    if (!card) return apiError(c, 404, "not_found", "Card not found");
    const picture = await answerPicture(`${runId}:${cardId}`, card, {
      googlePlacesKey: config.GOOGLE_PLACES_API_KEY,
      resolveHost: deps.extras?.resolveHost,
    });
    if (!picture) return apiError(c, 404, "not_found", "No picture");
    return imageFile(
      { body: picture.bytes, contentType: picture.contentType },
      { "cache-control": "private, max-age=86400" },
    );
  });

  // One tile of a map, for members. Kept by the browser for a week.
  app.get("/organizations/:orgId/map-tiles/:z/:x/:y", async (c) => {
    const { orgId, z: zoom, x } = c.req.param();
    const y = c.req.param("y").replace(/\.png$/, "");
    const tile = tileOf(zoom, x, y);
    if (!z.uuid().safeParse(orgId).success || !tile) return apiError(c, 400, "invalid_request", "Not a tile");
    const user = c.get("user");
    await requirePermission(db, user.id, orgId, "read");
    if (!(await adapters.rateLimiter.consume(`map-tiles:${user.id}`, MAP_TILES_PER_PERSON)).allowed) {
      return apiError(c, 429, "rate_limited", "Slow down");
    }
    const got = await mapTile(tile, { template: config.MAP_TILES_URL });
    if (!got) return apiError(c, 404, "maps.off", "No map here");
    return imageFile({ body: got.bytes, contentType: got.contentType }, { "cache-control": "private, max-age=604800" });
  });

  // A YouTube link's card (docs/adr/doug-0150-youtube-cards.md): the video's title and channel, then its picture.
  // Members only, from the same allowance as the cards' pictures; YouTube never learns who looks.
  const youtubeAsked = async (orgId: string, videoId: string, userId: string) => {
    if (!z.uuid().safeParse(orgId).success || !YOUTUBE_VIDEO_ID.test(videoId)) return "invalid" as const;
    await requirePermission(db, userId, orgId, "read");
    const allowed = (await adapters.rateLimiter.consume(`answer-pictures:${userId}`, ANSWER_PICTURES_PER_PERSON))
      .allowed;
    return allowed ? null : ("limited" as const);
  };

  const youtubeDeps = { fetch: deps.extras?.http, resolveHost: deps.extras?.resolveHost };

  app.get("/organizations/:orgId/youtube/:videoId", async (c) => {
    const { orgId, videoId } = c.req.param();
    const refused = await youtubeAsked(orgId, videoId, c.get("user").id);
    if (refused === "invalid") return apiError(c, 400, "invalid_request", "Not a video");
    if (refused === "limited") return apiError(c, 429, "rate_limited", "Slow down");
    const video = await youtubeVideo(videoId, youtubeDeps);
    if (!video) return apiError(c, 404, "not_found", "No such video");
    c.header("cache-control", "private, max-age=3600");
    return c.json(video, 200);
  });

  app.get("/organizations/:orgId/youtube/:videoId/picture", async (c) => {
    const { orgId, videoId } = c.req.param();
    const refused = await youtubeAsked(orgId, videoId, c.get("user").id);
    if (refused === "invalid") return apiError(c, 400, "invalid_request", "Not a video");
    if (refused === "limited") return apiError(c, 429, "rate_limited", "Slow down");
    const picture = await youtubePicture(videoId, youtubeDeps);
    if (!picture) return apiError(c, 404, "not_found", "No picture");
    return imageFile(
      { body: picture.bytes, contentType: picture.contentType },
      { "cache-control": "private, max-age=86400" },
    );
  });

  return app;
}
